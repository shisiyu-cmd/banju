# -*- coding: utf-8 -*-
"""模型转发：浏览器 → 本服务 → 厂商。

为什么需要它
------------
OpenCode Go 和 OpenAI 的 /chat/completions **不允许浏览器跨域**
（预检分别是 404 和 403），网页版要用它们就必须有个服务端代发。

设计原则
--------
1. 不存内容：请求进来就转出去，不落库、不写日志。
2. 不存 Key：Key 由客户端每次带（`x-relay-key`），用完即弃。
3. 白名单：只允许转发到下面列出的域名，防止被当开放代理。
4. 只记次数：按设备按天计数（内存），用于额度。

云端另有一份等价实现（deploy/worker/src/index.js，Cloudflare Worker），
两者协议一致，客户端只认这套头。
"""

from __future__ import annotations

import json
import os
import threading
import time
import urllib.error
import urllib.request
from urllib.parse import urlparse

from api.core import route, err, _auth, _client_ip

ALLOWED_HOSTS = {
    "opencode.ai",
    "api.openai.com",
    "api.deepseek.com",
    "openrouter.ai",
    "api.anthropic.com",
}

MAX_PER_DAY = int(os.environ.get("MRW_RELAY_MAX_PER_DAY", "100"))

_lock = threading.Lock()
_usage: dict[tuple[str, str], int] = {}


def _today() -> str:
    return time.strftime("%Y-%m-%d")


def _used(device: str) -> int:
    with _lock:
        return _usage.get((_today(), device), 0)


def _bump(device: str) -> int:
    key = (_today(), device)
    with _lock:
        _usage[key] = _usage.get(key, 0) + 1
        return _usage[key]


def _who(h, q):
    """额度记在谁头上。

    以前记在 `x-banju-device` 上 —— 那是调用方自己填的，换个随机串就重置。
    现在记在「登录用户 id」，没登录就是「访客:<IP>」（访客 id 本身按 IP 分）。
    """
    u, e = _auth(h, q)
    if e:
        return None, e
    return u.get("id") or "ip:" + _client_ip(h), None


@route("GET", "/api/relay/usage")
def api_relay_usage(h, q, body):
    who, e = _who(h, q)
    if e:
        return e
    used = _used(who)
    return 200, {"used": used, "limit": MAX_PER_DAY, "remaining": max(0, MAX_PER_DAY - used)}


@route("POST", "/api/relay")
def api_relay(h, q, body):
    target = h.headers.get("x-relay-target") or ""
    parsed = urlparse(target)
    if parsed.scheme not in ("http", "https") or parsed.hostname not in ALLOWED_HOSTS:
        return err("不支持的厂商地址：%s" % (parsed.hostname or target), 400)

    # 只认客户端自己带的 key。以前有 `or MRW_RELAY_KEY` 兜底 ——
    # 部署时设了那个环境变量，等于把服务端 key 开放给任何人无限刷。
    key = h.headers.get("x-relay-key") or ""
    if not key:
        return err("缺少 Key", 401)

    who, e = _who(h, q)
    if e:
        return e
    used = _used(who)
    if used >= MAX_PER_DAY:
        return 429, {
            "ok": False,
            "error": "今天的额度用完了（%d 次）" % MAX_PER_DAY,
            "used": used,
            "limit": MAX_PER_DAY,
        }

    raw = body if isinstance(body, (bytes, bytearray)) else json.dumps(body or {}).encode("utf-8")

    req = urllib.request.Request(target, data=raw, method="POST")
    req.add_header("Content-Type", "application/json")
    req.add_header("Authorization", "Bearer " + key)
    req.add_header("User-Agent", "banju-relay/1.0")
    session = h.headers.get("x-relay-session")
    if session:
        req.add_header("x-opencode-session", session)

    try:
        with urllib.request.urlopen(req, timeout=90) as r:
            payload = r.read()
            code = r.status
    except urllib.error.HTTPError as e:
        payload = e.read() or b""
        code = e.code
    except Exception as e:  # noqa: BLE001
        return err("连不上模型服务：%s" % e, 502)

    _bump(who)

    try:
        return code, json.loads(payload.decode("utf-8", "replace") or "{}")
    except Exception:  # noqa: BLE001
        return code, {"ok": False, "error": (payload[:400].decode("utf-8", "replace") or "上游无响应")}
