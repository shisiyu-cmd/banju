#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""为 Playbook（1,800 条实战做法与句式骨架）计算 bge-m3 向量、导出 Vectorize NDJSON 并可选写入 `banju-pb`。

用法：
    python -X utf8 tools/build_worker_pb.py
    python -X utf8 tools/build_worker_pb.py --upsert
    python -X utf8 tools/build_worker_pb.py --no-fetch
"""

from __future__ import annotations

import hashlib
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
PB_PATH = os.path.join(ROOT, "data", "distill", "playbook.json")
PB_NPZ = os.path.join(ROOT, ".tmp", "pb_index.npz")
PB_META = os.path.join(ROOT, ".tmp", "pb_index_meta.json")
OUT_NDJSON = os.path.join(ROOT, ".tmp", "pb_vectorize.ndjson")
WRANGLER_CFG = os.path.join(ROOT, ".wrangler-cfg", ".wrangler", "config", "default.toml")
CF_ACCOUNT_ID = os.environ.get("CLOUDFLARE_ACCOUNT_ID", "YOUR_CLOUDFLARE_ACCOUNT_ID")
NODE_BIN = os.environ.get(
    "MRW_NODE",
    r"%USERPROFILE%\AppData\Local\Doubao\User Data\sandbox_runtime\bases\fa694f517e5995233c80a9a8db5212c2\node\node.exe",
)


def rule_text(r: dict) -> str:
    sk = r.get("skeletons") or []
    base = f"场景：{r.get('when', '')}。做法：{r.get('do', '')}"
    if sk:
        base += f"。参考句式：{' / '.join(str(x) for x in sk[:2])}"
    return base


def embed_texts(texts: list[str]) -> np.ndarray:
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
        sys.exit("缺少 Ollama 且找不到 .wrangler-cfg OAuth 凭证，无法生成 Playbook 向量")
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
        if (i // 40 + 1) % 10 == 0 or i + 40 >= len(texts):
            print(f"  embedded {min(i + 40, len(texts))}/{len(texts)}")
    arr = np.vstack(parts)
    norms = np.linalg.norm(arr, axis=1, keepdims=True)
    return arr / np.where(norms == 0, 1.0, norms)


def main() -> int:
    pb = json.load(io.open(PB_PATH, encoding="utf-8"))
    rules = sorted(pb["rules"], key=lambda r: str(r["id"]))
    texts = [rule_text(r) for r in rules]
    digest = hashlib.sha256("\n".join(f"{r['id']}:{t}" for r, t in zip(rules, texts)).encode("utf-8")).hexdigest()

    os.makedirs(os.path.join(ROOT, ".tmp"), exist_ok=True)
    vecs = None
    if os.path.exists(PB_NPZ) and os.path.exists(PB_META):
        try:
            meta = json.load(io.open(PB_META, encoding="utf-8"))
            if meta.get("sha256") == digest and meta.get("count") == len(rules):
                vecs = np.load(PB_NPZ)["vectors"].astype(np.float32)
                if vecs.shape[0] != len(rules):
                    vecs = None
                else:
                    print(f"复用本地缓存 .tmp/pb_index.npz -> {vecs.shape}")
        except Exception:
            vecs = None

    if vecs is None:
        if "--no-fetch" in sys.argv:
            sys.exit("本地缺少匹配的 .tmp/pb_index.npz，且传入了 --no-fetch")
        print(f"正在生成 {len(rules)} 条 Playbook 的 bge-m3 向量...")
        vecs = embed_texts(texts)
        np.savez_compressed(PB_NPZ, vectors=vecs)
        with io.open(PB_META, "w", encoding="utf-8") as fh:
            json.dump({"count": len(rules), "sha256": digest}, fh, ensure_ascii=False)
        print(f"已缓存到 .tmp/pb_index.npz -> {vecs.shape}")

    norms = np.linalg.norm(vecs, axis=1, keepdims=True)
    vecs = vecs / np.where(norms == 0, 1.0, norms)
    with io.open(OUT_NDJSON, "w", encoding="utf-8", newline="\n") as fh:
        for r, vec in zip(rules, vecs):
            rec = {
                "id": str(r["id"]),
                "values": [round(float(x), 6) for x in vec],
                "metadata": {"stage": r.get("stage") or "online", "src": r.get("src") or "method"},
            }
            fh.write(json.dumps(rec, ensure_ascii=False, separators=(",", ":")) + "\n")
    print(f"已导出 {len(rules)} 条 Playbook 向量到 .tmp/pb_vectorize.ndjson")

    if "--upsert" in sys.argv:
        wrangler_js = os.path.join(ROOT, "node_modules", "wrangler", "bin", "wrangler.js")
        env = dict(os.environ)
        env["XDG_CONFIG_HOME"] = os.path.join(ROOT, ".wrangler-cfg")
        env["CLOUDFLARE_ACCOUNT_ID"] = CF_ACCOUNT_ID
        for attempt in range(3):
            res = subprocess.run(
                [NODE_BIN, wrangler_js, "vectorize", "upsert", "banju-pb", "--file", OUT_NDJSON, "--batch-size", "500"],
                cwd=ROOT,
                env=env,
            )
            if res.returncode == 0:
                break
            if attempt == 2:
                return res.returncode
            time.sleep(2 * (attempt + 1))
        subprocess.run(
            [NODE_BIN, wrangler_js, "vectorize", "get-vectors", "banju-pb", "--ids", "D0001", "D1801"],
            cwd=ROOT,
            env=env,
            check=False,
        )
        subprocess.run(
            [NODE_BIN, wrangler_js, "vectorize", "info", "banju-pb"],
            cwd=ROOT,
            env=env,
            check=False,
        )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
