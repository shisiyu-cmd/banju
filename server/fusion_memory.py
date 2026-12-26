# -*- coding: utf-8 -*-
"""会话记忆：这段关系走到哪了。

记忆分两层，别混为一谈
----------------------
1. **说过什么**（messages / turns）—— 原文和结论，用来还原上下文。
   这一层本来就有，存在 SQLite 里。
2. **状态怎么变的**（本模块）—— 情绪和吸引在最近几轮里的走向。
   只存原文不叫记忆，那叫日志；能从日志里读出「她现在比上次热」才叫记忆。

为什么要单独一层
----------------
判断是「这一条消息 + 上下文」的事，记忆是「这段关系」的事。
混在一起写，规则会越来越长；分开写，判断只吃一个 `memory` 参数就够了。

刻度
----
温度和吸引各自只有三档，映射成数字才能比大小：
    温度  凉 0 / 温 1 / 热 2
    吸引  低 0 / 中 1 / 高 2
「未知」「—」不参与比较 —— 不知道就不猜，这是这个产品一贯的口径。
"""

from __future__ import annotations

TEMP_LEVEL = {"凉": 0, "温": 1, "热": 2}
ATTRACT_LEVEL = {"低": 0, "中": 1, "高": 2}

TREND_WINDOW = 5          # 看最近几轮的走向
HISTORY_TURNS = 20        # 读多少轮历史来算状态


def _sorted_levels(values, scale):
    return [scale[v] for v in values if v in scale]


def trend(values, scale):
    """最近几轮的走向：上升 / 回落 / 持平 / None（说不出来）。"""
    nums = _sorted_levels(values[-TREND_WINDOW:], scale)
    if len(nums) < 2:
        return None
    delta = nums[-1] - nums[0]
    if delta > 0:
        return "上升"
    if delta < 0:
        return "回落"
    return "持平"


def _last_known(values, scale):
    for v in reversed(values):
        if v in scale:
            return v
    return None


def from_turns(turns):
    """把最近几轮结论压成一段状态。

    turns 是 `fusion_web_context.turns()` 的返回（时间正序），
    每条里带 analysis.temp / analysis.attract。
    """
    temps = [((t.get("analysis") or {}).get("temp")) for t in turns]
    attracts = [((t.get("analysis") or {}).get("attract")) for t in turns]

    return {
        "count": len(turns),
        "last_ts": (turns[-1].get("ts") if turns else None),
        "temp": _last_known(temps, TEMP_LEVEL),
        "attract": _last_known(attracts, ATTRACT_LEVEL),
        "temp_trend": trend(temps, TEMP_LEVEL),
        "attract_trend": trend(attracts, ATTRACT_LEVEL),
        "temp_seq": [t for t in temps[-TREND_WINDOW:] if t],
        "attract_seq": [a for a in attracts[-TREND_WINDOW:] if a],
    }


def merge(before, current):
    """把「这一轮」并进「之前的状态」，给界面和判断用。

    current 是这一轮的 judge 结果（含 temp / attract）。
    """
    out = dict(before or {})
    prev_temp = out.get("temp")
    prev_attract = out.get("attract")

    now_temp = current.get("temp")
    now_attract = current.get("attract")

    temp_seq = list(out.get("temp_seq") or []) + ([now_temp] if now_temp else [])
    attract_seq = list(out.get("attract_seq") or []) + ([now_attract] if now_attract else [])

    out.update({
        "count": int(out.get("count") or 0) + 1,
        "temp": now_temp or prev_temp,
        "attract": now_attract or prev_attract,
        "prev_temp": prev_temp,
        "prev_attract": prev_attract,
        "temp_trend": trend(temp_seq, TEMP_LEVEL),
        "attract_trend": trend(attract_seq, ATTRACT_LEVEL),
        "temp_seq": temp_seq[-TREND_WINDOW:],
        "attract_seq": attract_seq[-TREND_WINDOW:],
    })
    out["note"] = describe(out)
    return out


def describe(mem):
    """一句话说清「跟上次比变了没有」。界面和判断块都用这句。"""
    if not mem or not mem.get("count"):
        return ""
    parts = []
    pt, nt = mem.get("prev_temp"), mem.get("temp")
    if pt and nt:
        parts.append("情绪 %s→%s" % (pt, nt) if pt != nt else "情绪维持 %s" % nt)
    elif nt:
        parts.append("情绪 %s" % nt)
    pa, na = mem.get("prev_attract"), mem.get("attract")
    if pa and na and pa != na:
        parts.append("吸引 %s→%s" % (pa, na))
    elif na:
        parts.append("吸引 %s" % na)
    if mem.get("temp_trend") == "回落":
        parts.append("（最近几轮在降温）")
    elif mem.get("temp_trend") == "上升":
        parts.append("（最近几轮在升温）")
    return "，".join(parts)
