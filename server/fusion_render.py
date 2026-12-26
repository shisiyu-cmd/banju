# -*- coding: utf-8 -*-
"""渲染：把「判断结果」变成四段给人看的话。

为什么要单独一层
----------------
`fusion_pipeline` 是编排（拿数据、调模型、落库），`fusion_runtime` 是判断
（纯规则），而「怎么把结论写成四段」是**展示**。三件事混在一个文件里的时候，
改一句文案要翻三百行找位置，测试也只能整条链跑。

这一层是纯函数：进来的是 dict，出去的也是 dict/字符串，不读写文件、不发网络。
所以可以直接拿一个假的分析结果测文案，不用起服务、不用等模型。

契约
----
四段，**多一段都算违约**（见 skill 的 output.md）：
    判断 / 回不回 / 怎么回 / 下一步
"""

from __future__ import annotations

import fusion_clarify as clarify
import fusion_ladder as ladder
import fusion_when as when
import fusion_steps as steps
import fusion_refusal as refusal
import fusion_repeat as repeat
import fusion_slope as slope

HARD_CAP = 30
HARD_RULES_TMPL = (
    "主话术 ≤{cap} 字{tip}；不用问号；不用 。！～ 结尾；备选 ≥1 条且不同质；"
    "不许写没提过的地点/数字/经历；判不回就不写话术"
)


def _suggest_chars(a):
    """她这句的字数对应的「更自然」长度（引擎 script_cap），只作建议，不当硬线。"""
    try:
        import fusion_model as model
        n = len(str((a or {}).get("text") or "").strip())
        return int(model.script_cap(n))
    except Exception:  # noqa: BLE001
        return None


def hard_rules(cap=None, suggest=None):
    """硬约束那行：30 字是硬上限（用户口径），她的字数只决定「建议多长」。"""
    cap = int(cap or HARD_CAP)
    tip = ""
    if suggest and int(suggest) < cap:
        tip = "（她这句字少，建议 ≤%d）" % int(suggest)
    return HARD_RULES_TMPL.format(cap=cap, tip=tip)


HARD_RULES = hard_rules()
import fusion_meet as meet
import fusion_risk as risk
import fusion_stage as stage_mod
import fusion_knowledge as kb

SCENE_NAMES = None


def scene_name(s):
    global SCENE_NAMES
    if SCENE_NAMES is None:
        SCENE_NAMES = kb.scenes()
    return SCENE_NAMES.get(s, s)


def _stage_name(a):
    """当前阶段名。判不出来就返回空串（当成「不知道」，按可邀约处理）。"""
    st = a.get("stage")
    if isinstance(st, dict) and st.get("name"):
        return str(st.get("name"))
    try:
        sig = a.get("sig") or a.get("signals") or {}
        ctx_len = len(a.get("context") or a.get("ctx") or [])
        return str(stage_mod.detect(sig, ctx_len)[0] or "")
    except Exception:
        return ""


def _no_invite(a):
    """阶段还在初识/网聊时，不在这句里塞邀约。

    口径和 fusion_meet.meet_hint 一致：网聊阶段的目标是把信息换清楚，
    不是约见面。以前 next_step 无条件叫人「给时间+地点」，和 meet 的
    结论打架，用户按这个发出去就是砸。
    """
    return _stage_name(a) in ("初识", "网聊")


