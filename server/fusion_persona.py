# -*- coding: utf-8 -*-
"""性格画像 + 推进阻力（ASD）识别。

两条线都只从文本里能看见的证据出发，不猜身份、不猜经历。

画像分两层：
  1. 五维（外向 / 宜人 / 神经质 / 开放 / 尽责）—— 决定「话多话少、能不能顶、要不要先接情绪」
  2. 关系层（依恋焦虑 / 依恋回避 / 直接度 / 主动度 / 幽默 / 情绪外放 /
     边界敏感 / 节奏 / 需要带领）—— 决定「这一句具体怎么说」

所有维度都是 0–100 的连续分，不是标签。标签会把「有点回避」和「极度回避」
压成同一个词，而这两者该说的话不一样。

推进阻力（PUA 圈叫 ASD）按**成本**处理，不按「防线」处理：她拒绝推进时，
真正在意的通常是三件事 —— 我怎么看自己、别人怎么看我、他是不是只要这个。
降这三项成本比加压有效，也不会把人推走。
"""

from __future__ import annotations

import re

ASD_MARKERS = (
    "太快", "才认识", "刚认识", "不太熟", "不太好吧", "不合适", "下次吧",
    "别这样", "慢慢来", "再等等", "我朋友在", "我妈在", "改天吧",
)

SOFT_NO = ("再说", "看情况", "不一定", "看看吧", "到时候", "改天")

# 挡推进时的三种成本，话术要分别对付，混在一起说等于没说。
COST_SELF = "我怎么看自己"      # 「我不是那种人」
COST_SOCIAL = "别人怎么看我"    # 朋友圈、共同圈子
COST_RISK = "他是不是只要这个"  # 关系风险

COST_WORDS = {
    COST_SELF: ("随便", "那种人", "第一次", "太快", "不太好吧", "不合适"),
    COST_SOCIAL: ("朋友", "同事", "我妈", "家里", "别人", "被看到"),
    COST_RISK: ("只要", "是不是想", "玩", "认真的", "以后", "负责"),
}

# 关系风险类的试探（「你是不是只想……」），不走推进意图也要接住
RISK_TEST = re.compile(r"是不是|只想|真的|认真|图什么")

# 哪一项成本更具体就按哪一项打：SELF 的词最泛，放最后
COST_ORDER = (COST_SOCIAL, COST_RISK, COST_SELF)


def _num(sig, key, default=0):
    """信号里既有布尔、计数，也有命中的词表（list）——统一成一个数。"""
    v = sig.get(key)
    if isinstance(v, (list, tuple)):
        return float(len(v))
    if isinstance(v, bool):
        return 1.0 if v else 0.0
    try:
        return float(v or 0)
    except (TypeError, ValueError):
        return float(default)


def _sat(v):
    """把任意原始分压到 0–100。上限截断，不保留小数。"""
    return int(max(0.0, min(100.0, round(v))))


# 原始分 → 百分位。原始分是「证据加权的绝对量」，不同维度的量纲差十几倍
# （e 满量程 60，bnd 满量程 12），直接当 0–100 用会让一半维度永远贴地板。
# 这里用真实语料（data/runtime/workbench.db，1234 个采样点）的分布做经验 CDF：
# 50 分 = 这个人在真实聊天里的中位数，80 分 = 前 20%。
_PCT = (10, 25, 50, 75, 90, 97)
CDF = {
    "e": (0, 6, 19, 37, 45, 73),
    "a": (32, 32, 32, 41, 42, 62),
    "n": (1, 3, 6, 11, 17, 29),
    "o": (0, 0, 0, 0, 5, 15),
    "c": (0, 0, 0, 0, 0, 17),
    "anx": (1, 2, 4, 5, 10, 18),
    "avo": (2, 3, 5, 6, 9, 14),
    "dir": (14, 18, 18, 18, 18, 31),
    "ini": (15, 16, 19, 22, 32, 39),
    "hum": (0, 3, 6, 10, 11, 25),
    "exp": (0, 5, 11, 18, 24, 31),
    "bnd": (0, 0, 0, 1, 5, 11),
    "pac": (46, 47, 48, 49, 60, 61),
    "dep": (28, 28, 28, 31, 34, 38),
}


