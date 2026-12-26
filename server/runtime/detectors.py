# -*- coding: utf-8 -*-
"""识别器：把一句话映射成类型（A/B/C/D/E/Q/N）、停联、纠错、废物测试。"""

from __future__ import annotations

import re

from runtime.lexicon import *  # noqa: F401,F403
from runtime.lexicon import _SCHED_Q
from runtime.lexicon import (STOP_CONTACT_COMPILED, STOP_MEME_C,
                             STOP_NOT_REAL_C, STOP_MEME, STOP_NOT_REAL,
                             NOT_STOP, CORRECTION_COMPILED, SHIT_TEST_COMPILED,
                             NOISE_PATTERNS, QUESTION_PATTERNS, D_PATTERNS,
                             FAKE_D, D_EMOTION, THIRD_PARTY, E_SINGLE, E_WORDS,
                             E_TONE, E_PATTERNS, C_PATTERNS, A_PATTERNS,
                             B_PATTERNS, EMOTION_WORDS, PROTEST_WORDS,
                             ADVANCE_WORDS, INVEST_WORDS, EMOTION_NEED, EMOJI,
                             _STICKER, _QUIP_Q, _QUIP_BLOCK)

def _clause_before(text, pos):
    """取 pos 之前、同一个分句里的内容。"""
    start = 0
    for sep in "，。！？；,.!?;":
        idx = text.rfind(sep, 0, pos)
        if idx > start:
            start = idx + 1
    return text[start:pos]

def _stop_allowed(m, pat, start):
    """这次停联命中是否成立。返回 False 表示应排除。"""
    # 1) 梗 / 引文
    for p in STOP_MEME_C:
        if p.search(m):
            return False
    # 2) 否定之否定 / 疑问 / 第三方宾语
    for p in STOP_NOT_REAL_C:
        if p.search(m):
            return False
    # 3) 「别理我」必须是短句开头，否则是自嘲（「我有别理我病」）
    if pat == r"别理我":
        if len(m) > 12 or not m.startswith("别理我"):
            return False
    # 4) 第三方主语：「京东应该会把你拉黑」不是她在要求你停联
    #    子句里有情态词（会/应该/可能）又没有「我」「你」→ 说的是别人
    clause = _clause_before(m, start)
    if re.search(r"(会|应该|可能)", clause) and not re.search(r"[我你]", clause):
        return False
    return True

# 这些是「不想聊某个话题」，不是「不想联系」——用来排除误判

def norm(s):
    return (s or "").strip()

def _is_pure_laugh(s):
    """整条消息是不是纯笑（哈哈/嘻嘻/呵呵/嘿嘿…）。

    纯笑判 A（接梗），不判 E（收尾）——
    她笑是在跟你玩，不是在结束话题。判成 E 会建议「不追」，反而冷场。
    """
    if not s:
        return False
    core = re.sub(r"[，。！？、,.!?~～\s哈嘻呵嘿]+", "", s)
    return core == "" and bool(re.search(r"[哈嘻呵嘿]", s))

def _all_closing_words(s, max_len=8):
    """判断 s 是否完全由收尾词拼成。

    「好的知道了」→ True（好的 + 知道了）
    「嗯嗯明白了」→ True
    「好的我知道了」→ False（「我」不是收尾词）
    「今天好累啊」→ False

    用 DP 判断能否完全切分，避免「好的」开头就误判。
    """
    if not s or len(s) > max_len:
        return False
    n = len(s)
    ok = [False] * (n + 1)
    ok[0] = True
    words = E_WORDS | E_SINGLE
    for i in range(n):
        if not ok[i]:
            continue
        for w in words:
            j = i + len(w)
            if j <= n and s[i:j] == w:
                ok[j] = True
    return ok[n]

def detect_stop_contact(msg):
    """检测「明确要求停止联系」。

    返回 (True, 命中依据) 或 (False, None)。
    先排除「不想聊某个话题」这类非接触边界语句，
    再过 _stop_allowed 排掉梗/引文/否定之否定/第三方主语。
    """
    m = norm(msg)
    if not m:
        return False, None
    for np in NOT_STOP:
        if re.search(np, m):
            # 但如果同时出现强停止词，仍然算停联
            if not any(p.search(m) and _stop_allowed(m, p.pattern, p.search(m).start())
                       for p in STOP_CONTACT_COMPILED):
                return False, None
    for p in STOP_CONTACT_COMPILED:
        hit = p.search(m)
        if hit and _stop_allowed(m, p.pattern, hit.start()):
            return True, p.pattern
    return False, None

