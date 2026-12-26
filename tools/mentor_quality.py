# -*- coding: utf-8 -*-
"""导师做法检索：字面路径 vs 语义混合，差多少？

背景
----
Python 侧的做法检索是「字面 0.6 + LSA 语义 0.4」加权（`mentor_index.npz` 6.3 MB）。
客户端不打包向量，只走字面。这份脚本量化「不打包的代价」。

口径
----
对同一批查询，分别取两种检索的 top-2：
  overlap@1 / overlap@2  两边结果的重合度
  score_gap              字面命中的分数（越大说明匹配越实）

运行：
    python -X utf8 tools/mentor_quality.py
"""

from __future__ import annotations

import json
import os
import sys

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
sys.path.insert(0, os.path.join(ROOT, "server"))

import fusion_distilled as distill   # noqa: E402
import fusion_feedback as feedback   # noqa: E402
import fusion_intent as intent       # noqa: E402


def main():
    with open(os.path.join(ROOT, "data", "fixtures", "kernel.json"), encoding="utf-8") as f:
        fx = json.load(f)

    cases = [c for c in fx["cases"] if c["expected"].get("mentor_query")]
    feedback.weight = lambda _id: 1.0

    # 1) 关语义
    orig_vec = distill._vec
    distill._vec = lambda: None
    lexical = {}
    for c in cases:
        q = c["expected"]["mentor_query"]
        st = c["expected"].get("mentor_stage")
        lexical[c["id"]] = [h["id"] for h in distill.search(q, stage=st, k=2)]

    # 2) 开语义（如果索引在）
    distill._vec = orig_vec
    distill._VEC_TRIED = False
    distill._VEC = None
    has_vec = distill._vec() is not None
    semantic = {}
    if has_vec:
        for c in cases:
            q = c["expected"]["mentor_query"]
            st = c["expected"].get("mentor_stage")
            semantic[c["id"]] = [h["id"] for h in distill.search(q, stage=st, k=2)]

    if not has_vec:
        print("没有语义索引，无法比较（mentor_index.npz 缺失）")
        return

    n = len(cases)
    hit1 = sum(1 for c in cases if lexical[c["id"]][:1] == semantic[c["id"]][:1])
    hit2 = sum(1 for c in cases
               if set(lexical[c["id"]][:2]) & set(semantic[c["id"]][:2]))
    nonempty = sum(1 for c in cases if lexical[c["id"]])

    print("样本 %d 条（有点做法命中 %d 条）" % (n, nonempty))
    print("  top-1 完全一致      %d / %d  (%.1f%%)" % (hit1, n, 100 * hit1 / n))
    print("  top-2 至少一条重合  %d / %d  (%.1f%%)" % (hit2, n, 100 * hit2 / n))
    print()
    print("结论：不打包 %.1f MB 向量索引，换来的差异就是上面这些。" %
          (os.path.getsize(os.path.join(ROOT, "data", "distill", "mentor_index.npz"))
           / 1024 / 1024))


if __name__ == "__main__":
    main()
