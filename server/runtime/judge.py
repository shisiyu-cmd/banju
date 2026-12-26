# -*- coding: utf-8 -*-
"""总判断：把上面几层合成一个结果字典；analyze 是对外入口。"""

from __future__ import annotations

import re

import fusion_config as cfg
import fusion_signals as signals
from runtime.decide import _quick_temp, decide_reply, ctx_needs_reply
from runtime.detectors import (detect_type, detect_stop_contact,
                                detect_correction, detect_shit_test, features, norm)
from runtime.scoring import (compute_interval, interval_tier, temp_prior,
                             attract_prior)
from runtime.gate import advance_gate

def judge(she, last_ts=None, now=None, prev=None, hist=None):
    m = norm(she)
    mtype, type_why = detect_type(m, prev=prev)
    f = features(m)
    hours, interval_desc = compute_interval(last_ts, now)
    tier, tier_action = interval_tier(hours)
    # 上下文信号只抽一次：温度、吸引、判断块用的是同一份
    sig = signals.extract(hist, current=m)
    t_lv, t_why, t_resp, t_arousal = signals.temperature(sig, mtype, m)
    a_lv, a_why, a_evidence = attract_prior(m, mtype, f, hist, sig)

    # 规则能定性时不让模型推翻它：这个分类器 cv_acc 只有 55%，
    # 让它覆盖规则等于把「凉」洗成「温」。模型只在规则没证据时补空。
    if cfg.USE_AFFECT:
        try:
            from runtime import affect_clf
            if t_lv == "温" and t_resp == 0 and t_arousal == 0:
                mt, pt = affect_clf.predict("temp", m, sig)
                if mt:
                    t_lv, t_why = mt, ["模型按判据判断（%.2f）" % pt]
            if a_lv == "未知":
                ma, pa = affect_clf.predict("attract", m, sig)
                if ma:
                    a_lv = ma
                    a_why = ["模型按判据判断（%.2f）" % pa]
                    a_evidence = "medium"
        except Exception:
            pass

    # ---- P0/P1 独立标记（不推翻 A–E/Q 分类，只是并列字段）----
    stop, stop_hit = detect_stop_contact(m)
    corr, corr_hit = detect_correction(m)

    # 停联信号优先级最高：一旦命中，后面所有推进类建议都要被阻止
    if stop:
        mtype = "X"

    # 废测检测独立于类型判断：它和温度/吸引是两个维度，
# 同一条消息可以既是 E 型（单字「滚」）又是核弹级废测。
    # 只有 N 型（系统消息）不测。
    shit = None
    if mtype != "N":
        shit = detect_shit_test(m)

    return {
        "she": m,
        "type": mtype,
        "type_reason": type_why,
        # 置信度：命中了具体规则 = high；落到兜底 = low（这时模型该说「看不准」）
        "confidence": "low" if any("无明显特征" in x for x in type_why) else "high",
        # N 型是系统消息，整条判断都无意义，调用方应直接跳过
        "usable": mtype != "N",
        # 间隔是确定值
        "interval_hours": hours,
        "interval_desc": interval_desc,
        "interval_tier": tier,
        "interval_action": tier_action,
        # 温度和吸引是先验，必须由模型结合上下文确认
        "temp_prior": t_lv,
        "temp_reason": t_why,
        "temp_resp": t_resp,
        "temp_arousal": t_arousal,
        "attract_prior": a_lv,
        "attract_reason": a_why,
        "features": f,
        # 交给模型注意的点
        "cautions": build_cautions(mtype, f, tier),
        # 废物测试（None 表示没检测到）
        "shit_test": shit,
        # ---- P0/P1 新增字段 ----
        # 明确要求停止联系。true 时禁止任何「继续联系/延展/约见」的建议
        "stop_contact": stop,
        "stop_contact_reason": stop_hit,
        # 消息功能：correction（纠正事实）/ None
        "message_function": "correction" if corr else None,
        "correction_reason": corr_hit,
        # 吸引证据充分度：low / medium / none
        "attract_evidence": a_evidence,
        # 原始信号：性格画像要用（signals 那份是给路由的布尔快照，维度不够）
        "sig": sig,
        # 画像用的窗口聚合（最近 6 条她的消息 + 当前这条）
        "persona_sig": signals.aggregate_window(hist, sig),
    }

def build_cautions(mtype, f, tier):
    out = []
    if mtype == "X":
        out.append("**明确要求停止联系**：不回、不解释、不延展、不约见。"
                   "【下一步】只能是「不再联系」，不能有任何「过几天再发」的内容")
        return out
    if mtype == "N":
        out.append("这是系统消息（加好友/撤回/拍一拍），不是她说的，不用分析，让用户贴她的原话")
        return out
    if mtype == "D":
        out.append("D 型：认真回一句，不加玩笑、不加问句、不解释")
    if mtype == "A":
        out.append("A 型：可以顶，但顶完一句就停")
    if mtype == "E":
        out.append("E 型：不追、不补场、不问「怎么不回」")
    if mtype == "C":
        out.append("C 型：给具体肯定，不说空泛评价")
    if mtype == "B":
        out.append("B 型：接住并延展一句，不要只回「嗯」")
    if mtype == "Q":
        out.append("Q 型：先答她的具体问题，再留一句钩子；不要给空泛评价，不要反问回去")
    if f["has_protest"]:
        out.append("有抗议词：先接情绪，别推进")
    if tier in ("冷", "凉了"):
        out.append("间隔%s：不要提「怎么不回」，用具体新信息轻起话头" % tier)
    return out

