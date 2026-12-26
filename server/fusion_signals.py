# -*- coding: utf-8 -*-
"""上下文信号：从「这段聊天」里读情绪和吸引，而不是只看最后一句。

为什么要单独一层
----------------
判断一条消息和判断一个人现在的状态，不是同一件事。只看最后一句，
「嗯」既可能是忙也可能是冷淡；放到上下文里，「半小时前她刚连发三条 + 发了个表情」
和「隔了六小时回一个字」是完全不同的两件事。

规则从哪来
----------
不是拍脑袋编的，捡的都是有实证或临床共识的：

1. **互惠性（reciprocity of attraction）**：人倾向于喜欢「喜欢自己」的人；
   回应速度、投入程度不对等会被读成没兴趣。
   (Sage, 2026, *JSPR* — 约会后发消息的时机研究：太快和太慢都降低兴趣)
2. **提问与追问（question-asking）**：提问越多、尤其是追问越多，越被对方喜欢；
   机制是「responsiveness」。
   (Huang et al., 2017, *JPSP* — 速配研究里追问率能预测二次约会)
3. **回应速度是相对的**：没有「正确答案」，**和她自己的基线比**才有意义；
   变慢才是有意义的信号，绝对数字不是。
   (同上 JSPR 研究 + PTS 复盘)
4. **四骑士（Gottman）**：批评、轻蔑、防御、冷战是关系恶化的强信号，
   在文本里的表现是「你总是…」「随便」「不是我的错」「呵」。
5. **自我暴露的深度（social penetration）**：愿意讲私事、情绪、家人朋友，
   是关系推进的正常路径；只聊事务是平行线。
6. **回应性（perceived responsiveness）**：被理解、被认可、被在意，是亲密感的核心；
   文本里的对应物是「答了你的问题 / 复述你的关键词 / 顺着你的话往下说」。
   (Reis, Clark & Holmes, 2004)

这些信号都不足以单独定性 —— 所以「证据不够就写未知」不是偷懒，是正确做法。
"""

from __future__ import annotations

import re
import statistics

from runtime.lexicon import AFFIRM_WORDS

# ---------------------------------------------------------------- 词表

# 正面情绪（她心情好）
POSITIVE = ("开心", "高兴", "超爽", "太好了", "期待", "好耶", "愉快", "幸福",
            "哈哈", "嘿嘿", "嘻嘻", "笑死", "好玩", "有意思", "喜欢",
            # 语料里高频但原来漏掉的（见 experiments/labeling/mine_phrases.py）
            "好棒", "厉害", "绝了", "完美", "舒服", "可爱", "优秀", "爱了")

# 负面情绪（她心情差，但不是冲着你的）
NEGATIVE = ("烦", "累", "难受", "生气", "失望", "难过", "委屈", "崩溃", "emo",
            "不想", "算了", "没意思", "心累",
            "服了", "裂开", "无语", "离谱", "破防", "救命", "累死", "讨厌")

# 撤退信号：话题被主动关掉
WITHDRAW = ("随便", "都行", "算了", "再说吧", "改天", "不想说", "没什么",
            "没事", "你去忙", "先这样", "不聊了")

# 无论多长都算撤退的硬词
HARD_WITHDRAW = ("不想说", "不聊了", "先这样", "你去忙", "不想聊")

# 四骑士
CRITICISM = (r"你总是", r"你每次都", r"你从来", r"你就是", r"你怎么老是")
CONTEMPT = ("呵", "切", "啧", "就你", "你也配", "笑死我了你")
DEFENSIVE = ("不是我的错", "我又没", "你怎么不说", "凭什么", "我哪有")
STONEWALL = ("随便", "不想说", "没什么好说的", "你爱怎样")

# 提问 / 追问
QUESTION = re.compile(r"[?？]|吗|呢|怎么|为什么|要不要|几点|哪里")

