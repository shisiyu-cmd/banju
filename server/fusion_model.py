# -*- coding: utf-8 -*-
"""表达系统：唯一一次模型调用，以及调用后的质量闸门。

模型从哪来
----------
用户自己维护的一份供应商列表（`fusion_providers`），每条都是
**OpenAI 兼容端点**（DeepSeek / OpenRouter / opencode 订阅 / vLLM …）。
可用的第一条会被用；一条都没有就退到

stub      确定性兜底，**明确标注 provider=stub**，
          不会伪装成模型输出，界面会提示「当前是演示话术」

为什么一次调用出两行
--------------------
早期是「先让模型判断类型，再让它写话术」，两次调用。实测合并成一次
（同一次返回方法+话术，第二条备选换一份不同的思路再调一次）质量更好、
延迟减半，所以这里固定合并。

质量闸门 is_bad()
-----------------
提示里已经写了不许反问、不许空泛评价，但模型会违例。所以生成后必须过闸：
反问句、空泛评价、超长、书面连接词，命中就重试一次，还不行就丢掉这条。
这是「提示约束 + 后置校验」两道，只靠提示不可靠。
"""

from __future__ import annotations

import json
import threading
import math
import re
import os
import time
import uuid

import fusion_config as cfg
import fusion_obs as _obs
import fusion_providers as providers
import fusion_ledger_crypto as ledger

SYSTEM = """你是中文聊天教练。给你一段对话（最后一句是她刚发的）、当前状态、几条动作提示。
照提示写一句可以直接发回去的话，**像人平时发微信那样**。

只输出两行：
方法：这次该怎么接（20 字以内）
话术：可以原样发出去的一句中文

话术的规则（宁可自然，不要工整）：
- 短句，一到两句；口语；可以有「啊 吧 呢 啦 哈」这类语气词
- 不用句号；感叹号最多一个
- 不要工整对仗，不要「既…又…」，不要排比
- 不说空泛评价（挺好的、不错、加油、你可以的、会好的、没事的、理解你、抱抱）
- 不要问她「你怎么了」「你想聊什么」「你什么时候有空」这类把球踢回去的问题
- 不道歉、不认错（除非她明确在纠正事实）
- 要具体：落到某个东西、某件事、某个时间
- 说人话，不用「首先」「总之」这类书面词
- 同一段对话里不要重复用同一个开头
- 不必句句顺着：她随口一句时，可以挑其中一个小点轻轻顶一句（不损、不抬杠、不否定她），再接温度
- 别把态度说满：不主动说「我喜欢你」「我对你有感觉」（她直接问关系时除外），用一件具体的事代替
- 可以留个尾巴：说一半，留一个她想追问的点，别一句把话说死
- 你带节奏：能定的事直接定（时间、地点、下一步），说完就停，不补理由
- 用陈述句：别用「我觉得」「可能」「要不」这类试探开头
- 她试探或闹的时候稳住，不急着证明自己，也不自我贬低
- 她问事实类问题（在哪、学什么、是不是 X、多大了、做什么的）时，第一句就正面答，别绕、别反问、别改成玩笑
- 开场和初识阶段先交换信息，但只说粗的：在哪个城市、在读还是工作、今天大概在忙什么；学校全名、校区、区名、具体地址这些，等确定要见面了再说
- 她猜的身份/地点和资料不符时，先纠正一句（不是 X，我是 Y），纠正也只说到城市这一层，别顺势把细节全抖出来
- 她没主动问细节、也还没到见面，就不要说学校全名、校区、住址、专业；说了就是没分寸
- 纠正过一次就够：同一段对话里别反复报学校/校区；她没问身份，就不要主动说
- 我在沈阳，她的软件里显示我在广州那是定位误差：别解释、别提广州；约见面只能往沈阳引（比如「你什么时候来沈阳」「来沈阳我带你吃」），不要说同城见面、不要说「线下见」「出来坐坐」
- 刚加微信的头几轮不聊见面：先把彼此的生活聊出具体细节（今天怎么过、在忙什么），等她问你的时间、说无聊、问你在哪，再提见面
- 主要目标是换到微信，见面是次要的：没加到微信之前不主动提见面；她主动说想见你，才顺势约到沈阳
- 要微信要给她一个理由（这边消息容易漏、想发张照片给你看、语音说清楚），别直接甩号；她说先不加，就退回来接着聊，不追着要
- 见面不要连着提：上一次提过、她没接，就先不提，把话题放回她身上
- 加到微信之后才往见面走；见面仍是「她来沈阳」，不是同城

再往里一层（这层决定像不像人）：
- 名词动词优先：写「楼下那家面馆」，不写「好吃的东西」；写「我提前到」，不写「我会准时」
- 一次只给一个动作，别在一句里安排两件事
- 不总结她的情绪：「看来你今天挺累的」是总结，删掉，直接接她说的那件事
- 不重复她刚说过的词，用你自己的说法说同一件事
- 说完就停：不补「因为」「所以」「其实」，不加解释
- 有停顿：两个短句之间用空格，不堆成一个长句
- 不承诺没发生的事：「下次带你去」这类空头支票，除非她先提
- 她冷淡时别加码：字数比她少，不追问

反例 → 正例（只看差别，一个字都不许照抄）：
反例：我觉得你今天好像有点不开心，要不要跟我说说
正例：谁惹你了 说出来我帮你骂
反例：那你好好休息，早点睡，别熬夜哦
正例：睡了 明早叫你
反例：确实挺不容易的，你已经做得很好了
正例：这事换我也炸 后来怎么收的
反例：哈哈哈你好可爱啊
正例：笑死 这句我能记一年

例子（**只看语感，内容和下面这几句一点都不许重复**）：
她：哈哈哈哈哈哈哈哈
方法：接住笑点，别问她为什么笑
话术：笑死，我脑补你笑到手机差点飞出去

她：哦（上文她在闹脾气）
方法：不认错，用具体的事回应情绪
话术：刚忙完，手机一直响没顾上看

她：明天几点见？
方法：直接给时间地点
话术：明天下午三点，老地方见，我提前到

她：你朋友知道你最近在忙什么吗
方法：说一半留一半
话术：知道个大概，细节没跟他们讲"""

ALT_ANGLE = ("这次换一个角度：接她话里那个具体的细节，或者给一个具体动作，别用上一条的句式和开头。")

SYSTEM_ALT = """你是中文聊天教练。同样是这条消息，换一个**完全不同的角度**再写一句回复。

上一版被闸门拦下的原因会在末尾告诉你：换角度，别只换词。

不要换词，要换思路：如果上一条是顺着接，这条就从反差接；如果上一条是短的，这条用具体细节。

限制同上一轮：短句、口语、不说空泛评价、不加 emoji、不问她该怎么办类的问题。

严格输出两行，不要任何其他文字：
方法：……
话术：……"""

BANNED_SCRIPTS = [
    # 「确实」是正常词，之前放在这里误伤了不少自然句子
    "好的呢", "好哒", "有道理", "你说得对", "哈哈是吗",
    "那你觉得呢", "你怎么看", "要不要一起", "有空吗",
]
GENERIC = ["挺好的", "不错", "加油", "你可以的", "会好的", "没事的",
           "别难过", "我懂你", "抱抱", "理解你"]
WRITTEN = ["首先", "其次", "总之", "综上所述", "总而言之", "需要指出"]
# 空附和：接话但不推进，是「像客服」的第一特征
ECHO = re.compile(r"^(确实|也是|都这样|很正常|没办法|不容易|辛苦了|慢慢来|别想太多|理解理解)")
# 客服腔：拖长的语气词、复读确认
KEFU = re.compile(r"的呢$|哦哦|嗯嗯|好哒|收到啦|哈尼")
# 「呢」不再算问句：句末的「呢」多是语气词（「换谁都想瘫着呢」不是提问）。
# 这一条误伤了很多自然的口语，是「电报体」的来源之一。
QUESTION = re.compile(r"[？?]$|吗[？?]?$|难道|不是.{0,6}吗|好不好|行不行|要不要"
                      r"|是不是|能不能|可不可以|怎么样|如何")
APOLOGY = re.compile(r"我错|对不起|抱歉|原谅我|是我不对|我的错")
TEMPLATE = re.compile(
    r"(你|你自己)?(挑|选|定)一个"
    r"|哪个都行|看你(想|喜欢)"
    # 「火锅还是烧烤 定一个」——换了动词，还是把选择推回给她
    r"|还是.{0,12}(定|挑|选)")
# 允许一个感叹号（情绪表达），句号和波浪号仍然不要
BAD_PUNCT = re.compile(r"[。~～]|[！!].+[！!]")
SELF_DOUBT = re.compile(r"我是不是|别嫌|嫌弃我")
# 收场句：她只是答了个短句，不是要结束。除非判了凉，否则不许主动撤退。
WITHDRAW_SCRIPT = re.compile(r"那(我)?(也)?(就)?不(多说|打扰|聊了|烦)|行吧那|那算了|随你吧|你忙吧|我先不打扰")
EMOJI = re.compile(r"[\U0001F300-\U0001FAFF\u2600-\u27BF]")