def _pct(v, key):
    """把原始分映射成百分位分（0–100），表里没有的维度原样截断。"""
    xs = CDF.get(key)
    if not xs:
        return _sat(v)
    if v <= xs[0]:
        return _sat(_PCT[0] * (v / xs[0])) if xs[0] else 5
    if v >= xs[-1]:
        return min(99, _PCT[-1] + int(round((v - xs[-1]) * 1.5)))
    for i in range(len(xs) - 1):
        a, b = xs[i], xs[i + 1]
        if a <= v <= b:
            if b == a:
                return _PCT[i + 1]
            return int(round(_PCT[i] + (v - a) * (_PCT[i + 1] - _PCT[i]) / (b - a)))
    return 50


def profile(sig):
    """把信号压成 14 个 0–100 的分。字段名短，是因为要塞进 JSON。"""
    sig = sig or {}
    n = lambda k: _num(sig, k)

    emoji, excl, laugh = n("cur_emoji"), n("cur_exclaim"), n("laugh")
    core_len = n("cur_core_len")
    comply, praise, apology = n("comply"), n("praise"), n("apology_her")
    refusal, neg, negation = n("refusal"), n("neg_cur"), n("negation")
    hedge, latency = n("hedge"), n("latency_median_h")
    # questions / short_replies / withdraw 是**历史累计计数**（几十条消息里可能十几次），
    # 直接乘系数会把分顶满；先折算成「按她发过多少条摊平的比例」，再封顶 3，
    # 这样和「单条消息命中 1–3 次」的标定口径一致。
    _h = max(1.0, n("her_count"))
    _r = lambda x: min(3.0, 3.0 * x / _h) if _h > 1 else x
    questions, short, withdraw = _r(n("questions")), _r(n("short_replies")), _r(n("withdraw"))
    plan, future, answered = n("plan_specific"), n("time_future"), n("answered")
    tease, curiosity, disclose = n("tease"), n("curiosity"), n("disclose_cur")
    invite, intens, maybe = n("invite"), n("intens"), n("maybe")

    # ---- 五维 ----
    e = _sat(emoji * 28 + excl * 22 + laugh * 24 + (core_len - 6) * 3.2)
    a = _sat(32 + comply * 30 + praise * 26 + apology * 24 - refusal * 26)
    ne = _sat(neg * 34 + negation * 9 + hedge * 7 + questions * 6)
    o = _sat(tease * 30 + curiosity * 22 + disclose * 18 + laugh * 12)
    c = _sat(plan * 42 + future * 18 + answered * 14)

    # ---- 关系层 ----
    # 焦虑：情绪起伏 + 反复确认 + 撤回之后又回来
    anx = _sat(neg * 24 + questions * 10 + (withdraw * 14) + (short >= 2) * 16
               + answered * 10 + intens * 8)
    # 回避：撤退、慢、边界词、不把话说满
    avo = _sat(withdraw * 22 + short * 9 + (latency >= 6) * 26 + hedge * 8
               + refusal * 20 + maybe * 8)
    # 直接度：把话说完、给具体安排、不用模糊词
    dir_ = _sat(18 + answered * 26 + plan * 30 + future * 14 - hedge * 14 - maybe * 10)
    # 主动度：自己起话题、自己约、句子有内容
    ini = _sat(14 + questions * 14 + invite * 26 + (core_len > 12) * 16
               + future * 10 + disclose * 8)
    hum = _sat(tease * 34 + laugh * 26 + emoji * 10)
    exp = _sat(excl * 20 + emoji * 18 + intens * 16 + neg * 20 + n("pos_cur") * 8)
    bnd = _sat(withdraw * 24 + refusal * 26 + hedge * 10 + (short >= 2) * 14)
    # 节奏：高分=热得快；低分=慢热。基线给 50（中性）——
    # 从 30 起算会让「嗯」这种没证据的短句也被判成「慢热」。
    pac = _sat(50 + (25 if latency and latency <= 1 else 0)
               - (28 if latency >= 6 else 0) - short * 6 + (core_len > 10) * 12)
    # 需要带领：问你、说随便、等你定
    dep = _sat(28 + (questions >= 2) * 18 - plan * 16 + maybe * 16
               + hedge * 9 + comply * 10)

    raw = {
        "e": e, "a": a, "n": ne, "o": o, "c": c,
        "anx": anx, "avo": avo, "dir": dir_, "ini": ini, "hum": hum,
        "exp": exp, "bnd": bnd, "pac": pac, "dep": dep,
    }
    return {k: _pct(v, k) for k, v in raw.items()}