def _next_step(a, routed, scripts, selected, gate=None):
    """【下一步】。

    产品规则（用户定的）：**情绪和吸引都到位才允许「转下一步」**。
    以前只要有「她主动推进」的信号就叫人去约，结果情绪凉、吸引没建立的时候
    约一次砸一次。现在门槛不过就只维持，不约、不追问。

    顺序是有讲究的：硬约束（停联/不回/废测/纠错/D 型认真说事）永远优先，
    门槛只管「能不能往前推」，不能推翻这些。
    """
    if a.get("stop_contact"):
        return "不再联系。她已经明确要求停止，不做追问、不解释、不约见"
    if not (a.get("reply") or {}).get("should"):
        tier = a.get("tier")
        if tier in ("冷", "凉了"):
            return "不回。等她主动；这期间不要再发消息，也别看她有没有已读"
        if a.get("type") == "E":
            return "不回。她已经收尾，接下去只会越聊越硬"
        return "不回。等她主动给新信息，你再接"

    st = a.get("shit_test") or {}
    if st.get("kind"):
        return "这句是试探，正常回一句就好，不解释、不自证"
    if a.get("message_function") == "correction":
        return "先把事实改成她的版本，再只回一句确认，不展开"
    # 她在认真说不舒服的事：此刻推进是最坏的选择，门槛再高也先接住
    if a.get("type") == "D":
        return "回完这件事就结束，不追问、不顺势约，等她缓过来"

    gate = gate or a.get("gate") or {}
    sig = a.get("signals") or {}
    wants_advance = bool(sig.get("advance"))
    tier = a.get("tier")
    mtype = a.get("type")

    # ---- 上一轮推了微信/见面、她没接：归因由外层 next_step 统一插 ----
    # 这里只处理「真拒」的早退，因为结论本身就要换掉。
    _rf = a.get("refusal") or {}
    if _rf.get("stop"):
        return "不推了。她已经拒了不止一次，这次就是答案"

    # ---- 门槛没过：只维持，不推进 ----
    if not gate.get("advance", True):
        missing = gate.get("missing") or []
        step_back = "先别约：她现在的投入偏低，这轮把话题聊到她愿意多说一点"
        if "吸引" in missing and "情绪" in missing:
            step_back = "先别推：情绪和吸引都还没到，这轮只把话接好，不约、不追问"
        elif "情绪" in missing:
            step_back = "先别推：她现在情绪不在状态，接住就好，别加码"
        if tier == "冷":
            return step_back + "。而且隔了一天多，先别急着发"
        if tier == "凉了":
            return step_back + "。隔了几天，别提旧话题"
        return step_back

    # ---- 门槛过了：可以往下走一步 ----
    can_invite = not _no_invite(a)
    unknown = gate.get("unknown") or []
    if unknown and not wants_advance:
        # 看不清她的投入，但也没到该停的程度：给一个**小而具体**的动作
        if mtype == "Q":
            if not can_invite:
                return "先答她的问题，答完就停：阶段还在网聊，这轮不约"
            return "先答她的问题，顺势补一句轻的邀约（别定死时间）"
        if mtype in ("A", "C"):
            if not can_invite:
                return "接住这句，回一句就停：阶段还在网聊，先不抛由头"
            return "接住这句，顺手抛一个没有压力的由头（下周有空一起吃点东西）"
        if not can_invite:
            return "接住这句就好：阶段还在网聊，这轮只聊她的事"
        return "可以往前半步：给一个低压力的由头，别一次约死"

    if wants_advance:
        if not can_invite:
            return "她这句在往前推，接住就好：阶段还在网聊，这轮别定时间地点"
        return "把时间和地点定下来，两句话内说完，别再讨论"
    if mtype == "Q":
        if not can_invite:
            return "答完她的问题，答完就停：阶段还在网聊，不急着约"
        return "答完她的问题，顺势给一个具体的下一步（时间或地点）"
    if mtype == "A":
        if not can_invite:
            return "接住这个梗，回一句就停：阶段还在网聊，别急着约"
        return "接住这个梗，再带一句具体的邀约，别停在斗嘴"
    if mtype == "B":
        if not can_invite:
            return "接住她说的那件事，补一句你自己的：阶段还在网聊，这轮不约"
        return "接住她说的那件事，再给一个具体的小邀约（时间 + 地点）"
    if tier == "冷":
        return "可以往前走一步，但先发这一条就停，等她的反应"
    if not can_invite:
        return "可以往下走半步：把话题聊到共同点上，这轮先不约"
    return "可以往下走：给一个具体的小邀约（时间 + 地点），别停在闲聊"


