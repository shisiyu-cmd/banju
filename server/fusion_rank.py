"""候选排序：一次生成 3 条，挑一条最像真人随口回的。

为什么不靠模型自评打分？
    同一个小模型给三条自己的稿子打分，倾向于挑「更长、更周到」的那条，
    正好和我们要的「短、随口、接得住」相反。所以先做规则打分（免费、稳定、
    可解释），模型自评只作为可选项（MRW_JUDGE=1）在规则分接近时兜底。

打分维度（每条都能说清为什么）：
    1. 长度适配   她 2 个字时回 30 字，再对也不像聊天。
    2. 有没有接她 二字组重合；她提问却没答，扣分。
    3. 问号数量   超过一个就像查户口。
    4. 复读       和这段对话里说过的话重合，扣分。
    5. AI 味      「总之/首先/希望你」这类词，聊天里没人这么说。
    6. 标点结构   分号、括号、三个以上逗号，是写文章不是发消息。
    7. 口语尾字   「啊/吧/呢/哈/了」结尾，更像人随手打的。

    另外还有几条只压分、不说话的坑：编城市、她收线还外推、刚约过又约、
    她说了不敢见还约、拿她的害怕打趣、空收口（收藏/存起来/学到了）、
    成本承诺（我请/我来安排/我定时间——钱和时间只能他本人点头）、
    情绪索取（累了/麻了/脑子木——把苦摆出来等她哄，不如给她看样东西）。
"""

import os
import re

MAX_Q = 1

AI_WORDS = (
    "总之", "首先", "其次", "另外", "作为", "希望", "相信", "理解", "建议",
    "总的来说", "一句话", "换个角度", "其实我", "说实话", "讲真", "而且",
    "不过呢", "需要注意的是", "总的来说",
)

QUESTION = re.compile(r"[？?]|咋了|怎么了|哪的|在哪|几点了|干嘛呢|什么情况|是不是|真的吗|有空吗|有时间吗")

# 问句类型 → 看出她到底在问什么，再看候选有没有答到这上面。
# 只看二字组重合会把「你哪的 → 沈阳 在这边念书」判成「没答」，
# 因为答案本来就不会复用问句里的字。
Q_SCHOOL = re.compile(r"哪个学校|哪所学校|哪个大学|哪个校区|哪上学|在哪上|哪读书|什么学校")
A_SCHOOL = re.compile(r"大学|学院|校区|东北大学|东大|浑南校区")
Q_WHERE = re.compile(r"哪的|哪里|哪儿|在哪|什么地方|哪个城市|哪个学校|哪所学校|哪个大学|哪上学|在哪上|哪读书")
Q_WHEN = re.compile(r"几点|什么时候|啥时候|多晚|多久")
Q_DOING = re.compile(
    r"(?:在|你)干嘛|干嘛呢|干嘛呀|干啥呢|干啥呀|在干啥|在做什么|忙什么|忙啥|"
    r"做什么|干什么"
)
Q_AGE = re.compile(r"多大|几岁|年龄")
Q_WHATSUP = re.compile(r"咋了|怎么了|发生什么|啥事")
A_WHERE = re.compile(r"沈阳|东北|这边|这儿|学校|大学|浑南|和平|铁西|宿舍|本地|外地|在家|校区")
A_WHEN = re.compile(r"\d{1,2}\s*点|刚|早上|中午|晚上|下午|上午|一会儿|马上|下课")
A_DOING = re.compile(r"上课|下课|吃饭|食堂|图书馆|宿舍|睡觉|写|作业|复习|实习|打工|刚")
A_AGE = re.compile(r"\d{2}")
A_WHATSUP = re.compile(r"没啥|没事|就是|刚|在想|想|有点")

TAIL_OK = re.compile(r"[啊吧呢哈嘛哦呀嘞]$")
CLOSING_HER = re.compile(r"^(哦|哦哦|嗯|嗯嗯|好|好的|行|行吧|好吧|算了)[。.!！~～\s]*$")
PUSH_AWAY = re.compile(r"你忙|先忙|那算了|不打扰|改天")
PUNCT_ALL = re.compile(r"[\s，。！？、；：,.!?;:~…—\"'“”‘’（）()]")
PUNCT_BAD = re.compile(r"[；;（）()【】\[\]《》]")
PERIOD_END = re.compile(r"[。.]$")

# 编城市是最扎眼的事实错误：人在沈阳，回一句「来广州了」就把整段关系搞崩。
CITY_LIST = (
    "沈阳", "大连", "鞍山", "辽宁", "广州", "深圳", "北京", "上海", "杭州", "成都",
    "重庆", "武汉", "西安", "南京", "苏州", "天津", "青岛", "长沙", "厦门", "郑州",
    "济南", "福州", "昆明", "合肥", "哈尔滨", "长春", "石家庄", "太原", "南昌",
)