def detect_correction(msg):
    """检测纠正类消息。返回 (True, 命中依据) 或 (False, None)。"""
    m = norm(msg)
    if not m:
        return False, None
    for p in CORRECTION_COMPILED:
        if p.search(m):
            return True, p.pattern
    return False, None

def detect_shit_test(msg):
    """检测废物测试。返回 (类型key, 名称, 处理要点) 或 None。

    nuclear 类会排除否定：「我不讨厌你」不是核弹级废测。
    """
    m = norm(msg)
    if not m:
        return None
    for key, name, pats, tip in SHIT_TEST_COMPILED:
        for p in pats:
            hit = p.search(m)
            if not hit:
                continue
            # 核弹级：前面 2 字有否定 → 意思反了，不算
            if key == "nuclear":
                prefix = m[max(0, hit.start() - 2):hit.start()]
                if re.search(r"[不没]", prefix):
                    continue
            return key, name, tip
    return None

def emotion_at_you(msg):
    """判断负面情绪是不是冲着「你」来的。

    返回 (True, 命中的词) 或 (False, None)。
    两条排除：
    1. 第三方情绪：「反正姥爷很生气」不算对你不满
    2. 安慰句式：「不要伤心」「别不开心了」是她安慰你，不是她不满
    """
    m = norm(msg)
    # 长词优先，避免「不开心」被「开心」类短词抢先
    for w in sorted(D_EMOTION, key=len, reverse=True):
        for hit in re.finditer(w, m):
            start = 0
            for sep in "，。！？；,.!?;":
                idx = m.rfind(sep, 0, hit.start())
                if idx > start:
                    start = idx + 1
            clause = m[start:hit.start()]
            # 分句里有第三方主语 → 在说别人
            if any(tp in clause for tp in THIRD_PARTY):
                continue
            # 「别生气」「不要难过」是**安慰句式**，不是她在表达情绪。
            # 但「你别生气」不一样——「你」在「别」前面，说明她在跟你说话、
            # 关心你的情绪，这属于 D 型（认真说情绪相关的事），不该被排除。
            prefix = clause[-6:]
            m_comfort = re.search(
                r"(别|不要|不用|不必|莫)(那么|这么|这样|那样|太)?$", prefix)
            if m_comfort:
                before = clause[:len(clause) - len(m_comfort.group(0))]
                if not before.endswith("你"):
                    continue
            # 「让人难过」「叫人伤心」是在说事，不是她对你
            if re.search(r"(让人|叫人|使人|令人)$", clause):
                continue
            # 直接否定（「绝对不会失望」「我不失望」）→ 情绪被否掉
            if re.search(r"(不|没)(会|能|会太)?$", clause) and not clause.endswith("我不"):
                continue
            # 「现在还伤心不？」是在问你，不是她伤心
            after = m[hit.end():hit.end() + 2]
            if re.match(r"(不|吗)[？?]?$", after):
                continue
            # 分句里有「你」或「我」，或分句极短（「我不开心」→ 分句是「我」）
            if "你" in clause or "我" in clause or len(clause) <= 4:
                return True, w
    return False, None

MIN_TYPE_PROB = 0.55

# 短问句：两个字也确实是问你（「咋了」「怎么了」），不能被判成收尾
_SOFT_Q = ("咋了", "咋回事", "怎么了", "为什么", "为啥", "真的吗", "你说呢",
           "然后呢", "后来呢", "啥意思", "什么情况", "在吗", "人呢")


def _looks_like_question(msg):
    raw = str(msg or "")
    core = re.sub(r"[，。！？、,.!?~～\s]", "", raw)
    if not core:
        return False
    if raw.rstrip().endswith(("?", "？")) or re.search(r"吗|呢|么$", core):
        return True
    return any(w in core for w in _SOFT_Q)


