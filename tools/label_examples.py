"""给例句库做一次「能不能直接发给女生」的标注（小模型批量判，结果落盘可复核）。

输入：data/distill/examples.bank.json
输出：data/distill/examples.keep.json  {"keep": [...], "drop": [...], "why": {id: 原因}}
跑法：bot_env\\Scripts\\python.exe tools\\label_examples.py [--batch 20] [--dry-run]
"""
from __future__ import annotations

import argparse
import json
import os
import re
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
PROJ = os.path.dirname(HERE)
ROOT = os.path.dirname(PROJ)
sys.path.insert(0, os.path.join(PROJ, "server"))

import fusion_model as model  # noqa: E402
import fusion_providers as providers  # noqa: E402

BANK = os.path.join(PROJ, "data", "distill", "examples.bank.json")
KEEP = os.path.join(PROJ, "data", "distill", "examples.keep.json")

SYSTEM = """你是中文语料标注员。判断一句话能不能被「男生」原样发给「正在聊天的女生」。
判定为 keep 的，必须是**男生说给女生听**的一句话：问候、回应、调情、邀约、拒绝、表态、玩笑。
以下一律 drop：
- 讲给学员听的教学/建议（「你要」「不要」「建议」「可以」「框架」「测试」开头的指导语）
- 女生自己的话、第三人称分析、导师点评
- 无法独立成句的片段、含课程/理论/术语/英文缩写的
- 纯事实陈述或复述（「我们停在朋友这一层」这类引用她的话，算 drop）
只输出 JSON：{"keep":["EX0001"],"drop":["EX0002"],"why":{"EX0002":"教学建议"}}，不要解释。"""


def _json(raw: str) -> dict:
    m = re.search(r"\{.*\}", raw, re.S)
    if not m:
        return {}
    try:
        return json.loads(m.group(0))
    except json.JSONDecodeError:
        return {}


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--batch", type=int, default=20)
    ap.add_argument("--bank", default=BANK)
    ap.add_argument("--out", default=KEEP)
    ap.add_argument("--dry-run", action="store_true")
    args = ap.parse_args()

    with open(args.bank, encoding="utf-8") as fh:
        bank = json.load(fh)
    items = bank["items"]
    if args.dry_run:
        print(f"dry-run: {len(items)} 条，分 {(len(items) + args.batch - 1) // args.batch} 批")
        return 0

    chain = model.probe()
    if not chain:
        print("NO PROVIDER:", model.unavailable_reason())
        return 2
    item = providers.resolve(chain[0])

    keep: list[str] = []
    drop: list[str] = []
    why: dict[str, str] = {}
    for i in range(0, len(items), args.batch):
        chunk = items[i:i + args.batch]
        listing = "\n".join(f"{c['id']}\t{c['text']}" for c in chunk)
        raw, _ = model._call_provider(item, SYSTEM, listing)
        got = _json(raw)
        k = [x for x in (got.get("keep") or []) if any(c["id"] == x for c in chunk)]
        d = [x for x in (got.get("drop") or []) if any(c["id"] == x for c in chunk)]
        keep.extend(k)
        drop.extend(d)
        why.update({k2: str(v) for k2, v in (got.get("why") or {}).items()})
        print(f"  批 {i // args.batch + 1}: keep={len(k)} drop={len(d)}")
        sys.stdout.flush()

    known = {c["id"] for c in items}
    keep = sorted(set(keep) & known)
    payload = {"keep": keep, "drop": sorted(set(drop) & known), "why": why}
    with open(args.out, "w", encoding="utf-8") as fh:
        json.dump(payload, fh, ensure_ascii=False, indent=1)
    print(f"标注完成：keep {len(keep)} / drop {len(drop)} → {args.out}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