# 未来/计划（推进意图）
PLANS = ("下次", "改天一起", "一起", "约", "见面", "见个面", "周末", "哪天",
         "什么时候", "请你", "带你", "订了", "订好", "见吧", "老地方",
         "周六", "周日", "地址", "我请")

# 自我暴露（讲自己的事）
DISCLOSE = ("我最近", "我今天", "我妈", "我爸", "我朋友", "我家", "我同事",
            "我小时候", "我其实", "说实话", "我害怕", "我担心", "我想",
            "我昨天", "我刚才", "我刚刚", "我准备", "我打算", "我发现",
            "我室友", "我闺蜜", "我同学", "我对象", "我家里")

# 亲昵 / 撒娇（关系升温的语言标记）
# 注意：不要把「hhh」算进来 —— 笑不等于亲密，语料里它会误触发一整族证据
INTIMATE = ("宝", "亲爱的", "想你", "喜欢你", "好想你")

# 冲突后软化（回应度的强信号：她愿意把话拉回来）
REPAIR = ("刚刚", "我也有点", "别生气", "好啦", "对不起", "我错了", "消消气", "是我不对")

# ---- 语用层（v3 新增）----
# 不确定/试探（hedging）：削弱断言，也是「不表态」的语言形状
HEDGE = ("可能", "也许", "大概", "应该", "好像", "感觉", "似乎", "不一定", "应该吧")
# 程度加强（intensifier）：情绪强度的直接标记
INTENSIFY = ("真的", "超级", "特别", "非常", "巨", "贼", "太", "超", "极其")
# 时间指向：未来 = 有推进空间；过去 = 在复盘/倾诉
TIME_FUTURE = ("明天", "后天", "下周", "周末", "以后", "下次", "等会", "今晚",
               "晚上", "周六", "周日", "改天", "过两天")
TIME_PAST = ("昨天", "前天", "上周", "刚才", "刚刚", "上次", "之前", "前几天", "那天")
# ---- 空闲窗口（v17） ----
# 她主动报了自己的状态：刚睡醒 / 刚到家 / 刚下班 / 没事干。
# 这不算「内容」，是**可用时间**的声明 —— 它回答的是「现在能不能聊、能不能提出来见」，
# 而不是「她温不温」。以前引擎只看「她接没接住我」，这类信息全漏了：
# 她明明说了「我刚睡醒」（今晚空着），可约分还是 0/3。
AVAIL = ("刚睡醒", "刚醒", "睡醒了", "刚起", "刚到家", "刚回来", "刚下班",
         "刚下课", "刚忙完", "没事干", "好无聊", "在家待着", "躺着", "还没睡",
         "空着", "没安排", "没什么事", "在家")
# 具体安排里的动作/地点词：和未来时间词同时出现，才算「落到具体」
PLAN_ACTION = ("吃", "看", "去", "来", "见", "玩", "逛", "喝", "订", "约",
               "电影", "展", "饭", "咖啡", "散步")
# 确定的安排（不是「几点见」这种行程确认，而是已经定了的）
STRONG_PLAN = ("订了", "订好", "我订", "见吧", "老地方", "我请", "请你", "说定了", "定了")
# 打趣式「邀约」（v18）：她嘴上说请客/带玩，但用疑问或玩笑的口吻抛回来。
# 「啊加我干嘛，请我疯狂周末吗」= 试探＋调侃，不是她答应了要见面。
# 这类句子绝不能单独把阶段判成「约会」——一判成约会，话术就会变成
# 「把时间地点定死」，等于拿他的钱和周末去签她的一句玩笑。
TEASE_PLAN = re.compile(
    r"(请|带|陪|养|包)我[^，。！？,.!?]{0,6}(嘛|吗|呀|呗|呢|不|好不好|行不行)"
    r"|(你请|你带|你陪|你安排|你买单|你定)[^，。！？,.!?]{0,6}(嘛|吗|呀|呗|呢|不|好吗)"
    r"|疯狂周末|想得美|做梦|请我干嘛|加我干嘛"
)
# 邀约词
INVITE = ("一起", "出来", "见面", "见个面", "约", "请你", "带你", "我请", "聚")
# 调侃（善意）：拉近，不是攻击
TEASE = ("笑死", "你行", "切", "哼", "嘚瑟", "牛啊", "厉害啊", "就你")
# 笑（情绪强度，不等于亲密）
LAUGH = ("哈哈", "嘿嘿", "嘻嘻", "233", "hhh", "笑死")
# 表情的正负（文本里常是 [表情] 或真 emoji）
EMOJI_POS = ("😀", "😁", "😂", "🤣", "😊", "😍", "🥰", "😘", "😄", "😆",
             "😉", "🙂", "😋", "🤗", "😌")