# 所有会外发的句子都写成常量：投影白名单要能逐句核对，
# 散落在函数里的字面量既没法核对，也没法保证两侧一致。
H_ANX = "她容易不安：给确定感——时间地点说死，回得稳，别让她猜"
H_AVOID = "她偏回避：一条只放一件事，别追问、别连发，留她自己回来的口"
H_BOUND = "她边界感强：先降一档推进，把「随时可以停」说出来"
H_SLOW = "她热得慢：别催，隔一天再递一次，别连着发"
H_LEAD = "她等你拿主意：给一个具体方案，不问「你想怎样」"
H_ACTIVE = "她主动又直接：你接住就行，别绕，别反问"
H_HUMOR = "她吃玩笑：可以轻轻顶一句，不损不抬杠"
H_EXPRESS = "她情绪外放：先接情绪，这条别讲道理"
H_N_HIGH = "她情绪起伏大：先接情绪，这条别讲道理"
H_A_LOW = "她不太好说话：别用请求句，直接给方案"
H_O_HIGH = "她吃新鲜感：可以抛一个她没试过的东西"
H_C_HIGH = "她重计划：时间地点给死，别含糊"
H_QUIET = "她话少但顺着你：别一次问太多，给她短句能接的球"
H_PLAIN = "先接住她这句里的具体东西，再补一句你自己的"

A_SELF = ("她在挡的是「我怎么看自己」：别问要不要，把场景换成更好退的"
          "（先上去坐十分钟），决定归给情境，不归给她")
A_SOCIAL = "她在挡的是「别人怎么看」：换到她社交圈看不见的时间和地方，别在熟人多的场子推进"
A_RISK = ("她在挡的是「你是不是只要这个」：先给一件和身体无关的确定投入"
          "（下次的安排、她提过的事），再谈见面")
A_GENERIC = ("她在挡推进，不是不想要，是不想付代价：别问「要不要」，"
             "把场景换私密一点、把决定归给情境（太晚了、顺路），留一句「不想就停」")

SENTENCES = frozenset((
    H_ANX, H_AVOID, H_BOUND, H_SLOW, H_LEAD, H_ACTIVE, H_HUMOR, H_EXPRESS,
    H_N_HIGH, H_A_LOW, H_O_HIGH, H_C_HIGH, H_QUIET, H_PLAIN,
    A_SELF, A_SOCIAL, A_RISK, A_GENERIC,
))

# 界面用的短标签。和 persona_hint 同一套阈值，但输出的是词不是句子：
# 状态条只有一行，整句塞不进去。
TAGS = (
    (lambda p: p.get("ini", 0) >= 75 and p.get("dir", 0) >= 70, "主动直接"),
    (lambda p: p.get("anx", 0) >= 80, "易不安"),
    (lambda p: p.get("avo", 0) >= 80, "偏回避"),
    (lambda p: p.get("bnd", 0) >= 80, "边界强"),
    (lambda p: p.get("pac", 100) <= 25, "慢热"),
    (lambda p: p.get("dep", 0) >= 80, "等你定"),
    (lambda p: p.get("hum", 0) >= 80, "吃玩笑"),
    (lambda p: p.get("exp", 0) >= 80, "外放"),
    (lambda p: p.get("n", 0) >= 80, "起伏大"),
    (lambda p: (p.get("n", 0) >= 70 and p.get("a", 100) <= 30
                and p.get("bnd", 0) >= 70), "不好说话"),
    (lambda p: p.get("o", 0) >= 80, "求新鲜"),
    (lambda p: p.get("c", 0) >= 80, "重计划"),
    (lambda p: p.get("e", 100) <= 25 and p.get("a", 0) >= 70, "话少但顺"),
)


