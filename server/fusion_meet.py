"""见面推进：读她的准备信号，给出「直接约」的分寸。

原则（写死在注释里，改逻辑前先读）：
- 只在微信已经加上、或阶段已经到约会时，才往见面推。
- 她给了口子（问你在哪、说无聊、问有空没）就直接说想见她，不绕、不试探。
- 她上次没接（我提过见面、她回了推托词），这一轮就不再提，把话题放回她身上。
"""

import re

READY_RE = re.compile(
    r"你在哪|你在干嘛|干嘛呢|在干嘛|好无聊|无聊|想出去|出去走走|好闲|没事干"
    r"|什么时候有空|有空吗|哪天|周末|你那边|远不远|过来|见面"
)

DECLINE_RE = re.compile(r"再说|改天|下次|不太|不了|没空|忙|算了|不去|不方便|太远|以后吧|看情况")

MY_MEET_RE = re.compile(
    r"见面|见一面|见个面|见你|出来|约你|一起吃|带你|接你|来找我|来沈阳|到沈阳|明天见|周末见"
)

HINT_READY = "她已经在给口子：直接说你想见她（哪天、在哪），别绕、别试探"
HINT_PLAN = "约就把时间地点定死（人流多的地方、别太晚），说完给她自己回去的空间"
HINT_HOLD = "她上次没接见面这件事，这轮别再提，把话题放回她身上"

SENTENCES = frozenset([HINT_READY, HINT_PLAN, HINT_HOLD])


def readiness(text, sig=None, temp=None, attract=None):
    """0–3 分：她这条消息给了多少「可以约」的口子。"""
    score = 0
    if READY_RE.search(str(text or "")):
        score += 1
    s = sig or {}
    q = s.get("questions")
    q = len(q) if isinstance(q, list) else int(q or 0)
    if q >= 1 and s.get("responded"):
        score += 1
    # v17 空闲窗口：她主动报了「我刚睡醒 / 刚到家 / 没事干」= 她这会儿空着。
    # 窗口只算一个口子（不直接推到「可以约」），但以前这一分完全不存在，
    # 所以她说得再明白，可约分也永远是 0/3。
    if s.get("avail_cur") or s.get("avail"):
        score += 1
    if temp == "热":
        score += 1
    if attract == "高":
        score += 1
    return min(3, score)


def _asked(context, n=6):
    return any(str(c).startswith("我") and MY_MEET_RE.search(str(c)) for c in (context or [])[-n:])


def declined_recently(context, n=6):
    """最近几条里：我提过见面，她回了推托词。"""
    recent = [str(c) for c in (context or [])][-n:]
    asked = False
    for line in recent:
        if line.startswith("我") and MY_MEET_RE.search(line):
            asked = True
            continue
        if asked and line.startswith("她") and DECLINE_RE.search(line):
            return True
    return False


def meet_hint(text, sig=None, temp=None, attract=None, context=None, stage=None):
    """返回一条提示，或 None。"""
    if declined_recently(context):
        return HINT_HOLD if stage in ("暧昧", "约会", "关系") else None
    if stage not in (None, "暧昧", "约会", "关系"):
        return None
    if readiness(text, sig, temp, attract) < 2:
        return None
    return HINT_PLAN if _asked(context) else HINT_READY