# 邀约动作。初识/网聊阶段出现这些词，就是抢跑。
INVITE_RE = re.compile(
    r"一起|约你|约个|见面|见个面|见一面|出来|吃饭|喝杯|喝点|喝酒|咖啡|电影"
    r"|有空|周末|明天见|后天见|来接你|带你|订了|订好")


import fusion_meet as _meet

DETAIL_RE = re.compile(r"东北大学|浑南|校区|大学城|学院|宿舍楼|具体地址")


MEET_RE = re.compile(r"见面|几点见|几点到|几点来|见一面|见个面|见你|出来坐坐|约你|约个|一起吃|碰个面|来玩|带你|接你|来找我|我去找你|过去找你|来沈阳|到沈阳|过来玩|往你那边|去找你|到你那|奔你|飞过去|明天见|后天见|周末见|见吧|碰头")
BEFORE_WECHAT = ("初识", "网聊", "暧昧")
# 话术长度硬上限（字）：用户规定 30 字，提示词按她的字数算 cap，但任何情况下都不越过它。
SCRIPT_MAX = 30
# 导师规则里的「别做」要不要进提示词（MRW_MENTOR_AVOID=0 关掉，用于 A/B）
MENTOR_AVOID = os.environ.get("MRW_MENTOR_AVOID", "1") not in ("0", "false", "False")
# 反问窄门：导师最有效的几句是「给两个选项」。只有阶段够近、且命中的骨架本来就是
# 二选一时，才允许一个问号；上限同样不越过 30 字。
ASK_CAP = 30
# 反问的下限也要跟着她那句的长度：16 字刚够写「那A还是B 你挑一个」，
# 原来的 18 会让「小心」这种两字消息也拿到 18 字额度。
ASK_FLOOR = int(os.environ.get("MRW_ASK_FLOOR", "16"))
ASK_STAGES = ("online", "offline", "close", "td", "conflict")
ASK_SKELETON = re.compile(r"[？?]|还是|要不|行不行|好不好")
# 窄门只认「给两个选项」：句子里必须有 还是/要不；问感受、求认同的照样拦
ASK_OK = re.compile(r"还是|要不")
ASK_BAN = re.compile(r"吗[？?]?$|难道|怎么样|如何|为什么|是不是|能不能|好不好|行不行|可不可以")
_CUT_PUNCT = " ，,、；;：:。！!？?…"
# 极短消息的字数下限：原来 8 字会把话切半（「顺路带杯咖啡你方」）
CAP_FLOOR = int(os.environ.get("MRW_CAP_FLOOR", "12"))


def askable(hits):
    """命中的导师规则里，有没有「靠近阶段 + 二选一骨架」的那一条。"""
    for h in hits or []:
        if not isinstance(h, dict):
            continue
        if str(h.get("stage") or "").strip() not in ASK_STAGES:
            continue
        for s in (h.get("skeletons") or []):
            if ASK_SKELETON.search(str(s or "")):
                return True
    return False


def allow_ask_for(selected):
    return askable((selected or {}).get("mentor") or [])


def script_cap(her_chars, allow_ask=False):
    """按她这条的字数算上限；allow_ask 时下限 16、上限 40。

    为什么不是简单翻倍（原 n*2）：陌陌 112 轮真实语料里，
    她 1–3 字时我回 9 字、5 字时回 9 字、8 字时回 11 字、13 字时回 17 字 ——
    短消息那边是「加个尾巴」，不是「翻倍」。翻倍加 14 的下限，
    会让「小心」这种两字关怀拿到 14–18 字额度，写出来像解释。
    所以短的一侧用 n+6 封顶，长的一侧仍按 n*2 放开。
    """
    try:
        n = max(0, int(her_chars))
    except (TypeError, ValueError):
        n = 0
    if allow_ask:
        return min(ASK_CAP, max(ASK_FLOOR, n * 2))
    return min(SCRIPT_MAX, max(CAP_FLOOR, min(n * 2, n + 6)))


# 「别做」硬闸：导师规则的 avoid 原来只是提示词里的一行字，模型照样踩。
# 只做两种能判定的：avoid 里引号中的原话、几条高频语义（提到才启用）。
_QUOTED_AVOID = re.compile(r"[「『“\"]([^」』”\"]{2,20})[」』”\"]")

# 她这句是不是在问我。命中就在提示词里加一句「先正面回答」——
# 不加的时候模型会顺着自己的话讲（「咋了」→「我九点后才开饭」）。
_ASK_RE = re.compile(r"[？?]|咋了|怎么了|哪的|在哪|几点了|干嘛呢|什么情况|是不是|真的吗|有空吗|有时间吗")
_AVOID_RULES = (
    ("问什么时候", re.compile(r"什么时候|哪天|几号"), re.compile(r"什么时候|哪天|几号|哪一天")),
    ("追问理由", re.compile(r"理由|原因|追问"), re.compile(r"为什么|怎么了|究竟|到底")),
    ("表白", re.compile(r"表白|说清楚|算什么|关系"),
     re.compile(r"我喜欢你|做我女朋友|算什么|我们是什么关系")),
    ("道歉", re.compile(r"道歉|认错|服软"), re.compile(r"对不起|抱歉|我错了")),
    ("收场", re.compile(r"收场|算了|不打扰|撤"),
     re.compile(r"那算了|行吧那|随你吧|不打扰你?了|我先不聊了")),
)


def collect_avoids(selected):
    """这一轮的 avoid 全集：先本轮动作，再命中的导师规则。"""
    out = []
    move = (selected or {}).get("move") or {}
    mv = str(move.get("avoid") or "").strip()
    if mv:
        out.append(mv)
    for m in (selected or {}).get("mentor") or []:
        if not isinstance(m, dict):
            continue
        no = str(m.get("avoid") or "").strip()
        if no:
            out.append(no)
    return out


def avoid_hit(script, avoids):
    """命中了哪条「别做」，没命中返回空串。"""
    s = str(script or "").strip()
    if not s:
        return ""
    for a in avoids or []:
        a = str(a or "").strip()
        if not a:
            continue
        for lit in _QUOTED_AVOID.findall(a):
            lit = lit.strip()
            if len(lit) >= 2 and lit in s:
                return lit
        for label, needs, hit in _AVOID_RULES:
            if needs.search(a) and hit.search(s):
                return label
    return ""


def cut_to_limit(s, max_len=SCRIPT_MAX):
    """超长时尽量在标点处收尾，避免切出半个词。"""
    s = s or ""
    if len(s) <= max_len:
        return s
    head = s[:max_len]
    idx = -1
    for i, ch in enumerate(head):
        if ch in _CUT_PUNCT:
            idx = i
    body = head[:idx] if idx + 1 >= 6 else head
    return body.rstrip(_CUT_PUNCT + " \u3000")
# 见面的方向只能是「她来沈阳」，不能是我往她那儿跑。
TO_HER_RE = re.compile(r"我(现在|这就|马上|明天|周末)?(过去|过去找你|去找你|飞过去|到你那|奔你|去广州)")


def _stage_name(analysis):
    st = (analysis or {}).get("stage")
    return (st.get("stage") or st.get("name")) if isinstance(st, dict) else st


def _ready_score(analysis):
    """她这条消息给了多少「可以约」的口子（0–3）。"""
    a = analysis or {}
    return _meet.readiness(
        a.get("text"),
        sig=a.get("persona_sig") or a.get("sig") or {},
        temp=a.get("temp"),
        attract=a.get("attract"),
    )


def _she_asked_meet(analysis):
    """她这条消息本身在提见面。"""
    return bool(MEET_RE.search(str((analysis or {}).get("text") or "")))


def _recent_meet(context, n=6):
    """最近几条里我是不是已经提过见面——避免连着催。"""
    mine = [str(c) for c in (context or []) if str(c).startswith("我")]
    return any(MEET_RE.search(c) for c in mine[-n:])


# 「已经约过一次了」的判据要比 MEET_RE 宽：MEET_RE 抓的是「见面 / 来找我」这类词，
# 漏掉了「那明晚食堂门口碰」这种最常见的约法（碰 单独不在表里，门口也不在）。
INVITE_PLAN_RE = re.compile(
    r"(明晚|明天|后天|周末|今晚|待会|下班).{0,10}(见|碰|吃|来|去|门口|等你)"
    r"|食堂门口|楼下等你|门口碰|见面|出来坐"
)


