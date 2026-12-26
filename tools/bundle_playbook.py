# -*- coding: utf-8 -*-
"""把动作库（fusion_playbook）导出成 JSON，给 TS 内核直接用。

为什么用导出而不是手抄一遍
--------------------------
动作库是「这一句该怎么起手」的核心文本，手抄一个标点错了，
模型写出来的话就会跟着歪。导出保证一个字都不差，改 Python 之后重跑即可。

输出：data/playbook.json
    {"moves": {...}, "stage_fallback": {...}}
"""

from __future__ import annotations

import json
import os
import sys

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
sys.path.insert(0, os.path.join(ROOT, "server"))

import fusion_playbook as pb  # noqa: E402


def main():
    out = {"moves": pb.MOVES, "stage_fallback": pb.STAGE_FALLBACK}
    dest = os.path.join(ROOT, "data", "playbook.json")
    with open(dest, "w", encoding="utf-8") as f:
        json.dump(out, f, ensure_ascii=False, indent=1)
    print("动作 %d 条 | 场景兜底 %d 条 | %.1f KB → %s"
          % (len(out["moves"]), len(out["stage_fallback"]),
             os.path.getsize(dest) / 1024, dest))


if __name__ == "__main__":
    main()
