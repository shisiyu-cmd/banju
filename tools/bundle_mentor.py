# -*- coding: utf-8 -*-
"""导出「做法手册」的客户端版本（只留检索需要的字段）。

1,280 条做法 + 1,460 条句式，原始文件 431 KB（还带 src 等调试字段）。
客户端只用得到 id / when / do / skeletons / stage / avoid，压成数组能省一半以上。

规则化检索不需要向量索引（mentor_index.npz 6.3 MB），
正文 + 二元组 IDF 就够 —— 与 Python 侧的字面路径完全一致。

输出：data/distill/playbook.client.json
    {"rules": [[id, when, do, skeletons, stage, avoid], ...], "phrases": [...]}
"""

from __future__ import annotations

import json
import os
import sys

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
sys.path.insert(0, os.path.join(ROOT, "server"))

SRC = os.path.join(ROOT, "data", "distill", "playbook.json")
DEST = os.path.join(ROOT, "data", "distill", "playbook.client.json")


def main():
    with open(SRC, encoding="utf-8") as f:
        d = json.load(f)
    rules = []
    for r in d.get("rules") or []:
        rules.append([
            r.get("id"),
            r.get("when") or "",
            r.get("do") or "",
            (r.get("skeletons") or [])[:2],
            r.get("stage") or "",
            (r.get("avoid") or "").strip(),
        ])
    out = {"rules": rules, "phrases": (d.get("phrases") or [])[:400]}
    with open(DEST, "w", encoding="utf-8") as f:
        json.dump(out, f, ensure_ascii=False, separators=(",", ":"))

    print("做法 %d | 句式 %d" % (len(rules), len(out["phrases"])))
    print("%.1f KB → %.1f KB"
          % (os.path.getsize(SRC) / 1024, os.path.getsize(DEST) / 1024))


if __name__ == "__main__":
    main()
