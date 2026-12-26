# -*- coding: utf-8 -*-
"""把 FC / CP 能力文件合并成客户端能直接 import 的一个文件。

白名单要在客户端重建（project_selected 依赖它），而白名单来自
8 个 FC + 10 个 CP 的 hints/avoid/goal/name/desc。
一个个 import 太碎，合并成一个 `_fc.json`。

输出：<KNOW_DIR>/_fc.json
    {"fc": {...}, "cp": {...}}
"""

from __future__ import annotations

import json
import os
import sys

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
sys.path.insert(0, os.path.join(ROOT, "server"))

import fusion_config as cfg  # noqa: E402


def main():
    cap = os.path.join(cfg.KNOW_DIR, "capabilities")
    fc, cp = {}, {}
    for name in sorted(os.listdir(cap)):
        if not name.endswith(".json"):
            continue
        with open(os.path.join(cap, name), encoding="utf-8") as f:
            obj = json.load(f)
        code = name[:-5]
        if code.startswith("FC"):
            fc[code] = obj
        elif code.startswith("CP"):
            cp[code] = obj

    dest = os.path.join(cfg.KNOW_DIR, "_fc.json")
    with open(dest, "w", encoding="utf-8") as f:
        json.dump({"fc": fc, "cp": cp}, f, ensure_ascii=False, separators=(",", ":"))
    print("FC %d | CP %d | %.1f KB → %s"
          % (len(fc), len(cp), os.path.getsize(dest) / 1024, dest))


if __name__ == "__main__":
    main()