def tags(p):
    """性格短标签，最多三个，按重要度排。"""
    if not p:
        return []
    out = []
    for ok, label in TAGS:
        if ok(p) and label not in out:
            out.append(label)
    return out[:3]


def view(sig, sample):
    """给界面的一份：短标签 + 是否暂定。

    sample 是参与判断的她的消息条数（含当前这条）。少于两条就直接给空标签：
    一条消息算不出性格，硬给标签比不给更误导 —— 界面这时只显示「暂定」。
    """
    if sample < 2:
        return {"tags": [], "provisional": True, "sample": sample}
    t = tags(profile(sig or {}))
    return {"tags": t, "provisional": not t, "sample": sample}


def persona_hint(p):
    """把画像翻成最多三句可执行的调整。没有证据就不说。"""
    if not p:
        return None
    # 全空时别硬编 —— 那是「没证据」，不是「她是安全型」
    if not any(p.get(k) for k in p):
        return None

    out = []
    if p.get("anx", 0) >= 80:
        out.append(H_ANX)
    if p.get("avo", 0) >= 80:
        out.append(H_AVOID)
    if p.get("bnd", 0) >= 80:
        out.append(H_BOUND)
    if p.get("pac", 100) <= 25:
        out.append(H_SLOW)
    if p.get("dep", 0) >= 80:
        out.append(H_LEAD)
    if p.get("ini", 0) >= 75 and p.get("dir", 0) >= 70:
        out.append(H_ACTIVE)
    if p.get("hum", 0) >= 80:
        out.append(H_HUMOR)
    if p.get("exp", 0) >= 80:
        out.append(H_EXPRESS)
    if p.get("n", 0) >= 80:
        out.append(H_N_HIGH)
    # 「不好说话」要看到她对你有拒绝/顶回来，光是情绪重不算
    if p.get("n", 0) >= 70 and p.get("a", 0) <= 30 and p.get("bnd", 0) >= 70:
        out.append(H_A_LOW)
    if p.get("o", 0) >= 80:
        out.append(H_O_HIGH)
    if p.get("c", 0) >= 80:
        out.append(H_C_HIGH)
    if p.get("e", 0) <= 30 and p.get("a", 0) >= 60:
        out.append(H_QUIET)

    # 一条都没有就什么都不说 —— 泛泛的「先接住她的具体东西」既占提示位，
    # 又和 move/hints 里已有的话重复。
    if not out:
        return None
    return "；".join(out[:3])


def asd_hint(text, intent=None, temp=None, attract=None):
    """挡推进时给降成本的打法；不是挡推进就不说。

    注意：她在主动约你（「明天几点见」）不算挡推进，不能套这套打法。
    """
    t = text or ""
    pushing = intent in ("invite_push", "closing")
    risk_hit = any(w in t for w in COST_WORDS[COST_RISK]) and bool(RISK_TEST.search(t))
    hit = any(m in t for m in ASD_MARKERS) or risk_hit
    soft = t.rstrip().endswith("吧") or any(w in t for w in SOFT_NO)
    if not (hit or (pushing and soft)):
        return None
    if temp == "凉":
        return None  # 真降温的时候不推进，谈成本没意义

    cost = None
    for name in COST_ORDER:
        words = COST_WORDS[name]
        if any(w in t for w in words):
            cost = name
            break

    if cost == COST_SELF:
        return A_SELF
    if cost == COST_SOCIAL:
        return A_SOCIAL
    if cost == COST_RISK:
        return A_RISK
    return A_GENERIC
