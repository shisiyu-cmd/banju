"""三步剧本（对齐 social-wingman v22.1 的 scripts/plan3.py）。

单句再好也只是单句。真正的推进是**三条连着**：她接了这条，你手里得有第二条；
她不接，你得知道停几小时、换成什么。

每条剧本都给三样，缺一样就不算剧本：
    动作（做什么，落在具体动作上，不是「多聊聊」）
    判据（她怎么回算成功——必须是能看出来的事）
    失败怎么办（她不接时下一步，写死，不临场发挥）

目标只有三个：`keep`（维持线）`wechat`（换渠道）`date`（见面）。
换渠道/见面前面有闸门，不满足就明说差什么，不给用户画饼。
"""
import re

STAGE_IDX = {"初识": 0, "网聊": 1, "暧昧": 2, "约会": 3, "关系": 4}

# 她刚把哪件事挡回去过。闸门必须读这个，不然会给一个「刚刚被拒」的目标盖章可以推。
REFUSE = {
    "wechat": ("微信就算了", "不加", "不换", "这多不好", "算了哈", "不加你"),
    "date": ("再说吧", "改天吧", "下次吧", "不太方便", "看情况"),
}

OPENERS = [
    ("用欠着的那句开头", "上次她说的话里有一句你还没接：{loop}"),
    ("给她看一样东西", "一张图 + 一句事实（优先级：健身 > 吃漂亮饭/喝酒 > 旅游 > 逛街）"),
    ("拿你们的梗开头", "你们的梗：{inside}"),
]


def _recent(rec, n=8):
    return [str(x) for x in ((rec or {}).get("ctx") or [])[-n:]]


def _count(rec):
    her = me = 0
    for line in (rec or {}).get("ctx") or []:
        s = str(line)
        if s.startswith("她"):
            her += 1
        elif s.startswith("我"):
            me += 1
    return her, me


def _blocked(rec, goal, n=8):
    """她最近 n 条里有没有把这些话挡回来。"""
    pats = REFUSE.get(goal)
    if not pats:
        return ""
    for line in reversed(_recent(rec, n)):
        if line.startswith("我"):
            continue                       # 只读她说的
        for p in pats:
            if p in line:
                return p
    return ""


def _stage_name(v):
    """stage 可能是字符串，也可能是 fusion_stage.detect() 返回的 {name, hint, confident}。

    以前直接把它丢进 `STAGE_IDX.get(stage)`，遇到 dict 就 `unhashable type: 'dict'`，
    整段剧本被 except 吃掉，用户那边看起来就是「没有剧本」。
    """
    if isinstance(v, dict):
        return str(v.get("name") or v.get("stage") or "").strip() or None
    if isinstance(v, str):
        return v.strip() or None
    return None


def _metrics(rec):
    mem = (rec or {}).get("memory") or {}
    her, me = _count(rec)
    if isinstance(mem.get("her_msgs"), int):
        her = mem["her_msgs"]
    if isinstance(mem.get("me_msgs"), int):
        me = mem["me_msgs"]
    loops = [l for l in ((rec or {}).get("loops") or []) if (l.get("status") or "open") == "open"]
    return {
        "stage": _stage_name(mem.get("stage")) or _stage_name((rec or {}).get("stage")) or "网聊",
        "her_msgs": her,
        "me_msgs": me,
        "loops": loops,
        "channel": (rec or {}).get("channel") or mem.get("channel") or "wechat",
        "inside": (mem.get("inside") or "").strip(),
        "taboo": mem.get("taboo") or "",
    }


def _gate(goal, m, temp=None, attract=None, avail=None):
    """目标能不能现在就推进；不能就返回差什么（差的东西必须是可补的）。"""
    miss = []
    if goal == "wechat":
        if m["channel"] == "wechat":
            return ["已经在微信里了"]
        if m["her_msgs"] < 3:
            miss.append("她还没回够 3 条（现在 %d 条）：她对你还没形成印象" % m["her_msgs"])
        if temp == "凉":
            miss.append("温度还是凉：这时候提换地方，像在推销")
    elif goal == "date":
        if STAGE_IDX.get(m["stage"], 1) < 3:
            miss.append("阶段还在「%s」：见面是第三档以后的事" % m["stage"])
        if not avail:
            miss.append("她没说空闲：没报窗口的邀约只能换到一个「再说」")
        miss.append("时间地点和花费他本人定：这里只给两个时段让他选")
    return miss