# 已经约过之后，任何再提时间/地点的句子都算「又约一次」：
# 「明晚别迟到哈」这种不含「见/碰」的句子，INVITE_PLAN_RE 抓不到，但读起来还是催。
# 补上「我先到 / 我提前到 / 到时候我找你」——这些不含「见/碰」，但同样是把她按在约上。
INVITE_CUE_RE = re.compile(
    r"明晚|后天|周末|食堂门口|门口|碰头|碰|见面|见你|等你|别迟到"
    r"|我先到|我提前|提前十分钟|到时候我找|我过去|我来了"
)


# 她已经明确说了不敢 / 不想见。这类话必须当成硬约束：她不是在欲擒故纵，
# 是真的怕（陌陌上第一次见面，女生说「我不敢」是常态）。
REFUSE_MEET_RE = re.compile(
    r"我不敢|不太敢|不敢见|不敢去|有点怕|我害怕|害怕|不想见|先不见|别约|"
    r"见面就算|不见了吧|再说吧.{0,4}见|缓一缓|还没准备好"
)


def _her_refused_meet(context, text=""):
    """她说过不敢/不想见面——看她的原话，也看这条消息本身。"""
    if REFUSE_MEET_RE.search(str(text or "")):
        return True
    hers = [str(c) for c in (context or []) if str(c).startswith("她")]
    return any(REFUSE_MEET_RE.search(c) for c in hers[-10:])


# 她拒绝见面之后，这一轮连「见面这件事」都不许再碰：地点、时间、等位、先到、
# 「你慢慢来」都算。实测只拦 INVITE_CUE_RE 不够——模型会写「我坐靠门那桌」
# 「那我自己吃 你看着来」，一个字都没提「见」，但整句还是把她按在食堂里。
MEET_TOPIC_RE = re.compile(
    r"食堂|门口|桌|先到|提前|等你|等我|等着|接你|几点|六点|明晚"
    r"|明天|后天|周末|过来|我过去|我坐|别迟到|约"
    r"|吃饭|吃啥|吃点|外卖|尝|碗|饭点"
)


def _strip_invites(context):
    """她说了不敢见之后，把我方约见面的旧计划从上下文里拿掉。

    上下文里连着三条「明晚食堂门口碰 / 明晚六点 / 我提前十分钟到」，
    提示词写得再清楚，模型也会顺着旧计划往下编（实测「我坐靠门那桌」）。
    """
    out = []
    for c in (context or []):
        s = str(c)
        if s.startswith("我") and INVITE_CUE_RE.search(s):
            continue
        out.append(c)
    return out


def _recent_invite(context, n=8):
    """最近 8 条里我已经约过一次（不管她答没答应）。"""
    mine = [str(c) for c in (context or []) if str(c).startswith("我")]
    return any(INVITE_PLAN_RE.search(c) for c in mine[-n:])


def _before_wechat(analysis):
    """还没加微信的阶段：只推进到微信，不约见面。"""
    st = (analysis or {}).get("stage")
    name = (st.get("stage") or st.get("name")) if isinstance(st, dict) else st
    return name in BEFORE_WECHAT


def _stage_early_detail(analysis):
    st = (analysis or {}).get("stage")
    if isinstance(st, dict):
        name = st.get("stage") or st.get("name")
    else:
        name = st
    return name in ("初识", "网聊")


def _too_detailed(script, analysis):
    return _stage_early_detail(analysis) and bool(DETAIL_RE.search(script or ""))
EARLY_STAGES = ("初识", "网聊")


def _stage_early(analysis):
    """还在最前面（初识/网聊）就该只把话接住，不往前拽。"""
    st = ((analysis or {}).get("stage") or {})
    name = st.get("stage") if isinstance(st, dict) else st
    return (name or "") in EARLY_STAGES

# 少样本例子里的答案。模型（尤其是 7b）会把例子当标准答案复读，
# 出现和例子几乎一样的输出就判不合格 —— 「只看格式」这类指令挡不住它。
EXAMPLE_SCRIPTS = [
    "笑成这样 捡到钱了",
    "刚忙完 手机一直响没顾上看",
    "十点老地方 我提前到",
    "知道个大概 具体没跟他们讲",
]


class ModelError(RuntimeError):
    pass


class _Stop(Exception):
    """内部用：预算用尽 / 次数用尽 / 客户端断开，停止继续调用。不对外抛。"""


# 这些名字是向量模型，不能拿来做 chat。名单式判断不优雅，但比「看着像对话模型」
# 可靠：误判一次就是整条链路 400，而且报错信息很难看出是选错了模型。
# ----------------------------------------------------------------- 传输
def _session():
    import requests
    if not hasattr(_session, "_s"):
        s = requests.Session()
        s.trust_env = False
        # WAF 会把默认的 Python UA 当爬虫挡掉（opencode/Cloudflare 报 1010）
        s.headers.update({"User-Agent": cfg.HTTP_UA})
        _session._s = s
    return _session._s


def probe():
    """可用的 provider 列表，第一个就是会真正用的。

    来源是用户自己维护的注册表（`fusion_providers`）：
    「启用了 + 填了 key + 填了 base_url」才算可用。
    一个可用的都没有就退到 stub（演示话术）。
    """
    now = time.time()
    cached = getattr(probe, "_cache", None)
    if cached and now - cached[0] < 30:
        return cached[1]

    st = providers.load()
    ready = []
    for it in st["items"]:
        if not it.get("enabled", True):
            continue
        if not it.get("base_url") or not it.get("api_key"):
            continue
        ready.append(it["id"])
    # 注册表里的顺序就是优先级；当前选中的排到最前
    active = st.get("active")
    if active in ready:
        ready.remove(active)
        ready.insert(0, active)

    if cfg.MODEL_PROVIDER:
        # 锁死模式：只留被指定的那个。不可用就是空列表。
        if cfg.MODEL_PROVIDER == "stub":
            ready = ["stub"]
        else:
            ready = [p for p in ready if p == cfg.MODEL_PROVIDER]
    else:
        ready.append("stub")

    probe._cache = (now, ready)
    return ready


def forced_mode():
    return bool(cfg.MODEL_PROVIDER)


def unavailable_reason():
    """用不了的时候，说清楚下一步该做什么。

    唯一的事实来源是 probe()：注册表里「启用 + base_url + key」才算可用。
    以前这里只看 cfg.MODEL_PROVIDER、从不问注册表，于是 /health 明明能生成
    却一直报 ready=false（和 bot_server 只看环境变量 DEEPSEEK_API_KEY 那处
    是同一类 bug：状态标志自己编，不是真去问能不能用）。
    """
    ready = probe()
    real = [x for x in ready if x != "stub"]
    if real:
        return ""
    p = cfg.MODEL_PROVIDER
    if p and p != "stub":
        return ("设了 MRW_MODEL=%s，但注册表里没有可用的供应商"
                "（要启用 + 填 base_url + 填 key），所以这一轮不生成话术。"
                "去界面的「模型」里把 key 填上，或者去掉 MRW_MODEL 允许降级。" % p)
    if "stub" in ready:
        return "只有桩模型可用：注册表里没有填 key 的供应商，现在生成的是演示话术"
    return "没有可用的模型后端：打开「模型」设置，填一个供应商的 key"


def _payload_variants(payload):
    """同一个请求的降级版本。

    不是所有 OpenAI 兼容端点都认 reasoning_effort（老 vLLM、部分中转站
    会直接 400）。认就快一倍，不认就退回原样 —— 不能因为一个可选参数
    把整条链路打死。
    """
    yield payload
    if payload.get("reasoning_effort") == "none":
        alt = dict(payload, reasoning_effort="minimal")
        yield alt
    if "reasoning_effort" in payload:
        alt = dict(payload)
        alt.pop("reasoning_effort", None)
        yield alt
    if "thinking" in payload:
        alt = dict(payload)
        alt.pop("thinking", None)
        alt.pop("reasoning_effort", None)
        yield alt


def _post(url, payload, headers=None, timeout=60):
    r = _session().post(url, json=payload, headers=headers or {}, timeout=timeout)
    if r.status_code >= 400:
        raise ModelError("HTTP %s: %s" % (r.status_code, r.text[:300]))
    return r.json()


_DELTA_STATE = {"emitted": 0}


def _visible_delta(raw):
    """从累计原文里切出「用户该看见的那部分」，避免把「方法：…」前缀也吐出去。

    两种模型行为都要兼容：
    - 听话的（提示词要求只输出句子）：原文就是句子，立刻吐
    - 不听话的（stub、或模型自作主张加了「方法：/话术：」）：等到「话术：」
      出现之后才开始吐，之前一律压住
    """
    marker = re.search(r"话术[：:]\s*", raw)
    if marker:
        visible = raw[marker.end():]
    elif len(raw) < 6:
        # 太短的原文看不出是「方法：」还是句子开头（"方" 本身像句子），先压住。
        # 代价是开头几十毫秒不出字，换来不往界面上吐「方」「方法」这种碎片。
        visible = ""
    elif raw.lstrip().startswith(("方法", "{", "```")):
        visible = ""          # 明显还带着前缀，等「话术：」
    else:
        visible = raw
    prev = _DELTA_STATE["emitted"]
    if len(visible) <= prev:
        return []
    out = visible[prev:]
    _DELTA_STATE["emitted"] = len(visible)
    return [out]


