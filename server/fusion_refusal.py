# -*- coding: utf-8 -*-
"""推进被拒的归因：是 ASD，还是她误读了我们，还是阶段/节奏不对。

用户提的问题很具体：**我们提加微信、提见面，她拒了，或者聊着聊着没按预测走**，
这时候不能只会「换个说法再试一次」，得先判断是哪一类阻力，再决定话术往哪调。

四类阻力，对应的动作完全不同：

1. **ASD（怕自己显得随便）**——她其实不排斥你，怕的是「这么快就答应」在
   自己眼里、在朋友眼里不好看。证据是**软拒 + 给理由 + 还愿意聊**。
   打法：不解释、不追问、不加压，把「答应」的成本降到她不用给自己解释
   （顺路、人多的地方、先一小段、改天我说时间你定）。

2. **误区（她误读了我们的意图）**——她以为你只想得到身体／对谁都这样／
   在套路她。证据是**审问式反问**（你是不是对谁都这样、你图什么、你是不是只想…）、
   拿别的女生比较、或推完之后明显转冷但没有骂人。
   打法：**不辩论、不自证**。自证只会加证据。用一致性和时间证明，话变短、
   事做实；一句把关系定位说清楚就够，说多了就是油。

3. **阶段不够**——初识/网聊就提见面。她自己也知道你没到那一步，拒绝是
   对「越级」的正常反应。打法：退回聊天，先把信息换到位（她做什么、在哪、
   什么时候有空），等阶梯过了第三档再提。

4. **节奏/时机不对**——她在忙、在加班、刚被拒过一次，或者你连发了几条。
   打法：换时段、给窗口、别连发，隔一天再出现在她面前。

另外要能认**真拒**：硬拒、连续两次以上、或者已经明确说别再联系 —— 这一类
不叫「阻力」，叫答案。归因分析的输出必须能说出「停」。

所有结论都带证据原话，判不出来就说判不出来，不硬凑一个原因。
"""

from __future__ import annotations

import re

# ---------------------------------------------------------------- 词表

PUSH = re.compile(
    r"加个?微信|加微信|微信|见一面|见个面|见面|碰个面|出来(玩|吃|喝|坐|走)|"
    r"约(你|个|一下)|请你(吃|喝)|喝一杯|喝杯|看电影|周末|定位|订了|几点见|一起"
)

HARD_NO = ("不用了", "不了", "不想", "算了", "没兴趣", "不合适", "别了", "不需要",
           "别这样", "不要再", "不要再发")

SOFT_NO = ("再说", "改天", "下次", "看情况", "看看吧", "到时候", "最近忙", "有点忙",
           "太快", "不太熟", "慢慢来", "再等等", "不好意思", "不方便", "不太好吧",
           "我朋友", "我妈", "家里", "要加班", "等我", "以后吧", "过段时间",
           # 「不太方便」里隔着「太」，「不方便」并不能命中它 —— 这类错位说法单列。
           "不太方便", "不太行", "去不了", "来不了", "没时间", "没空")

# 「怕自己显得随便」的直接说法
ASD_WORDS = ("太快", "才认识", "刚认识", "不太熟", "不太好吧", "不合适", "慢慢来",
             "再等等", "我朋友在", "我妈在", "那种人", "第一次", "不好意思",
             "孤男寡女", "去家里", "去你家", "不太合适", "太突然")

# 「误读我们的意图」——审问、比较、定性
MISREAD = ("你是不是", "对谁都", "图什么", "只想", "玩玩", "渣", "海王", "油",
           "套路", "认真的吗", "前女友", "多少个", "带过几个", "是不是想",
           "别以为", "你们男人")

BUSY = ("忙", "加班", "出差", "考试", "复习", "开会", "赶项目", "带娃", "家里有事")

# 她在推进之后仍然愿意接话（不是拉黑式冷处理）
WARM_TAIL = ("哈哈", "嘿嘿", "也是", "确实", "好啊", "好吧", "嗯嗯", "可以",
             "那", "我", "你", "笑死", "真的")