def judgment_block(a, routed, selected, gate=None):
    """【判断】：温度、吸引、已知/推测/未知。

    这里只写有证据的东西。单条消息判不出吸引就写「未知」，
    不为了填满字段硬给一个「中」—— 错的判断比空着的字段更误导。
    """
    ev = selected.get("k_evidence") or {}
    known, guess, unknown = [], [], []

    if a.get("type"):
        # 「兜底」是工程词，用户看不懂。改成说人话：
        # 没看出信号时说明「按分享处理」，并提示补上下文能提高判断。
        if a.get("confidence") == "high":
            known.append("%s 型（规则命中）" % a["type"])
        else:
            known.append("%s 型（没看出明确信号，按分享处理）" % a["type"])
    # 间隔不到 6 分钟就不写：「间隔 0.0 小时」比不写更吵，而且这一行对判断没有贡献。
    if a.get("interval_hours") is not None and abs(a["interval_hours"]) >= 0.1:
        known.append("间隔 %.1f 小时" % a["interval_hours"])
    if a.get("stop_contact"):
        known.append("她要求停止联系")
    if a.get("message_function") == "correction":
        known.append("她在纠正事实")
    st = a.get("shit_test") or {}
    if st.get("kind"):
        known.append("废测：%s" % (st.get("label") or st.get("kind")))
    if a.get("attract_evidence") == "low":
        unknown.append("吸引（只有时间/地点信息，证据不足）")
    if a.get("temp_prior") == "—":
        unknown.append("温度（系统消息不判）")
    # 账本：这一轮之前各自说了几条、她问过几次。
    # 单条判断看不出「她是不是一直在接」，条数是最便宜的证据。
    _sig = a.get("sig") or {}
    def _n(key):
        v = _sig.get(key)
        if isinstance(v, bool):
            return 1 if v else 0
        if isinstance(v, (list, tuple)):
            return len(v)
        try:
            return int(v or 0)
        except (TypeError, ValueError):
            return 0
    # 上下文里显式写了「她：」「我：」时，按行数补一份账本（信号层只统计 hist，
    # 有些入口拿不到 hist，但上下文行数是看得见的）。
    _ctx = a.get("context") or []
    _her_ctx = sum(1 for x in _ctx if str(x).startswith("她"))
    _my_ctx = sum(1 for x in _ctx if str(x).startswith("我"))
    _her_n = _n("her_count") or _her_ctx
    _my_n = _n("my_count") or _my_ctx
    if _her_n or _my_n:
        known.append("账本 我 %d 条 / 她 %d 条 · 她提问 %d 次" % (
            _my_n, _her_n, _n("questions")))
    if ev.get("count"):
        guess.append("方法论命中 " + "、".join(x["name"] for x in ev.get("scenes") or []))
    if not unknown:
        unknown.append("她对你的整体态度（单条判不出）")

    temp_txt = a.get("temp") or "—"
    if temp_txt != "—" and (a.get("temp_resp") or a.get("temp_arousal")):
        temp_txt = "%s（回应 %d · 情绪 %d）" % (
            temp_txt, a.get("temp_resp") or 0, a.get("temp_arousal") or 0)

    body = "温度：%s。吸引：%s。已知：%s；推测：%s；未知：%s" % (
        temp_txt,
        a.get("attract") or "—",
        "、".join(known) or "—",
        "、".join(guess) or "—",
        "、".join(unknown) or "—",
    )
    # 有记忆就把「跟上次比」补上：单条看不出趋势，趋势比单点有用。
    mem = a.get("memory") or {}
    if mem.get("note") and mem.get("count", 0) > 1:
        body += "。这段：%s（第 %d 轮）" % (mem["note"], mem["count"])
    return body