EMOJI_NEG = ("😭", "😢", "😞", "😔", "😩", "😫", "😤", "😡", "🤬", "😰", "😥", "🙃")
# 她反过来关心你（回应性的最高形态）
CURIOSITY = ("你呢", "你怎么样", "你那边", "你今天", "你最近", "你还好吗", "你还好吧")
# 答应（短句里的肯定）
COMPLY = ("可以", "行", "好", "没问题", "听你的", "都听你的", "ok", "OK", "嗯嗯")
# 拒绝 / 推掉
REFUSAL = ("不去", "不要", "没空", "算了", "下次吧", "不想去", "改天吧", "不去了")
# 拖延（既不答应也不拒绝）
MAYBE = ("看情况", "再说", "到时候", "不一定", "看看吧", "再说吧")
# 她认错/道歉（关系修复信号）
APOLOGY_HER = ("对不起", "抱歉", "我错了", "是我不好", "不好意思")
# 她夸你（注意力在你身上）
PRAISE = ("厉害", "牛", "棒", "优秀", "好强", "佩服", "羡慕", "强")

# 复述时忽略的高频虚字：只有实词重合才算「接住了关键词」
STOPCHARS = set("我你他她它的了是吗呢啊吧呀哦嗯好就都还也这那有个一不没很太")

# 回答是非/时间类问题时的肯定词（没有实词重合也能看出「她答了」）
AFFIRM = ("可以", "行", "好", "有", "没", "是", "对", "能", "去", "来", "嗯")

# 是非问 / 特指问：两种问句的「索取」强度不同，特指问更贵
YESNO_RE = re.compile(r"是不是|要不要|有没有|好不好|行不行|对不对|可以吗|行吗|是吗")
WH_RE = re.compile(r"什么|怎么|为什么|哪|几点|多少|谁|多久")

# 短问句：两个字但确实在问你（「咋了」「怎么了」）。
# 这类必须算「她反问」，也不能算「敷衍的短回复」——否则整段对话会在最该回的地方判「不回」。
SOFT_Q = ("咋了", "咋回事", "怎么了", "为什么", "为啥", "真的吗", "你说呢",
          "然后呢", "后来呢", "啥意思", "什么情况", "在吗", "人呢")

SESSION_GAP_H = 6.0     # 超过 6 小时算「新的一次对话」
MIN_ATTRACT_EVIDENCE = 2  # 至少两个独立信号才离开「未知」


def _hits(text, words):
    return [w for w in words if w in text]


def _regex_hits(text, patterns):
    return [p for p in patterns if re.search(p, text)]


def _core(text):
    """去掉标点空白，只留「说了什么」。长度和复述都按这个算。"""
    return re.sub(r"[\s，。！？!?~～,、…：:；;\"'“”‘’()（）\[\]【】]", "", str(text or ""))


def _is_question(text):
    """这条是不是在问。短问句（咋了/怎么了）也算，别当敷衍。"""
    raw = str(text or "")
    core = _core(raw)
    if not core:
        return False
    if QUESTION.search(raw) or raw.rstrip().endswith("?"):
        return True
    return bool(_hits(core, SOFT_Q))


