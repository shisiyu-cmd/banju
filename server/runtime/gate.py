# -*- coding: utf-8 -*-
"""推进门槛：情绪与吸引到位才允许转下一步；未知放行。"""

from __future__ import annotations



TEMP_OK = ("热", "温")

ATTRACT_OK = ("高", "中")

GATE_TEMP_MIN = "温"

GATE_ATTRACT_MIN = "中"

def advance_gate(a):
    """能不能往下推进。

    产品规则（用户定）：情绪和吸引都到位才推进 —— 但**「未知」不算没到位**。
    判断不出来的时候挡着人不让走，是把系统的无能变成用户的损失。

    所以只有两种情况拦：情绪明确凉、吸引明确低。
        advance = 要回 and 没叫停 and 情绪不是凉 and 吸引不是低

    返回 {advance, temp_ok, attract_ok, temp, attract, missing, unknown, reason}
    """
    temp = a.get("temp") or a.get("temp_prior") or "—"
    attract = a.get("attract") or a.get("attract_prior") or "—"
    evidence = a.get("attract_evidence") or "none"

    temp_ok = temp != "凉"          # 未知不在温度上出现；凉是唯一明确的反向
    attract_ok = attract != "低"     # 未知放行：看不清不等于没戏
    unknown = []
    if attract in ("未知", "—"):
        unknown.append("吸引")
    if temp in ("—",):
        unknown.append("情绪")

    missing = []
    if not temp_ok:
        missing.append("情绪")
    if not attract_ok:
        missing.append("吸引")

    should = (a.get("reply") or {}).get("should", True)
    stop = bool(a.get("stop_contact"))
    advance = temp_ok and attract_ok and should and not stop

    if stop:
        reason = "她要求停止联系，任何推进都不做"
    elif not should:
        reason = "这一轮判断为不回，谈不上推进"
    elif advance and unknown:
        reason = "%s还没看清，可以往前走但别一次压太多" % "、".join(unknown)
    elif advance:
        reason = "情绪%s、吸引%s，可以推进" % (temp, attract)
    elif missing:
        reason = "%s没到位，先稳住" % "、".join(missing)
    else:
        reason = "先稳住"

    return {
        "advance": advance,
        "temp_ok": temp_ok,
        "attract_ok": attract_ok,
        "temp": temp,
        "attract": attract,
        "evidence": evidence,
        "missing": missing,
        "unknown": unknown,
        "reason": reason,
    }