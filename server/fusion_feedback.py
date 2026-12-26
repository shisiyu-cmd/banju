# -*- coding: utf-8 -*-
"""规则反馈：哪条做法真的被用上了。

为什么需要
----------
1233 条做法是从 475 万字里蒸馏出来的，质量参差。
但「哪条好用」不该由我拍脑袋排序 —— 用户点了「复制」就是采纳，
点了「换个说法」就是不采纳。这两个信号已经天然存在，收下来就行。

权重怎么算
----------
贝叶斯平滑后的采纳率，映射到 [0.7, 1.4]：
    没数据 → 1.0（不惩罚新规则）
    一直采纳 → 趋近 1.4
    一直被换掉 → 趋近 0.7
不做成 0 是因为：被换掉可能是这条不适用，不是这条错。
"""

from __future__ import annotations

import io
import json
import os
import threading

PATH = os.path.join(os.path.dirname(__file__), "..", "data", "runtime",
                    "mentor_feedback.json")
_LOCK = threading.Lock()
_CACHE = None

PRIOR = 2.0          # 先验强度：等价于「先看 2 次中性样本」
MIN_W, MAX_W = 0.7, 1.4


def _load():
    global _CACHE
    if _CACHE is not None:
        return _CACHE
    try:
        _CACHE = json.load(io.open(PATH, encoding="utf-8"))
    except Exception:
        _CACHE = {}
    return _CACHE


def _save(data):
    os.makedirs(os.path.dirname(PATH), exist_ok=True)
    tmp = PATH + ".tmp"
    with io.open(tmp, "w", encoding="utf-8", newline="\n") as f:
        json.dump(data, f, ensure_ascii=False, indent=1)
    os.replace(tmp, PATH)


def bump(rule_ids, kind):
    """记录一次曝光结果。kind: shown / copied / retried。"""
    if not rule_ids:
        return 0
    with _LOCK:
        data = _load()
        for rid in rule_ids:
            rid = str(rid or "").strip()
            if not rid:
                continue
            rec = data.setdefault(rid, {"shown": 0, "copied": 0, "retried": 0})
            if kind in rec:
                rec[kind] += 1
        _save(data)
    return len(rule_ids)


def weight(rule_id):
    """这条做法该加多少分（0.7 ~ 1.4）。"""
    rec = _load().get(str(rule_id or ""))
    if not rec:
        return 1.0
    copied = rec.get("copied", 0)
    retried = rec.get("retried", 0)
    total = copied + retried + PRIOR
    rate = (copied + PRIOR / 2) / total          # 平滑后的采纳率
    # rate ∈ (0,1) → [MIN_W, MAX_W]
    return round(MIN_W + (MAX_W - MIN_W) * rate, 3)


def stats():
    data = _load()
    return {
        "rules": len(data),
        "copied": sum(v.get("copied", 0) for v in data.values()),
        "retried": sum(v.get("retried", 0) for v in data.values()),
    }
