# -*- coding: utf-8 -*-
"""模型供应商注册表：用户自己管「用哪个模型」。

为什么要有这一层
----------------
之前模型是写死在 config 里的（DeepSeek 或本地 Ollama）。但现实是：
有人用 DeepSeek，有人用 OpenRouter，有人买了 opencode go 这种订阅，
还有人自己跑 vLLM / LM Studio。它们的接口几乎都是 **OpenAI 兼容**的
（`POST {base}/chat/completions`），区别只在 base_url、模型名和 key。

所以这里不写死厂商，只存「一个 OpenAI 兼容端点」：
    {id, name, base_url, model, api_key, enabled}

存在哪
------
`data/runtime/providers.json`，不进版本库、不进镜像。
支持环境变量覆盖 DeepSeek 那条（`DEEPSEEK_API_KEY`），方便容器部署。

安全
----
- 列表接口**永远不返回 key**，只返回 `has_key`
- 更新时 api_key 传空 = 保持原值（用户改模型名不用重填 key）
- 只有管理员能改
"""

from __future__ import annotations

import ipaddress
import json
import os
import re
import threading
import time
from urllib.parse import urlsplit

import fusion_config as cfg

_LOCK = threading.Lock()

BUILTIN_ID = "deepseek"


# --------------------------------------------------------------- 地址校验
#
# 以前唯一校验是 `startswith("http")`，于是服务端会替你把 GET 发到
# 127.0.0.1:6379 或 169.254.169.254（云元数据）。这里挡两类：
#   1. 协议只能是 http/https，不许带账号密码（http://a:b@host/ 这种）
#   2. 不许指向内网 / 回环 / 链路本地 / 保留地址
#
# 但 LM Studio（http://127.0.0.1:1234/v1）是**本地模式的正经用法**，
# 所以只有「本机直连的站长」才允许回环地址，远端一律拒。

_LOCAL_NAMES = {"localhost", "localhost.localdomain", "ip6-localhost",
                "metadata", "metadata.google.internal", "instance-data"}


def _ip_bad(ip):
    return (ip.is_private or ip.is_loopback or ip.is_link_local
            or ip.is_reserved or ip.is_multicast or ip.is_unspecified)


def _host_bad(host):
    host = (host or "").strip("[]").lower()
    if not host:
        return "接口地址缺少主机名"
    if host in _LOCAL_NAMES or host.endswith(".local") or host.endswith(".internal"):
        return "这个地址指向本机或内网，不能作为模型接口"
    try:
        ip = ipaddress.ip_address(host)
    except ValueError:
        ip = None
    if ip is not None:
        return "这个地址指向内网或保留地址，不能作为模型接口" if _ip_bad(ip) else ""
    # 域名不再做 DNS 解析判定。原因有二：
    #   1. 不少网络环境下公共域名会被解析到内网地址（DNS 污染），按解析结果
    #      拦会把正常厂商一起拦掉，实际用不了；
    #   2. 改 base_url 现在只有管理员或本机直连的站长能做，DNS rebinding
    #      的前提（攻击者能改配置）已经没有了。
    # 真正的 SSRF 目标几乎都是字面量地址（127.0.0.1 / 169.254.169.254 / 10.x），
    # 上面那段已经挡住。
    return ""


def check_base_url(url, allow_local=False):
    """校验接口地址。返回 (ok, 错误说明)。"""
    raw = (url or "").strip()
    if not raw:
        return True, ""          # 空 = 还没填，交给上层的必填校验
    try:
        parsed = urlsplit(raw)
    except ValueError:
        return False, "接口地址格式不对"
    if parsed.scheme not in ("http", "https"):
        return False, "接口地址要以 http:// 或 https:// 开头"
    if parsed.username or parsed.password:
        return False, "接口地址里不要带账号密码"
    if allow_local and (parsed.hostname or "") in ("127.0.0.1", "::1", "localhost"):
        return True, ""
    why = _host_bad(parsed.hostname)
    return (not why), why


def _path():
    return os.path.join(cfg.RUNTIME_DIR, "providers.json")


def _default_state():
    """首次运行的初始状态：DeepSeek 一条，key 从环境/本地配置里带过来。"""
    return {
        "active": BUILTIN_ID,
        "items": [{
            "id": BUILTIN_ID,
            "name": "DeepSeek",
            "kind": "openai",
            "base_url": cfg.DEEPSEEK_BASE,
            "model": cfg.DEEPSEEK_MODEL,
            "api_key": cfg.api_key(),
            "enabled": True,
            "vision": False,
            "builtin": True,
            "created": time.time(),
        }],
    }


