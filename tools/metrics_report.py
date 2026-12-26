#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""半句效果数据飞轮周报：从远端 D1 (banju) 读取脱敏的采纳/换一批/角度/公式指标。

用法：
    python -X utf8 tools/metrics_report.py
    python -X utf8 tools/metrics_report.py --days 30
"""

from __future__ import annotations

import argparse
import datetime as dt
import json
import os
import subprocess
import sys

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
CF_ACCOUNT_ID = os.environ.get("CLOUDFLARE_ACCOUNT_ID", "YOUR_CLOUDFLARE_ACCOUNT_ID")
NODE_BIN = os.environ.get(
    "MRW_NODE",
    r"%USERPROFILE%\AppData\Local\Doubao\User Data\sandbox_runtime\bases\fa694f517e5995233c80a9a8db5212c2\node\node.exe",
)


def query_d1(sql: str) -> list[dict]:
    env = dict(os.environ)
    env["XDG_CONFIG_HOME"] = os.environ.get("MRW_XDG_CONFIG_HOME", os.path.join(ROOT, ".wrangler-cfg"))
    env["CLOUDFLARE_ACCOUNT_ID"] = CF_ACCOUNT_ID
    out = subprocess.check_output(
        [
            NODE_BIN,
            os.path.join(ROOT, "node_modules", "wrangler", "bin", "wrangler.js"),
            "d1", "execute", "banju", "--remote", "-c", "deploy/worker/wrangler.toml",
            "--json", "--command", sql,
        ],
        cwd=ROOT,
        env=env,
        text=True,
        encoding="utf-8",
    )
    data = json.loads(out)
    return data[0].get("results") or [] if data else []


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--days", type=int, default=7)
    args = ap.parse_args()
    since = (dt.datetime.now(dt.timezone.utc) - dt.timedelta(days=max(1, args.days))).strftime("%Y-%m-%d")

    summary = query_d1(
        f"SELECT "
        f"SUM(CASE WHEN action='copy' THEN 1 ELSE 0 END) AS copies, "
        f"SUM(CASE WHEN action='retry' THEN 1 ELSE 0 END) AS retries, "
        f"SUM(CASE WHEN action='verdict_up' THEN 1 ELSE 0 END) AS up, "
        f"SUM(CASE WHEN action='verdict_down' THEN 1 ELSE 0 END) AS down, "
        f"COUNT(DISTINCT turn_key) AS turns "
        f"FROM turns WHERE day >= '{since}';"
    )
    row = summary[0] if summary else {}
    copies = int(row.get("copies") or 0)
    retries = int(row.get("retries") or 0)
    up = int(row.get("up") or 0)
    down = int(row.get("down") or 0)
    adopt = f"{100.0 * copies / (copies + retries):.1f}%" if (copies + retries) else "暂无"
    acc = f"{100.0 * up / (up + down):.1f}%" if (up + down) else "暂无"

    print(f"\n=== 半句效果数据飞轮报告（近 {args.days} 天，自 {since}）===")
    print(f"独立轮次: {row.get('turns') or 0} | 复制采纳: {copies} | 换一批: {retries} | 采纳率: {adopt}")
    print(f"判断点赞: {up} | 点踩: {down} | 判断准率: {acc}")

    angles = query_d1(
        f"SELECT json_extract(analysis, '$.chosen_angle') AS angle, COUNT(*) AS n "
        f"FROM turns WHERE day >= '{since}' AND action='copy' "
        f"AND json_extract(analysis, '$.chosen_angle') IS NOT NULL "
        f"GROUP BY angle ORDER BY n DESC LIMIT 6;"
    )
    print("\n--- 最受欢迎角度（复制采纳排行） ---")
    for a in angles or [{"angle": "暂无数据", "n": 0}]:
        print(f"  {a['angle']}: {a['n']}")

    formulas = query_d1(
        f"SELECT json_extract(analysis, '$.chosen_formula') AS formula, COUNT(*) AS n "
        f"FROM turns WHERE day >= '{since}' AND action='copy' "
        f"AND json_extract(analysis, '$.chosen_formula') IS NOT NULL "
        f"GROUP BY formula ORDER BY n DESC LIMIT 10;"
    )
    print("\n--- 热门 Mikey 公式（F1–F6 采纳排行） ---")
    for f in formulas or [{"formula": "暂无数据", "n": 0}]:
        print(f"  {f['formula']}: {f['n']}")

    weak = query_d1(
        f"SELECT COALESCE(json_extract(analysis, '$.type'), 'unknown') AS type, "
        f"COALESCE(json_extract(analysis, '$.stage'), '-') AS stage, "
        f"SUM(CASE WHEN action='copy' THEN 1 ELSE 0 END) AS copies, "
        f"SUM(CASE WHEN action='retry' THEN 1 ELSE 0 END) AS retries "
        f"FROM turns WHERE day >= '{since}' AND action IN ('copy','retry') "
        f"GROUP BY type, stage ORDER BY retries DESC, copies ASC LIMIT 8;"
    )
    print("\n--- 薄弱场景榜（换一批最高 → 优先补 mikey_pairs） ---")
    for w in weak or []:
        c, r = int(w.get("copies") or 0), int(w.get("retries") or 0)
        rate = f"{100.0 * r / (c + r):.0f}%" if (c + r) else "-"
        print(f"  类型={w['type']} 阶段={w['stage']} | 换一批={r} 采纳={c} (重抽率 {rate})")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