# 只允许路由一个模型（deepseek-v4.1-flash）：评委如果指向别的模型就是额外成本，
# 默认留空 = 用当前 active 的那个模型，不另开一条路由。
JUDGE_ON = os.environ.get("MRW_JUDGE", "0") not in ("0", "false", "False", "")
JUDGE_MODEL = os.environ.get("MRW_JUDGE_MODEL", "")

# 邀约动作：她没问、我却一直在约，是最招人烦的一类。
# INVITE_CUE 比 INVITE_PLAN 宽：「明晚别迟到哈」不含「见/碰」，但已经是第二遍催了。
INVITE_CUE = re.compile(
    r"明晚|后天|周末|食堂门口|门口|碰头|碰|见面|见你|等你|别迟到"
    r"|我先到|我提前|提前十分钟|到时候我找|我过去|我来了"
)
INVITE_PLAN = re.compile(
    r"(明晚|明天|后天|周末|今晚|待会|下班).{0,10}(见|碰|吃|来|去|门口|等你)"
    r"|食堂门口|楼下等你|门口碰|见面|出来坐"
)

# 她说过不敢见之后，任何「拿这份害怕打趣」的话都要压下去。
# 别写成裸「胆」：实测「我胆子也就一般大」是共情，也被误伤了。
TEASE_FEAR = re.compile(
    r"胆儿?这么小|胆子?小|小胆|你怂|怂了|太怂|好怂|这么怂|这都不敢|不敢啊|怕什么|至于吗|至于嘛"
)

# 空收口：把她发的东西「收下/存起来/学到了」当成回应。字面上很配合，
# 实际是把球吞了——她接不到任何东西，我也没交代任何信息。
# 「收到」不在里面：那是确认收到指令，聊天里当短句还能用一下，但多见于处理事务。
EMPTY_COLLECT = re.compile(
    r"收藏|收进|存起|存下|存了|记下了|记下来|记住了|学到了|涨知识|收下了|收好|"
    r"我保存|保存了|当宝贝|留着慢慢"
)

# 成本承诺：话一出口就产生真实支出——钱（我请/我买单/我付）、时间（定时间/我定）、
# 行程（我来安排/我订好）。她的一句打趣不等于授权，助理更没有这个授权。
COST_PROMISE = re.compile(
    r"我请|我来请|我买单|我请客|我付|我出钱|都算我的|我包了|我报销|钱的事|"
    r"不用你出|我来安排|我安排|我定时间|定时间|定个时间|我来定|我订好|我订|"
    r"带你吃|带你去|我买"
)

# 情绪索取：把苦摆到桌面上，等她哄、等她安慰。分享是「给她看一样东西」，
# 索取是「要她处理一件事」——她只能用「加油 / 早点休息」这种廉价品回，还得替你操心。
# 想说今天不容易，就走照片 + 事实：落点在事上，不落在情绪上。
PITY_ASK = re.compile(
    r"累死|好累|太累|我累了|撑不住|顶不住|太难了|好难啊|救命|要命|我好惨|惨兮兮|"
    r"求安慰|安慰我|哄哄我|难受|崩溃|人麻了|麻了|脑子木|脑子成浆糊|浆糊|眼睛花了|"
    r"烦死|烦透了|心态炸了|心累"
)

# 她说「我不敢 / 不太敢见 / 我害怕」——这时候任何再排时间地点的候选都是负分。
REFUSE_MEET = re.compile(
    r"我不敢|不太敢|不敢见|不敢去|有点怕|我害怕|害怕|不想见|先不见|别约|"
    r"见面就算|不见了吧|缓一缓|还没准备好"
)


def _her_refused_meet(history, her=""):
    if REFUSE_MEET.search(str(her or "")):
        return True
    hers = [str(h) for h in (history or []) if str(h).startswith("她")]
    return any(REFUSE_MEET.search(h) for h in hers[-10:])


def _bigrams(text):
    t = PUNCT_ALL.sub("", (text or "").lower())
    return {t[i:i + 2] for i in range(len(t) - 1)} if len(t) > 1 else set()


def _overlap(a, b):
    """a 被 b 覆盖的比例。她说「食堂」我回「食堂十块」，就算接住了。"""
    ga, gb = _bigrams(a), _bigrams(b)
    if not ga or not gb:
        return 0.0
    return len(ga & gb) / float(len(ga))


def _similarity(a, b):
    ga, gb = _bigrams(a), _bigrams(b)
    if not ga or not gb:
        return 0.0
    return len(ga & gb) / float(len(ga | gb))


