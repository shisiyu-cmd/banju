"""用 bge-m3 语义检索例句库，对比 bigram 的字面检索（短句上字面打分很容易撞车）。

跑法：bot_env\\Scripts\\python.exe tools\\example_semantic.py [--queries file]
输出：命中示例 + 覆盖率；可选 --dump 把向量存到 data/distill/examples.vectors.npy
"""
from __future__ import annotations

import argparse
import json
import os
import sys

import numpy as np
import requests

HERE = os.path.dirname(os.path.abspath(__file__))
PROJ = os.path.dirname(HERE)
BANK = os.path.join(PROJ, "data", "distill", "examples.bank.json")
VEC = os.path.join(PROJ, "data", "distill", "examples.vectors.npy")
OLLAMA = "http://127.0.0.1:11434/api/embed"

QUERIES = [
    "我这两天感冒了，不想出门", "我觉得我们现在就是朋友", "我们是不是太快了", "住酒店我有点害怕",
    "今天这套好看吗", "你是做什么工作的呀", "这周末有点忙，再看看", "我现在不想谈恋爱",
    "你怎么这么久才回我", "你是不是跟很多女生都这么聊", "我到家了", "明天要早起上班",
    "你猜", "我有点累", "要不要一起打游戏", "你在干嘛", "为什么加我", "你喜欢我什么",
    "我朋友说你不靠谱", "过年回家吗",
]


def embed(texts: list[str]) -> np.ndarray:
    r = requests.post(OLLAMA, json={"model": "bge-m3", "input": texts}, timeout=120)
    r.raise_for_status()
    v = np.asarray(r.json()["embeddings"], dtype="float32")
    return v / (np.linalg.norm(v, axis=1, keepdims=True) + 1e-9)


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--dump", action="store_true")
    ap.add_argument("--min", type=float, default=0.55)
    args = ap.parse_args()

    with open(BANK, encoding="utf-8") as fh:
        items = json.load(fh)["items"]

    if os.path.exists(VEC) and not args.dump:
        mat = np.load(VEC)
    else:
        chunks = [items[i:i + 32]["text"] if False else [x["text"] for x in items[i:i + 32]]
                  for i in range(0, len(items), 32)]
        mats = [embed(c) for c in chunks]
        mat = np.vstack(mats)
        if args.dump:
            np.save(VEC, mat)
            print(f"向量已存 {VEC} shape={mat.shape}")

    qv = embed(QUERIES)
    sims = qv @ mat.T
    hit = 0
    for q, row in zip(QUERIES, sims):
        top = np.argsort(-row)[:2]
        best = [(round(float(row[i]), 3), items[int(i)]["text"]) for i in top if row[i] >= args.min]
        if best:
            hit += 1
        print(f"{q:22s} -> " + (" | ".join(f"{s} {t}" for s, t in best) if best else "（无）"))
    print(f"覆盖 {hit}/{len(QUERIES)}（阈值 {args.min}）")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
