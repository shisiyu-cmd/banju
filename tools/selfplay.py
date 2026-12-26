"""自对弈 / 回放验证台。

用途：把「半句」的判断链路当成一个纯函数，在真实语料上批量跑，
拿到可复现的分布与耗时；可选调用生成层，量一下三句话的通过率。

用法：
    python -X utf8 tools/selfplay.py --mode replay --limit 800
    python -X utf8 tools/selfplay.py --mode stub  --limit 120
    set DEEPSEEK_API_KEY=sk-xxx && python -X utf8 tools/selfplay.py --mode gen --limit 60

说明：
  replay 只跑判断（不调模型），秒级完成，用于回归与分布对比。
  stub   用内置桩模型跑完整四段，验证接线（不需要 key）。
  gen    用真实 key 生成三条候选，统计闸门通过率、长度、重复率。
"""
from __future__ import annotations

import argparse
import collections
import json
import os
import sqlite3
import sys
import time

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "server"))

import fusion_model as model          # noqa: E402
import fusion_pipeline as pipeline    # noqa: E402

DB = os.path.join(ROOT, "data", "runtime", "workbench.db")


def rows(limit_conv: int | None = None, step: int = 1):
    """按会话取「她」的消息，带上前文。"""
    con = sqlite3.connect(DB)
    con.row_factory = sqlite3.Row
    convs = [r["conv_id"] for r in con.execute(
        "select distinct conv_id from messages")]
    if limit_conv:
        convs = convs[:limit_conv]
    out = []
    for conv in convs:
        msgs = list(con.execute(
            "select role, text, ts from messages where conv_id=? order by ts", (conv,)))
        for i in range(1, len(msgs), step):
            m = msgs[i]
            if m["role"] != "her":
                continue
            text = (m["text"] or "").strip()
            if not text:
                continue
            ctx = [(x["text"] or "").strip() for x in msgs[max(0, i - 6):i]]
            out.append((conv, text, ctx, m["ts"]))
    con.close()
    return out


def run_replay(items):
    stats = collections.Counter()
    temps, attracts, types = collections.Counter(), collections.Counter(), collections.Counter()
    stages = collections.Counter()
    hint_counts = collections.Counter()
    t0 = time.time()
    samples = []
    for conv, text, ctx, ts in items:
        try:
            st = pipeline.prepare(text, context=ctx, ts=ts)
        except Exception as exc:  # 单条失败不中断整批
            stats["error"] += 1
            samples.append({"text": text, "error": str(exc)[:120]})
            continue
        a = st["a"]
        routed = st["routed"]
        stats["ok"] += 1
        temps[a.get("temp")] += 1
        attracts[a.get("attract")] += 1
        types[a.get("type")] += 1
        if (a.get("reply") or {}).get("should"):
            stats["need_reply"] += 1
        sv = routed.get("stage") or {}
        stages[sv.get("name") if isinstance(sv, dict) else None] += 1
        hint_counts[len(routed.get("hints") or [])] += 1
        if len(samples) < 400:
            samples.append({
                "text": text[:40],
                "temp": a.get("temp"),
                "attract": a.get("attract"),
                "type": a.get("type"),
                "need": bool((a.get("reply") or {}).get("should")),
                "stage": (sv.get("name") if isinstance(sv, dict) else None),
                "hints": len(routed.get("hints") or []),
            })
    dt = time.time() - t0
    return {
        "n": len(items),
        "ok": stats["ok"],
        "error": stats["error"],
        "need_reply_rate": round(stats["need_reply"] / max(1, stats["ok"]), 4),
        "temp": dict(temps),
        "attract": dict(attracts),
        "type": dict(types),
        "stage": dict(stages),
        "hint_count": dict(sorted(hint_counts.items())),
        "ms_per_case": round(dt * 1000 / max(1, len(items)), 2),
        "samples": samples,
    }


def run_gen(items, limit: int, want: int):
    got = []
    ok = bad = 0
    lens, dup, ends_q = [], 0, 0
    for conv, text, ctx, ts in items[:limit]:
        st = pipeline.prepare(text, context=ctx, ts=ts)
        a, selected, routed = st["a"], st["selected"], st["routed"]
        if not (a.get("reply") or {}).get("should"):
            continue
        gen = model.generate(a, selected, context=ctx, want=want)
        scripts = [s for s in (gen.get("scripts") or []) if s]
        if scripts:
            ok += 1
            lens.extend(len(s) for s in scripts)
            if len(set(scripts)) < len(scripts):
                dup += 1
            if any(s.rstrip("。！!… ").endswith(("吗", "？", "?")) for s in scripts):
                ends_q += 1
        else:
            bad += 1
        got.append({"her": text[:40], "scripts": scripts,
                    "rejected": gen.get("rejected")})
    n = max(1, ok + bad)
    return {
        "cases": ok + bad,
        "passed": ok,
        "rejected": bad,
        "pass_rate": round(ok / n, 4),
        "avg_len": round(sum(lens) / max(1, len(lens)), 1),
        "dup_rate": round(dup / n, 4),
        "question_end_rate": round(ends_q / n, 4),
        "samples": got[:60],
    }


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--mode", choices=("replay", "stub", "gen"), default="replay")
    ap.add_argument("--limit", type=int, default=600)
    ap.add_argument("--step", type=int, default=7, help="每 N 条取一条")
    ap.add_argument("--want", type=int, default=3)
    ap.add_argument("--out", default=os.path.join(ROOT, ".tmp", "selfplay.json"))
    args = ap.parse_args()

    if args.mode == "stub":
        os.environ["MRW_MODEL"] = "stub"
    items = rows(step=args.step)[: args.limit]
    if not items:
        print("语料为空：data/runtime/workbench.db")
        return 1
    print("样本 %d 条（%s）" % (len(items), args.mode))
    out = run_replay(items) if args.mode == "replay" else run_gen(items, args.limit, args.want)
    if args.mode != "replay":
        out["judge"] = {k: v for k, v in run_replay(items).items() if k != "samples"}
    os.makedirs(os.path.dirname(args.out), exist_ok=True)
    with open(args.out, "w", encoding="utf-8") as fh:
        json.dump(out, fh, ensure_ascii=False, indent=1)
    brief = {k: v for k, v in out.items() if k != "samples"}
    print(json.dumps(brief, ensure_ascii=False, indent=1))
    print("→", args.out)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
