"""发前风险单（对齐 social-wingman v22.1 的 risk / S12–S16）。

只做本地规则判定：不联网、不调模型、不看 provider。
输出一句话，挂在【下一步】末尾；没有风险就不输出。
"""

import re

# S15 成本承诺：替他答应钱 / 时间 / 行程
COST = re.compile(r"我请|我买单|我付|我来安排|我安排|定时间|我订|我定|包在我身上|我来定")
# 越档：还没到那一档就说酒店
HOT = re.compile(r"酒店|开房|房间|过夜|上床|来我这|来我这儿")
# 越档（S-stage）：初识/网聊就说见面、约出来——skill 的 SPEECH_RULES 里这一档是硬拦的
MEET = re.compile(r"见面|见一面|见个面|出来玩|出来吃|出来喝|出来坐|约你|约个|碰个头|见个")
# S16 情绪索取：把苦摆出来等她哄
SOLICIT = re.compile(r"累死|好累|脑子木|人麻了|撑不住|烦死|救命|要死了")
# P2 AI 味
AITONE = re.compile(r"作为一个|总之|其实我觉得|说白了|不得不说|希望这")
# 标点：句末句号 / 波浪号
TAILPUNCT = re.compile(r"[。~～]$")

EARLY_STAGES = ("初识", "网聊")
REPEAT_MIN = 0.8


def _grams(text, n=3):
    s = re.sub(r"[^\u4e00-\u9fff]", "", text or "")
    return {s[i:i + n] for i in range(max(0, len(s) - n + 1))}


def _overlap(a, b):
    ga, gb = _grams(a), _grams(b)
    if not ga or not gb:
        return 0.0
    return len(ga & gb) / float(len(ga))


def _stage_of(a):
    st = (a or {}).get("stage") or {}
    if isinstance(st, dict):
        return st.get("stage") or st.get("name") or ""
    if isinstance(st, str):
        return st.strip()
    return ""


def _mine(ctx):
    out = []
    for line in ctx or []:
        t = str(line or "")
        if t.startswith("我：") or t.startswith("我:"):
            out.append(t[2:].strip())
    return out


def assess(scripts, a=None, ctx=None):
    """返回 {"level": "P0"/"P1"/"P2", "text": "…"} 或 None。"""
    a = a or {}
    scripts = [s for s in (scripts or []) if s]
    if not scripts:
        return None

    p0, p1, p2 = [], [], []
    stage = _stage_of(a)
    mine = _mine(ctx or a.get("context") or [])

    for s in scripts:
        m = COST.search(s)
        if m:
            p0.append("替我答应钱或时间（%s）" % m.group(0))
            break
    for s in scripts:
        m = HOT.search(s)
        if m and stage in EARLY_STAGES:
            p0.append("%s阶段说「%s」" % (stage, m.group(0)))
            break
    # 阶段红线：初识/网聊这一档不许提见面（skill §5.6 的 forbid 第一条）
    if stage in EARLY_STAGES:
        for s in scripts:
            m = MEET.search(s)
            if m:
                p0.append("%s阶段就提「%s」" % (stage, m.group(0)))
                break
    for s in scripts:
        m = SOLICIT.search(s)
        if m:
            p1.append("情绪索取（%s）" % m.group(0))
            break
    if not any(re.search(r"我|我们", s) for s in scripts):
        p1.append("全在说她，没有我")
    if len([s for s in scripts if s.strip().startswith("你")]) >= 2:
        p1.append("两条都在问她")
    for s in scripts:
        for prev in mine:
            if _overlap(s, prev) >= REPEAT_MIN:
                p1.append("跟上一条几乎一样")
                break
        else:
            continue
        break
    for s in scripts:
        m = AITONE.search(s)
        if m:
            p2.append("AI 腔（%s）" % m.group(0))
            break
    if any(TAILPUNCT.search(s) for s in scripts):
        p2.append("句末带句号或波浪号")

    if p0:
        return {"level": "P0", "text": "P0 别发：" + "；".join(p0[:2])}
    if p1:
        return {"level": "P1", "text": "P1 改一版：" + "；".join(p1[:2])}
    if p2:
        return {"level": "P2", "text": "P2 放行：" + "；".join(p2[:2])}
    return None