def load():
    """读注册表。文件不存在/坏了就回默认，不让配置问题挡住启动。"""
    path = _path()
    state = None
    try:
        with open(path, "r", encoding="utf-8") as fh:
            state = json.load(fh)
    except (OSError, ValueError):
        state = None
    if not isinstance(state, dict) or not isinstance(state.get("items"), list):
        state = _default_state()
        save(state)
        return state

    merged = _merge(state)
    return merged


def _merge(state):
    """把环境变量的 key 合并进来，并保证内置那条永远在。

    内置的 DeepSeek 允许被改模型名/禁用，但**不能被删掉** ——
    删了之后界面上的「恢复默认」就没有落点了。
    """
    items = [it for it in state.get("items") or [] if isinstance(it, dict) and it.get("id")]
    by_id = {it["id"]: it for it in items}
    if BUILTIN_ID not in by_id:
        items.insert(0, _default_state()["items"][0])
        by_id[BUILTIN_ID] = items[0]
    builtin = by_id[BUILTIN_ID]
    builtin.setdefault("kind", "openai")
    builtin.setdefault("name", "DeepSeek")
    builtin.setdefault("base_url", cfg.DEEPSEEK_BASE)
    builtin.setdefault("model", cfg.DEEPSEEK_MODEL)
    builtin["builtin"] = True
    # 环境变量优先：容器里没人会去改 json
    env_key = cfg.api_key()
    if env_key and not builtin.get("api_key"):
        builtin["api_key"] = env_key

    state["items"] = items
    active = state.get("active") or BUILTIN_ID
    if active not in by_id:
        active = BUILTIN_ID
    state["active"] = active
    return state


def save(state):
    os.makedirs(os.path.dirname(_path()), exist_ok=True)
    tmp = _path() + ".tmp"
    with open(tmp, "w", encoding="utf-8", newline="\n") as fh:
        json.dump(state, fh, ensure_ascii=False, indent=2)
    os.replace(tmp, _path())


def public(state=None):
    """给接口用的视图：不含 key，只标有没有。"""
    st = state or load()
    out = []
    for it in st["items"]:
        out.append({
            "id": it["id"],
            "name": it.get("name") or it["id"],
            "kind": it.get("kind") or "openai",
            "base_url": it.get("base_url") or "",
            "model": it.get("model") or "",
            "enabled": bool(it.get("enabled", True)),
            "vision": bool(it.get("vision", False)),
            "builtin": bool(it.get("builtin")),
            "has_key": bool(it.get("api_key")),
            "ready": bool(it.get("api_key")) and bool(it.get("base_url")),
        })
    return {"active": st["active"], "items": out, "file": _path()}


def resolve(provider_id=None):
    """取一个可直接调用的供应商。返回 dict（含 key），找不到返回 None。"""
    st = load()
    want = provider_id or st["active"]
    for it in st["items"]:
        if it["id"] == want:
            if not it.get("enabled", True):
                return None
            if not it.get("base_url") or not it.get("api_key"):
                return None
            return it
    return None


def upsert(payload, allow_local=False):
    """新增或更新一条。返回 (ok, error)。"""
    base_url = str(payload.get("base_url") or "").strip().rstrip("/")
    model = str(payload.get("model") or "").strip()
    name = str(payload.get("name") or "").strip()[:40]
    pid = str(payload.get("id") or "").strip()

    if base_url:
        ok_url, why_url = check_base_url(base_url, allow_local=allow_local)
        if not ok_url:
            return False, why_url
    if not name:
        name = model or "自定义模型"
    if not pid:
        pid = "p-" + re.sub(r"[^a-z0-9]+", "-", name.lower())[:20].strip("-")
        pid = (pid + "-" + str(int(time.time()))[-4:]).strip("-")

    with _LOCK:
        st = load()
        by_id = {it["id"]: it for it in st["items"]}
        cur = by_id.get(pid)
        if cur is None:
            if not base_url or not model:
                return False, "新增供应商要填 base_url 和模型名"
            if len(st["items"]) >= 12:
                return False, "最多 12 个供应商，先删一个"
            item = {"id": pid, "name": name, "kind": payload.get("kind") or "openai",
                    "base_url": base_url, "model": model,
                    "api_key": str(payload.get("api_key") or "").strip(),
                    "enabled": bool(payload.get("enabled", True)),
                    "vision": bool(payload.get("vision", guess_vision(model))),
                    "builtin": False, "created": time.time()}
            st["items"].append(item)
        else:
            cur["name"] = name or cur.get("name")
            if base_url:
                cur["base_url"] = base_url
            if model:
                cur["model"] = model
            key = str(payload.get("api_key") or "").strip()
            if key:
                cur["api_key"] = key        # 传空 = 保持原值
            if "enabled" in payload:
                cur["enabled"] = bool(payload["enabled"])
            if "vision" in payload:
                cur["vision"] = bool(payload["vision"])
            elif model and "vision" not in cur:
                cur["vision"] = guess_vision(cur.get("model"))
            if "kind" in payload and payload["kind"]:
                cur["kind"] = payload["kind"]
        save(st)
        return True, pid