def detect_type(msg, prev=None):
    """判 N/Q/A/B/C/D/E。返回 (类型, 依据列表)。

    现在的分工：
      1. **窄硬规则**：系统消息、空、单字 —— 这几条是确定性的，不允许模型推翻
      2. **类型分类器**（runtime/type_clf.py，离线训练）：其余全部交给它
      3. 模型文件不在时，退回原来的正则实现，保证没有模型也能跑

    为什么把正则降到只留三条：拿 1196 条人工标注量过，老规则各类的
    实际精确率只有 39%–58%（「提问」这一类里 46% 的金标是 A 型），
    而分类器在同一批数据上 5 折交叉验证 83.5%。规则不是稍微差一点，
    是系统性偏差。
    """
    m = norm(msg)
    if not m:
        return "E", ["空消息"]

    for p in NOISE_PATTERNS:
        if re.search(p, m):
            return "N", ["系统消息：%s" % p]

    core = re.sub(r"[，。！？、,.!?~～\s]", "", m)
    # 1.5) 纯确认词先于「单字/极短」和 E 判定。
    # 「是的」「对啊」「是」是在回答你上一句，不是收尾。
    # 以前它们进 E → decide_reply 给「她已经收尾，回一句反而拖长」，
    # 于是她说「是的」、你被告知别回，对话就断在这里。
    if core in AFFIRM_WORDS:
        return "A", ["确认/回答：%s" % core]
    if len(core) <= 1:
        return "E", ["单字/极短：%s" % core]

    # 调度类问句：问时间/地点。这既是语义确定性，也是拿标注试出来的——
    # 训练语料里几乎没有「明天几点见」这种句子，模型会把它判成 B，
    # 而实际它要的是「给时间地点」。加上这条，留出集准确率不变（80.8%），
    # 但线上遇到约时间不会跑偏。
    if _SCHED_Q.search(m):
        return "Q", ["调度类问句：%s" % _SCHED_Q.search(m).group(0)]

    try:
        from runtime import type_clf
        pred, prob = type_clf.predict(m)
    except Exception:
        pred, prob = None, 0.0
    # 置信度闸门：分类器在短句上经常低分乱猜（「真的吗」判 D 0.26、
    # 「咋了」判 E 0.46），低分就交回规则。
    # 另外问句不许被判成 E/D：她在问你，不是要收场，也不是在施压。
    if pred and prob >= MIN_TYPE_PROB and not (
        _looks_like_question(m) and pred in ("E", "D")
    ):
        return pred, ["模型判断 %s（%.2f）" % (pred, prob)]

    return _detect_type_rules(m, prev)


