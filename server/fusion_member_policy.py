# -*- coding: utf-8 -*-
"""安全投影：决定「什么东西能出门」。

问题
----
163 条原则是从花了钱买的课程里提炼的。提炼得再好，把原文发出去也等于把课
程内容送给了模型服务商和终端用户。所以服务器必须自己持有全部知识，
每一轮只把**我用通用话术写的动作提示**投影出去。

机制
----
1. 白名单在启动时从 8 个 FC 文件里现算：goal / hints / avoid，加上 CP 的 name/desc。
   白名单之外的东西，project_selected() 一律不放行。
2. K 层投影**统计事实**：命中几条、命中哪些场景、置信度，外加 1 句最多 35 字的
   原则例句（模型需要一句可模仿的原话）；不给 id、不给分数明细（分数也能反推出
   匹配到了什么）。
3. audit() 是最后一道网：把已知的 163 条原文拿来做子串扫描，
   任何一条出现在外发 payload 里就报错；唯一放行的是显式声明在
   k_evidence.example 里的那 35 字。测试和运行时都会调它。

strict / owner
--------------
strict（默认）：以上全部生效，可以部署给外部用户。
owner：仅本机调试时放开 K 原文，需要显式 MRW_PRIVACY=owner。
"""

from __future__ import annotations

import re

import fusion_config as cfg
import fusion_knowledge as kb
import fusion_intent as intent
import fusion_subtext as subtext
import fusion_persona as persona_mod
import fusion_stage as stage_mod
import fusion_meet as meet_mod

_whitelist = None
_avoid = None
_goals = None


def _rebuild():
    global _whitelist, _avoid, _goals
    s = kb.load()
    hints, avoid, goals = [], [], []
    for obj in (s["fc"] or {}).values():
        hints.extend(obj.get("hints") or [])
        avoid.extend(obj.get("avoid") or [])
        if obj.get("goal"):
            goals.append(obj["goal"])
    for obj in (s["cp"] or {}).values():
        if obj.get("desc"):
            goals.append(obj["desc"])
        if obj.get("name"):
            hints.append(obj["name"])
    # 意图指令是**我们自己写的**动作说明（不含课程原文），
    # 但它不在 FC/CP 的提示里，所以要显式并进白名单，否则投影会把它过滤掉。
    hints.extend(intent.DIRECTIVES.values())
    hints.extend(subtext.DIRECTIVES.values())   # 潜台词动作也是我们自己写的
    # 性格画像 / 推进阻力的句子同样是运行时拼的，逐句并进白名单
    hints.extend(persona_mod.SENTENCES)
    hints.extend(stage_mod.SENTENCES)
    hints.extend(meet_mod.SENTENCES)
    avoid.append(intent.ANTI_TEMPLATE)
    _whitelist = frozenset(x.strip() for x in hints if x and x.strip())
    _avoid = frozenset(x.strip() for x in avoid if x and x.strip())
    _goals = frozenset(x.strip() for x in goals if x and x.strip())


def whitelist():
    if _whitelist is None:
        _rebuild()
    return _whitelist


def allowed(text):
    """这段文字是否在白名单里。"""
    if _whitelist is None:
        _rebuild()
    t = (text or "").strip()
    if t in _whitelist or t in _avoid:
        return True
    # 画像提示是「A；B」拼起来的，逐句核对，整句当然不在表里
    parts = [x.strip() for x in t.split("；") if x.strip()]
    return bool(parts) and all(x in _whitelist for x in parts)


def _state_line(a):
    """把判断结果压成一行状态。这些是运行时算出来的，不含课程内容。"""
    bits = []
    if a.get("type"):
        bits.append("类型 %s" % a["type"])
    if a.get("temp") and a["temp"] != "—":
        bits.append("温度 %s" % a["temp"])
    if a.get("attract") and a["attract"] != "—":
        bits.append("吸引 %s" % a["attract"])
    if a.get("tier"):
        hours = a.get("interval_hours")
        bits.append("间隔 %s%s" % (a["tier"],
                                    "（%.1f 小时）" % hours if hours else ""))
    return " / ".join(bits)


K_EXAMPLE_CHARS = 35
_EXAMPLE_TAIL = re.compile(r"[，,。.、；;：:…\s]+$")


def k_example(hits):
    """命中原则里取 1 句，最多 35 字；超出直接截断并补省略号。"""
    if not hits:
        return ""
    raw = str(hits[0].get("text") or "").strip()
    if not raw:
        return ""
    body = _EXAMPLE_TAIL.sub("", raw)
    if len(body) <= K_EXAMPLE_CHARS:
        return body
    return _EXAMPLE_TAIL.sub("", body[:K_EXAMPLE_CHARS]) + "…"


def k_evidence(hits, scenes):
    """K 层只外发统计 + 1 句 35 字例句，不外发原文。"""
    if not hits:
        return {"count": 0, "scenes": [], "note": "未命中方法论", "example": ""}
    agg = {}
    for h in hits:
        agg[h["scene"]] = agg.get(h["scene"], 0) + 1
    named = []
    scene_names = kb.scenes()
    for s, n in sorted(agg.items(), key=lambda kv: -kv[1])[:3]:
        named.append({"scene": s, "name": scene_names.get(s, s), "count": n})
    top = float(hits[0].get("score") or 0)
    conf = "高" if top >= 0.62 else ("中" if top >= 0.44 else "低")
    return {"count": len(hits), "scenes": named, "confidence": conf,
            "note": "命中 %d 条方法论原则（%s）" % (len(hits),
                                                 "、".join(x["name"] for x in named)),
            "example": k_example(hits)}