def her_latency_hours(hist):
    """她每次「回你」用了多久（小时）的列表。只看 我说→她说 的相邻两条。"""
    out = []
    prev = None
    for h in hist or []:
        role = h.get("role")
        ts = h.get("ts")
        if not ts:
            continue
        if prev and prev.get("role") == "suggestion" and role == "her":
            gap = (ts - prev["ts"]) / 3600.0
            if gap >= 0:
                out.append(round(gap, 2))
        prev = {"role": role, "ts": ts}
    return out


def extract(hist, current=None):
    """从最近这段对话里抽信号。

    hist     : [{"role": "her"/"suggestion", "text": ..., "ts": ...}]，时间正序
    current  : 她这一条（还没进 hist）

    返回 dict，所有字段都是「有证据才为真」。
    """
    hist = list(hist or [])
    her = [h for h in hist if h.get("role") == "her"]
    mine = [h for h in hist if h.get("role") == "suggestion"]

    texts = [str(h.get("text") or "") for h in her]
    joined = " ".join(texts)
    cur = str(current or "")
    cur_core = _core(cur)

    # ---- 投入 ----
    double_text = 0
    run = 0
    for h in hist:
        if h.get("role") == "her":
            run += 1
            if run == 2:
                double_text += 1
        else:
            run = 0

    lat = her_latency_hours(hist)
    lat_median = round(statistics.median(lat), 2) if lat else None
    lat_last = lat[-1] if lat else None

    # ---- 语言 ----
    pos_her = _hits(joined + " " + cur, POSITIVE)
    neg_her = _hits(joined + " " + cur, NEGATIVE)
    plans_her = _hits(joined + " " + cur, PLANS)
    disclose_her = _hits(joined + " " + cur, DISCLOSE)
    intimate_her = _hits(joined + " " + cur, INTIMATE)
    # 历史里的撤退词只扫历史：当前这条由 withdraw_cur 按长短判断，避免「周六下午都行」被算成关话题
    withdraw_her = _hits(joined, WITHDRAW)
    questions_her = [t for t in texts + [cur] if QUESTION.search(t or "")]

    horsemen = []
    for name, pats in (("批评", CRITICISM), ("轻蔑", CONTEMPT),
                       ("防御", DEFENSIVE), ("冷战", STONEWALL)):
        hit = _regex_hits(joined + " " + cur, pats) if name in ("批评",) else _hits(joined + " " + cur, pats)
        if hit:
            horsemen.append(name)

    # ---- 极短回复（敷衍的形状） ----
    # 短问句不算敷衍：「咋了」「怎么了」是她在追问，不是敷衍
    short = [
        t for t in texts + [cur]
        if t and len(_core(t)) <= 2 and not _is_question(t)
    ]

    # ---- 回应度：她这条有没有「接住」你的话 ----
    # 温度的主轴不是情绪浓度，是「她有没有在回应你」。
    # 吐槽也可以是热的（愿意跟你倒苦水），但「接没接住」骗不了人。
    mine_texts = [str(h.get("text") or "") for h in mine]
    my_last = mine_texts[-1] if mine_texts else ""
    my_core = _core(my_last)
    # 「都行」「随便」只有在短回复里才是撤退；「周六下午都行」是配合
    withdraw_cur = bool(_hits(cur, HARD_WITHDRAW)) or (
        len(cur_core) <= 5 and bool(_hits(cur, WITHDRAW))
    )
    # 对外暴露的 withdraw = 历史命中 + 当前这条（按上面的长短规则把关）
    withdraw_all = list(withdraw_her)
    if withdraw_cur:
        for w in _hits(cur, WITHDRAW):
            if w not in withdraw_all:
                withdraw_all.append(w)

    responded = bool(my_last) and len(cur_core) >= 2 and not withdraw_cur
    quoted = len((set(cur_core) & set(my_core)) - STOPCHARS) >= 2
    # 只是「我上一句带问号」不算答了：还要有实词重合或肯定词，否则「烦死了今天」会被当成回答
    answered = (
        responded
        and bool(QUESTION.search(my_last))
        and (quoted or bool(_hits(cur_core, AFFIRM)))
    )
    asked_back = _is_question(cur) and (len(cur_core) >= 3 or bool(_hits(cur_core, SOFT_Q)))
    elaborated = len(cur_core) >= 10
    repair = bool(_hits(cur, REPAIR)) and bool(horsemen or withdraw_her)

    lat_ratio = None
    if lat_median and lat_last is not None and lat_median > 0:
        lat_ratio = round(lat_last / lat_median, 2)

    cur_emoji = bool(re.search(r"[\U0001F300-\U0001FAFF\u2600-\u27BF]|\[[^\]]{1,4}\]", cur))
    cur_exclaim = cur.count("！") + cur.count("!")

    # ---- 语用层（v3）：她这句话的「形状」，不是字面内容 ----
    # 这些字段不改变原有判定，只给温度和吸引提供更细的证据。
    pos_cur = bool(_hits(cur, POSITIVE))
    neg_cur = bool(_hits(cur, NEGATIVE))
    disclose_cur = bool(_hits(cur, DISCLOSE))
    intimate_cur = bool(_hits(cur, INTIMATE))
    hedge = _hits(cur, HEDGE)
    intens = _hits(cur, INTENSIFY)
    time_future = _hits(cur, TIME_FUTURE)
    time_past = _hits(cur, TIME_PAST)
    # 「明天一起吃饭」= 具体安排；只出现「周末」不算
    plan_specific = bool(time_future) and bool(_hits(cur, PLAN_ACTION))
    # 「周六见吧，我订了位置」= 已定；「明天几点见？」= 还在问，强度不同
    plan_strong = bool(_hits(cur, STRONG_PLAN))
    # 打趣式邀约：她把「请客/带玩」当玩笑抛回来，不是答应见面
    plan_tease = bool(TEASE_PLAN.search(cur))
    invite = _hits(cur, INVITE)
    tease = _hits(cur, TEASE)
    laugh = _hits(cur, LAUGH)
    curiosity = _hits(cur, CURIOSITY)
    comply = len(cur_core) <= 6 and bool(_hits(cur_core, COMPLY))
    refusal = _hits(cur, REFUSAL)
    maybe = _hits(cur, MAYBE)
    apology_her = _hits(cur, APOLOGY_HER)
    praise = _hits(cur, PRAISE)
    yesno_q = bool(YESNO_RE.search(cur))
    wh_q = bool(WH_RE.search(cur))
    negation = len(re.findall(r"[不没别未]", cur_core))
    self_focus = cur_core.count("我")
    you_focus = cur_core.count("你")
    emoji_pos = any(e in cur for e in EMOJI_POS)
    emoji_neg = any(e in cur for e in EMOJI_NEG)
    ellipsis = ("……" in cur) or ("..." in cur) or ("。。" in cur)

    # 空闲窗口：她这句话或最近几条里报了「我现在空着」。
    # 窗口打开不等于温度变热（温度还是按回应度算），但它是邀约的前置条件之一。
    avail_cur = bool(_hits(cur, AVAIL))
    avail_recent = avail_cur or any(_hits(t, AVAIL) for t in (texts or [])[-6:])

    # 她还在讲同一件事：和她上一条共享 ≥2 个实词
    her_prev_core = _core(texts[-1]) if texts else ""
    topic_overlap = len((set(cur_core) & set(her_prev_core)) - STOPCHARS) >= 2

    # 她自己的平均长度（整数，避免浮点在两端算出不同结果）
    her_lens = [len(_core(t)) for t in texts]
    her_len_mean = int(sum(her_lens) / len(her_lens)) if her_lens else 0

    # 回复速度相对她自己基线的档位：-1 更快 / 0 正常 / 1 更慢
    if lat_ratio is None:
        lat_bucket = 0
    elif lat_ratio >= 1.5:
        lat_bucket = 1
    elif lat_ratio <= 0.75:
        lat_bucket = -1
    else:
        lat_bucket = 0

    return {
        "her_count": len(her),
        "my_count": len(mine),
        "double_text": double_text,
        "latency_median_h": lat_median,
        "latency_last_h": lat_last,
        "positive": pos_her,
        "negative": neg_her,
        "plans": plans_her,
        "disclose": disclose_her,
        "intimate": intimate_her,
        "withdraw": withdraw_all,
        "withdraw_cur": withdraw_cur,
        "questions": len(questions_her),
        "short_replies": len(short),
        "horsemen": horsemen,
        "has_history": bool(hist),
        "my_last": my_last,
        "responded": responded,
        "answered": answered,
        "quoted": quoted,
        "asked_back": asked_back,
        "elaborated": elaborated,
        "repair": repair,
        "latency_ratio": lat_ratio,
        "cur_emoji": cur_emoji,
        "cur_exclaim": cur_exclaim,
        "cur_core_len": len(cur_core),
        # v3 语用层
        "pos_cur": pos_cur,
        "neg_cur": neg_cur,
        "disclose_cur": disclose_cur,
        "intimate_cur": intimate_cur,
        "avail_cur": avail_cur,
        "avail": avail_recent,
        "hedge": hedge,
        "intens": intens,
        "time_future": time_future,
        "time_past": time_past,
        "plan_specific": plan_specific,
        "plan_strong": plan_strong,
        "plan_tease": plan_tease,
        "invite": invite,
        "tease": tease,
        "laugh": laugh,
        "curiosity": curiosity,
        "comply": comply,
        "refusal": refusal,
        "maybe": maybe,
        "apology_her": apology_her,
        "praise": praise,
        "yesno_q": yesno_q,
        "wh_q": wh_q,
        "negation": negation,
        "self_focus": self_focus,
        "you_focus": you_focus,
        "emoji_pos": emoji_pos,
        "emoji_neg": emoji_neg,
        "ellipsis": ellipsis,
        "topic_overlap": topic_overlap,
        "her_len_mean": her_len_mean,
        "lat_bucket": lat_bucket,
    }


