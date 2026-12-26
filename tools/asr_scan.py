#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""asr_scan.py —— 扫一个目录里的音视频，统计时长、体积、分组，并给出转写工时估算。

只读文件头（不解码），所以 250GB 的库也能几十秒扫完。

用法：
    python -X utf8 tools/asr_scan.py "D:\\梵公子"
    python -X utf8 tools/asr_scan.py "D:\\梵公子" --json out.json
    python -X utf8 tools/asr_scan.py "D:\\梵公子" --speed 3.5

--speed 是转写倍速（相对实时）。large-v3-turbo + int8 + 8 线程在本机实测约
3.0–3.5×，取 3.2 做估算更稳。
"""
from __future__ import annotations

import argparse
import json
import os
import sys
import time

EXT = {".mp4", ".mkv", ".avi", ".mov", ".flv", ".wmv", ".ts", ".m4v", ".rmvb", ".webm", ".mp3", ".m4a", ".wav"}


def duration_of(path: str) -> float:
    """返回秒数；读不到返回 -1。"""
    try:
        import av
    except Exception:
        return -1.0
    try:
        with av.open(path, metadata_errors="ignore") as c:
            if c.duration:
                return c.duration / 1_000_000.0
            best = 0.0
            for st in c.streams:
                if st.duration and st.time_base:
                    best = max(best, float(st.duration * st.time_base))
            return best or -1.0
    except Exception:
        return -1.0


def group_of(rel: str) -> str:
    """取一级目录当分组；根目录文件归到「(根)」。"""
    parts = rel.replace("\\", "/").split("/")
    return parts[0] if len(parts) > 1 else "(根)"


def hms(sec: float) -> str:
    if sec < 0:
        return "?"
    sec = int(sec)
    return f"{sec // 3600}:{sec % 3600 // 60:02d}:{sec % 60:02d}"


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("root")
    ap.add_argument("--json", default=None)
    ap.add_argument("--speed", type=float, default=3.2, help="转写倍速（实时=1），默认 3.2")
    ap.add_argument("--threads", type=int, default=8)
    args = ap.parse_args()

    root = os.path.abspath(args.root)
    if not os.path.isdir(root):
        print("目录不存在：", root)
        return 2

    t0 = time.time()
    rows = []
    for dirpath, _dirnames, filenames in os.walk(root):
        for fn in filenames:
            if os.path.splitext(fn)[1].lower() not in EXT:
                continue
            full = os.path.join(dirpath, fn)
            try:
                size = os.path.getsize(full)
            except OSError:
                continue
            rel = os.path.relpath(full, root)
            rows.append({"path": full, "rel": rel, "group": group_of(rel), "bytes": size,
                         "sec": duration_of(full)})

    rows.sort(key=lambda r: (-(r["sec"] if r["sec"] > 0 else 0), r["rel"]))
    total_sec = sum(r["sec"] for r in rows if r["sec"] > 0)
    total_gb = sum(r["bytes"] for r in rows) / 1024 ** 3
    unknown = sum(1 for r in rows if r["sec"] <= 0)

    print("=" * 78)
    print(f"根目录 : {root}")
    print(f"文件数 : {len(rows)}    体积 : {total_gb:.2f} GB    总时长 : {hms(total_sec)}"
          f"{'    (读不到时长 ' + str(unknown) + ' 个)' if unknown else ''}")
    print(f"转写估算（{args.speed}× 实时，{args.threads} 线程）：约 {total_sec / args.speed / 3600:.1f} 小时")
    print("=" * 78)

    groups: dict[str, dict] = {}
    for r in rows:
        g = groups.setdefault(r["group"], {"n": 0, "sec": 0.0, "gb": 0.0})
        g["n"] += 1
        g["sec"] += max(r["sec"], 0)
        g["gb"] += r["bytes"] / 1024 ** 3
    print(f"{'分组':<44}{'个数':>5}{'时长':>12}{'体积':>10}")
    for name, g in sorted(groups.items(), key=lambda kv: -kv[1]["sec"]):
        shown = name if len(name) <= 42 else name[:40] + "…"
        print(f"{shown:<44}{g['n']:>5}{hms(g['sec']):>12}{g['gb']:>9.1f}G")
    print("-" * 78)

    print("最长的 15 个：")
    for r in rows[:15]:
        print(f"  {hms(r['sec']):>9}  {r['bytes'] / 1024 ** 3:5.2f}G  {r['rel']}")

    if args.json:
        with open(args.json, "w", encoding="utf-8") as f:
            json.dump({"root": root, "total_sec": total_sec, "total_gb": total_gb,
                       "speed": args.speed, "rows": rows}, f, ensure_ascii=False, indent=1)
        print(f"\n明细已写入 {args.json}")
    print(f"\n扫描耗时 {time.time() - t0:.1f}s")
    return 0


if __name__ == "__main__":
    sys.exit(main())
