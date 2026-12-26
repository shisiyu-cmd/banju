# -*- coding: utf-8 -*-
"""做法手册的检索层：来一句话，找导师在类似处境下的做法。

和 K 层的区别
-------------
K 层是**原则**（「情绪没落地之前不推进」），抽象、稳、覆盖面大。
这一层是**做法**（「她抱怨你不主动 → 先认一件具体的事，再给明确时间点」），
具体、可执行、覆盖面窄。两者一起用：原则定方向，做法定起手。

检索为什么不用向量
------------------
向量检索要 bge-m3 服务常驻；做法手册只有几百条，
字符二元组 + IDF 在这个量级上足够，而且**零依赖、毫秒级**。
（K 层的 dense 索引保留了，这里不做替换。）

数据
----
data/distill/playbook.json，由 experiments/distill_*.py 从课程转录蒸馏而来。
"""

from __future__ import annotations

import io
import json
import math
import os
import re

import fusion_feedback as feedback

_LOCK_DATA = None
CJK = re.compile(r"[\u4e00-\u9fff]")
PATH = os.path.join(os.path.dirname(__file__), "..", "data", "distill", "playbook.json")
VEC_PATH = os.path.join(os.path.dirname(__file__), "..", "data", "distill",
                        "mentor_index.npz")
_VEC = None
_VEC_TRIED = False


def _bigrams(s):
    s = "".join(CJK.findall(s or ""))
    return [s[i:i + 2] for i in range(len(s) - 1)]


def _load():
    """惰性加载 + 建 IDF。文件不在就当作空手册（不影响主链路）。"""
    global _LOCK_DATA
    if _LOCK_DATA is not None:
        return _LOCK_DATA
    rules, phrases = [], []
    try:
        d = json.load(io.open(PATH, encoding="utf-8"))
        rules = d.get("rules") or []
        phrases = d.get("phrases") or []
    except Exception:
        rules, phrases = [], []

    docs = []
    df = {}
    for r in rules:
        # when 权重更高：判断「这条适不适用」，靠的是条件而不是做法描述
        text = (r.get("when", "") + " ") * 2 + r.get("do", "")
        grams = _bigrams(text)
        for g in set(grams):
            df[g] = df.get(g, 0) + 1
        docs.append({"rule": r, "grams": grams, "text": text})

    n = max(1, len(docs))
    idf = {g: math.log(1 + n / (1 + c)) for g, c in df.items()}
    _LOCK_DATA = {"docs": docs, "idf": idf, "phrases": phrases, "rules": rules}
    return _LOCK_DATA


# 客户端只做字面检索（不打包 6.3 MB 的向量索引）。服务端默认也走字面，
# 保证同一句话在两端的「导师做法」是同一套结果；
# 要那点语义召回就把 MRW_MENTOR_LSA 设成 1（代价是两端会不一致）。
USE_LSA = os.environ.get("MRW_MENTOR_LSA", "0") == "1"


def _vec():
    """惰性加载向量索引。没有索引就返回 None，检索退回纯字面。"""
    global _VEC, _VEC_TRIED
    if _VEC_TRIED:
        return _VEC
    _VEC_TRIED = True
    try:
        import numpy as np
    except Exception:
        _VEC = None
        return None
    if not os.path.exists(VEC_PATH):
        _VEC = None
        return None
    try:
        z = np.load(VEC_PATH)
        _VEC = {
            "doc": z["doc_vec"],
            "V": z["V"],
            "vocab": {w: i for i, w in enumerate(z["vocab"].tolist())},
            "idf": z["idf"],
            "ids": z["ids"].tolist(),
            "np": np,
        }
    except Exception:
        _VEC = None
    return _VEC


def _query_vector(query, vec, np):
    """把查询投影到同一个 200 维空间。"""
    grams = _bigrams(query)
    counts = {}
    for g in grams:
        idx = vec["vocab"].get(g)
        if idx is not None:
            counts[idx] = counts.get(idx, 0) + 1
    if not counts:
        return None
    idx = np.fromiter(counts.keys(), dtype=np.int64, count=len(counts))
    val = np.fromiter(
        [(1 + np.log(c)) * float(vec["idf"][i]) for i, c in counts.items()],
        dtype=np.float32, count=len(counts))
    q = np.zeros(vec["V"].shape[0], dtype=np.float32)
    q[idx] = val
    n = float(np.linalg.norm(q))
    if n <= 0:
        return None
    q /= n
    z = q @ vec["V"]
    zn = float(np.linalg.norm(z))
    return z / zn if zn > 0 else None


def size():
    return len(_load()["rules"])


def reload():
    global _LOCK_DATA
    _LOCK_DATA = None
    return _load()


def search(query, stage=None, k=3, min_score=0.30):
    """按字符二元组 IDF 打分，返回最相关的几条做法。

    stage 只是**加权**，不是硬过滤：她这句话常常横跨两个阶段，
    硬过滤会把「网聊里出现的情绪问题」这种常见情况漏掉。
    """
    data = _load()
    docs = data["docs"]
    if not docs or not (query or "").strip():
        return []

    q_grams = _bigrams(query)
    if not q_grams:
        return []
    q_set = set(q_grams)

    scored = []
    for d in docs:
        grams = d["grams"]
        if not grams:
            continue
        hit = q_set & set(grams)
        if not hit:
            continue
        score = sum(data["idf"].get(g, 0.0) for g in hit) / math.sqrt(len(grams) + 1)
        if stage and d["rule"].get("stage") == stage:
            score *= 1.35
        if score >= min_score:
            scored.append((score, d["rule"]))

    # ---- 语义分：LSA 向量余弦，补字面匹配不上的同义说法 ----
    vec = _vec() if USE_LSA else None
    if vec is not None and scored:
        np = vec["np"]
        zq = _query_vector(query, vec, np)
        if zq is not None:
            pos = {r.get("id"): i for i, r in enumerate(data["rules"])}
            cos = vec["doc"] @ zq
            blended = []
            for score, rule in scored:
                i = pos.get(rule.get("id"))
                sem = float(cos[i]) if i is not None and i < len(cos) else 0.0
                # 字面占 6、语义占 4：字面精确，语义负责兜住换说法
                blended.append((0.6 * score + 0.4 * max(0.0, sem), rule))
            scored = blended

    # 按历史反馈加权：被复制过的做法排前面，被换掉过的往后压
    scored = [(score * feedback.weight(rule.get("id")), rule)
              for score, rule in scored]
    scored.sort(key=lambda kv: -kv[0])
    out = []
    for score, rule in scored[:k]:
        out.append({
            "id": rule.get("id"),
            "when": rule.get("when"),
            "do": rule.get("do"),
            "skeletons": (rule.get("skeletons") or [])[:2],
            "stage": rule.get("stage"),
            "avoid": (rule.get("avoid") or "").strip(),
            "score": round(float(score), 3),
        })
    return out


def phrase_for(index=0):
    """取一条句式骨架（给提示用）。越界返回空串。"""
    ps = _load()["phrases"]
    if not ps:
        return ""
    return ps[index % len(ps)]