def attraction_votes(sig, msg_type):
    """把信号折成「证据族」。

    一族的分数只算一次 —— 以前她连发三条 + 问了两次 + 讲私事，
    会被记成三票，看起来像三个独立证据，其实说的是同一件事：她在投入。
    返回 (families, reasons)，families 是 {族名: 权重}。

    权重是 2 的倍数（整数），避免两端浮点取整不一致。
    """
    fam, why = {}, []
    q = sig.get("latency_ratio")

    if (sig["plans"] or sig.get("plan_specific")) and not (
            sig.get("plan_tease") and not sig.get("plan_strong")):
        # 已经定下来的安排是强证据；只问「几点见」只是行程确认
        fam["plan"] = 6 if sig.get("plan_strong") else 4
        why.append("她提到具体安排（%s）" % "、".join((sig["plans"] or sig.get("time_future"))[:2]))
    elif sig.get("plan_tease"):
        # 她把「请我…吗」当玩笑抛回来：不算安排。这里刻意不给任何证据族——
        # 吸引权重是在 8184 条语料上校准的，凭空加一族会把「中/低」判偏。
        pass
    # 以前 invest 只要「有上下文 + 不是撤退」就算，8184 条语料里 99.4% 都触发，
    # 「中」等于「她回了」，档位没有区分度。现在只认真的主动：连发 ≥2 或追问 ≥2。
    invest = sig["double_text"] >= 2 or sig["questions"] >= 2
    if invest:
        fam["invest"] = 4
        why.append("她在主动投入（连发/追问）")
    if sig.get("responded"):
        fam["replied"] = 2
        why.append("她回话了")
    if sig["disclose"] or sig["intimate"] or sig.get("disclose_cur") or sig.get("intimate_cur"):
        fam["disclose"] = 4
        why.append("她讲了私事或用了亲昵说法")
    if sig.get("answered") or sig.get("quoted") or (q is not None and q <= 0.75):
        fam["quality"] = 3
        why.append("她认真接住了你的话（答了问题/复述关键词/回得比平时快）")
    # v3：答应、反问你的近况、夸你、认错 —— 都是「注意力在你身上」
    if sig.get("comply"):
        fam["comply"] = 4
        why.append("她答应了（短句里的肯定）")
    if sig.get("curiosity"):
        fam["curiosity"] = 2
        why.append("她反过来问你的情况")
    if sig.get("praise"):
        fam["praise"] = 2
        why.append("她在夸你")
    if sig.get("apology_her"):
        fam["apology"] = 2
        why.append("她在认错/道歉（愿意修复）")

    if sig["withdraw"] or sig["horsemen"] or sig.get("refusal"):
        fam["negative"] = -4
        why.append("她关了话题、推掉了，或出现四骑士表达")
    if sig["short_replies"] >= 2 or (q is not None and q >= 1.5):
        fam["cold"] = -2
        why.append("回应变短或变慢")
    if sig.get("maybe"):
        fam["maybe"] = -2
        why.append("她在拖（看情况/再说）")
    if msg_type == "E":
        fam["closing"] = -2
        why.append("这一条是收尾（E 型）")

    return fam, why