def _lines(ctx):
    """把 ["她：…", "我：…"] 拆成 (who, body)。没有前缀的行跟着上一位。"""
    out = []
    for raw in ctx or []:
        s = str(raw or "").strip()
        if not s:
            continue
        m = re.match(r"^(她|我)\s*[:：]\s*(.*)$", s)
        if m:
            out.append((m.group(1), m.group(2).strip()))
        elif out:
            who, body = out[-1]
            out[-1] = (who, (body + " " + s).strip())
    return out


def _push_at(lines):
    """最后一条「我」的推进消息，以及这条对话里她最新的回复。

    回复取「她最近一句」而不是「推进后第一句」：追了一句「那下周呢」之后
    她答的「不太方便」才是这一刻的答复。
    """
    last_her = None
    for who, body in reversed(lines):
        if who == "她":
            last_her = body
            break
    for i in range(len(lines) - 1, -1, -1):
        who, body = lines[i]
        if who != "我" or not PUSH.search(body):
            continue
        reply = last_her
        if reply is None:
            for j in range(i + 1, len(lines)):
                if lines[j][0] == "她":
                    reply = lines[j][1]
                    break
        return i, body, reply
    return None, "", None


def _refusal(reply):
    """她的回复算不算拒。返回 (kind, hits)：hard / soft / deflect / none。"""
    t = reply or ""
    hard = [w for w in HARD_NO if w in t]
    soft = [w for w in SOFT_NO if w in t]
    if hard:
        return "hard", hard
    if soft:
        return "soft", soft
    # 不接、换话题、只给一个语气词 —— 也算「没答应」
    if len(t) <= 4 and not any(w in t for w in ("好", "行", "可以", "几点", "哪")):
        return "deflect", [t]
    if re.match(r"^哈+$|^嘿+$", t):
        return "deflect", [t]
    return "none", []


def _count_refusals(lines, n=8):
    """最近 n 条里她拒了几次（推进之后的拒绝才算）。"""
    tail = lines[-n:]
    # 窗口里必须真的推过（否则她单纯说「今天不行」不算拒我们的推进）；
    # 但一旦推过，之后她每一句拒绝都算——包括对我们追问的拒绝，
    # 「我：那下周呢 / 她：不太方便」正是最典型的第二拒。
    if not any(who == "我" and PUSH.search(body) for who, body in tail):
        return 0
    cnt = 0
    for k, (who, body) in enumerate(tail):
        if who != "她":
            continue
        kind, _ = _refusal(body)
        if kind in ("hard", "soft") and any(x[0] == "我" for x in tail[:k]):
            cnt += 1
    return cnt


def _stage_name(a):
    st = (a or {}).get("stage")
    if isinstance(st, dict):
        return str(st.get("name") or "")
    return str(st or "")


STAGE_IDX = {"初识": 0, "网聊": 1, "暧昧": 2, "约会": 3, "关系": 4, "摩擦": 3}


# ---------------------------------------------------------------- 四类阻力

def _c_asd(reply, kind, lines, a):
    hits = [w for w in ASD_WORDS if w in (reply or "")]
    sc = 0.0
    ev = []
    if kind == "soft":
        sc += 0.35
        ev.append("她是软拒（「%s」），不是硬拒" % (reply or "")[:24])
    if hits:
        sc += 0.25
        ev.append("原话里有「%s」——这是怕自己显得随便，不是对你没兴趣" % hits[0])
    body = len(reply or "")
    if body >= 6 or any(w in (reply or "") for w in WARM_TAIL):
        sc += 0.2
        ev.append("这句还带着话（%d 字），说明她愿意继续聊" % body)
    if (a or {}).get("temp") in ("温", "热"):
        sc += 0.15
        ev.append("温度还是「%s」" % a.get("temp"))
    if (a or {}).get("attract") in ("中", "高"):
        sc += 0.15
        ev.append("吸引是「%s」" % a.get("attract"))
    # 她拿「忙」当理由、又没出现任何「怕显得随便」的说法 —— 这不是 ASD，
    # 是时间问题。不扣这一刀，任何一句长一点的拒绝都会算成 ASD。
    if any(w in (reply or "") for w in BUSY) and not hits:
        sc -= 0.35
    return _cause(
        "asd", "ASD（怕自己显得随便）", sc, ev,
        "她不是不想见，是怕「这么快就答应」在自己或朋友那儿不好解释",
        "常态化安抚并温和问清真实顾虑，绝不讲道理对抗；"
        "把答应成本降到她无需自我解释（顺路/人多/很短）并交还选择权",
        ["行 那先不急着见", "我周末本来也要去那边 顺路", "时间你定 我配合"],
    )