def parse_plain(raw):
    """流式模式下的解析：只取那一句话。

    流式接口刻意要模型**只输出句子**（不要 JSON、不要「方法：」「话术：」前缀），
    否则用户会看着 JSON 一个字一个字往外蹦。代价是拿不到「方法」标签，
    所以流式结果里 methods 为空 —— 需要标签就走非流式接口。
    """
    s = (raw or "").strip()
    s = re.sub(r"^```[a-zA-Z]*\s*|\s*```$", "", s).strip()
    # 本地 stub（以及不听话的模型）会输出「方法：…\n话术：…」，取话术那一行
    m = re.search(r"话术[：:]\s*(.+)", s)
    if m:
        return "", m.group(1).strip().strip('"').strip("“”")
    # 模型偶尔还是会带前缀
    for pre in ("话术：", "话术:", "回复：", "回复:", "答：", "答:"):
        if s.startswith(pre):
            s = s[len(pre):].strip()
    # 多行就取第一句非空
    for line in s.splitlines():
        line = line.strip().strip('"').strip("“”").strip()
        if line:
            return "", line
    return "", ""


_SESSION_ID = os.environ.get("MRW_SESSION_ID") or uuid.uuid4().hex


def _headers(item, session=None):
    """出站请求头。

    两个都必要：
    - User-Agent：默认的 Python UA 会被 WAF 当爬虫（Cloudflare 1010）
    - x-opencode-session：OpenCode Go 要求每个对话带一个稳定会话 id，
      不带直接 400 MissingSessionID
    """
    h = {"Authorization": "Bearer " + item["api_key"], "User-Agent": cfg.HTTP_UA}
    # OpenCode Go 不带这个头直接 400 MissingSessionID；没有显式会话就用进程级固定 id
    h["x-opencode-session"] = session or _SESSION_ID
    return h


def _stream_provider(item, system, user, session=None):
    """OpenAI 兼容的流式调用，逐段 yield 文本。

    DeepSeek / OpenRouter / vLLM / LM Studio / opencode 订阅，接口形状都一样：
    POST {base}/chat/completions + stream: true + SSE data: {...}。

    stream_options.include_usage 让最后一个 chunk 带上 token 数 ——
    不传的话流式调用拿不到用量，台账就记不成账。
    """
    payload = {
        "model": item["model"],
        "messages": [{"role": "system", "content": system},
                     {"role": "user", "content": user}],
        "temperature": 0.85,
        "max_tokens": 700,
        # 这个网关认 thinking.type=disabled 才是真关思考（实测 0 推理、1.6 秒）；
        # reasoning_effort=none 仍会先想 150 token，慢一倍多。
        "thinking": {"type": "disabled"},
        "reasoning_effort": "none",
        "stream": True,
        "stream_options": {"include_usage": True},
    }
    r = None
    last_text = ""
    for variant in _payload_variants(payload):
        r = _session().post(item["base_url"] + "/chat/completions", json=variant,
                            headers=_headers(item, session),
                            timeout=cfg.MODEL_TIMEOUT, stream=True)
        if r.status_code < 400:
            break
        last_text = r.text[:200]
        # 只有 400 才可能是不认 reasoning_effort，其余错误直接报
        if r.status_code != 400:
            raise ModelError("HTTP %s: %s" % (r.status_code, last_text))
        r = None
    if r is None:
        raise ModelError("HTTP 400: %s" % last_text)
    # 必须显式指定 UTF-8：requests 在响应头没写 charset 时会按 ISO-8859-1 解，
    # 中文会变成 mojibake（之前流式输出全是乱码就是这个）。非流式走 r.json()，
    # JSON 规范默认 UTF-8，所以没这个问题。
    r.encoding = "utf-8"
    usage = {"tokens_in": 0, "tokens_out": 0}
    for raw in r.iter_lines(decode_unicode=True):
        if not raw or not raw.startswith("data:"):
            continue
        body = raw[5:].strip()
        if body == "[DONE]":
            break
        try:
            chunk = json.loads(body)
        except ValueError:
            continue
        if chunk.get("usage"):
            usage["tokens_in"] = int(chunk["usage"].get("prompt_tokens") or 0)
            usage["tokens_out"] = int(chunk["usage"].get("completion_tokens") or 0)
        for ch in chunk.get("choices") or []:
            piece = (ch.get("delta") or {}).get("content")
            if piece:
                yield piece
    _stream_provider.usage = usage


def generate_stream(analysis, selected, context=None, memory=None, session=None, example=None,
                    allow_ask=None, alive=None):
    """边生成边吐字。yield (event, payload)：

    ("start", provider)  —— 开始
    ("delta", 文本片段)  —— 增量
    ("final", 结果 dict)  —— 和 generate() 返回同构
    ("error", 消息)      —— 失败（已经记进台账）

    只生成**一条**：流式的价值是让用户尽早看到那句话，不是同时给两个备选。
    需要备选就走非流式接口。

    alive: `() -> bool`。浏览器关掉标签页之后，这里每吐一个 delta 都会写失败；
    与其继续把整句生成完（用户已经看不到了），不如就地 return。
    """
    chain = probe()
    if not chain:
        reason = unavailable_reason()
        yield ("error", reason)
        yield ("final", {"scripts": [], "provider": cfg.MODEL_PROVIDER or "none",
                         "usage": {}, "cost": 0.0, "ms": 0, "error": reason})
        return

    provider = chain[0]
    item = providers.resolve(provider) if provider != "stub" else None
    if allow_ask is None:
        allow_ask = allow_ask_for(selected)
    cap = script_cap(len((analysis.get("text") or "").strip()), allow_ask)
    avoids = collect_avoids(selected)
    user = build_prompt(analysis, selected, context, memory, example=example,
                        allow_ask=allow_ask)
    t0 = time.time()
    _DELTA_STATE["emitted"] = 0
    yield ("start", provider)

    # 流式时换一个「只输出句子」的 system，否则用户会看着 JSON 一个个字蹦出来
    stream_system = SYSTEM + (
        "\n\n这次只输出那一句话本身：不要 JSON、不要「方法：」「话术：」前缀、"
        "不要解释、不要引号。"
    )

    raw = ""
    error = None
    try:
        if item is None:
            # stub 一次性返回全文，这里喂前缀模拟流式，让前端路径和真模型一致
            raw, usage = _call_stub(stream_system, user)
            for i in range(1, len(raw) + 1):
                if alive is not None and not alive():
                    _obs.client_gone("stream")
                    return
                for chunk in _visible_delta(raw[:i]):
                    yield ("delta", chunk)
        else:
            for piece in _stream_provider(item, stream_system, user, session):
                if alive is not None and not alive():
                    _obs.client_gone("stream")
                    return
                raw += piece
                for chunk in _visible_delta(raw):
                    yield ("delta", chunk)
            usage = getattr(_stream_provider, "usage",
                            {"tokens_in": 0, "tokens_out": 0})
    except Exception as exc:
        error = humanize_error("%s: %s" % (type(exc).__name__, exc))

        usage = {"tokens_in": 0, "tokens_out": 0}

    method, script = parse_plain(raw) if raw else ("", "")
    if script and len(script) > cap:
        bad = "太长（%d 字，上限 %d）" % (len(script), cap)
    elif script:
        script = cut_to_limit(script, cap)
        bad = is_bad(script, analysis, allow_ask=allow_ask, cap=cap)
    else:
        bad = "空"
    if script and not bad:
        vio = avoid_hit(script, avoids)
        if vio:
            bad = "踩了「%s」" % vio
    scripts = [script] if (script and not bad) else []
    ms = int((time.time() - t0) * 1000)
    cost = round(usage["tokens_in"] * cfg.PRICE_IN
                 + usage["tokens_out"] * cfg.PRICE_OUT, 6)
    if provider != "deepseek":
        cost = 0.0
    try:
        _obs.model_call(ok=bool(scripts) and not error, provider=provider, ms=ms,
                        layers=({"first": 1} if scripts else None))
    except Exception:
        pass
    rec = {"kind": "model", "provider": provider,
           "tokens_in": usage["tokens_in"], "tokens_out": usage["tokens_out"],
           "cost": cost, "scripts": len(scripts), "ms": ms,
           "layers": ({"first": 1} if scripts else None),
           "error": error or (("不合格：" + bad) if bad and script else None)}
    try:
        ledger.append(rec)
    except Exception:
        pass

    yield ("final", {
        "scripts": scripts, "method": method, "methods": [method] if method else [],
        "provider": provider, "usage": usage, "cost": cost, "ms": ms,
        "error": error, "rejected": bad if script and bad else None,
        "layers": {"first": 1} if scripts else {},
    })