def remove(pid):
    if pid == BUILTIN_ID:
        return False, "内置的 DeepSeek 不能删，可以禁用"
    with _LOCK:
        st = load()
        before = len(st["items"])
        st["items"] = [it for it in st["items"] if it["id"] != pid]
        if len(st["items"]) == before:
            return False, "找不到这个供应商"
        if st["active"] == pid:
            st["active"] = BUILTIN_ID
        save(st)
    return True, None


def set_active(pid):
    with _LOCK:
        st = load()
        if not any(it["id"] == pid for it in st["items"]):
            return False, "找不到这个供应商"
        st["active"] = pid
        save(st)
    return True, None

# 常见支持图片输入的模型名特征。猜错也没关系 —— 界面上可以手动勾。
_VISION_HINTS = (
    "gpt-4o", "gpt-4.1", "gpt-4-turbo", "gpt-5", "o4",
    "claude-3", "claude-4", "claude-sonnet", "claude-opus",
    "gemini", "qwen-vl", "qwen2-vl", "qwen2.5-vl", "qwen3-vl",
    "glm-4v", "glm-4.5v", "internvl", "pixtral", "llava",
    "vision", "grok-2-vision", "grok-4",
)


def guess_vision(model):
    """按模型名猜它能不能看图。猜只是默认值，用户在界面上一勾就以他为准。"""
    n = (model or "").lower()
    return any(h in n for h in _VISION_HINTS)


def vision_ready(state=None):
    """挑一个能看图、且配好 key 的供应商。没有就返回 None。"""
    st = state or load()
    for it in st["items"]:
        if it.get("vision") and it.get("enabled", True) and it.get("api_key") and it.get("base_url"):
            return it
    return None

def _http_headers(api_key):
    import fusion_config as _cfg
    return {"Authorization": "Bearer " + api_key, "User-Agent": _cfg.HTTP_UA}


def list_models(base_url, api_key, allow_local=False):
    """拉这个端点支持的模型列表（OpenAI 的 GET /models）。

    返回 (models, error)。models 是 [{"id":..., "name":...}, ...]，
    按 id 排序 —— 用户要在里面挑一个，顺序稳定比「按大小」有用。
    """
    import fusion_model

    base_url = (base_url or "").strip().rstrip("/")
    api_key = (api_key or "").strip()
    if not base_url or not api_key:
        return [], "先填接口地址和 key"
    if not base_url.startswith("http"):
        return [], "接口地址要以 http:// 或 https:// 开头"
    ok_url, why_url = check_base_url(base_url, allow_local=allow_local)
    if not ok_url:
        return [], why_url

    try:
        import requests
        s = requests.Session()
        s.trust_env = False
        s.headers.update({"User-Agent": _http_headers(api_key)["User-Agent"]})
        r = s.get(base_url + "/models", headers=_http_headers(api_key), timeout=20)
    except Exception as exc:
        return [], fusion_model.humanize_error("%s: %s" % (type(exc).__name__, exc))

    if r.status_code == 401 or r.status_code == 403:
        return [], "key 被拒了（%s），检查一下是不是复制少了字符" % r.status_code
    if r.status_code >= 400:
        return [], "拉模型列表失败：HTTP %s %s" % (r.status_code, r.text[:120])

    try:
        data = r.json()
    except ValueError:
        return [], "这个地址返回的不是 JSON，可能不是 OpenAI 兼容端点"

    items = data.get("data") if isinstance(data, dict) else data
    if not isinstance(items, list):
        return [], "返回结构不认识（没有 data 数组）"

    out = []
    for it in items:
        if isinstance(it, str):
            out.append({"id": it, "name": it})
            continue
        if not isinstance(it, dict):
            continue
        mid = it.get("id") or it.get("model") or it.get("name")
        if not mid:
            continue
        out.append({"id": str(mid), "name": str(it.get("name") or mid)})
    out.sort(key=lambda x: x["id"])
    return out, None
