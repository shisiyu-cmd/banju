# -*- coding: utf-8 -*-
"""评测「前端查表法」的命中率：字面最近邻 → 标准问法 → 例句。

跟 server/fusion_examples 的语义检索不同，前端只能算字面相似度，
所以这里用同一套算法（bigram + IDF，长度归一）离线跑一遍，
用「她原话 与 最终例句」的**语义相似度**当质量分（>=0.70 记为命中）。
"""

from __future__ import annotations

import io
import json
import math
import re
import sys
from pathlib import Path

import numpy as np
import requests

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "server"))

import fusion_examples as ex  # noqa: E402

LOOKUP = ROOT / "data" / "distill" / "examples.lookup.json"

GOOD = ["她半天不回消息", "她说感冒了不想出来", "她问我做什么工作的", "她说睡觉了", "她说不想出门",
        "她说改天吧", "你在干嘛", "好无聊", "睡不着", "今天好累", "今天加班到九点",
        "她说我们停在朋友这一层", "她说住酒店有点害怕", "她说不想太快", "她说她有男朋友",
        "我觉得我们不合适", "她问我在哪", "她发了个自拍", "她说最近有点忙", "周末有空吗"]
BAD = ["我现在不想谈恋爱", "别烦我", "滚", "我们分手吧", "你有病吧", "以后别联系了",
       "我把你拉黑了", "你觉得我怎么样"]

LEAD = re.compile(r"^(?:她说她|他说他|她说|他说|她|他)\s*")


def grams(s: str) -> set[str]:
    s = re.sub(r"\s+", "", s)
    return {s[i:i + 2] for i in range(len(s) - 1)} if len(s) > 1 else {s}


def embed(texts):
    r = requests.post("http://127.0.0.1:11434/api/embed",
                      json={"model": "bge-m3", "input": texts}, timeout=180)
    r.raise_for_status()
    m = np.asarray(r.json()["embeddings"], dtype=np.float32)
    m /= np.maximum(np.linalg.norm(m, axis=1, keepdims=True), 1e-8)
    return m


def main() -> int:
    d = json.load(io.open(LOOKUP, encoding="utf-8"))
    items, idf = d["items"], d["idf"]
    print("查表 %d 条，IDF %d 词" % (len(items), len(idf)), flush=True)

    qs = GOOD + BAD
    qv = embed(qs)
    ex._load()
    bank = [it["text"] for it in ex._state["items"]]

    def lex(q: str):
        gq = grams(LEAD.sub("", q))
        wq = sum(idf.get(x, 0.2) for x in gq) or 1.0
        best, bs = None, 0.0
        for it in items:
            g = grams(it["q"])
            shared = gq & g
            if not shared:
                continue
            wc = sum(idf.get(x, 0.2) for x in g) or 1.0
            s = sum(idf.get(x, 0.2) for x in shared) / math.sqrt(wq * wc)
            if s > bs:
                best, bs = it, s
        return best, bs

    for thr in (0.40, 0.45, 0.50, 0.55):
        hit = danger = 0
        detail = []
        for i, q in enumerate(qs):
            it, sc = lex(q)
            if it is None or sc < thr:
                detail.append((q, None, None, round(sc, 2)))
                continue
            j = bank.index(it["ex"]) if it["ex"] in bank else -1
            sim = float(ex._state["mat"][j] @ qv[i]) if j >= 0 else 0.0
            detail.append((q, it["ex"], round(sim, 2), round(sc, 2)))
            if i < len(GOOD):
                hit += sim >= 0.70
            else:
                danger += sim >= 0.78
        print("\n阈值 %.2f：命中 %d/%d，危险 %d/%d" % (thr, hit, len(GOOD), danger, len(BAD)))
        for q, e, sim, sc in detail:
            print("   %-22s %s" % (q, ("→ %s (语义%.2f / 字面%.2f)" % (e, sim, sc)) if e else "(不给)"))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