def _c_misread(reply, kind, lines, a):
    hits = [w for w in MISREAD if w in (reply or "")]
    sc = 0.0
    ev = []
    if hits:
        sc += 0.55 + min(0.15, 0.1 * (len(hits) - 1))
        ev.append("她在审你：「%s」" % (reply or "")[:26])
    cold = (a or {}).get("temp") in ("凉", "冷") or (a or {}).get("attract") == "低"
    if hits and cold:
        sc += 0.2
        ev.append("而且温度/吸引跟着掉了——这不是矜持，是定性之后在收")
    if any(w in (reply or "") for w in ("不合适", "看不出来", "你觉得我")):
        sc += 0.15
        ev.append("她在给关系定性，不是在给时间")
    if kind == "hard":
        sc += 0.1
    return _cause(
        "misread", "误区（她误读了我们的意图）", sc, ev,
        "她以为你只想得到某一件事，或者对谁都这样——这时候任何「我不是那种人」都是加分给反方",
        "不辩论、不自证。话变短、事做实，用一致性证明；一句把定位说清楚就停，别解释第二遍",
        ["我这人比较慢", "不是急着要什么 就是聊得来", "你怎么想都行 我不着急证明"],
    )


def _c_stage(reply, kind, lines, a):
    st = _stage_name(a)
    idx = STAGE_IDX.get(st, 1)
    push = ""
    for who, body in reversed(lines):
        if who == "我" and PUSH.search(body):
            push = body
            break
    is_meet = bool(re.search(r"见面|见一面|见个面|出来|约|几点见|订了", push or ""))
    sc = 0.0
    ev = []
    if is_meet and idx <= 1:
        sc += 0.5
        ev.append("现在是「%s」（第 %d 档），你就提了见面" % (st or "网聊", idx + 1))
    if is_meet and "微信" not in (push or ""):
        sc += 0.15
        ev.append("聊天还没换到微信就直接约见面" if "微信" not in (push or "") else "")
    if kind == "soft" and not any(w in (reply or "") for w in ASD_WORDS):
        sc += 0.1
    # 她给的是时间理由、或已经在审你的动机 —— 这次拒绝不是「越级」造成的，
    # 别让阶段把真原因压下去。
    if any(w in (reply or "") for w in BUSY) or any(w in (reply or "") for w in MISREAD):
        sc -= 0.25
    if _count_refusals(lines) >= 2:
        sc -= 0.35
    return _cause(
        "stage", "阶段不够（越级推进）", sc, ev,
        "拒绝不是针对你这个人，是针对「还不到这步」——她自己也知道你们还没到那",
        "退回聊天：先换信息（做什么、在哪、什么时候有空），等阶梯过了第三档再提见面",
        ["你平时几点下班", "周末一般怎么过", "那我先记着 等你有空"],
    )


def _c_tempo(reply, kind, lines, a, when=None):
    hits = [w for w in BUSY if w in (reply or "")]
    sc = 0.0
    ev = []
    if hits:
        sc += 0.7
        ev.append("她给的理由是「%s」——这是时间问题，不是意愿问题" % hits[0])
    w = when or {}
    if w.get("verdict") in ("别发", "等一下"):
        sc += 0.25
        ev.append("时机本身也不对：%s" % (w.get("why") or w.get("verdict")))
    streak = int((a or {}).get("mine_streak") or 0)
    if streak >= 2:
        sc += 0.3
        ev.append("你已经连发 %d 条，她还没回" % streak)
    return _cause(
        "tempo", "节奏/时机不对", sc, ev,
        "她不是拒绝这件事，是这一刻不方便；你连着顶上去，反而会变成压力",
        "换时段、给窗口、别连发；隔一天再出现，用一件具体的小事重新开场",
        ["那先忙 我不打扰", "改天你闲了说一声", "我先去忙了 回头聊"],
    )


