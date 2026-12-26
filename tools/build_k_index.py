# -*- coding: utf-8 -*-
"""为 K 层 163 条原则建向量索引。

两种后端
--------
dense  : 本地 Ollama 的 bge-m3（1024 维），和主 skill 用的是同一个模型。
sparse : 字符 2-gram + IDF 的余弦。**没有网络、没有 Ollama 也能跑**，
         精度低一些，但检索不会因为环境缺失而消失。

产出
----
data/k_index.npz    dense 向量（可选）
data/k_index.json   元数据：后端、id 顺序、sparse 权重

用法
----
    python tools/build_k_index.py            # 优先 dense
    python tools/build_k_index.py --sparse   # 强制 sparse
"""

from __future__ import annotations

import io
import json
import math
import os
import sys
import time
from collections import Counter

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "server"))

try:
    sys.stdout.reconfigure(encoding="utf-8")
except Exception:
    pass

KNOW = os.path.join(ROOT, "plugin", "skills", "material-library",
                    "references", "knowledge")
DATA = os.path.join(ROOT, "data")
HAN = "/"
from fusion_knowledge import normalize, tokens  # noqa: E402


def load_all():
    import glob
    entries = []
    for f in sorted(glob.glob(os.path.join(KNOW, "k", "k_*.json"))):
        with io.open(f, encoding="utf-8") as fh:
            entries.extend(json.load(fh))
    # 按 id 排序，**不要假设编号连续**。
    # 以前这里用 range(1, len+1) 造出 K0001..K0NNN 再按 id 查表，
    # 一旦有条目被剔除（比如过红线的被 recheck 删掉），编号出现空洞就 KeyError。
    entries.sort(key=lambda e: int(str(e["id"]).lstrip("K")))
    return entries


def build_sparse(entries):
    docs = [tokens(e["text"] + " " + e["scene"]) for e in entries]
    df = Counter()
    for d in docs:
        df.update(set(d))
    n = len(docs)
    idf = {w: math.log((n + 1) / (c + 0.5)) for w, c in df.items()}
    vecs = []
    for d in docs:
        tf = Counter(d)
        v = {w: (1 + math.log(c)) * idf.get(w, 0.0) for w, c in tf.items()}
        norm = math.sqrt(sum(x * x for x in v.values())) or 1.0
        vecs.append({w: round(x / norm, 6) for w, x in v.items()})
    return idf, vecs


def build_dense(entries):
    try:
        import requests
    except Exception:
        return None, "no requests"
    url = os.environ.get("OLLAMA_URL", "http://127.0.0.1:11434").rstrip("/")
    model = os.environ.get("EMBED_MODEL", "bge-m3")
    s = requests.Session()
    s.trust_env = False
    try:
        s.post(url + "/api/embed", json={"model": model, "input": ["ping"]},
               timeout=8)
    except Exception as exc:
        return None, "ollama unreachable: %s" % exc
    vecs = []
    t0 = time.time()
    for e in entries:
        r = s.post(url + "/api/embed",
                   json={"model": model, "input": [e["text"]]}, timeout=60)
        r.raise_for_status()
        v = r.json()["embeddings"][0]
        n = math.sqrt(sum(x * x for x in v)) or 1.0
        vecs.append([x / n for x in v])
    print("   dense 用时 %.1fs，维度 %d" % (time.time() - t0, len(vecs[0])))
    return vecs, model


def main():
    force_sparse = "--sparse" in sys.argv
    entries = load_all()
    print("K 层 %d 条" % len(entries))

    idf, vecs = build_sparse(entries)
    os.makedirs(DATA, exist_ok=True)
    meta = {
        "version": 1,
        "count": len(entries),
        "ids": [e["id"] for e in entries],
        "scenes": [e["scene"] for e in entries],
        "backend": "sparse",
        "sparse": {"idf": {w: round(v, 6) for w, v in idf.items()},
                   "vecs": vecs},
    }

    if not force_sparse:
        dvecs, label = build_dense(entries)
        if dvecs:
            try:
                import numpy as np
                np.savez_compressed(os.path.join(DATA, "k_index.npz"),
                                    vectors=np.asarray(dvecs, dtype="float32"))
                meta["backend"] = "dense"
                meta["model"] = label
                print("   dense 索引已写入 data/k_index.npz")
            except Exception as exc:
                print("   numpy 写入失败，退回 sparse：%s" % exc)
        else:
            print("   dense 不可用（%s），只用 sparse" % label)

    with io.open(os.path.join(DATA, "k_index.json"), "w",
                 encoding="utf-8", newline="\n") as fh:
        json.dump(meta, fh, ensure_ascii=False)
    print("后端:", meta["backend"], "| sparse 词汇量:", len(idf))
    print("输出:", os.path.join(DATA, "k_index.json"))


if __name__ == "__main__":
    main()