def project_selected(routed, analysis, privacy=None):
    """把内部路由结果投影成可以外发的结构。

    返回的每个字要么来自白名单、要么是运行时算出来的数字/枚举。
    """
    privacy = (privacy or cfg.PRIVACY)
    _ = whitelist()  # 确保已初始化

    # 有导师做法和动作时，抽象原则只留 2 条 —— 它们和新提示高度重叠，
    # 全塞进去只会让模型挑错重点，还拖慢预填充。
    limit = 2 if (routed.get("mentor") or routed.get("move")) else 4
    hints = [h for h in (routed.get("hints") or []) if allowed(h)][:limit]
    avoid = [x for x in (routed.get("avoid") or []) if allowed(x)][:4]
    goals = [g for g in (routed.get("goals") or []) if allowed(g)][:3]

    payload = {
        "state": _state_line(analysis),
        # 意图：她这句话在要什么（判不出来就是 None）
        "intent": routed.get("intent"),
        "subtext": routed.get("subtext"),
        "action": routed.get("action") or "",
        "goal": goals,
        "move": routed.get("move") or {},
        "mentor": routed.get("mentor") or [],
        "facts": routed.get("facts") or [],
        "hints": hints,
        "avoid": avoid,
        "scenes": routed.get("scenes") or [],
        "capabilities": routed.get("cp") or [],
        "k_evidence": k_evidence(routed.get("k_hits") or [], routed.get("scenes")),
        # 性张力：给模型的「这一轮的分寸」，不属于课程内容，可以外发。
        "tension": routed.get("tension"),
        "systems": {k: v.get("enabled") for k, v in (routed.get("systems") or {}).items()},
        "privacy": privacy,
    }

    if privacy == "owner":
        payload["owner"] = {
            "principles": [
                {"id": h["id"], "text": h["text"], "scene": h["scene"],
                 "score": h.get("score")}
                for h in (routed.get("k_hits") or [])
            ],
            "theories": [
                (kb.theory(t) or {}).get("why")
                for t in (routed.get("theory") or [])
            ],
            "why_scenes": routed.get("scene_why") or {},
        }
    return payload


def model_view(selected):
    """去掉 owner 段之后、真正会发给模型的那部分。

    owner 模式会故意带上原则原文（只给本机调试看），
    但那部分绝不能跟 prompt 混在一起。审计和 build_prompt 都只认这个视图。
    """
    return {k: v for k, v in (selected or {}).items() if k != "owner"}


# --------------------------------------------------------------- 审计
_principle_texts = None


def _principle_pool():
    global _principle_texts
    if _principle_texts is None:
        _principle_texts = [e["text"] for e in (kb.load()["k"] or [])]
    return _principle_texts


def _example_texts(obj, out=None):
    """payload 里声明过的 K 例句（k_evidence.example）：这 35 字允许外发。"""
    if out is None:
        out = []
    if isinstance(obj, dict):
        for k, v in obj.items():
            if k == "example" and isinstance(v, str):
                if v:
                    out.append(v)
                continue
            _example_texts(v, out)
    elif isinstance(obj, (list, tuple)):
        for v in obj:
            _example_texts(v, out)
    return out


def audit(payload, min_len=8):
    """外发 payload 里是否混进了 K 原文。返回泄漏片段列表（空表示干净）。

    除了整条匹配，还查「足够长的连续片段」——防止有人把原则截一半发出去。
    唯一例外是显式声明在 k_evidence.example 里的那句（≤35 字）。
    """
    leaks = []
    blob = payload if isinstance(payload, str) else _flatten(payload)
    for text in _principle_pool():
        if len(text) < min_len:
            continue
        if text in blob:
            leaks.append(text)
            continue
        # 8 字以上的连续片段命中，同样视为泄漏
        for i in range(0, len(text) - min_len + 1):
            frag = text[i:i + min_len]
            if frag in blob:
                leaks.append(frag)
                break
    allowed = _example_texts(payload)
    if not allowed:
        return leaks
    return [t for t in leaks if not any(a.find(t) >= 0 for a in allowed)]


def _flatten(obj):
    if isinstance(obj, str):
        return obj
    if isinstance(obj, dict):
        return "\n".join(_flatten(v) for v in obj.values())
    if isinstance(obj, (list, tuple)):
        return "\n".join(_flatten(v) for v in obj)
    if obj is None:
        return ""
    return str(obj)


def assert_clean(payload):
    leaks = audit(payload)
    if leaks:
        raise AssertionError("外发内容里出现课程原则原文：%r" % leaks[:3])
    return True


# ---------------------------------------------------------------- 客户端视图
# 这几块是**给模型看的做事方法**，不是给浏览器看的。
# 浏览器能开 DevTools，发过去就等于公开：导师做法、动作说明、提示、禁忌。
CLIENT_STRIP = ("mentor", "move", "hints", "avoid", "action", "goal")

# 判断依据面板真正要的只有这些：状态、场景、统计、开关。
CLIENT_KEEP = ("state", "scenes", "capabilities", "k_evidence", "systems",
               "privacy", "facts", "subtext", "intent")


def client_view(selected):
    """投影给浏览器的版本：方法不外发，只留结论性的东西。"""
    out = {}
    for k in CLIENT_KEEP:
        if k in (selected or {}):
            out[k] = selected[k]
    # 潜台词只留类别，不留「这句话其实是什么意思」的解释
    sub = out.get("subtext")
    if isinstance(sub, dict):
        out["subtext"] = {"kind": sub.get("kind")} if sub.get("kind") else None
    # owner 模式是给作者本地排查用的，保留
    if "owner" in (selected or {}):
        out["owner"] = selected["owner"]
    return out
