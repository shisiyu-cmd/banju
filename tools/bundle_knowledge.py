# -*- coding: utf-8 -*-
"""把 K 层分片与能力映射合并成一个文件，给 TS 内核一次性加载。

为什么需要：客户端没法像 Python 那样遍历目录，
15 个分片 + 能力文件 + 映射表如果一个个 import，打包配置会很难看，
体积统计也不直观。合并成一个文件，一个 import 解决。

输出：data/knowledge/_bundle.json
    {"version": 1, "count": 681, "entries": [...], "map": {...}}

每次改知识库都要重跑：

    python -X utf8 tools/bundle_knowledge.py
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
    kd = cfg.KNOW_DIR
    kdir = os.path.join(kd, "k")
    entries = []
    for name in sorted(os.listdir(kdir)):
        if not name.endswith(".json") or name == "index.json":
            continue
        with open(os.path.join(kdir, name), encoding="utf-8") as f:
            chunk = json.load(f)
        if isinstance(chunk, list):
            entries.extend(chunk)
        elif isinstance(chunk, dict):
            entries.extend(chunk.get("entries") or chunk.get("items") or [])
    entries.sort(key=lambda e: e["id"])

    map_path = os.path.join(kd, "fusion-capability-map.json")
    with open(map_path, encoding="utf-8") as f:
        mapping = json.load(f)

    out = {
        "version": 1,
        "generated_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "count": len(entries),
        "entries": entries,
        "map": mapping,
    }
    dest = os.path.join(kd, "_bundle.json")
    with open(dest, "w", encoding="utf-8") as f:
        json.dump(out, f, ensure_ascii=False, separators=(",", ":"))

    print("原则 %d 条 | %.1f KB → %s"
          % (len(entries), os.path.getsize(dest) / 1024, dest))


if __name__ == "__main__":
    main()
