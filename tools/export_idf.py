# -*- coding: utf-8 -*-
"""导出「只要 IDF」的精简索引。

为什么是 IDF 而不是整套索引
--------------------------
完整索引 850 KB，其中文档向量 578 KB。但文档向量是**可复算的**：
    w = (1 + ln(tf)) * idf[t]，再按 L2 归一化
只要原则正文和 IDF 表在，启动时算一遍就是原样（实测逐项一致）。

IDF 不能省 —— 它是「这个词在全部原则里有多稀有」，
只靠 681 条正文重算会和落盘值差最后一位，导致同分排序翻转。

输出：data/k_index.idf.json
    {"v":1, "terms":[...], "idf":[...]}
"""

from __future__ import annotations

import json
import os
import sys

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
sys.path.insert(0, os.path.join(ROOT, "server"))

import fusion_config as cfg  # noqa: E402


def main():
    with open(cfg.K_INDEX_JSON, encoding="utf-8") as f:
        src = json.load(f)
    idf = (src.get("sparse") or {}).get("idf") or {}
    terms = sorted(idf)
    out = {"v": 1, "terms": terms, "idf": [idf[t] for t in terms]}

    dest = os.path.join(os.path.dirname(cfg.K_INDEX_JSON), "k_index.idf.json")
    with open(dest, "w", encoding="utf-8") as f:
        json.dump(out, f, ensure_ascii=False, separators=(",", ":"))

    before = os.path.getsize(cfg.K_INDEX_JSON)
    after = os.path.getsize(dest)
    print("词表 %d" % len(terms))
    print("%.1f KB → %.1f KB（%.0f%%）" % (before / 1024, after / 1024,
                                        100 * after / before))
    print("→", dest)


if __name__ == "__main__":
    main()