def temperature(sig, msg_type, current_text):
    """她现在的温度：先看回应度，再看情绪浓度，最后扣冷淡分。

    以前把「情绪浓度」当温度：A/D 型 +2、抗议 +2，结果「烦死了」永远是热、
    「哈哈哈」永远是热，而真正说明问题的「她有没有接住你」一个字都没进公式。
    现在温度 = 回应度 + 温度投入 + 情绪浓度 − 冷淡扣分，全部用整数权重，
    阈值在 8184 条真实语料上校准过（见 experiments/labeling/calibrate_v3.py）。
    """
    cur = str(current_text or "")
    if msg_type == "N":
        return "—", ["系统消息，不判温度"], 0, 0

    reasons = []
    resp = 0
    arousal = 0
    cool = 0
    warm = 0

    # ---- 回应度（她有没有接住你）----
    if sig.get("responded"):
        resp += 2
        reasons.append("她接住了你的话")
    if sig.get("answered"):
        resp += 3
        reasons.append("她答了你的问题")
    if sig.get("quoted"):
        resp += 3
        reasons.append("她复述了你的关键词")
    if sig.get("asked_back"):
        resp += 2
        reasons.append("她反问你")
    if sig.get("repair"):
        resp += 5
        reasons.append("她在缓和刚才的冲突")

    # ---- 注意力投向（v3）----
    if sig.get("comply"):
        warm += 3
        reasons.append("她答应了")
    if sig.get("apology_her"):
        warm += 3
        reasons.append("她在认错")
    if sig.get("praise"):
        warm += 2
        reasons.append("她在夸你")
    if sig.get("curiosity"):
        warm += 2
        reasons.append("她反过来问你的情况")
    if sig.get("disclose_cur"):
        warm += 2
        reasons.append("她讲了点自己的事")
    if sig.get("intimate_cur"):
        warm += 3
        reasons.append("她用了亲昵的说法")

    # ---- 情绪浓度 ----
    if sig.get("elaborated"):
        arousal += 2
        reasons.append("这条说得比较长")
    if sig.get("pos_cur") or sig.get("positive"):
        arousal += 3
        reasons.append("有正向情绪")
    if sig.get("neg_cur"):
        arousal += 3
        reasons.append("在表达负面情绪，倾向倾诉")
    if sig.get("cur_emoji"):
        arousal += 2
        reasons.append("用了表情")
    if sig.get("cur_exclaim"):
        arousal += 2
        reasons.append("有感叹号")
    if sig.get("intens"):
        arousal += 2
        reasons.append("有程度加强词（%s）" % "、".join(sig["intens"][:2]))
    if sig.get("laugh"):
        arousal += 2
        reasons.append("在笑")
    if sig.get("tease"):
        arousal += 2
        reasons.append("在调侃你")

    # ---- 冷淡 ----
    if sig.get("withdraw"):
        cool += 4
        reasons.append("她在关话题")
    # 冷淡：短回复扣分。但「是的 / 对啊 / 是」只有两个字，是**回答**不是冷淡——
    # 以前一刀切按长度扣 3 分（2*cool=6 → score≤-6 → 凉），
    # 于是她答一句「是的」被显示成「凉」。
    core_cur = re.sub(r"[，。！？、,.!?~～\s]", "", cur)
    if core_cur in AFFIRM_WORDS:
        if sig.get("short_replies", 0) >= 2:
            cool += 3
            reasons.append("最近一直回得很短")
        else:
            reasons.append("她在确认/回答，不算冷淡")
    elif sig.get("short_replies", 0) >= 2 or sig.get("cur_core_len", 0) <= 2:
        cool += 3
        reasons.append("回复很短")
    if (sig.get("latency_ratio") or 0) >= 2:
        cool += 2
        reasons.append("比她平时慢很多")
    if sig.get("refusal"):
        cool += 3
        reasons.append("她推掉了")
    if sig.get("maybe"):
        cool += 1
        reasons.append("她在拖（看情况/再说）")
    if sig.get("ellipsis"):
        cool += 1
        reasons.append("用省略号收尾")
    if sig.get("negation", 0) >= 3:
        cool += 2
        reasons.append("否定词很密")

    score = resp + warm + arousal - 2 * cool

    if (cool >= 4 and resp <= 1) or score <= -6:
        return "凉", reasons, resp, arousal
    if score >= 6 and cool <= 2:
        return "热", reasons, resp, arousal
    if not reasons:
        reasons.append("信号中性")
    return "温", reasons, resp, arousal


