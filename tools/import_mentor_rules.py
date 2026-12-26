# -*- coding: utf-8 -*-
"""把导师实战案例规则并进「做法手册」。

输入：一份规则数组（字段与 playbook.json 的 rules 一致）
      id / when / do / skeletons / avoid / stage / src
输出：data/distill/playbook.json（幂等：同 src 的旧规则先删再写）

用法：
    python tools/import_mentor_rules.py --dry-run
    python tools/import_mentor_rules.py
    python tools/import_mentor_rules.py --src-json data/distill/mentor-1112.rules.json --tag mentor-1112

写完 playbook.json 之后要不要重生成客户端包：
    python tools/bundle_mentor.py
"""

from __future__ import annotations

import argparse
import json
import os
import shutil
import sys
import time

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
PLAYBOOK = os.path.join(ROOT, "data", "distill", "playbook.json")

REQUIRED = ("id", "when", "do", "skeletons", "stage", "src")


def load(path):
    with open(path, encoding="utf-8") as f:
        return json.load(f)


def validate(rules, allowed_stages, taken_ids):
    errs = []
    seen = set()
    for i, r in enumerate(rules):
        missing = [k for k in REQUIRED if k not in r]
        if missing:
            errs.append(f"#{i} {r.get('id', '?')} 缺字段：{', '.join(missing)}")
            continue
        if not str(r["when"]).strip():
            errs.append(f"#{i} {r['id']} when 为空")
        if not str(r["do"]).strip():
            errs.append(f"#{i} {r['id']} do 为空")
        if r["stage"] not in allowed_stages:
            errs.append(f"#{i} {r['id']} stage 非法：{r['stage']}（允许：{', '.join(sorted(allowed_stages))}）")
        if not isinstance(r["skeletons"], list) or any(not isinstance(s, str) for s in r["skeletons"]):
            errs.append(f"#{i} {r['id']} skeletons 必须是字符串数组")
        if r["id"] in seen:
            errs.append(f"#{i} {r['id']} 在本次导入里重复")
        if r["id"] in taken_ids:
            errs.append(f"#{i} {r['id']} 与已有规则 id 冲突")
        seen.add(r["id"])
    return errs


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--src-json", default=os.path.join(ROOT, "data", "distill", "mentor-1112.rules.json"))
    ap.add_argument("--tag", default="mentor-1112", help="这些规则的 src 标记；同名旧规则会被替换")
    ap.add_argument("--dry-run", action="store_true")
    args = ap.parse_args()

    book = load(PLAYBOOK)
    existing = book.get("rules") or []
    allowed = {r.get("stage") for r in existing if r.get("stage")}
    incoming = load(args.src_json)

    keep = [r for r in existing if r.get("src") != args.tag]
    replaced = len(existing) - len(keep)
    taken = {r["id"] for r in keep}
    errs = validate(incoming, allowed, taken)
    if errs:
        print("校验失败：")
        for e in errs:
            print("  -", e)
        return 1

    merged = keep + [
        {
            "when": r["when"],
            "do": r["do"],
            "skeletons": r["skeletons"],
            "avoid": r.get("avoid", ""),
            "stage": r["stage"],
            "src": r["src"],
            "id": r["id"],
        }
        for r in incoming
    ]

    print(f"已有 {len(existing)} 条；替换 {replaced} 条（src={args.tag}）；新增 {len(incoming)} 条 → 合计 {len(merged)} 条")
    by_stage = {}
    for r in incoming:
        by_stage[r["stage"]] = by_stage.get(r["stage"], 0) + 1
    print("新增按阶段：", json.dumps(by_stage, ensure_ascii=False, sort_keys=True))

    if args.dry_run:
        print("dry-run：不写文件")
        return 0

    stamp = time.strftime("%Y%m%d-%H%M%S")
    backup = f"{PLAYBOOK}.bak-{stamp}"
    shutil.copy2(PLAYBOOK, backup)
    book["rules"] = merged
    with open(PLAYBOOK, "w", encoding="utf-8") as f:
        json.dump(book, f, ensure_ascii=False, indent=1)
        f.write("\n")
    print(f"已写入 {PLAYBOOK}")
    print(f"备份：{backup}")
    print("下一步：python tools/bundle_mentor.py")
    return 0


if __name__ == "__main__":
    sys.exit(main())