def _call_provider(item, system, user, session=None):
    """OpenAI 兼容的非流式调用。"""
    payload = {
        "model": item["model"],
        "messages": [{"role": "system", "content": system},
                     {"role": "user", "content": user}],
        "temperature": 0.85,
        # 推理模型（deepseek-v4.1-flash 等）会先花 token 想，再写正文。
        # 实测这个网关：minimal 反而不生效（推理吃满 700 token、正文空、15 秒）；
        # none 才是真的关掉思考（0 推理、4 秒）。
        "max_tokens": 700,
        "reasoning_effort": "none",
    }
    # 大部分兼容端点只支持 n=1，要两条备选就调两次，各自给不同温度。
    # 降级链：原样 → 去掉 reasoning_effort（老端点不认）。
    # 429 是限流，退 3 秒重试一次；其他错误立即抛。
    data = None
    last = None
    for variant in _payload_variants(payload):
        for attempt in range(2):
            try:
                data = _post(item["base_url"] + "/chat/completions", variant,
                             _headers(item, session), timeout=cfg.MODEL_TIMEOUT)
                break
            except Exception as exc:
                last = exc
                if "429" in str(exc) and attempt == 0:
                    time.sleep(3.0)
                    continue
                break
        if data is not None:
            break
    if data is None:
        raise last
    msg = (data.get("choices") or [{}])[0].get("message") or {}
    usage = data.get("usage") or {}
    return (msg.get("content") or "").strip(), {
        "tokens_in": int(usage.get("prompt_tokens") or 0),
        "tokens_out": int(usage.get("completion_tokens") or 0),
        # 端点自报的模型名：中转站经常把 A 请求转给 B，这个字段是唯一能看见的证据
        "model": str(data.get("model") or "").strip(),
    }


OCR_PROMPT = (
    "这是一张聊天截图。把里面的对话按顺序逐行抄出来，格式严格用：\n"
    "她：内容\n我：内容\n"
    "规则：\n"
    "1. 左边/对方发的记成「她：」，右边/自己发的记成「我：」\n"
    "2. 不要抄昵称、时间戳、输入框、按钮、红包/转账提示\n"
    "3. 表情包写成 [表情]，图片写成 [图片]\n"
    "4. 只输出这些行，不要解释，不要 Markdown 代码块"
)


def ocr_image(item, data_url, session=None):
    """把截图交给能看图的模型，抄成对话行。

    走的是 OpenAI 的 vision 格式（content 数组 + image_url），
    主流兼容端点（含中转站）都认这个形状。

    图片本身**不落盘**：只在这次请求里存在，用完即弃。
    """
    payload = {
        "model": item["model"],
        "messages": [{
            "role": "user",
            "content": [
                {"type": "text", "text": OCR_PROMPT},
                {"type": "image_url", "image_url": {"url": data_url}},
            ],
        }],
        "temperature": 0.1,
        "max_tokens": 900,
    }
    data = _post(item["base_url"] + "/chat/completions", payload,
                 _headers(item, session), timeout=max(cfg.MODEL_TIMEOUT, 45))
    msg = (data.get("choices") or [{}])[0].get("message") or {}
    raw = (msg.get("content") or "").strip()
    # 有的模型爱加 ` 围栏
    raw = re.sub(r"^`[a-zA-Z]*\s*|\s*`$", "", raw).strip()
    return raw


def test_provider(item):
    """连通性测试：发一句最短的话，返回 (ok, 详情)。

    用最短的 prompt（一个「在」）是为了省钱也为了快 ——
    测的是「端点通不通、key 对不对、模型名存不存在」，
    不需要它写得好。

    返回值里带 `requested` / `served`：前者是我们请求的模型名，后者是
    端点回包里自报的 model。两个不一样就说明被中转站换了模型 ——
    这是「确认真的路由到选的那个」唯一可靠的证据。
    """
    t0 = time.time()
    try:
        raw, usage = _call_provider(item, "只回一个字：好", "在吗",
                                    session="mrw-test")
        served = str((usage or {}).get("model") or "").strip()
        return True, {"ms": int((time.time() - t0) * 1000),
                      "sample": (raw or "")[:40], "usage": usage,
                      "requested": item.get("model") or "",
                      "served": served,
                      "route_ok": (not served) or served == (item.get("model") or "")}
    except Exception as exc:
        return False, {"ms": int((time.time() - t0) * 1000),
                       "error": humanize_error("%s: %s" % (type(exc).__name__, exc))}


_STUB = {
    "A": ["你这句我接了", "行啊 你赢了"],
    "B": ["这我知道 你上次提过", "听起来今天挺满"],
    "C": ["你这样就挺好", "我觉得挺好 我说真的"],
    "D": ["是我没处理好 这件事我认", "你说得对 我改"],
    "E": ["嗯", "你先忙"],
    "Q": ["明天七点 老地方", "就上次那家 我订了"],
    "X": ["", ""],
}


def _call_stub(system, user):
    """确定性兜底。不是模型，只保证流程能跑通，界面上会明确标出来。"""
    m = re.search(r"她刚说：(.+)", user or "")
    text = (m.group(1) if m else "").strip()
    mtype = "B"
    if re.search(r"[？?]|几点|哪里|在哪", text):
        mtype = "Q"
    elif re.search(r"[哈嘿嘻]|笑死|滚", text):
        mtype = "A"
    elif re.search(r"烦|累|难受|生气|失望", text):
        mtype = "D"
    elif re.fullmatch(r"[嗯哦好行对是嗯嗯哦哦 ok]{1,6}", text.strip()):
        mtype = "E"
    lines = _STUB.get(mtype) or _STUB["B"]
    pick = lines[0] if system is SYSTEM else lines[-1]
    return "方法：按当前状态给一句具体的回应\n话术：%s" % pick, {
        "tokens_in": 0, "tokens_out": 0}


# ----------------------------------------------------------------- 解析
def parse(raw):
    """从模型输出里拆出 (方法, 话术)。

    模型不总是听话。见过的坏形状：
      - 「方法：X 话术：Y」挤在同一行
      - 只给了话术，没有方法
      - 一行里塞了「话术：」但后面是空的
    所以按**标签出现的位置**切，而不是按行首切。
    """
    s = (raw or "").strip()
    s = re.sub(r"^```[a-zA-Z]*\s*|\s*```$", "", s).strip()
    method, script = "", ""

    m_method = re.search(r"方法[：:]\s*", s)
    m_script = re.search(r"话术[：:]\s*", s)

    if m_script:
        body = s[m_script.end():]
        # 话术后面如果又跟了「方法：」，截断
        m_next = re.search(r"\n?方法[：:]", body)
        if m_next:
            body = body[: m_next.start()]
        script = body.strip().splitlines()[0].strip() if body.strip() else ""
    if m_method:
        tail = s[m_method.end():]
        m_prev = re.search(r"\n?话术[：:]", tail)
        if m_prev:
            tail = tail[: m_prev.start()]
        method = tail.strip().splitlines()[0].strip() if tail.strip() else ""

    if not script:
        # 没有「话术：」标签：取最长的一行（通常就是要说的话）
        cand = [l.strip() for l in s.splitlines() if l.strip()]
        cand = [l for l in cand if not l.startswith("方法")]
        # 取**最后一行**：模型习惯先自言自语，把要发的话放最后
        script = cand[-1] if cand else ""

    script = script.strip().strip("「」\"'“”").strip()
    # 只剩一个字的「话术」不是话术，是解析残渣
    if len(script) <= 1:
        script = ""
    return method[:60], script


def is_bad(script, analysis=None, allow_apology=False, allow_ask=False, cap=None):
    """返回不合格的理由，None 表示通过。

    道歉单独判：她在纠正事实的时候，认错恰恰是对的，
    所以只有非纠正场景里出现「我错了」「对不起」才算不合格。

    allow_apology：修复型场景（潜台词 fake_ok / conflict_repair）。
    这时候「是我不对」正是该说的话，闸门还拦就是和指令打架 ——
    实测「昨天没回你消息是我不对」被拦了两次，结果一条都没生成。

    allow_ask：反问窄门。只放「给两个选项」的一个问号；
    问感受、求认同、开放式提问（吗/难道/怎么样/如何/为什么/好不好…）仍然拦。
    """
    s = (script or "").strip()
    if not s:
        return "空"
    if len(s) > (SCRIPT_MAX if cap is None else cap):
        return "太长"
    if QUESTION.search(s):
        if not allow_ask:
            return "问句"
        if (s.count("？") + s.count("?")) > 1 or not ASK_OK.search(s) or ASK_BAN.search(s):
            return "问句"
    if BAD_PUNCT.search(s):
        return "标点"
    if EMOJI.search(s):
        return "emoji"
    if any(w in s for w in GENERIC):
        return "空泛评价"
    if ECHO.search(s):
        return "空附和"
    if KEFU.search(s):
        return "客服腔"
    if any(w in s for w in WRITTEN):
        return "书面语"
    if any(w in s for w in BANNED_SCRIPTS):
        return "套话"
    # 「周六下午还是周日晚上 你挑一个」——同一个句式在 12 条样本里出现 3 次，
    # 这是把选择推回给她，也是最容易被识破的模板。
    if TEMPLATE.search(s):
        return "模板句"
    if SELF_DOUBT.search(s):
        return "贬低自己"
    if WITHDRAW_SCRIPT.search(s) and (analysis or {}).get("temp") != "凉":
        return "像在收场"
    if _too_detailed(s, analysis):
        return "阶段太早，别报太细"
    correcting = ((analysis or {}).get("message_function") == "correction"
                  or allow_apology)
    if not correcting and APOLOGY.search(s):
        return "道歉"
    if any(_similar(s, ex) >= 0.85 for ex in EXAMPLE_SCRIPTS):
        return "抄例子"
    return None