def build_correction_note():
    return ("这是**纠正类消息**：先更新事实（她改口了什么），再决定要不要回。"
            "不要当成话题延展或好感表达。")

def analyze(message, context=None, last_activity=None, now=None, hist=None):
    """一个入口出全部结论。

    参数
    ----
    message       : 她这一条的原话
    context       : 同一会话里更早的几句（旧→新），只用她说的
    last_activity : 上次互动时间，字符串或 Unix 时间戳；None 表示不知道
    hist          : 最近对话 [{"role", "text", "ts"}]，给吸引度看「回得快不快」

    返回
    ----
    dict，含 type/tier/temp/attract/stop_contact/message_function/shit_test/
    cautions/reply{should,label,reason}/signals（给路由用的布尔快照）
    """
    ctx = [str(x) for x in (context or []) if str(x).strip()]
    # 上一句：类型判断现在不看它，但接口已经通了（接梗类规则将来要用）
    prev = ctx[-1] if ctx else None
    out = judge(message, last_activity, now, prev=prev, hist=hist)
    # detect_shit_test 返回的是元组 (kind, 名称, 处理要点)。
    # 上层（路由、四段输出、JSON）都按 dict 用，所以在这里一次性归一，
    # 不要指望每个调用方都记得拆元组 —— 那正是丢字段的开始。
    st = out.get("shit_test")
    if isinstance(st, (list, tuple)) and len(st) >= 3:
        out["shit_test"] = {"kind": st[0], "label": st[1], "tip": st[2]}
    elif not st:
        out["shit_test"] = None
    temp = _quick_temp(out) if out["type"] not in ("N",) else "—"
    merged = dict(out, context=ctx, temp=temp, tier=out["interval_tier"])

    # X 型是 stop_contact 覆盖出来的，原始规则理由还停在「无明显特征」，
    # 直接透出去会显示成「兜底」，看起来像是没判准，其实是最确定的结论。
    confidence = out["confidence"]
    type_reason = list(out["type_reason"])
    if out.get("stop_contact"):
        confidence = "high"
        type_reason = ["它要求停止联系：" + str(out.get("stop_contact_reason") or "")]

    should, label, reason = decide_reply(merged, ctx)

    # 「哦」有两种：真收尾，和闹脾气等你反应。
    # 前者该收束，后者该接情绪 —— 路由必须分清，否则给的是「修复」类提示，
    # 而她要的只是你回应一句。
    ctx_hold = out["type"] == "E" and ctx_needs_reply(ctx)

    signals = {
        "stop_contact": bool(out.get("stop_contact")),
        "correction": out.get("message_function") == "correction",
        "shit_test": bool(out.get("shit_test")),
        "protest": bool((out.get("features") or {}).get("has_protest")),
        "emotion_word": bool((out.get("features") or {}).get("has_emotion")),
        "emotional_need": bool((out.get("features") or {}).get("emotional_need")),
        "advance": bool((out.get("features") or {}).get("has_advance")),
        "invest": bool((out.get("features") or {}).get("has_invest")),
        "cold": out.get("interval_tier") in ("冷", "凉了"),
        "closing": out.get("type") == "E" and not ctx_hold,
        "ctx_hold": ctx_hold,
        "noise": out.get("type") == "N",
        "question": out.get("type") == "Q",
        "serious": out.get("type") == "D",
        "banter": out.get("type") == "A",
        "share": out.get("type") == "B",
        "seek_approval": out.get("type") == "C",
    }

    return {
        "type": out["type"],
        "type_reason": type_reason,
        "confidence": confidence,
        "usable": out["usable"],
        "interval_hours": out["interval_hours"],
        "interval_desc": out["interval_desc"],
        "tier": out["interval_tier"],
        "tier_action": out["interval_action"],
        "temp": temp,
        "temp_prior": out["temp_prior"],
        "temp_reason": out["temp_reason"],
        "temp_resp": out["temp_resp"],
        "temp_arousal": out["temp_arousal"],
        "attract": out["attract_prior"],
        "attract_reason": out["attract_reason"],
        "attract_evidence": out["attract_evidence"],
        "stop_contact": out["stop_contact"],
        "stop_contact_reason": out["stop_contact_reason"],
        "message_function": out["message_function"],
        "correction_reason": out["correction_reason"],
        "shit_test": out["shit_test"],
        "features": out["features"],
        # 原始信号：性格画像要用（下面那份 signals 是给路由的布尔快照，维度不够）
        "sig": out.get("sig") or {},
        "cautions": out["cautions"],
        "reply": {"should": should, "label": label, "reason": reason},
        "signals": signals,
        "text": out["she"],
    }