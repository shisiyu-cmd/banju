# -*- coding: utf-8 -*-
"""温度 / 吸引的运行时推理（纯 Python）。

权重来自 experiments/train/train_affect_v2.py：
    文本 1–3 gram 的系数 + 24 维行为信号的系数 + 截距 → softmax

和手写规则的关系
----------------
**模型不是替换规则，是在有把握时才接管。**
置信度低于阈值（默认 0.42）就返回 None，调用方继续用原来的启发式 ——
因为相对原来的「吸引 94% 未知、温度 73% 温」，一个没把握的模型结论并不更好。
"""

from __future__ import annotations

import io
import json
import math
import os
import re
import threading

PATH = os.path.join(os.path.dirname(__file__), "..", "..", "data", "models",
                    "affect_clf.json")
_LOCK = threading.Lock()
_MODEL = None
_TRIED = False
MIN_PROB = 0.42


def _load():
    global _MODEL, _TRIED
    if _TRIED:
        return _MODEL
    with _LOCK:
        if _TRIED:
            return _MODEL
        _TRIED = True
        try:
            _MODEL = json.load(io.open(PATH, encoding="utf-8"))
        except Exception:
            _MODEL = None
    return _MODEL


def available():
    return bool(_load())


def _grams(text):
    s = (text or "").strip().lower()
    s = re.sub(r"\[[^\]]{1,6}\]", " [表情] ", s)
    s = re.sub(r"[\s，。！？、,.!?~～;；:：\"'“”‘’()（）]+", " ", s).strip()
    core = re.sub(r"[\s]", "", s)
    s = s.replace(" ", "_")
    counts = {}
    for n in (1, 2, 3):
        for i in range(len(s) - n + 1):
            g = s[i:i + n]
            if g.strip("_"):
                counts["g:" + g] = counts.get("g:" + g, 0) + 1
    core_len = len(core)
    flags = {
        "f:LEN<=2": core_len <= 2,
        "f:LEN<=6": core_len <= 6,
        "f:LEN>=15": core_len >= 15,
        "f:HAS_Q": bool(re.search(r"？|\?|吗|呢", s)),
        "f:HAS_EMOJI": "[表情]" in s,
        "f:PURE_LAUGH": bool(re.fullmatch(r"[哈h笑]+", core)) if core else False,
    }
    for k, v in flags.items():
        if v:
            counts[k] = 1
    return counts, core_len, s


def signal_vector(sig, her):
    """24 维行为信号，顺序必须与训练脚本 SIGNALS 一致。

    第二档把第一档新算出来的回应度特征（responded/answered/quoted/
    asked_back/elaborated/repair/latency_ratio/cur_*）也喂给模型，
    它才可能认出「关键词没覆盖、但确实在接话」的说法。
    """
    sig = sig or {}

    def num(k, default=0.0):
        v = sig.get(k)
        return float(v) if isinstance(v, (int, float)) else float(default)

    def cnt(k):
        v = sig.get(k)
        return float(len(v)) if isinstance(v, (list, tuple)) else float(v or 0)

    return [
        num("her_count"),
        num("my_count"),
        num("double_text"),
        num("questions"),
        num("short_replies"),
        cnt("plans"),
        cnt("disclose"),
        cnt("withdraw"),
        cnt("horsemen"),
        num("latency_median_h", 2.0),
        num("latency_last_h", 2.0),
        float(len(her or "")),
        1.0 if num("questions") > 0 else 0.0,
        1.0 if num("cur_emoji") > 0 else 0.0,
        num("responded"),
        num("answered"),
        num("quoted"),
        num("asked_back"),
        num("elaborated"),
        num("repair"),
        num("latency_ratio", 1.0),
        num("cur_core_len"),
        num("cur_emoji"),
        num("cur_exclaim"),
    ]


def predict(kind, her, sig=None):
    """返回 (标签, 置信度) 或 (None, 0.0)。

    kind: "temp" 或 "attract"
    """
    m = _load()
    if not m or kind not in (m.get("models") or {}):
        return None, 0.0
    spec = m["models"][kind]
    classes = spec["classes"]
    text_coef = spec["text_coef"]
    signal_coef = spec["signal_coef"]
    intercept = spec["intercept"]

    # 文本特征表（训练导出时按列顺序存的）
    feats = m.get("features") or []
    index = {f: i for i, f in enumerate(feats)}

    counts, _, _ = _grams(her)
    logits = list(intercept)
    for k, c in counts.items():
        i = index.get(k)
        if i is None:
            continue
        for row_i in range(len(classes)):
            logits[row_i] += text_coef[row_i][i] * c

    sv = signal_vector(sig, her)
    for j, v in enumerate(sv):
        if v == 0:
            continue
        for row_i in range(len(classes)):
            logits[row_i] += signal_coef[row_i][j] * v

    mx = max(logits)
    exps = [math.exp(x - mx) for x in logits]
    total = sum(exps) or 1.0
    probs = [e / total for e in exps]
    best = max(range(len(probs)), key=lambda i: probs[i])
    if probs[best] < MIN_PROB:
        return None, round(probs[best], 3)
    return classes[best], round(probs[best], 3)
