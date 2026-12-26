# -*- coding: utf-8 -*-
"""阶段阶梯：现在第几档、下一档差什么、这一档能说什么。

对照 skill social-wingman 的 `stage` 与「这一档能说什么」两段：
skill 给的是「阶梯（第几档/还差什么/别跳）+ 本档能说/别说」，
网站的【下一步】以前只有一句动作，用户看不出「还差什么才能往前走」。

口径尽量简单可测：每一档的进门条件都是信号层已有的量，不引入新证据。
"""

STAGES = ("初识", "网聊", "暧昧", "约会", "关系")

# 每一档的进门条件：从 STAGES[i] 往 STAGES[i+1] 走，要满足下面这些。
# label 直接写进提示，所以用「人话 + 括号里给判据」的写法。
NEEDS = {
    "初识": [
        ("聊得起来", "她回过话，或你手上有上文"),
    ],
    "网聊": [
        ("聊得起来", "她回够 3 条，或有自我暴露/连问"),
        ("温度到「温」以上", "她现在不是凉的"),
    ],
    "暧昧": [
        ("微信已经加上", "换到微信才好往下推"),
        ("她给过口子", "她问你在哪、说无聊、主动提见面"),
    ],
    "约会": [
        ("见过面", "见过一次，才算进关系"),
        ("她主动靠近", "有亲昵或明确的下一步"),
    ],
}

# 这一档能说什么 / 别说。取自 skill 的阶段话术红线，压成一句。
SPEECH = {
    "初识": ("能说：交换粗信息（在哪个城市、在读还是工作）", "别说：学校全名、校区、住址"),
    "网聊": ("能说：顺着她的话补一件自己的具体小事", "别说：网聊阶段不推见面，先把信息换到位"),
    "暧昧": ("能说：给一次有由头的轻邀约，别定死", "别说：还没换微信就要时间地点"),
    "约会": ("能说：把时间地点定死，说清怎么走", "别说：反复确认、加码试探"),
    "关系": ("能说：直接说你要什么", "别说：绕圈子、试探"),
}


def _n(sig, key):
    v = (sig or {}).get(key)
    if isinstance(v, bool):
        return 1 if v else 0
    if isinstance(v, (list, tuple)):
        return len(v)
    try:
        return int(v or 0)
    except (TypeError, ValueError):
        return 0


def _checks(stage, sig, temp, readiness, met):
    """返回 [(ok, label, why)]，只算当前档往下一档要过的那几关。"""
    sig = sig or {}
    her = _n(sig, "her_count")
    out = []
    for label, why in NEEDS.get(stage, []):
        if label == "聊得起来":
            if stage == "初识":
                ok = her >= 1 or _n(sig, "ctx_len") >= 1
            else:
                ok = her >= 3 or _n(sig, "disclose") >= 1 or _n(sig, "questions") >= 2
        elif label.startswith("温度"):
            ok = temp in ("温", "热")
        elif label == "微信已经加上":
            ok = bool(met)
        elif label == "她给过口子":
            ok = int(readiness or 0) >= 2
        elif label == "见过面":
            ok = bool(met)
        elif label == "她主动靠近":
            ok = _n(sig, "intimate") >= 1
        else:
            ok = False
        out.append((ok, label, why))
    return out


def ladder(stage, sig=None, temp=None, readiness=0, met=None, confident=True):
    """→ {"index","stage","next","need":[{ok,label,why}],"text"} 或 None。

    `met` 表示「已经见过面/已经加上微信」这类外部事实，由调用方给。
    """
    name = stage or ""
    if name not in STAGES:
        return None
    i = STAGES.index(name)
    nxt = STAGES[i + 1] if i + 1 < len(STAGES) else ""
    checks = _checks(name, sig, temp, readiness, met)
    parts = []
    for ok, label, _why in checks:
        parts.append(("✓ " if ok else "✗ ") + label)
    text = "阶梯：%s（%d/%d）" % (name, i + 1, len(STAGES))
    if nxt:
        text += " → 下一档 %s" % nxt
        if checks:
            text += "；" + "、".join(parts)
    else:
        text += "（已经在最后一档）"
    if not confident:
        text += "；阶段只是暂定：按低一档处理，别提前做下一档的事"
    return {
        "index": i + 1,
        "stage": name,
        "next": nxt,
        "need": [{"ok": ok, "label": label, "why": why} for ok, label, why in checks],
        "text": text,
    }


def speech(stage):
    """这一档能说什么 / 别说；没有这一档就 None。"""
    pair = SPEECH.get(stage or "")
    if not pair:
        return None
    return "这一档：%s；%s" % pair
