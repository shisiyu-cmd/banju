"""例句库检索：与 web/src/core/mentor.ts 同一套打分（CJK bigram + IDF，stage 乘 1.35）。

区别只在于「文档」换成一句 6–35 字的话，所以不做 sqrt(len+1) 归一里的长度惩罚，
改成 score = Σ idf / sqrt(len/8 + 1)，避免短句被系统性抬高。
"""
from __future__ import annotations

import json
import math
import os
import re

HERE = os.path.dirname(os.path.abspath(__file__))
PROJ = os.path.dirname(HERE)
BANK = os.path.join(PROJ, "data", "distill", "examples.bank.json")

_CJK = re.compile(r"[\u4e00-\u9fff]")


def bigrams(text: str) -> list[str]:
    out, buf = [], []
    for ch in text or "":
        if _CJK.match(ch):
            buf.append(ch)
        else:
            buf, _ = [], buf
            continue
        if len(buf) >= 2:
            out.append(buf[-2] + buf[-1])
    return out


class Bank:
    def __init__(self, path: str = BANK):
        with open(path, encoding="utf-8") as fh:
            self.items = json.load(fh)["items"]
        df: dict[str, int] = {}
        per = []
        for it in self.items:
            grams = set(bigrams(it["text"]))
            per.append(grams)
            for g in grams:
                df[g] = df.get(g, 0) + 1
        n = len(self.items)
        self.idf = {g: math.log((n + 1) / (c + 0.5)) for g, c in df.items()}
        self.grams = per

    def search(self, query: str, stage: str | None = None, k: int = 1, min_score: float = 0.35):
        q = set(bigrams(query))
        scored = []
        for it, grams in zip(self.items, self.grams):
            hit = q & grams
            if len(hit) < 2:          # 至少共享 2 个二字组，防止单词撞车
                continue
            s = sum(self.idf.get(g, 0.0) for g in hit) / math.sqrt(len(it["text"]) / 8 + 1)
            if stage and stage in (it.get("stages") or []):
                s *= 1.35
            if s >= min_score:
                scored.append((round(s, 3), it))
        scored.sort(key=lambda x: -x[0])
        return scored[:k]


if __name__ == "__main__":
    import sys

    bank = Bank()
    for q in sys.argv[1:] or ["我这两天感冒了，不想出门", "我觉得我们现在就是朋友", "住酒店我有点害怕"]:
        print(q, "->", [(s, i["text"]) for s, i in bank.search(q, k=3, min_score=0.0)])