def humanize_error(raw):
    """把模型侧的原始报错翻成用户能动手的一句话。

    直接把 {"error":{"message":"Insufficient Balance"...}} 甩到界面上，
    用户既看不懂也不知道该干嘛。这里只覆盖高频的几种，其余截断保留原文
    （原文永远比「未知错误」有用）。
    """
    s = (raw or "").strip()
    if not s:
        return ""
    low = s.lower()
    if "insufficient balance" in low or "402" in low:
        return "模型账户余额不足（去 DeepSeek 控制台充值后重试）"
    if "401" in low or "invalid api key" in low or "authentication" in low:
        return "API Key 无效或已过期（检查 config.local.json）"
    if "read timed out" in low or "timeout" in low or "timed out" in low:
        return "模型响应超时，可以再试一次"
    if "429" in low or "rate limit" in low or "too many requests" in low:
        return "请求太频繁（供应商限流），等十几秒再试"
    if "too busy" in low or "503" in low or "service_unavailable" in low:
        return "模型服务繁忙，可以再试一次"
    if "connection refused" in low or "connectionreseterror" in low:
        return "连不上这个地址（端口没有服务在听，检查 base_url）"
    if "name or service not known" in low or "nodename" in low:
        return "域名解析不了（检查 base_url 有没有拼错）"
    if "connection" in low or "timeout" in low:
        return "连不上模型服务（检查网络或代理）"
    return s[:160]


def _similar(a, b):
    sa, sb = set(a), set(b)
    jac = len(sa & sb) / max(1, len(sa | sb))
    # 最长公共子串
    best = 0
    la, lb = len(a), len(b)
    prev = [0] * (lb + 1)
    for i in range(1, la + 1):
        cur = [0] * (lb + 1)
        for j in range(1, lb + 1):
            if a[i - 1] == b[j - 1]:
                cur[j] = prev[j - 1] + 1
                best = max(best, cur[j])
        prev = cur
    return max(jac, best / max(1, min(la, lb)))


# ----------------------------------------------------------------- 生成
def build_prompt(analysis, selected, context=None, memory=None, example=None, allow_ask=None):
    """把状态和白名单提示拼成 user message。

    这里出现的每个字，要么来自 project_selected 的白名单，要么是运行时算出来的，
    要么是**用户自己填的关系档案**（memory）。

    为什么写成对话而不是「上文：A / B」：
    一开始是一行上文加一句她的话，7b 模型经常分不清哪句是自己说的，
    出现「我错了」这种把她的情绪当成自己过错的回复。按「她：/我：」摆成
    对话后，说话人归属就清楚了。

    memory 放在最前面：它回答的是「她是谁、到哪一步」，比这一轮的具体措辞
    更基础。放在后面的话，模型会先被细节带走。
    """
    lines = []
    if memory:
        lines.append("关系档案（用户自己写的，优先于下面的推测）：")
        lines.extend(memory.splitlines())
        lines.append("")
    mem_facts = selected.get("facts") or []
    if mem_facts:
        # 只给「更早说过的事」，并标注多久以前 —— 模型才知道哪条是新鲜的
        lines.append("她以前说过（越靠前越久）：")
        for f in sorted(mem_facts, key=lambda x: x.get("valid_from") or 0):
            days = int((time.time() - (f.get("valid_from") or time.time())) / 86400)
            when = "今天" if days <= 0 else ("昨天" if days == 1 else "%d天前" % days)
            lines.append("- %s（%s）" % (f.get("text"), when))
        lines.append("")

    last_me = ""
    lines.append("对话（下面是更早的，只有最后一条是她刚发的）：")
    for c in (context or [])[-12:]:
        c = str(c).strip()
        if not c:
            continue
        role, _, said = c.partition("：") if "：" in c[:4] else ("她", "", c)
        role = "我" if role.strip() in ("我", "me", "自己") else "她"
        body = said.strip() or c
        if role == "我":
            last_me = body
        lines.append("%s：%s" % (role, body))
    # 最后一条必须明确标出来：上下文里的每一行也都是「她：」，
    # 不标清楚模型会去接上一条（实测把「我妈又催我了」回成了「被领导骂」）。
    lines.append("她（刚刚发来的这条）：" + (analysis.get("text") or ""))
    # 她自己那条的字数决定回多长：她说一句「哦」，回 35 字就砸了
    n = len((analysis.get("text") or "").strip())
    if allow_ask is None:
        allow_ask = allow_ask_for(selected)
    cap = script_cap(n, allow_ask)
    if last_me:
        lines.append("你上一句：" + last_me)
    lines.append("她这条 %d 个字；你回的长度控制在 %d 字以内。" % (n, cap))
    # 她在问句的时候，模型容易顺着自己的话讲（实测「咋了」被回成
    # 「我九点后才开饭」）——单独点一句，逼它先答她问的那件事。
    if _ASK_RE.search((analysis.get("text") or "")):
        lines.append("她这句是在问你：先用最短一句正面回答，再补一句；别答非所问。")
    # 她说过「我不敢」之后，最迷人的做法不是换个时间再约，而是把这件事放下。
    # 这条必须写在提示词最前面几行里，否则模型会继续「那我先到 / 到时候我找你」。
    if _her_refused_meet(context, (analysis or {}).get("text")):
        lines.append("她已经说过不敢/不想见面：这一轮只接她的话，"
                     "不许提见面、不许定时间地点、别说「我先到 / 我提前到 / 到时候找你 / 等你」；"
                     "也别安慰式地说「没事的」，就当这件事没发生过，聊点轻的。")

    if selected.get("state"):
        lines.append("")
        lines.append("状态：" + selected["state"])
    move = selected.get("move") or {}
    if move.get("do"):
        lines.append("")
        lines.append("这一轮怎么接：%s" % move["do"])
    sk = move.get("skeletons") or []
    if sk:
        lines.append("照这个结构写，把 <…> 换成她这件事里的具体内容：" +
                     " ／ ".join(sk[:2]))
    if move.get("avoid"):
        lines.append("这条别做：" + move["avoid"])
    if selected.get("tension"):
        lines.append("张力（这一轮的分寸）：" + selected["tension"])

    mentor = selected.get("mentor") or []
    if mentor:
        lines.append("同类处境下导师的做法：")
        for m in mentor[:2]:
            lines.append("- %s → %s" % (m.get("when"), m.get("do")))
            sk = m.get("skeletons") or []
            if sk:
                lines.append("  句式：%s" % " ／ ".join(sk[:2]))
            no = (m.get("avoid") or "").strip()
            if no and MENTOR_AVOID:
                # 规则里 1,242/1,280 条带「别做」：只给做法不给反例，模型最容易踩的正是这些坑
                lines.append("  别做：%s" % no)

    if selected.get("goal"):
        lines.append("这一轮的目标：" + "；".join(selected["goal"]))
    for i, h in enumerate(selected.get("hints") or [], 1):
        lines.append("%d. %s" % (i, h))
    if selected.get("avoid"):
        lines.append("不要：" + "；".join(selected["avoid"]))
    ev = selected.get("k_evidence") or {}
    if ev.get("count"):
        lines.append("方法论命中：%s" % ev.get("note"))
    if ev.get("example"):
        lines.append("一条原则（截 35 字）：" + ev["example"])
    if example and example.get("text"):
        lines.append("参考说法（同类场景里一句能直接发的话，学落点，别照抄）：" + example["text"])
    ask = ("最多一个问号（只在给两个选项时用，比如「想让我改天，还是现在过去」）"
           if allow_ask else "不用问号")
    lines.append(
        "硬性要求：不超过 %d 字、%s、不用句号、不评价她、不道歉、不重复她刚说的词。" % (cap, ask)
    )
    # 提示词越靠后越管用。上面的「抓时间/地点」结构在她说了不敢见之后会反向
    # 推着模型去安排见面（实测写出「我坐靠门那桌」「你看着来」），这里压最后一条。
    if _her_refused_meet(context, (analysis or {}).get("text")):
        lines.append("她刚说了不敢见：这一条不要按上面「抓地点/时间」的结构写；"
                     "不许出现食堂、门口、桌、等你、几点、明晚、明天、我先到、提前、约"
                     "、吃饭、外卖、尝 这些字；"
                     "只回一句跟见面无关的轻松话，接住她这句话的情绪就行。")
    return "\n".join(lines)