def steps(rec, her="", goal="auto", temp=None, attract=None, avail=None, feat=None):
    """返回 {goal, ok, missing, turns[], note}。"""
    m = _metrics(rec)
    if goal == "auto":
        goal = "date" if STAGE_IDX.get(m["stage"], 1) >= 3 else (
            "wechat" if m["channel"] != "wechat" else "keep")
    miss = _gate(goal, m, temp, attract, avail)
    blocked = _blocked(rec, goal) if goal in ("wechat", "date") else ""
    if blocked:
        miss.append("她刚把这件事挡回来过（「%s」）：现在再提就是把拒绝听第二遍，"
                    "先换两轮新话题，等她主动问起" % blocked)
    ok = not miss

    loop = (m["loops"][0].get("text") if m["loops"] else "")
    if loop:
        t1_goal, t1_do = OPENERS[0]
        t1_do = t1_do.format(loop=loop)
    elif m["inside"]:
        t1_goal, t1_do = OPENERS[2]
        t1_do = t1_do.format(inside=m["inside"])
    else:
        t1_goal, t1_do = OPENERS[1]

    t1 = {
        "n": 1, "目标": "把线接上（她这条必须能接住）",
        "动作": t1_do,
        "判据": "她回了具体内容（不是「哦」「哈哈」「好的」），或者她反问你一句",
        "失败": "只回表情包/单字 → 今晚不发第二条，隔 6 小时以上换个话题重开",
    }
    t2 = {
        "n": 2, "目标": "让她多说一句关于自己的事",
        "动作": "复述她一个细节 + 你自己的判断，不提问（`你天天蹲那直播间 我是真熬不住`）",
        "判据": "她给了新信息：时间、地点、人、或者一句抱怨",
        "失败": "她只答一个字 → 停手，把这条当收尾；下次用第三轮的目标动作开场",
    }

    if goal == "wechat":
        t3 = {
            "n": 3, "目标": "换渠道（抖音/陌陌 → 微信）",
            "动作": "把换的理由说成你的问题，不是她的义务（`我抖音老漏 加你微信`）",
            "判据": "她给号，或者说「你加我」",
            "失败": "她打哈哈/软推 → 一句认领就收（`成 微信不提了 我嘴快`），别顶第二次",
        }
    elif goal == "date":
        t3 = {
            "n": 3, "目标": "拿到一个具体时段（不是「有空见」）",
            "动作": "给两个时段让他挑：`周六下午 / 周日晚 你挑一个`——成本和时间由他本人点头",
            "判据": "她选了一个，或者说「这周不行，下周」",
            "失败": "她说「再说」→ 别追问，隔两天用一件新的事重开，不提见面",
        }
    else:
        t3 = {
            "n": 3, "目标": "把这条线留成下次能开的",
            "动作": "收在一件具体的事上，别收在「那你早点睡」（`我这边也收尾了 明天有个早会`）",
            "判据": "她回了，且没把话堵死",
            "失败": "她没回 → 这就是正常收尾，隔 24 小时以上再开，不算失败",
        }

    note = []
    if miss:
        note.append("这个目标现在还不行：" + "；".join(miss))
    if m["loops"]:
        note.append("你手上有 %d 笔欠账（open_loops）：先捞最老的那笔，别开新话题" % len(m["loops"]))
    if m["me_msgs"] and m["her_msgs"] and m["me_msgs"] > m["her_msgs"] * 1.5:
        note.append("账本显示你在多给（%d : %d）：这三次里至少一次只回不推"
                    % (m["me_msgs"], m["her_msgs"]))
    if not m["inside"]:
        note.append("还没有「你们的梗」：第三轮之前最好先造一个（一次共同经历）")

    return {"goal": goal, "ok": ok, "missing": miss,
            "turns": [t1, t2, t3], "note": note,
            "stage": m["stage"], "her_msgs": m["her_msgs"], "me_msgs": m["me_msgs"]}


def lines(res):
    out = ["目标：%s（%s）" % (res["goal"], "可以推" if res["ok"] else "还差东西"),
           "阶段：%s · 她 %d 条 / 我 %d 条"
           % (res["stage"], res["her_msgs"], res["me_msgs"])]
    for t in res["turns"]:
        out.append("")
        out.append("第 %d 步 · %s" % (t["n"], t["目标"]))
        out.append("  动作：%s" % t["动作"])
        out.append("  判据：%s" % t["判据"])
        out.append("  失败：%s" % t["失败"])
    if res["note"]:
        out.append("")
        for n in res["note"]:
            out.append("注意：%s" % n)
    return out
