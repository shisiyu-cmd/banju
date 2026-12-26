#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""把 data/distill/examples.* 量化打包进 worker/src/examples.pack.json。

为什么这样做：
- 本地服务版（server/fusion_examples.py）用 Ollama bge-m3 从 1,149 条例句里挑 1 句参考；
- 线上 Cloudflare Worker 走 Workers AI `@cf/baai/bge-m3`（已实测向量余弦 0.99999 一致），
  只要把词库文本和向量带进 Worker，就能在线上跑出同一套例句召回。
- 原始 float32 向量 4.6 MB，直接放进 Worker 会逼近免费脚本上限；改用逐行对称 int8 量化
  （每行存 1 个 float32 scale + 1024 个 int8），实测 200/200 top-1 一致、余弦误差 <0.003，
  打成 Worker 包后 gzip 仅增加约 1.1 MB（总包 ~1.67 MB，远低于 3 MB 上限）。

用法：
    python -X utf8 tools/build_worker_examples.py
"""

from __future__ import annotations

import base64
import io
import json
import os
import sys

import numpy as np

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
DISTILL = os.path.join(ROOT, "data", "distill")
OUT = os.path.join(ROOT, "worker", "src", "examples.pack.json")


def pack_i8_b64(mat: np.ndarray) -> str:
    """把 (N, D) float32 矩阵按行对称量化，先存 N 个 <f4 scale，再存 N*D 个 int8。"""
    mat = np.asarray(mat, dtype=np.float32)
    row_max = np.max(np.abs(mat), axis=1)
    scales = np.where(row_max == 0, 1.0, row_max / 127.0).astype("<f4")
    quants = np.clip(np.round(mat / scales[:, None]), -127, 127).astype(np.int8)
    raw = scales.tobytes() + quants.tobytes()
    return base64.b64encode(raw).decode("ascii")


def main() -> int:
    bank_path = os.path.join(DISTILL, "examples.bank.json")
    vec_path = os.path.join(DISTILL, "examples.vectors.npy")
    scenes_json = os.path.join(DISTILL, "examples.scenes.json")
    scenes_npy = os.path.join(DISTILL, "examples.scenes.npy")
    deny_path = os.path.join(DISTILL, "examples.deny.json")

    items = json.load(io.open(bank_path, encoding="utf-8"))["items"]
    vecs = np.load(vec_path)
    if vecs.shape[0] != len(items) or vecs.ndim != 2:
        sys.exit(f"向量行数不匹配: vecs={vecs.shape} items={len(items)}")

    texts = [str(it["text"]) for it in items]

    scenes_rows = json.load(io.open(scenes_json, encoding="utf-8"))["items"]
    cent = np.load(scenes_npy)
    if len(scenes_rows) != len(items) or cent.shape != (cent.shape[0], vecs.shape[1]):
        sys.exit(f"场景簇形状不匹配: rows={len(scenes_rows)} cent={cent.shape}")
    assign = bytes(int(r.get("scene") or 0) for r in scenes_rows)

    deny = []
    if os.path.exists(deny_path):
        d = json.load(io.open(deny_path, encoding="utf-8"))
        deny = [str(x).strip() for x in (d.get("texts") or []) if str(x).strip()]

    payload = {
        "dim": int(vecs.shape[1]),
        "centCount": int(cent.shape[0]),
        "bankCount": len(texts),
        "texts": texts,
        "deny": deny,
        "scenesB64": base64.b64encode(assign).decode("ascii"),
        "centB64": pack_i8_b64(cent),
        "bankB64": pack_i8_b64(vecs),
    }
    text = json.dumps(payload, ensure_ascii=False, separators=(",", ":"))
    io.open(OUT, "w", encoding="utf-8", newline="\n").write(text)
    print(
        f"wrote {os.path.relpath(OUT, ROOT)}  "
        f"({len(texts)} examples, {cent.shape[0]} scenes, {os.path.getsize(OUT) / 1024:.1f} KB)"
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