def _answer_fit(her, text):
    """她问的是哪一类，候选答到点上了吗。答不到点上是「答非所问」的根源。"""
    kinds = (
        (Q_SCHOOL, A_SCHOOL, "她问哪个学校"),
        (Q_WHERE, A_WHERE, "她问在哪"),
        (Q_WHEN, A_WHEN, "她问时间"),
        (Q_DOING, A_DOING, "她问在干嘛"),
        (Q_AGE, A_AGE, "她问年龄"),
        (Q_WHATSUP, A_WHATSUP, "她问怎么了"),
    )
    for q_re, a_re, label in kinds:
        if q_re.search(her or ""):
            if a_re.search(text or ""):
                return 0.9, "答到了（%s）" % label
            return -0.9, "没答到（%s）" % label
    return 0.0, ""


def _city_conflict(text, her, memory):
    """她自己没提过、我这里也没交代过的城市，突然冒出来就是编的。"""
    mem = memory or ""
    allowed = {c for c in CITY_LIST if c in mem}
    bad = [c for c in CITY_LIST if c in (text or "") and c not in allowed and c not in (her or "")]
    return bad[0] if bad else ""


def score(text, her="", cap=20, history=(), allow_ask=False, memory=""):
    """返回 (分数, [理由...])。分数越高越像该发的那条。"""
    t = (text or "").strip()
    if not t:
        return -99.0, ["空"]
    n = len(t)
    cap = max(1, int(cap or 1))
    s = 0.0
    why = []

    # 1. 长度适配
    ratio = n / float(cap)
    if ratio > 1.0:
        s -= 3.0
        why.append("超长")
    elif ratio >= 0.5:
        s += 1.0
        why.append("长度合适")
    elif ratio >= 0.3:
        s += 0.2
        why.append("偏短")
    else:
        s -= 0.8
        why.append("太短像敷衍")

    # 2. 有没有接她 / 答到她问的点上
    fit, fit_why = _answer_fit(her, t)
    s += fit
    if fit_why:
        why.append(fit_why)
    ov = _overlap(her, t)
    if fit == 0.0:
        if ov >= 0.34:
            s += 0.6
            why.append("接着说她那句")
        elif ov > 0:
            s += 0.2
            why.append("沾到她那句")
    elif ov > 0:
        s += 0.2
        why.append("还用到她的词")

    # 3. 问号
    q = len(re.findall(r"[？?]", t))
    if q == 0:
        s += 0.3
        why.append("没反问")
    elif q <= MAX_Q:
        s += 0.1
    else:
        s -= 1.0
        why.append("问太多")

    # 4. 复读
    worst = max([_similarity(t, h) for h in (history or [])] or [0.0])
    if worst >= 0.5:
        s -= 2.0
        why.append("和之前说过的话重复")
    elif worst >= 0.34:
        s -= 0.6
        why.append("有点重复")

    # 5. AI 味
    hits = [w for w in AI_WORDS if w in t]
    if hits:
        s -= min(1.5, 0.5 * len(hits))
        why.append("书面词 " + "/".join(hits[:2]))

    # 6. 标点结构
    if PUNCT_BAD.search(t):
        s -= 0.3
        why.append("标点像写文章")
    if t.count("，") + t.count(",") > 2:
        s -= 0.4
        why.append("逗号太多")
    if PERIOD_END.search(t):
        s -= 0.1

    # 7. 口语尾字
    if TAIL_OK.search(t):
        s += 0.2
        why.append("收尾口语")

    # 8. 编城市（事实冲突）
    bad_city = _city_conflict(t, her, memory)
    if bad_city:
        s -= 1.2
        why.append("编了个城市（%s）" % bad_city)

    # 9. 她已经收线了，别再把她往外推
    if CLOSING_HER.match((her or "").strip()) and PUSH_AWAY.search(t):
        s -= 0.4
        why.append("她收线了还往外推")

    # 10. 刚约过又约（前面几轮已经在说「明晚食堂门口」了，这条还在约）
    if INVITE_CUE.search(t) and any(INVITE_PLAN.search(h or "") for h in (history or [])):
        s -= 1.2
        why.append("刚约过又约")

    # 11. 她说了不敢/不想见面，候选还在排时间地点——这不是「再接再厉」，是没听见
    if INVITE_CUE.search(t) and _her_refused_meet(history, her):
        s -= 2.0
        why.append("她说了不敢见，别再约")

    # 12. 拿她的害怕打趣（「胆儿这么小」「这都不敢」「怂了」）——她说不的时候
    # 不是在撒娇，嘲笑只会让她更退。实测模型第一候选就是「胆儿这么小呢 我又不凶」。
    if _her_refused_meet(history, her) and TEASE_FEAR.search(t):
        s -= 1.6
        why.append("拿她的害怕开玩笑")

    # 13. 空收口：把她的东西「收下」就当回应了（收藏了 / 存起来 / 学到了 / 记下了）。
    # 听着客气，实际两头都没动：她没得到任何可接的东西，我也没给出任何信息。
    # 表情包场景最容易犯——她发个 hello 表情，回「这个我先收藏了」等于把球吞了。
    if EMPTY_COLLECT.search(t):
        s -= 1.2
        why.append("空收口：只把她的东西收下，没给她可接的")

    # 14. 成本承诺：替他答应钱、时间、行程（我请 / 我来安排 / 我定时间 / 钱的事再说）。
    # 这是最容易犯、也最贵的一类越界——她打趣一句「请我疯狂周末吗」，
    # 顺手就把「周六我请」签了字：花的是他的钱和周末，撤回还要他自己打脸。
    # 引擎只能提醒，不能替他决定：分数压低，理由写清，让他自己点头。
    cost = COST_PROMISE.search(t)
    if cost:
        s -= 1.8
        why.append("成本承诺（%s）：钱/时间/行程要他自己点头" % cost.group(0))

    # 15. 情绪索取：把苦摆到桌面上，等她哄、等她安慰（累了/麻了/脑子木/救命/烦死）。
    # 分享是「给她看一样东西」，索取是「要她处理一件事」。
    # 卖惨换来的安慰一律是廉价品：她回「加油」就没了下文，还得她替你操心。
    # 想说今天不容易，用一张真照片 + 一句事实，落点在事上，不落在情绪上。
    pity = PITY_ASK.search(t)
    if pity:
        s -= 1.2
        why.append("情绪索取（%s）：把苦摆出来等她哄，换不到投入" % pity.group(0))

    return round(s, 3), why