def _allow_apology(selected):
    """这轮该不该允许认错。

    潜台词是「没事/你忙吧」或意图是冲突修复时，认错是主动作，
    质量闸门再拦就成了自相矛盾。
    """
    sub = (selected or {}).get("subtext") or {}
    return (sub.get("kind") in ("fake_ok", "protest")
            or (selected or {}).get("intent") == "conflict_repair")


def generate(analysis, selected, context=None, want=2, memory=None, session=None, example=None,
             allow_ask=None, alive=None):
    """返回 {scripts, method, provider, usage, cost, error}。

    want=2 时会再调一次换角度，并用相似度把「换词不换思路」的备选丢掉。

    alive: 可选的 `() -> bool`。流式接口传 `lambda: not sse.dead`，
    客户端关掉页面之后这里就不再往下写，省掉后面十几次没人看的模型费。
    """
    chain = probe()
    if not chain:
        # 没有可用后端。这里必须失败得清楚 ——
        # 静默换一个更差的模型，用户会把质量差算到产品头上。
        reason = unavailable_reason()
        try:
            ledger.append({"kind": "model", "provider": cfg.MODEL_PROVIDER or "none",
                           "tokens_in": 0, "tokens_out": 0, "cost": 0.0,
                           "scripts": 0, "ms": 0, "error": reason})
        except Exception:
            pass
        return {"scripts": [], "method": "", "methods": [],
                "provider": cfg.MODEL_PROVIDER or "none", "usage": {},
                "cost": 0.0, "ms": 0, "error": reason}
    provider = chain[0]
    item = providers.resolve(provider) if provider != "stub" else None
    if allow_ask is None:
        allow_ask = allow_ask_for(selected)
    cap = script_cap(len((analysis.get("text") or "").strip()), allow_ask)
    # 她说了不敢见：把她拒绝之前那串「明晚门口 / 我提前到」从上下文里拿掉，
    # 否则模型会顺着旧计划继续安排（实测「我坐靠门那桌」）。
    refused = _her_refused_meet(context, (analysis or {}).get("text"))
    if refused:
        context = _strip_invites(context)
    avoids = collect_avoids(selected)
    user = build_prompt(analysis, selected, context, memory, example=example,
                        allow_ask=allow_ask)
    tb = time_block()
    if tb:
        user = tb + "\n" + user
    if _stage_early_detail(analysis):
        user += "\n注意：她问学校或位置时，只回答「在沈阳读大学」这一类，不要提学校名、校区、区名、专业。"
    scripts, methods, usage = [], [], {"tokens_in": 0, "tokens_out": 0}
    t0 = time.time()
    error = None
    rejected = ""          # 最后一条被闸门驳回的理由（空 = 没被驳回）

    # ---- 总预算 ----
    # MODEL_TIMEOUT 管的是「一次调用等多久」，管不住「首轮 3 条 + 补写 3 轮
    # + 最后一搏 + 拒绝特例」串成的十几次调用。没有这一层时，最坏情况是
    # 14 × 25 秒，用户看到的就是界面卡死。30 秒是主动放弃线。
    budget_end = t0 + max(1.0, float(getattr(cfg, "GEN_BUDGET", 30) or 30))
    max_calls = max(1, int(getattr(cfg, "GEN_MAX_CALLS", 12) or 12))
    calls = 0
    stopped = ""           # "" / budget / max-calls / client-gone
    # 候选出自哪一层：首轮 / 补写 / 最后一搏 / 拒绝特例 / 阶段修正 / 超长截断
    layers = {}

    def _stop_now():
        """还能不能继续花时间。返回停止原因，空串=可以。"""
        nonlocal stopped
        if stopped:
            return stopped
        if alive is not None:
            try:
                if not alive():
                    stopped = "client-gone"
                    # 只在第一次置位时记一笔：这是「真的少花了钱」的现场证据
                    _obs.client_gone("generate")
                    return stopped
            except Exception:
                pass
        if calls >= max_calls:
            stopped = "max-calls"
            return stopped
        if time.time() >= budget_end:
            stopped = "budget"
            return stopped
        return ""

    call_lock = threading.Lock()

    def once(system, extra=None):
        """原子预留一次调用额度，再发请求；并发首轮不得超出 GEN_MAX_CALLS。"""
        nonlocal calls
        with call_lock:
            if _stop_now():
                raise _Stop()
            calls += 1
        prompt = user if not extra else (user + "\n" + extra)
        if item is not None:
            raw, u = _call_provider(item, system, prompt, session)
        else:
            raw, u = _call_stub(system, prompt)
        method, script = parse(raw)
        return method, script, u

    def merge(u):
        for k in usage:
            usage[k] += int((u or {}).get(k) or 0)

    meet_ok = any("微信" in str(c) for c in (context or []))

    too_long = []

    def accept(script, method, layer="first"):
        """过闸门 + 去重，合格就收下。

        顺序很重要：**先判长度再 cut**。以前是 cut_to_limit 先行，
        长度闸门永远为假，超长的实际后果是静默截断（半句就是从这来的）。

        layer 只用于计数：这条候选是首轮写出来的，还是补写/最后一搏救回来的。
        「候选八成来自最后一搏」和「八成来自首轮」是两种完全不同的病。
        """
        nonlocal rejected
        raw = (script or "").strip()
        if not raw:
            return False
        if len(raw) > cap:
            too_long.append(raw)
            rejected = "太长（%d 字，上限 %d）" % (len(raw), cap)
            return False
        script = cut_to_limit(raw, cap)
        if TO_HER_RE.search(script):
            rejected = "见面是她来沈阳，不是我过去"
            return False
        if MEET_RE.search(script) and not _she_asked_meet(analysis):
            stage_now = _stage_name(analysis)
            allowed = stage_now in ("约会", "关系") or _ready_score(analysis) >= 2
            if not allowed:
                if _recent_meet(context):
                    rejected = "刚提过见面，别催"
                    return False
                if stage_now == "初识":
                    rejected = "阶段太早，别邀约"
                    return False
                rejected = "刚加微信，先别急着约"
                return False
        # 她说了「我不敢」就彻底不许再约：不是催不催的问题，是把她不想面对的事
        # 又摆到台面上。这一条必须在她原话之后立刻生效，不等「刚约过」那套判据。
        if refused and MEET_TOPIC_RE.search(script):
            rejected = "她说了不敢见，连提都别提"
            return False
        # 约过一次就够：她没接这个话头（或还没回），再提第二遍就是催。
        if (INVITE_CUE_RE.search(script) and not _she_asked_meet(analysis)
                and _recent_invite(context)):
            rejected = "刚约过，别再约"
            return False
        clash = time_conflict(script)
        if clash:
            rejected = "这个点说「%s」不合适" % clash
            return False
        bad = is_bad(script, analysis, _allow_apology(selected), allow_ask=allow_ask, cap=cap)
        if bad:
            rejected = bad
            return False
        vio = avoid_hit(script, avoids)
        if vio:
            rejected = "踩了「%s」" % vio
            return False
        # 阶段约束：还没聊到那一步就邀约，等于把整段关系往前拽。
        # 提示词里写了「初识不邀约」，但模型照样会写，所以这里做硬拦截。
        if ((not meet_ok) and (not _she_asked_meet(analysis)) and _ready_score(analysis) < 2
                and _stage_early(analysis) and INVITE_RE.search(script)):
            rejected = "阶段太早，别邀约"
            return False
        if any(_similar(script, s) >= 0.6 for s in scripts):
            return False
        scripts.append(script)
        if method:
            methods.append(method)
        layers[layer] = layers.get(layer, 0) + 1
        return True

    try:
        # 三条候选**同时**发出去：串行是三个来回，并行只有一个来回的时间。
        # 第三条复用 SYSTEM_ALT 但追加「换角度」，避免和前两条同构。
        jobs = [(SYSTEM, None)]
        if want > 1:
            jobs.append((SYSTEM_ALT, None))
        if want > 2:
            jobs.append((SYSTEM_ALT, ALT_ANGLE))

        boxes = [{} for _ in jobs]

        def _run(i, sys_p, extra):
            try:
                boxes[i]["v"] = once(sys_p, extra)
            except Exception as exc:      # 单条失败不影响其余
                boxes[i]["e"] = exc

        threads = [threading.Thread(target=_run, args=(i, sys_p, extra), daemon=True)
                   for i, (sys_p, extra) in enumerate(jobs)]
        for t in threads:
            t.start()
        # 首轮也要受总预算约束：剩余 4 秒时不该再等满 25 秒。
        deadline = time.time() + max(
            1.0, min(float(cfg.MODEL_TIMEOUT), budget_end - time.time()))
        for t in threads:
            t.join(timeout=max(0.1, deadline - time.time()))

        for box in boxes:
            method_i, script_i, u_i = box.get("v") or ("", "", {})
            merge(u_i)
            accept(script_i, method_i, "first")

        # 还差几条补几条 —— 只在有缺口时才多花时间。
        # 补写时明确要求「比刚才更短」，否则模型会照第一条的长度再写一遍，又被长度闸门打回。
        rounds = 0
        def _short_hint():
            have = " / ".join(scripts) or "（还没写出来）"
            # 模型对「不超过 N 字」总是多写一个字，所以补写时按 cap-2 要，
            # 并明确禁止提校区/区名（「浑南」「南湖」会被阶段闸门判成「报太细」）。
            return ("再写一条，比刚才那条更短：最多 %d 字，越短越好，口语，换个角度。"
                    "别提校区、区名、学校全名；别约见面、别定时间地点。"
                    "已经有的这些别再重复：%s" % (max(6, cap - 2), have))
        while len(scripts) < want and rounds < 3 and not _stop_now():
            rounds += 1
            for idx in range(want - len(scripts)):
                if _stop_now():
                    break
                try:
                    m2, s2, u2 = once(SYSTEM if idx % 2 == 0 else SYSTEM_ALT, _short_hint())
                    merge(u2)
                except Exception:
                    break
                accept(s2, m2, "refill")
                if len(scripts) >= want:
                    break

        # 最后一搏：模型连着几次都写超，就把额度压到 cap-4 再要一条，
        # 并且把它刚才踩的坑直接写进指令里（只写一条，别约、别报校区）。
        if len(scripts) < want and not _stop_now():
            try:
                m4, s4, u4 = once(
                    SYSTEM_ALT,
                    "只写一条，最多 %d 字，比刚才每条都短；不要提校区、区名、学校全名，"
                    "不要约见面、不要提时间地点，也别重复这些：%s"
                    % (max(5, cap - 4), " / ".join(scripts) or "（无）"))
                merge(u4)
                accept(s4, m4, "last")
            except Exception:
                pass

        # 仍然不够（模型一直写超长）：把被拒的超长稿截到上限补位，
        # 宁可给一条短一点的备选，也不要只剩一条——排序器只有一条时等于没排序。
        if refused and len(scripts) < want and not _stop_now():
            # 她说不敢见时，上面的补写还是会粘回食堂/门口（对话历史里全是）。
            # 单独要一句「和见面无关的话」，只收通过闸门的。
            try:
                m5, s5, u5 = once(
                    SYSTEM_ALT,
                    "她刚说不敢见。只写一句 %d 字以内的轻松话，接住她的情绪；"
                    "不许提食堂、门口、时间、地点、等、约。" % max(6, min(cap, 12)))
                merge(u5)
                accept(s5, m5, "refused")
            except Exception:
                pass

        if len(scripts) < want and too_long:
            for raw in too_long:
                if len(scripts) >= want:
                    break
                cand = cut_to_limit(raw, cap)
                if not cand or any(_similar(cand, s) >= 0.6 for s in scripts):
                    continue
                if MEET_RE.search(cand) and not _she_asked_meet(analysis):
                    continue
                if refused and MEET_TOPIC_RE.search(cand):
                    continue
                if INVITE_PLAN_RE.search(cand) and _recent_invite(context):
                    continue
                if is_bad(cand, analysis, _allow_apology(selected),
                          allow_ask=allow_ask, cap=cap):
                    continue
                scripts.append(cand)
                layers["cut"] = layers.get("cut", 0) + 1
                if not methods or len(methods) < len(scripts):
                    methods.append("")

        if not scripts and too_long:
            # 一句都没过：模型一直写超，就把第一句截到上限再验一次，
            # 避免整轮空手（宁可交半句，也不交白卷）。
            cand = cut_to_limit(too_long[0], cap)
            if cand and not is_bad(cand, analysis, _allow_apology(selected),
                                   allow_ask=allow_ask, cap=cap):
                scripts.append(cand)
                layers["cut"] = layers.get("cut", 0) + 1
                rejected = ""

        if os.environ.get("MRW_DEBUG_GEN"):
            print("[gen] cap=%s want=%s got=%s rejected=%r too_long=%r" % (
                cap, want, len(scripts), rejected, too_long[:2]), flush=True)

        if not scripts and rejected == "阶段太早，别报太细" and not _stop_now():
            try:
                m3, s3, u3 = once(SYSTEM, "她问学校或位置时，只回答「在沈阳读大学」这一类，不要提学校名、校区、区名。")
                merge(u3)
                accept(s3, m3, "refine")
            except Exception:
                pass

        scripts = scripts[:want]
        methods = methods[:want]

    except Exception as exc:
        error = humanize_error("%s: %s" % (type(exc).__name__, exc))


    cost = round(usage["tokens_in"] * cfg.PRICE_IN
                 + usage["tokens_out"] * cfg.PRICE_OUT, 6)
    # 只有走外部 API 才产生费用。本地模型记为 0，但 token 数照记 ——
    # 拿本地模型的 token 去乘云服务单价，台账会凭空多出一笔钱。
    if provider != "deepseek":
        cost = 0.0
    try:
        _obs.model_call(ok=bool(scripts), provider=provider,
                        ms=int((time.time() - t0) * 1000),
                        layers=layers, stopped=stopped or None)
    except Exception:
        pass
    rec = {
        "kind": "model",
        "provider": provider,
        "tokens_in": usage["tokens_in"],
        "tokens_out": usage["tokens_out"],
        "cost": cost,
        "scripts": len(scripts),
        "ms": int((time.time() - t0) * 1000),
        "error": error,
        # 分层：候选是首轮写出来的还是救回来的；以及为什么提前收手
        "layers": layers or None,
        "stopped": stopped or None,
        "calls": calls,
    }
    try:
        ledger.append(rec)
    except Exception:
        pass

    return {
        "scripts": scripts,
        "method": methods[0] if methods else "",
        "methods": methods,
        "provider": provider,
        "usage": usage,
        "cost": rec["cost"],
        "ms": rec["ms"],
        "error": error,
        # 质量闸门驳回的理由。没有它，界面只能显示「没生成合格的话术」，
        # 用户既不知道该改写哪句，也不知道该不该重试。
        "rejected": rejected,
        # 为什么没生成出来：error 是调用失败，rejected 是写出来但不合格
        "rejected": rejected,
        # 预算/次数/客户端断开导致的提前收手（空 = 正常跑完）
        "stopped": stopped or None,
        "layers": layers,
        "calls": calls,
    }


