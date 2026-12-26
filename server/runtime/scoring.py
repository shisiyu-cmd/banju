# -*- coding: utf-8 -*-
"""评分：间隔分档、温度先验、吸引先验（看上下文信号）。"""

from __future__ import annotations

import re
from datetime import datetime

import fusion_signals as signals
from runtime.detectors import norm, features
from runtime.lexicon import (EMOTION_WORDS, PROTEST_WORDS, ADVANCE_WORDS,
                             INVEST_WORDS, EMOTION_NEED, D_EMOTION)

def compute_interval(last_ts, now=None):
    """算间隔小时数。

    last_ts 可以是：
      - 'YYYY-MM-DD HH:MM' / 'YYYY-MM-DD HH:MM:SS' / 'YYYY-MM-DD' 字符串
      - **Unix 时间戳（int/float）** —— 实时监听场景直接拿到的是这个

    返回未取整的精确小时数——取整会让 6.02h 变成 6.0h，
    刚好跨过档位边界，导致分档判错。显示时再格式化。
    """
    if not last_ts:
        return None, "未提供时间"

    # 实时监听传进来的是时间戳，直接算，别走 strptime
    if isinstance(last_ts, (int, float)):
        if now is None:
            now_ts = datetime.now().timestamp()
        elif isinstance(now, (int, float)):
            now_ts = now
        else:
            now_ts = now.timestamp()
        # 客户端时钟可能比服务器快（手机时区、手填时间、导入的聊天），
        # 这时 `墙钟 − ts` 是负数，四段会打出「间隔 -5.1 小时」这种不可能的话。
        # 夹到 0：判断块里 abs<0.1 小时不写，等于「刚说完」。
        h = max(0.0, (now_ts - last_ts) / 3600)
        dt = datetime.fromtimestamp(last_ts)
        return h, "距 %s 已 %.1f 小时" % (dt.strftime("%Y-%m-%d %H:%M"), h)

    now = now or datetime.now()
    for fmt in ("%Y-%m-%d %H:%M", "%Y-%m-%d %H:%M:%S", "%Y-%m-%d"):
        try:
            t = datetime.strptime(str(last_ts).strip(), fmt)
            h = (now - t).total_seconds() / 3600
            return h, "距 %s 已 %.1f 小时" % (last_ts, h)
        except ValueError:
            continue
    return None, "时间格式无法解析：%s" % last_ts

def interval_tier(h):
    if h is None:
        return None, "未知"
    if h < 6:
        return "正常", "什么都不说"
    if h <= 24:
        return "偏慢", "判断里点一句「隔了 N 小时」"
    if h <= 72:
        return "冷", "主动提醒「已经隔了一天多」，说明现在发的风险"
    return "凉了", "主动提醒「挂了 N 天」，先判断还值不值得接"

def temp_prior(msg, mtype, f):
    """温度先验（不是最终值，只给模型一个起点和理由）。

    评分依据契约第 3 节：
    - 愿意斗嘴、反驳、抗议 = 高温（冷淡的人不会费劲表达不满）
    - 单字、敷衍 = 低温
    - 表情包、情绪词、字数多 = 升温

    **单条消息判不出「凉」**——凉需要看多条趋势（连续单字、长期已读不回），
    这里最底只给「低」，并提示模型结合上下文确认。
    """
    score = 0
    why = []

    if mtype == "N":
        # 系统消息不是她说的，不参与温度判断
        return "—", ["系统消息，不判温度"]
    if mtype == "E":
        score -= 1
        why.append("单字/敷衍")
    elif mtype in ("A", "D"):
        score += 2
        why.append("%s型（愿意投入情绪）" % mtype)
        if mtype == "D":
            why.append("敢表达不满=不是没兴趣")
    elif mtype == "Q":
        score += 1
        why.append("提问（主动索取互动）")
    elif mtype in ("B", "C"):
        score += 1
        why.append("%s型（主动投入）" % mtype)

    if f["has_protest"]:
        score += 2
        why.append("抗议词：" + "、".join(f["has_protest"][:2]))
    if f["has_emoji"]:
        score += 1
        why.append("有表情包")
    if f["has_emotion"]:
        score += 1
        why.append("情绪词：" + "、".join(f["has_emotion"][:2]))
    if f["core_len"] >= 12:
        score += 1
        why.append("字数多")
    elif f["core_len"] >= 8 and mtype != "E":
        score += 1
        why.append("字数不算少")

    if score >= 2:
        lv = "高"
    elif score >= 1:
        lv = "中"
    else:
        lv = "低"
    return lv, why

def _reply_latency(hist):
    """她回最后一条用了多久（小时）。算不出来就返回 None。

    只算「我说 → 她说」这一种，她连发两条之间的间隔不算反应速度。
    """
    last_her = None
    for h in reversed(hist):
        if h.get("role") == "her" and h.get("ts"):
            last_her = h
            break
    if not last_her:
        return None
    for h in reversed(hist):
        if h is last_her:
            continue
        if h.get("ts") and h["ts"] < last_her["ts"]:
            gap = (last_her["ts"] - h["ts"]) / 3600.0
            return max(0.0, round(gap, 2))
    return None


# 推进门槛：情绪和吸引都要到位。
# 这不是「建议」，是产品规则 —— 情绪凉的时候约人，约一次砸一次。

def attract_prior(msg, mtype, f, hist=None, sig=None):
    """吸引度：看上下文里的投入，不是这一句话的字面。

    证据按「族」算：一族只投一次票，避免同一件事被数三遍
    （连发 + 追问 + 讲私事，说的都是「她在投入」）。
    证据不够就返回「未知」——**未知不等于低**，
    这种情况仍然允许继续往下走，不能因为看不出来就把人劝退。

    返回 (等级, 理由, 证据充分度)。
    """
    if mtype == "N":
        return "—", ["系统消息，不判吸引"], "none"

    sig = sig or signals.extract(hist, current=msg)
    fam, why = signals.attraction_votes(sig, mtype)
    score = sum(fam.values())
    pos = [k for k, v in fam.items() if v > 0]
    neg = [k for k, v in fam.items() if v < 0]

    if not fam:
        why.append("上下文里没有可用的投入信号 → 判不出吸引")
        return "未知", why, "low"
    # 「低」不能只靠总分：她关了话题、但这条本身接得不错时，
    # quality 会把负分拉回来，看起来像「未知」。关话题本身就是信号。
    if "negative" in fam and not ({"quality", "disclose", "plan", "comply"} & set(fam)):
        return "低", why, "medium"
    if score <= -4:
        return "低", why, "medium" if len(neg) >= 2 else "low"
    # 单独一条「明天几点见」是行程确认，不是投入证据；计划要叠上别的族才够「高」
    if "plan" in fam and not neg and (sig.get("plan_strong") or score >= 7):
        return "高", why, "high"
    # 高要「两个证据族 + 7 分」（权重都是 2 的倍数）：
    # invest(4)+quality(3)=7 才算明显投入；replied(2)+quality(3)=5 停在「中」。
    if len(pos) >= 2 and score >= 7:
        return "高", why, "high"
    if score >= 4:
        return "中", why, "medium"
    # 她回了话、只是短/慢，cold 把 replied 抵成 0 —— 这仍是「有来有往」，
    # 不能因为一句「嗯」就退回「未知」。
    if "replied" in fam:
        return "中", why, "medium"
    if ("cold" in fam or "maybe" in fam) and not pos:
        return "低", why, "low"
    return "未知", why, "low"