# ---------------------------------------------------------------- 窗口聚合
# 画像要的是「她这个人」，不是「她这一句」。单条消息能看到的证据太少：
# 一条「我昨天去看展了」只能说明这一次她愿意暴露，说明不了她外向不外向。
# 这里把最近 n 条她的消息里的**词法证据**加总，历史级字段（延迟、连发、
# 撤退次数）仍用整段对话的统计。
CUR_KEYS = (
    "pos_cur", "neg_cur", "disclose_cur", "intimate_cur", "hedge", "intens",
    "time_future", "time_past", "plan_specific", "plan_strong", "invite",
    "tease", "laugh", "curiosity", "comply", "refusal", "maybe",
    "apology_her", "praise", "yesno_q", "wh_q", "negation",
    "emoji_pos", "emoji_neg", "ellipsis", "topic_overlap",
    "cur_emoji", "cur_exclaim", "cur_core_len",
)


def _count(v):
    """把信号值折成一个数：命中的词表取条数，布尔取 0/1，其余按原值。"""
    if isinstance(v, (list, tuple)):
        return float(len(v))
    if isinstance(v, bool):
        return 1.0 if v else 0.0
    if v is None:
        return 0.0
    try:
        return float(v)
    except (TypeError, ValueError):
        return 0.0


def aggregate_window(hist, sig, n=6):
    """把最近 n 条「她」的消息与当前这条合成一份信号。

    当前这条按原值（profile 的权重就是照单条消息标定的）；
    历史只做「抬底」——同一特征在最近一半以上的消息里都出现，
    就把这一维垫到那个出现率，但不会超过当前这条自己的强度。
    这样既不会因为聊得久把分顶满，也不会把这一轮的证据稀释掉。
    """
    sig = sig or {}
    out = dict(sig)
    hers = [h for h in (hist or []) if (h or {}).get("role") == "her"][-n:]
    if not hers:
        return out
    acc = {}
    for h in hers:
        e = extract([], (h or {}).get("text") or "")
        for k in CUR_KEYS:
            acc[k] = acc.get(k, 0.0) + _count(e.get(k))
    denom = float(len(hers) + 1)
    for k in CUR_KEYS:
        cur = _count(sig.get(k))
        floor = min(3.0, 2.0 * acc.get(k, 0.0) / denom)
        out[k] = max(cur, floor)
    return out
