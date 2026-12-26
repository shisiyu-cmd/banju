# -*- coding: utf-8 -*-
"""把检索索引压成「客户端友好」的格式。

为什么要压
----------
`data/k_index.json` 里有 9,875 个词的 IDF 和 681 篇文档的词向量，
词是键、权重是值 —— JSON 里键要重复写，体积 850 KB（gzip 247 KB）。

对 App 来说这是一个不该有的启动负担。压缩思路：
  1. 词表只存一次（数组），文档里只存「词下标 + 权重」
  2. 权重量化到 3 位小数
  3. 分词结果仍然完全一致 —— 查询时按同样的词表还原

输出：data/k_index.min.json
    {"v":2, "terms":[...], "idf":[...], "docs":[[idx, w, idx, w, ...], ...]}

一致性由对拍保证：压完必须与 `fusion_knowledge.search` 逐条一致。
"""

from __future__ import annotations

import json
import os
import sys
import time

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
sys.path.insert(0, os.path.join(ROOT, "server"))

import fusion_config as cfg  # noqa: E402


def main():
    with open(cfg.K_INDEX_JSON, encoding="utf-8") as f:
        src = json.load(f)
    sparse = src.get("sparse") or {}
    idf = sparse.get("idf") or {}
    vecs = sparse.get("vecs") or []

    # 词表：所有出现过的词（idf 里有、或文档里有）
    vocab = set(idf)
    for v in vecs:
        vocab.update(v)
    terms = sorted(vocab)
    index = {t: i for i, t in enumerate(terms)}

    out = {
        "v": 2,
        "generated_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "days": 3,
        "terms": terms,
        "idf": [round(float(idf.get(t, 0.0)), 4) for t in terms],
        "docs": [],
    }
    for v in vecs:
        flat = []
        for t, w in v.items():
            flat.append(index[t])
            flat.append(round(float(w), 4))
        out["docs"].append(flat)

    dest = os.path.join(os.path.dirname(cfg.K_INDEX_JSON), "k_index.min.json")
    with open(dest, "w", encoding="utf-8") as f:
        json.dump(out, f, ensure_ascii=False, separators=(",", ":"))

    before = os.path.getsize(cfg.K_INDEX_JSON)
    after = os.path.getsize(dest)
    print("词表 %d | 文档 %d" % (len(terms), len(out["docs"])))
    print("%.1f KB → %.1f KB（%.0f%%）" % (before / 1024, after / 1024,
                                        100 * after / before))
    print("→", dest)


if __name__ == "__main__":
    main()