def _c_real(reply, kind, lines, a):
    reps = _count_refusals(lines)
    sc = 0.0
    ev = []
    _hard = kind == "hard" or any(k == "hard" for k, _ in (_refusal(b) for w, b in lines if w == "她"))
    if _hard:
        sc += 0.5
        ev.append("她明确说了不（「%s」）" % (reply or "")[:24])
    if reps >= 2:
        # 两次推进两次被挡，比任何单句信号都强：她已经在用行为表态。
        sc += 0.7
        ev.append("最近已经拒了 %d 次" % reps)
    if (a or {}).get("stop_contact"):
        sc += 0.4
        ev.append("判断层已经给出「停止联系」")
    if (a or {}).get("temp") == "冷":
        sc += 0.2
        ev.append("温度是「冷」")
    return _cause(
        "real_no", "真拒（这次就是答案）", sc, ev,
        "连着拒、或者明确说别再来，这不是需要破解的阻力，是她已经做了决定",
        "停。不补救、不解释、不追问、不换号再试；留一句体面的收尾就退出",
        ["明白 那我不打扰了", "祝顺利"],
    )


def _grams(t, n=3):
    t = re.sub(r"[\s，。,.!！?？~～、：:；;\"'“”‘’()（）\[\]【】…—-]+", "", t or "")
    return {t[i:i + n] for i in range(max(0, len(t) - n + 1))}


def _drift(lines, reply, a):
    """她没拒，但也没往我们预期的方向走：降温 / 没接 / 换话题。

    这不是「失败」，是提醒：别继续按原来的剧本往下推。
    """
    if not reply:
        return None
    mine = ""
    for who, body in reversed(lines):
        if who == "我":
            mine = body
            break
    trend = str(((a.get("memory") or {}).get("temp_trend")) or "").lower()
    if trend in ("down", "降温", "降"):
        return {"kind": "降温", "evidence": "温度走势在往下",
                "fix": "别再加热，也别追问；把话缩到一句，留她一个能接的口子"}
    if len(reply) <= 3 and len(mine) >= 6:
        return {"kind": "没接", "evidence": "你那条她只回了「%s」" % reply,
                "fix": "别补第二条。换个具体的事再开口，或者等她主动"}
    if mine and len(mine) >= 8:
        # 我问的是问题、她答的就是答案 —— 用字面重合判「换话题」会全判错。
        if re.search(r"[?？]|吗|呢|几点|什么|怎么|哪个|多少|多久", mine):
            return None
        # 接话的标记词：她在回应，只是没用我的词
        if any(w in reply for w in ("我也", "也是", "我这边", "我们那边", "一样", "确实",
                                    "对啊", "是啊", "真的", "哈哈", "笑死", "懂了")):
            return None
        g1, g2 = _grams(mine), _grams(reply)
        if g1 and g2 and len(g1 & g2) / float(len(g1)) < 0.15:
            return {"kind": "换话题", "evidence": "她没接你那句，自己开了个新话题",
                    "fix": "顺着她新开的话题走，别把上一条硬拉回来"}
    return None


def _cause(key, label, score, evidence, why, fix, lines):
    # 把握不写成 100%：归因是判断，不是证据本身。
    score = max(0.0, min(0.95, round(score, 3)))
    return {
        "key": key,
        "label": label,
        "score": score,
        "evidence": [e for e in evidence if e],
        "why": why,
        "fix": fix,
        "lines": [s for s in lines if len(s) <= 30][:3],
    }


# ---------------------------------------------------------------- 对外