def assemble(a, routed, selected, gen, gate=None):
    """四段输出。多一段都是违约。"""
    blocks = []
    blocks.append(("判断", judgment_block(a, routed, selected, gate)))
    label = (a.get("reply") or {}).get("label") or "不回"
    blocks.append(("回不回", label))

    scripts = (gen or {}).get("scripts") or []
    if scripts:
        body = "主：" + scripts[0]
        if len(scripts) > 1:
            body += "\n备选：" + scripts[1]
        blocks.append(("怎么回", body))
    elif (a.get("reply") or {}).get("should"):
        # 「模型不可用」和「模型写得不合格」要分开说：
        # 前者是配置问题，用户自己能修；后者是概率问题，换一次可能就好了。
        if (gen or {}).get("error") and not (gen or {}).get("usage"):
            blocks.append(("怎么回", "没有可用的模型，这一轮不生成话术"))
        elif (gen or {}).get("error"):
            blocks.append(("怎么回", "模型调用失败（%s），别硬发" % gen["error"][:40]))
        else:
            blocks.append(("怎么回", "这次没生成出合格的一句，别硬发"))
    else:
        blocks.append(("怎么回", "不回，不用写"))

    step = next_step(a, routed, scripts, selected, gate)
    # 阶梯与本档能说什么：skill 的 stage / speech 两段，网站以前只给一句动作，
    # 用户看不出「还差什么才能往前走」，也不知道这一档哪些话不能说。
    _stage = (a.get("stage") or {}) if isinstance(a.get("stage"), dict) else {}
    _sname = _stage.get("name") or (a.get("stage") if isinstance(a.get("stage"), str) else "")
    if _sname:
        _rd = 0
        try:
            _rd = meet.readiness(a.get("text") or "", a.get("sig") or {}, a.get("temp"), a.get("attract"))
        except Exception:
            _rd = 0
        _sig2 = dict(a.get("sig") or {})
        _ctx2 = a.get("context") or []
        _her2 = sum(1 for x in _ctx2 if str(x).startswith("她"))
        _my2 = sum(1 for x in _ctx2 if str(x).startswith("我"))
        if not _sig2.get("her_count") and _her2:
            _sig2["her_count"] = _her2
        if not _sig2.get("my_count") and _my2:
            _sig2["my_count"] = _my2
        _lad = ladder.ladder(
            _sname, _sig2, a.get("temp"),
            readiness=_rd,
            met=bool((a.get("memory") or {}).get("met")),
            confident=bool(_stage.get("confident", True)),
        )
        if _lad:
            step = step + "\n" + _lad["text"]
        _sp = ladder.speech(_sname)
        if _sp:
            step = step + "\n" + _sp
        _mv = (routed or {}).get("move") or {}
        # 主体优先用 v23 的开话题判断（它看过阶段、连发、她这条是不是收尾）；
        # routed.move 是「按场景该做什么」，只有门槛放行时才配跟一句动作，
        # 否则会出现「这一档别约见面」和「直接给时间地点」同屏打架。
        _sub = (a.get("open") or {}).get("subject") or {}
        if _sub.get("advice"):
            step = step + "\n主体：" + str(_sub["advice"]) + "——" + str(_sub.get("why") or "")
        elif _mv.get("do"):
            step = step + "\n主体：" + str(_mv.get("name") or "接她的") + "——" + str(_mv["do"])
        _stg_v = a.get("stage")
        _stg_n = str((_stg_v or {}).get("name") if isinstance(_stg_v, dict) else (_stg_v or ""))
        _mv_name = str(_mv.get("name") or "")
        # 邀约类动作（名字里带时间/地点/约/见）受阶段闸门管：阶段不到约会不放行，
        # 否则「初识」阶段会同时出现「别说见面」和「直接给时间地点」。
        _invite = any(k in _mv_name for k in ("时间", "地点", "约", "见"))
        _stage_ok = (not _invite) or (steps.STAGE_IDX.get(_stg_n, 0) >= 3)
        if _mv.get("do") and (a.get("gate") or {}).get("advance") and _stage_ok:
            step = step + "\n这一轮动作：" + (_mv_name or "接她的") + "——" + str(_mv["do"])
        _wh = a.get("when_line") or when.line()
        if _wh:
            step = step + "\n" + _wh
        _st = a.get("steps") or {}
        _turns = _st.get("turns") or []
        if _turns:
            _t1 = _turns[0]
            step = step + "\n剧本：" + ("可以推" if _st.get("ok") else "先别推") + \
                " · 第 1 步 " + str(_t1.get("目标") or "") + \
                "（" + str(_t1.get("动作") or "") + "）"
        _rp = repeat.worst(scripts or [], {"ctx": (a.get("context") or [])})
        if _rp:
            step = step + "\n重复：" + _rp["line"]
        # 走势只在算得出曲线分时才写：段数不够时写「没有会话记录」纯属噪音。
        _sl = a.get("slope") or {}
        if _sl.get("level") is not None:
            step = step + "\n走势：" + slope.line(_sl)
        _mts = (routed or {}).get("mentor") or []
        if _mts:
            _m0 = _mts[0]
            step = step + "\n打法：[" + str(_m0.get("id")) + "] " + str(_m0.get("when")) + " → " + str(_m0.get("do"))
        step = step + "\n硬约束：" + hard_rules(HARD_CAP, _suggest_chars(a))
    # 关系事实（见过面没有、认识多久）文本里常常没有；缺了它结论会反过来，
    # 所以宁可多问一句，也只问一句。
    try:
        ctx_len = int((a.get("memory") or {}).get("count") or 0) - 1
    except Exception:
        ctx_len = 0
    q = clarify.ask(a, routed, a.get("memory") or {}, max(0, ctx_len))
    if q:
        step = step + "\n还差一句：" + q
    rk = risk.assess(scripts, a, a.get("context")) if scripts else None
    if rk:
        step = step + "\n风险：" + rk["text"]
    blocks.append(("下一步", step))

    lines = ["【%s】%s" % (k, v) for k, v in blocks]
    return "\n".join(lines), blocks


def gate_summary(gate):
    """给界面用的一行：情绪✓ 吸引✗ → 先稳住。"""
    if not gate:
        return ""
    ok = lambda v: "✓" if v else "✗"
    return "情绪 %s · 吸引 %s · %s" % (
        ok(gate.get("temp_ok")), ok(gate.get("attract_ok")),
        "可以推进" if gate.get("advance") else "先稳住",
    )

def next_step(a, routed, scripts, selected, gate=None):
    """【下一步】+ 上一轮被拒的归因。

    归因（ASD / 误区 / 阶段 / 节奏 / 真拒）插在结论第一行之后：先给结论，
    再给为什么，最后才是这一句怎么调 —— 顺序反了会像在讲道理。
    """
    out = _next_step(a, routed, scripts, selected, gate)
    rf = a.get("refusal") or {}
    if not (rf.get("refused") or rf.get("drift")):
        return out
    try:
        lines = refusal.text_lines(rf)
    except Exception:  # noqa: BLE001
        lines = []
    if not lines:
        return out
    head, _, tail = out.partition("\n")
    return head + "".join("\n" + x for x in lines) + ("\n" + tail if tail else "")