def _detect_type_rules(msg, prev=None):
    """判 N/Q/A/B/C/D/E。返回 (类型, 命中依据列表)。

    prev 是「她的上一句」，用来给需要上下文的判断留接口（接梗、接话）。
    目前只有贴纸规则用到 msg 本身；prev 已经打通但还没被任何规则消费 ——
    网格搜过 96 种组合，表面特征最多值 +1 个点（见 research/findings.md F10），
    所以先把管子接上，等有学出来的模型再用。

    N = 系统消息（不是她说的，不参与判断）
    Q = 提问型（索取具体信息，回法是「答具体 + 留钩子」）
    """
    m = norm(msg)
    if not m:
        return "E", ["空消息"]

    # 0) 系统噪声，最先排除
    for p in NOISE_PATTERNS:
        if re.search(p, m):
            return "N", ["系统消息：%s" % p]

    # 1) 先排除「玩笑式抗议」
    for p in FAKE_D:
        if re.search(p, m):
            return "A", ["玩笑式抗议：%s" % p]

    # 2) D 优先（最容易被误判）
    for p in D_PATTERNS:
        if re.search(p, m):
            return "D", ["认真信号：%s" % p]
    # 2.5) 明确负面情绪且指向你 —— 也是 D
    emo, emo_w = emotion_at_you(m)
    if emo:
        return "D", ["负面情绪指向你：%s" % emo_w]

    # 3) 纯笑 → A 接梗。
    # 必须放在 E 之前：「哈哈哈哈哈」原会被 E_PATTERNS 的 ^哈+$ 吃掉判成 E，
    # 于是建议「不追」——但她明明在跟你玩，判 E 反而冷场。
    if _is_pure_laugh(m):
        return "A", ["纯笑，接梗"]

    # 3.5) E 收尾
    core = re.sub(r"[，。！？、,.!?~～\s]", "", m)
    if core in E_SINGLE or len(core) <= 1:
        return "E", ["单字/极短：%s" % core]
    # 2–3 字社交收尾（谢谢/好的/晚安…）。
    # 原来是「整条消息 == 一个收尾词」才算，结果「好的知道了」「嗯知道了」
    # 这种**两个收尾词拼起来**的全被判成 B 型分享，该停的还在延展。
    # 现在改成：整条消息能被收尾词完全切分，就算 E。
    stripped = E_TONE.sub("", m)
    if stripped in E_WORDS or core in E_WORDS:
        return "E", ["社交收尾词：%s" % (stripped or core)]
    if stripped in E_SINGLE:
        return "E", ["社交收尾词（剥语气词）：%s" % stripped]
    # 多个收尾词拼接：「好的知道了」「嗯嗯明白了」「收到谢谢」
    if stripped and _all_closing_words(stripped):
        return "E", ["收尾词组合：%s" % stripped]
    for p in E_PATTERNS:
        if re.search(p, m):
            return "E", ["敷衍：%s" % p]

    # 4) Q 提问（在 C 之前，因为「你是不是」既像 C 也像 Q，
    #    但「你住哪个酒店」只像 Q，先判 Q 再让 C 兜住试探类）
    for p in QUESTION_PATTERNS:
        if re.search(p, m):
            # 试探式提问仍归 C（要态度不要事实）
            if re.match(r"^(你是不是|你觉不觉得|你觉得我|我在你|对你来说)", m):
                return "C", ["试探式提问：%s" % p]
            return "Q", ["提问：%s" % p]

    # 5) C 求认同
    for p in C_PATTERNS:
        if re.search(p, m):
            return "C", ["求认同/试探：%s" % p]

    # 6) A 接梗
    for p in A_PATTERNS:
        if re.search(p, m):
            return "A", ["接梗/挑衅：%s" % p]

    # 7) B 分享
    for p in B_PATTERNS:
        if re.search(p, m):
            return "B", ["分享自己：%s" % p]

    # 8) 贴纸/表情开头的短句 → 接梗
    #
    # 这条是拿 1196 条标注试出来的：纯表情标签开头、短、没有信息词的句子，
    # 大量是 A 型（她在逗你），但上面的 B 规则会把它当「分享自己」。
    # 只对**已判成 B** 的句子生效（前面命中 D/A 的不动），实测：
    # 改动 15 条，对 10 错 5，整体 41.4% → 41.8%，A 召回 2.1% → 4.7%。
    #
    # 试过但没用上的：把「她的上一句」也喂进来（prev 参数留着就是为了这个），
    # 网格搜了 96 种特征组合，最好的只有 +1.0 个点 —— 接梗这件事不是
    # 表面特征能分开的，得靠学出来的模型（见 research/findings.md F10）。
    if _sticker_quip(m):
        return "A", ["贴纸/表情短句，按接梗处理"]

    # 兜底
    return "B", ["无明显特征，按分享处理"]

def _sticker_quip(m):
    """纯表情标签开头、整句很短、又不含信息词的句子。

    阈值定在 8 个字是拿数据选的。不同上限的代价不一样：

    | 上限 | 改对 | 改错 | 总体 | 去 A 型 |
    |---|---|---|---|---|
    | <=8  | 3 | **0** | 41.6% | 59.9%（不变） |
    | <=10 | 4 | 2 | 41.6% | 59.7% |
    | <=14 | 10 | 5 | 41.8% | 59.3% |

    放宽能多抓 A 型，但会把本来判对的 B 型改错 ——「去 A 型准确率」是更该看的
    指标（A 型脱离上下文本来就判不了），所以选零代价的 <=8。
    """
    return (len(m) <= 8
            and not _QUIP_Q.search(m)
            and not _QUIP_BLOCK.search(m)
            and bool(_STICKER.search(m)))

def features(msg):
    m = norm(msg)
    core = re.sub(r"[，。！？、,.!?~～\s]", "", m)
    return {
        "len": len(m),
        "core_len": len(core),
        "single_char": len(core) <= 1,
        "has_question": bool(re.search(r"[？?]|吗$|呢$", m)),
        "has_emoji": bool(EMOJI.search(m)),
        "has_emotion": [w for w in EMOTION_WORDS if w in m],
        "emotional_need": [w for w in EMOTION_NEED if w in m],
        "has_protest": [w for w in PROTEST_WORDS if w in m],
        "has_advance": [w for w in ADVANCE_WORDS if w in m],
        "has_invest": [w for w in INVEST_WORDS if w in m],
    }