def assess(rec=None, her=None, a=None, when=None):
    """归因。没推进过 / 推进了她也答应了 → pushed=False 或 refused=False，不硬凑原因。"""
    rec = rec or {}
    a = a or {}
    ctx = list(rec.get("ctx") or (a.get("context") or []))
    lines = _lines(ctx)

    # 本轮她那句也可能是回复（ctx 里还没有她这条时）
    if her and (not lines or lines[-1][0] != "她" or lines[-1][1] != her):
        lines = lines + [("她", her)]

    idx, push_text, reply = _push_at(lines)
    if idx is None:
        # 没推微信/见面，也可能「没按预测方向走」——同样要归因。
        return {"pushed": False, "refused": False, "causes": [], "primary": None,
                "drift": _drift(lines, her or "", a), "lines": []}

    kind, hits = _refusal(reply)
    if kind == "none" and reply:
        # 她没直接说「不」，但审你、或者拿忙挡 —— 同样是没答应，得算阻力。
        if any(w in reply for w in MISREAD):
            kind, hits = "deflect", [w for w in MISREAD if w in reply]
        elif any(w in reply for w in BUSY):
            kind, hits = "soft", [w for w in BUSY if w in reply]
    if kind == "none":
        return {
            "pushed": True, "refused": False, "push": push_text, "reply": reply,
            "causes": [], "primary": None,
            "note": "推进过，但她这条没拒（也没明确答应）——先当正常接话，别自己加戏",
            "drift": _drift(lines, reply, a),
            "lines": [],
        }

    cands = [
        _c_asd(reply, kind, lines, a),
        _c_misread(reply, kind, lines, a),
        _c_stage(reply, kind, lines, a),
        _c_tempo(reply, kind, lines, a, when),
        _c_real(reply, kind, lines, a),
    ]
    cands = [c for c in cands if c["score"] > 0]
    cands.sort(key=lambda c: -c["score"])
    if not cands:
        return {"pushed": True, "refused": True, "push": push_text, "reply": reply,
                "causes": [], "primary": None,
                "note": "她拒了，但看不出是哪一类阻力——先别急着换话术，把上文补两条再判",
                "lines": []}

    primary = cands[0]
    secondary = [c for c in cands[1:] if c["score"] >= 0.4]
    stop = primary["key"] == "real_no" or bool(a.get("stop_contact"))
    return {
        "pushed": True,
        "refused": True,
        "push": push_text,
        "reply": reply,
        "refusal": kind,          # hard / soft / deflect
        "causes": cands,
        "primary": primary,
        "secondary": secondary,
        "confidence": round(primary["score"], 3),
        "stop": stop,
        "lines": primary["lines"],
    }


def text_lines(res):
    """给渲染层用的两行：归因 + 调整。判不出来就明说判不出来。"""
    if not res:
        return []
    if not res.get("pushed"):
        dr = res.get("drift") or {}
        if not dr:
            return []
        return ["偏离：%s · %s" % (dr.get("kind"), dr.get("evidence") or ""),
                "调整：" + dr.get("fix")]
    if not res.get("refused"):
        note = res.get("note")
        out = ["归因：" + note] if note else []
        dr = res.get("drift") or {}
        if dr:
            out.append("偏离：%s · %s" % (dr.get("kind"), dr.get("evidence") or ""))
            out.append("调整：" + dr.get("fix"))
        return out
    p = res.get("primary")
    if not p:
        return ["归因：" + (res.get("note") or "判不出是哪一类阻力")]
    out = ["归因：%s（把握 %.0f%%）" % (p["label"], p["score"] * 100)]
    if p.get("evidence"):
        out[0] += " · " + "；".join(p["evidence"][:2])
    sec = res.get("secondary") or []
    if sec:
        out.append("也可能：" + "、".join(
            "%s %.0f%%" % (c["label"], c["score"] * 100) for c in sec[:2]))
    out.append("调整：" + p["fix"])
    if res.get("stop"):
        out.append("停：这次是真拒，不再补救、不再追问")
    return out