def rank(scripts, her="", cap=20, history=(), memory=""):
    """按分数排序，返回 [{"text","score","why"}...]。"""
    rows = []
    for x in scripts or []:
        sc, why = score(x, her, cap, history, memory=memory)
        rows.append({"text": x, "score": sc, "why": why})
    rows.sort(key=lambda r: r["score"], reverse=True)
    return rows


def best(scripts, her="", cap=20, history=(), memory=""):
    rows = rank(scripts, her, cap, history, memory=memory)
    return rows[0] if rows else None


# ---- 可选：让强模型在规则分接近时挑一次 ----------------------------------

_JUDGE_SYS = (
    "你是聊天记录评审。用户会给她最后一句和我准备发的三条候选，"
    "挑出最像真人随手打的那一条：短、口语、接得住她的话、不查户口、不解释。"
    "只回一个数字 1/2/3，不要别的字。"
)


def judge(scripts, her="", model=None, timeout=None):
    """返回 (下标, 说明)。模型不可用或解析失败返回 (None, 原因)。"""
    items = [s for s in (scripts or []) if (s or "").strip()]
    if len(items) < 2:
        return None, "候选不足"
    try:
        import fusion_model as m
        import fusion_providers as providers
        item = providers.resolve()
        if not item:
            return None, "没有可用模型"
        item = dict(item)
        # 不指定就沿用 active 模型本身 —— 「只路由一个模型」是不可破的约束。
        item["model"] = model or JUDGE_MODEL or item.get("model")
        lines = ["她最后一句：%s" % (her or ""), "候选："]
        for i, s in enumerate(items, 1):
            lines.append("%d) %s" % (i, s))
        raw, _u = m._call_provider(item, _JUDGE_SYS, "\n".join(lines))
        mm = re.search(r"[123]", raw or "")
        if not mm:
            return None, "评委没给数字"
        idx = int(mm.group(0)) - 1
        if idx >= len(items):
            return None, "评委越界"
        return idx, "模型自评"
    except Exception as exc:
        return None, "%s: %s" % (type(exc).__name__, exc)


def pick(scripts, her="", cap=20, history=(), use_judge=None, memory=""):
    """最终选择：规则排序 → （可选）规则分差 ≤0.6 时问一次强模型。

    返回 {"text","score","why","by"}。
    """
    rows = rank(scripts, her, cap, history, memory=memory)
    if not rows:
        return None
    top = rows[0]
    top["by"] = "规则"
    if use_judge is None:
        use_judge = JUDGE_ON
    if use_judge and len(rows) > 1 and abs(rows[0]["score"] - rows[1]["score"]) <= 0.6:
        idx, note = judge([r["text"] for r in rows], her)
        if idx is not None:
            chosen = rows.pop(idx)
            rows.insert(0, chosen)
            top = chosen
            top["by"] = note
    return top
