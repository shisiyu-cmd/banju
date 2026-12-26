# -*- coding: utf-8 -*-
"""把例句库按「场景簇」切一遍：k-means 归一化向量 → 质心 + 每条所属簇。

为什么要切簇
------------
直接用全局阈值卡 bge-m3 的相似度，短句上要么全漏（0.78 只命中 5/20），
要么放进「表面像、语义不对」的句子（0.75 时「我现在不想谈恋爱」→「不想跟你说话」）。
1,144 条短句其实分属几十个场景，先在场景层面**粗定位**，再只在同一个簇里挑，
阈值就能往下放，而不至于跨场景串味。

产物
----
data/distill/examples.scenes.npy    质心矩阵 (k, 1024)，已 L2 归一化
data/distill/examples.scenes.json   {"k":24,"floor":..,"items":[{"scene":3,"label":".."}...]}

用法
----
    python -X utf8 tools/build_example_scenes.py            # k=24
    python -X utf8 tools/build_example_scenes.py --k 16 --iters 40
"""
from __future__ import annotations

import argparse
import json
import os

import numpy as np

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BANK = os.path.join(ROOT, "data", "distill", "examples.bank.json")
VEC = os.path.join(ROOT, "data", "distill", "examples.vectors.npy")
OUT_JSON = os.path.join(ROOT, "data", "distill", "examples.scenes.json")
OUT_NPY = os.path.join(ROOT, "data", "distill", "examples.scenes.npy")


def kmeans(x: np.ndarray, k: int, iters: int, seed: int = 20261113) -> tuple[np.ndarray, np.ndarray]:
    """余弦 k-means（向量已归一化，距离用点积最大的方向）。"""
    rng = np.random.default_rng(seed)
    n = x.shape[0]
    k = max(2, min(k, n))
    # k-means++ 初始化：第一个随机，其余按 1 - 最大相似度 加权
    idx = [int(rng.integers(n))]
    best = x @ x[idx[0]]
    for _ in range(k - 1):
        w = np.clip(1.0 - best, 1e-6, None)
        w = w / w.sum()
        nxt = int(rng.choice(n, p=w))
        idx.append(nxt)
        best = np.maximum(best, x @ x[nxt])
    cent = x[idx].copy()
    assign = np.zeros(n, dtype="int32")
    for _ in range(iters):
        sims = x @ cent.T
        new = np.argmax(sims, axis=1).astype("int32")
        if np.array_equal(new, assign):
            assign = new
            break
        assign = new
        for c in range(k):
            members = x[assign == c]
            if len(members):
                v = members.mean(axis=0)
                nrm = float(np.linalg.norm(v)) or 1.0
                cent[c] = v / nrm
    return cent, assign


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--k", type=int, default=24)
    ap.add_argument("--iters", type=int, default=30)
    args = ap.parse_args()

    with open(BANK, encoding="utf-8") as fh:
        items = json.load(fh)["items"]
    x = np.load(VEC).astype("float32")
    if x.shape[0] != len(items):
        raise SystemExit("向量行数 %d 与例句 %d 不一致，先重跑 example_semantic.py --dump"
                         % (x.shape[0], len(items)))
    x = x / np.maximum(np.linalg.norm(x, axis=1, keepdims=True), 1e-9)

    cent, assign = kmeans(x, args.k, args.iters)
    sims = x @ cent.T
    rows = []
    for i, it in enumerate(items):
        rows.append({"scene": int(assign[i]), "label": "", "text": it.get("text", "")})
    # 每簇的标签 = 离质心最近的那条例句（人看得懂，前端/日志里也能显示）
    for c in range(cent.shape[0]):
        members = np.where(assign == c)[0]
        if not len(members):
            continue
        best = int(members[np.argmax(sims[members, c])])
        for m in members:
            rows[int(m)]["label"] = rows[best]["text"]

    np.save(OUT_NPY, cent.astype("float32"))
    with open(OUT_JSON, "w", encoding="utf-8") as fh:
        json.dump({"k": int(cent.shape[0]), "items": rows}, fh, ensure_ascii=False)

    sizes = np.bincount(assign, minlength=cent.shape[0])
    print("k=%d  n=%d  簇大小 min=%d max=%d 中位=%d"
          % (cent.shape[0], len(items), sizes.min(), sizes.max(), int(np.median(sizes))))
    for c in np.argsort(-sizes)[:8]:
        print("  #%02d %4d 条  %s" % (c, sizes[c], rows[int(np.where(assign == c)[0][0])]["label"]))
    print("写出", OUT_JSON, OUT_NPY)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
