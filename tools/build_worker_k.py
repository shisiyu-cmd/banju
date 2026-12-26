#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""补全 data/k_index.npz、导出 Vectorize NDJSON 并可选直接写入 Cloudflare Vectorize（banju-k）。

说明：
- 优先使用本地 Ollama `bge-m3`，其次 Cloudflare Workers AI `@cf/baai/bge-m3` 补算缺失向量。
- 按 `_bundle.json` / `k_index.json` 的 id 升序写出 `.tmp/k_vectorize.ndjson`；
  传入 `--upsert` 时自动调用 wrangler upsert 到 `banju-k` 索引。

用法：
    python -X utf8 tools/build_worker_k.py
    python -X utf8 tools/build_worker_k.py --upsert
    python -X utf8 tools/build_worker_k.py --no-fetch   # 只用现有 npz（行数必须已齐）
"""

from __future__ import annotations

import io
import json
import os
import re
import subprocess
import sys
import time
import urllib.request

import numpy as np

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
BUNDLE = os.path.join(ROOT, "plugin", "skills", "material-library", "references", "knowledge", "_bundle.json")
K_JSON = os.path.join(ROOT, "data", "k_index.json")
K_NPZ = os.path.join(ROOT, "data", "k_index.npz")
OUT_NDJSON = os.path.join(ROOT, ".tmp", "k_vectorize.ndjson")
WRANGLER_CFG = os.path.join(ROOT, ".wrangler-cfg", ".wrangler", "config", "default.toml")
CF_ACCOUNT_ID = os.environ.get("CLOUDFLARE_ACCOUNT_ID", "YOUR_CLOUDFLARE_ACCOUNT_ID")
NODE_BIN = os.environ.get(
    "MRW_NODE",
    r"%USERPROFILE%\AppData\Local\Doubao\User Data\sandbox_runtime\bases\fa694f517e5995233c80a9a8db5212c2\node\node.exe",
)


def embed_missing(texts: list[str]) -> np.ndarray:
    ollama = os.environ.get("OLLAMA_URL", "http://127.0.0.1:11434").rstrip("/")
    try:
        req = urllib.request.Request(
            ollama + "/api/embed",
            data=json.dumps({"model": "bge-m3", "input": texts}).encode("utf-8"),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=15) as r:
            arr = np.asarray(json.loads(r.read().decode("utf-8"))["embeddings"], dtype=np.float32)
            norms = np.linalg.norm(arr, axis=1, keepdims=True)
            return arr / np.where(norms == 0, 1.0, norms)
    except Exception:
        pass

    if not os.path.exists(WRANGLER_CFG):
        sys.exit("缺少 Ollama 且找不到 .wrangler-cfg OAuth 凭证，无法补全缺失向量")
    cfg = io.open(WRANGLER_CFG, encoding="utf-8").read()
    m = re.search(r'oauth_token\s*=\s*"([^"]+)"', cfg)
    if not m:
        sys.exit("default.toml 缺少 oauth_token，请先跑一次 wrangler whoami")
    tok = m.group(1)
    parts = []
    for i in range(0, len(texts), 40):
        batch = texts[i:i + 40]
        data = None
        for attempt in range(3):
            try:
                req = urllib.request.Request(
                    f"https://api.cloudflare.com/client/v4/accounts/{CF_ACCOUNT_ID}/ai/run/@cf/baai/bge-m3",
                    data=json.dumps({"text": batch}).encode("utf-8"),
                    headers={"Authorization": f"Bearer {tok}", "Content-Type": "application/json"},
                    method="POST",
                )
                with urllib.request.urlopen(req, timeout=30) as r:
                    data = json.loads(r.read().decode("utf-8"))["result"]["data"]
                break
            except Exception:
                if attempt == 2:
                    raise
                time.sleep(1.5 * (2 ** attempt))
        parts.append(np.asarray(data, dtype=np.float32))
    arr = np.vstack(parts)
    norms = np.linalg.norm(arr, axis=1, keepdims=True)
    return arr / np.where(norms == 0, 1.0, norms)


def main() -> int:
    bundle = json.load(io.open(BUNDLE, encoding="utf-8"))
    entries = sorted(bundle["entries"], key=lambda e: e["id"])
    k_meta = json.load(io.open(K_JSON, encoding="utf-8"))
    if k_meta["ids"] != [e["id"] for e in entries]:
        sys.exit("k_index.json 与 _bundle.json 的 id 顺序不一致")

    vecs = np.load(K_NPZ)["vectors"].astype(np.float32)
    if vecs.shape[0] < len(entries):
        if "--no-fetch" in sys.argv:
            sys.exit(f"k_index.npz 只有 {vecs.shape[0]} 行，缺少 {len(entries) - vecs.shape[0]} 行")
        missing = entries[vecs.shape[0]:]
        print(f"补齐缺失 {len(missing)} 条 K 向量: {[e['id'] for e in missing]}")
        extra = embed_missing([e["text"] for e in missing])
        vecs = np.vstack([vecs, extra]).astype(np.float32)
        np.savez_compressed(K_NPZ, vectors=vecs)
        print(f"已更新 data/k_index.npz -> {vecs.shape}")
    elif vecs.shape[0] > len(entries):
        sys.exit(f"k_index.npz 行数多于语料: {vecs.shape[0]} > {len(entries)}")

    norms = np.linalg.norm(vecs, axis=1, keepdims=True)
    vecs = vecs / np.where(norms == 0, 1.0, norms)
    os.makedirs(os.path.dirname(OUT_NDJSON), exist_ok=True)
    with io.open(OUT_NDJSON, "w", encoding="utf-8", newline="\n") as fh:
        for e, vec in zip(entries, vecs):
            rec = {
                "id": e["id"],
                "values": [round(float(x), 6) for x in vec],
                "metadata": {"primary": e.get("primary") or "base", "scene": e.get("scene") or "online"},
            }
            fh.write(json.dumps(rec, ensure_ascii=False, separators=(",", ":")) + "\n")
    print(f"wrote {os.path.relpath(OUT_NDJSON, ROOT)}  ({len(entries)} entries, {os.path.getsize(OUT_NDJSON) / (1024 * 1024):.2f} MB)")

    if "--upsert" in sys.argv:
        env = dict(os.environ)
        env["XDG_CONFIG_HOME"] = os.path.join(ROOT, ".wrangler-cfg")
        env["CLOUDFLARE_ACCOUNT_ID"] = CF_ACCOUNT_ID
        subprocess.check_call(
            [
                NODE_BIN,
                os.path.join(ROOT, "node_modules", "wrangler", "bin", "wrangler.js"),
                "vectorize", "upsert", "banju-k",
                "--file", OUT_NDJSON,
                "--batch-size", "500",
            ],
            cwd=ROOT, env=env,
        )
    return 0


if __name__ == "__main__":
    sys.exit(main())