# ---- 时间感知 ------------------------------------------------------------
# 22:40 说「刚下课」是硬伤：模型不知道现在几点，得我们告诉它。
_PERIOD = (
    (0, 6, "凌晨", "这个点她基本睡了，别发消息也别提白天的事", ("上课", "下课", "上班", "开会", "早八", "放学", "午饭")),
    (6, 9, "早上", "刚醒不久，别提晚安", ("晚安", "睡了", "熬夜", "夜宵")),
    (9, 12, "上午", "正常白天节奏", ("晚安", "睡了", "夜宵")),
    (12, 14, "中午", "饭点前后", ("晚安", "睡了", "早八")),
    (14, 18, "下午", "下午的节奏", ("晚安", "睡了", "早八", "早饭")),
    (18, 21, "晚上", "下班后的时间", ("早八", "刚起床", "早饭")),
    (21, 23, "夜里", "这个点已经在家了，别提上课下班这类白天的事", ("上课", "下课", "上班", "开会", "早八", "放学", "课", "刚散", "上完")),
    (23, 24, "深夜", "这个点她大概率在家或准备睡，说话要短要轻", ("上课", "下课", "上班", "开会", "早八", "放学", "课", "刚散", "上完")),
)


def time_block(ts=None):
    """返回「现在是几点 + 这个点不该说什么」的一行提示。"""
    lt = time.localtime(ts) if ts else time.localtime()
    h = lt.tm_hour
    for lo, hi, name, vibe, _ban in _PERIOD:
        if lo <= h < hi:
            return "现在 %02d:%02d（%s）。%s。" % (h, lt.tm_min, name, vibe)
    return ""


def time_conflict(script, ts=None):
    """这句话和当前钟点打架吗？打架就返回那个词，否则空串。"""
    lt = time.localtime(ts) if ts else time.localtime()
    h = lt.tm_hour
    for lo, hi, _name, _vibe, ban in _PERIOD:
        if lo <= h < hi:
            for w in ban:
                if w in (script or ""):
                    return w
            return ""
    return ""
