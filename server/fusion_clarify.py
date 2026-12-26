"""缺一条关键信息时，反问一句。

为什么要有这个
--------------
判断层能算的东西是有限的：她这一句是热是凉、吸引力高不高，能从文本算；
但「你们见过面没有」「认识多久」这类**关系事实**，文本里常常没有。
缺了它，同一句话给的建议会完全相反（见过面可以直接定时间，没见过只能先聊）。

所以宁可多问一句，也不假装知道。只问一句，问最影响结论的那一条。
"""

Q_CTX = "再贴两句前面的聊天，温度会判得更准"
Q_MET = "你们见过面吗？见过和没见过，约法不一样"
Q_TIME = "你们认识多久了？这决定这句话能有多重"
Q_TABOO = "她有什么忌口或者不能去的地方吗？"

RISK_MARK = ("是不是只想", "只想跟", "是不是真的", "图什么", "认真的吗")


def ask(a, routed, mem, ctx_len=0):
    """返回一句反问，或 None。

    顺序就是「哪个信息最影响这一轮的结论」：
    上下文 > 见没见过 > 认识多久 > 忌口。
    """
    if not (a.get("reply") or {}).get("should"):
        return None
    mem = mem or {}
    routed = routed or {}
    intent = routed.get("intent") or ""
    stage = str(mem.get("stage") or "").strip()
    temp = a.get("temp")
    attract = a.get("attract")

    if ctx_len <= 1 and (temp in (None, "—", "未知") or attract in (None, "未知")):
        return Q_CTX

    if intent in ("invite_push", "closing") and stage not in ("约会", "关系"):
        return Q_MET

    text = a.get("text") or ""
    if ctx_len <= 2 and any(m in text for m in RISK_MARK):
        return Q_TIME

    if intent == "invite_push" and stage == "约会" and not str(mem.get("taboo") or "").strip():
        return Q_TABOO

    return None
