# -*- coding: utf-8 -*-
"""类型分类器的运行时推理（纯 Python，零依赖）。

权重由 experiments/train/train_type.py 离线训练导出：
字符 1–3 gram 的词表 + 每个特征的各类系数 → 一次稀疏累加 → softmax。
实测 1196 条人工标注上，5 折交叉验证 83.5%，配合窄硬规则 84.8%。

为什么不是调模型 API
--------------------
判断要在**每一次分析里跑**，走模型就是 3 秒起步；而这个任务的输入只有一句话。
离线训练 + 本地推理，一次 <1ms，且完全可复现。
"""

from __future__ import annotations

import io
import json
import math
import os
import threading

PATH = os.path.join(os.path.dirname(__file__), "..", "..", "data", "models",
                    "type_clf.json")
_LOCK = threading.Lock()
_MODEL = None
_TRIED = False


def available():
    return _load() is not None


def _load():
    global _MODEL, _TRIED
    if _TRIED:
        return _MODEL
    with _LOCK:
        if _TRIED:
            return _MODEL
        _TRIED = True
        try:
            d = json.load(io.open(PATH, encoding="utf-8"))
            feats = d["features"]
            _MODEL = {
                "classes": d["classes"],
                "index": {f: i for i, f in enumerate(feats)},
                "coef": d["coef"],            # 每行 = 一个特征的各类系数
                "intercept": d["intercept"],
            }
        except Exception:
            _MODEL = None
    return _MODEL


def _vectorize(text):
    """和训练侧 common.vectorize 必须逐字一致，否则线上线下分布对不上。"""
    import re

    raw = (text or "").strip().lower()
    raw = re.sub(r"\[[^\]]{1,6}\]", " [表情] ", raw)
    raw = re.sub(r"[\s，。！？、,.!?~～;；:：\"'“”‘’()（）]+", " ", raw).strip()
    # core 在「还没换成下划线」的串上算，否则长度特征和训练侧对不上
    core = re.sub(r"[\s]", "", raw)
    s = raw.replace(" ", "_")

    counts = {}
    for n in (1, 2, 3):
        for i in range(len(s) - n + 1):
            g = s[i:i + n]
            if g.strip("_"):
                counts["g:" + g] = counts.get("g:" + g, 0) + 1

    flags = {
        "f:LEN<=2": len(core) <= 2,
        "f:LEN<=6": len(core) <= 6,
        "f:LEN>=15": len(core) >= 15,
        "f:HAS_Q": bool(re.search(r"？|\?|吗|呢", s)),
        "f:HAS_EMOJI": "[表情]" in s,
        "f:PURE_LAUGH": bool(re.fullmatch(r"[哈h笑]+", core)) if core else False,
    }
    for k, v in flags.items():
        if v:
            counts[k] = 1
    return counts


def predict(text):
    """返回 (类型, 置信度)，模型不可用时返回 (None, 0.0)。"""
    m = _load()
    if not m:
        return None, 0.0

    counts = _vectorize(text)
    classes = m["classes"]
    logits = list(m["intercept"])
    index = m["index"]
    coef = m["coef"]

    for feat, c in counts.items():
        i = index.get(feat)
        if i is None:
            continue
        row = coef[i]
        for k in range(len(logits)):
            logits[k] += row[k] * c

    mx = max(logits)
    exps = [math.exp(v - mx) for v in logits]
    total = sum(exps) or 1.0
    probs = [e / total for e in exps]
    best = max(range(len(probs)), key=lambda k: probs[k])
    return classes[best], round(probs[best], 4)
