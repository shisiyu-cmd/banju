# -*- coding: utf-8 -*-
"""把 examples.lookup.json 压成前端可直接 import 的紧凑表。

- 去掉例句库黑名单里的句子、去掉问句结尾的例句
- 合并人工覆盖（data/distill/examples.overrides.json）：高频场景优先用调过的说法
- 输出 web/src/data/examples.lookup.json：{"v":1,"idf":{...},"items":[["问法","例句"],...]}
"""

from __future__ import annotations

import io
import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT / "data" / "distill" / "examples.lookup.json"
DENY = ROOT / "data" / "distill" / "examples.deny.json"
OVERRIDE = ROOT / "data" / "distill" / "examples.overrides.json"
OUT = ROOT / "web" / "src" / "data" / "examples.lookup.json"

ASKS = re.compile(r"[？?]\s*$|吗\s*$")


def main() -> int:
    src = json.load(io.open(SRC, encoding="utf-8"))
    deny = set()
    if DENY.exists():
        deny = set(json.load(io.open(DENY, encoding="utf-8")).get("texts") or [])

    seen: dict[str, str] = {}
    over = {}
    if OVERRIDE.exists():
        over = json.load(io.open(OVERRIDE, encoding="utf-8")).get("items") or {}
    for q, ex in over.items():
        seen[q] = ex

    kept = 0
    for it in src["items"]:
        q, ex = it["q"], it["ex"]
        if q in seen or len(q) < 2:
            continue
        if ex in deny or ASKS.search(ex) or len(ex) < 4:
            continue
        seen[q] = ex
        kept += 1

    OUT.parent.mkdir(parents=True, exist_ok=True)
    payload = {"v": 1, "idf": src["idf"], "items": [[q, ex] for q, ex in seen.items()]}
    OUT.write_text(json.dumps(payload, ensure_ascii=False, separators=(",", ":")) + "\n",
                   encoding="utf-8")
    print("查表 %d 条（覆盖 %d + 语料 %d），%.1f KB -> %s"
          % (len(seen), len(over), kept, OUT.stat().st_size / 1024, OUT))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
