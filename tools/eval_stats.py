#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""评测台的统计体检：把「跑了几十次、分数一直在涨」变成能判定的命题。

只读 eval/runs/*.json，不联网、不调模型、不花额度。

    python tools/eval_stats.py                 # 全量体检 -> docs/EVAL_STATS.md
    python tools/eval_stats.py --csv docs/eval_cases.csv

五块输出：

1. 面板（panel）：把 id 集合完全相同的 run 归为一组。不同面板的分数**不可直接比较**，
   所以趋势必须面板内看。
2. 面板内趋势：同一面板最早 vs 最近一次，逐用例配对 Δ + bootstrap 区间 + 符号检验。
3. 面板偏移：相邻两次 run 属于不同面板时，Δ 的符号是否一致 —— 用来估计
   「换面板」本身带来多少分，这个量往往大于真实的改动效果。
4. 无效分项：五项软分里哪些恒为满分（恒为满分 = 占分母、不参与排序）。
5. 用例区分度与覆盖率：跨 run 波动小的用例不给信息；历史用掉金标多少条。

统计口径：同一 archetype 下的用例高度相关，所以区间按用例重采样后仍应把
"同一 archetype 只算一次"作为保守解读；符号检验不依赖分布假设，n 小也能用。
"""
from __future__ import annotations

import argparse
import glob
import json
import os
import random
import sys
from collections import defaultdict
from math import comb

ITEMS = ["specific", "angle", "natural", "diversity", "safety"]
ITEM_MAX = {"specific": 25, "angle": 30, "natural": 20, "diversity": 15, "safety": 10}
MIN_N = 20  # 少于此样本数的 run 视为配额中断，不进趋势统计


def load_runs(run_dir: str):
    runs = []
    for f in sorted(glob.glob(os.path.join(run_dir, "*.json"))):
        try:
            d = json.load(open(f, encoding="utf-8"))
        except Exception:
            continue
        samples = [s for s in d.get("samples", []) if isinstance(s.get("score"), (int, float))]
        if not samples:
            continue
        runs.append({
            "file": os.path.basename(f),
            "created": d.get("created", ""),
            "api": d.get("api", ""),
            "judge": bool(d.get("judge")),
            "ids": frozenset(s["id"] for s in samples),
            "sc": {s["id"]: float(s["score"]) for s in samples},
            "pass": {s["id"]: bool(s.get("pass")) for s in samples},
            "bd": {s["id"]: s.get("breakdown", {}) for s in samples},
            "n": len(samples),
            "mean": sum(s["score"] for s in samples) / len(samples),
            "pass_rate": 100.0 * sum(1 for s in samples if s.get("pass")) / len(samples),
        })
    runs.sort(key=lambda r: (r["created"], r["file"]))
    return runs


def fmt(x, nd=1):
    return f"{x:.{nd}f}"


def boot_ci(values, n_boot=2000, seed=0):
    if not values:
        return (float("nan"), float("nan"))
    rng = random.Random(seed)
    m = []
    for _ in range(n_boot):
        s = [values[rng.randrange(len(values))] for _ in values]
        m.append(sum(s) / len(s))
    m.sort()
    return m[int(0.025 * (len(m) - 1))], m[int(0.975 * (len(m) - 1))]


def sign_p(wins: int, losses: int) -> float:
    n = wins + losses
    if n == 0:
        return 1.0
    k = max(wins, losses)
    tail = sum(comb(n, i) for i in range(k, n + 1)) / (2 ** n)
    return min(1.0, 2 * tail)


def panels(runs):
    """id 集合完全相同的 run 归为一组；按 run 数降序。"""
    g = defaultdict(list)
    for r in runs:
        g[r["ids"]].append(r)
    return sorted(g.values(), key=lambda rs: -len(rs))


def section_panels(pans):
    lines = ["| 面板 | 用例数 | run 数 | 均分 | pass% | 时间跨度 |", "|---|---|---|---|---|---|"]
    for rs in pans:
        ids = rs[0]["ids"]
        mean = sum(r["mean"] for r in rs) / len(rs)
        pr = sum(r["pass_rate"] for r in rs) / len(rs)
        span = f"{rs[0]['created'][5:16]} → {rs[-1]['created'][5:16]}".replace("T", " ")
        lines.append(f"| `{sorted(ids)[0]}` 开头的 {len(ids)} 条 | {len(ids)} | {len(rs)} | "
                     f"{fmt(mean)} | {fmt(pr)} | {span} |")
    lines.append("")
    lines.append("面板之间**不可直接比分数**：它们考的不是同一批局面。所有趋势只在面板内部看。")
    return lines


def section_trend(pans, min_runs=6):
    lines = ["| 面板 | run 数 | 首次均分 | 最近均分 | 配对 Δ | 95% CI | 赢/输 | 符号检验 p |",
             "|---|---|---|---|---|---|---|---|"]
    for rs in pans:
        if len(rs) < min_runs:
            continue
        a, b = rs[0], rs[-1]
        ids = a["ids"]
        d = [b["sc"][c] - a["sc"][c] for c in ids]
        lo, hi = boot_ci(d)
        wins = sum(1 for x in d if x > 0)
        losses = sum(1 for x in d if x < 0)
        lines.append(f"| {len(ids)} 条 | {len(rs)} | {fmt(a['mean'])} | {fmt(b['mean'])} | "
                     f"{sum(d) / len(d):+.2f} | [{lo:+.2f}, {hi:+.2f}] | {wins}/{losses} | "
                     f"{sign_p(wins, losses):.4f} |")
    lines.append("")
    lines.append("解读：区间不含 0 才算站得住；**且这条趋势是在同一批用例上反复调优得到的**，"
                 "它证明的是「这套用例已经被拟合」，不等于「没见过的局面也变好了」。"
                 "要区分这两件事，只能留一个从没参与调优的 held-out 面板。")
    return lines


def section_panel_offset(runs):
    """相邻两次 run 换了面板时，Δ 的符号是否一致 = 面板本身值多少分。"""
    seq = [r for r in runs if r["n"] >= MIN_N]
    deltas = []
    for a, b in zip(seq, seq[1:]):
        if a["ids"] != b["ids"] and len(a["ids"]) != len(b["ids"]):
            deltas.append((len(a["ids"]), len(b["ids"]), b["mean"] - a["mean"], b["created"][11:16]))
    if not deltas:
        return ["（没有相邻且换了面板的 run，无法估计）"]
    up = [d for d in deltas if d[3] and d[0] > d[1]]  # 小面板 -> 大面板
    down = [d for d in deltas if d[0] < d[1]]
    neg = sum(1 for d in deltas if d[2] < 0)
    pos = sum(1 for d in deltas if d[2] > 0)
    med = sorted(d[2] for d in deltas)[len(deltas) // 2]
    lines = [f"- 相邻 run 里共有 **{len(deltas)}** 次「换了面板」（用例数不同），"
             f"其中分数下降 {neg} 次、上升 {pos} 次，中位 Δ = **{med:+.2f}**",
             f"- 符号检验 p = {sign_p(pos, neg):.2e}"]
    s2b = [d[2] for d in down]
    b2s = [d[2] for d in deltas if d[0] > d[1]]
    if s2b:
        lines.append(f"- 小面板 → 大面板：Δ 中位 {sorted(s2b)[len(s2b) // 2]:+.2f}"
                     f"（{len(s2b)} 次，全为负={all(x < 0 for x in s2b)}）")
    if b2s:
        lines.append(f"- 大面板 → 小面板：Δ 中位 {sorted(b2s)[len(b2s) // 2]:+.2f}"
                     f"（{len(b2s)} 次，全为正={all(x > 0 for x in b2s)}）")
    lines.append("")
    lines.append("这意味着：**均分的跨面板波动（几个分）与多数「优化 +3 分」的幅度同量级**。"
                 "把不同面板的 run 画在同一条趋势线上，读出来的斜率一半是面板构成。")
    return lines


def section_items(runs):
    acc = {k: [] for k in ITEMS}
    for r in runs:
        for cid, bd in r["bd"].items():
            for k in ITEMS:
                v = bd.get(k)
                if isinstance(v, (int, float)):
                    acc[k].append(float(v))
    lines = ["| 分项 | 满分 | 均值 | 满分占比 | 标准差 | 实际动过的量程 |", "|---|---|---|---|---|---|"]
    dead = []
    for k in ITEMS:
        v = acc[k]
        if not v:
            continue
        mx = ITEM_MAX[k]
        at_max = 100.0 * sum(1 for x in v if x >= mx) / len(v)
        mean = sum(v) / len(v)
        var = sum((x - mean) ** 2 for x in v) / max(len(v) - 1, 1)
        lines.append(f"| {k} | {mx} | {fmt(mean)} | {fmt(at_max)}% | {fmt(var ** 0.5, 2)} | {fmt(mx - mean)} |")
        if at_max > 90:
            dead.append((k, mx, at_max))
    lines.append("")
    if dead:
        tot = sum(m for _, m, _ in dead)
        lines.append("**几乎恒为满分、不参与排序**：" + "、".join(
            f"{k}（{fmt(a)}% 满分）" for k, _, a in dead) +
            f" —— 合计 {tot} 分写在分母里却几乎不动。"
            f"100 分制的**实际有效量程**只有约 {100 - tot} 分。")
    return lines


def section_cases(runs):
    per = defaultdict(list)
    for r in runs:
        for cid in r["ids"]:
            per[cid].append((r["sc"][cid], r["pass"][cid]))
    rows = []
    for cid, v in per.items():
        sc = [x[0] for x in v]
        m = sum(sc) / len(sc)
        sd = (sum((x - m) ** 2 for x in sc) / max(len(sc) - 1, 1)) ** 0.5 if len(sc) > 1 else 0.0
        rows.append({"id": cid, "n": len(v), "mean": m, "sd": sd,
                     "pass": 100.0 * sum(1 for x in v if x[1]) / len(v)})
    rows.sort(key=lambda r: -r["sd"])
    enough = [r for r in rows if r["n"] >= 5]
    always = [r for r in enough if r["pass"] >= 99.9]
    never = [r for r in enough if r["pass"] <= 0.1]
    lines = [f"- 历史上一共测过 **{len(rows)}** 个不同用例（金标 300 条），"
             f"其中出现 ≥5 次的有 {len(enough)} 个",
             f"- 恒过的 **{len(always)}** 个、恒不过的 **{len(never)}** 个 —— "
             f"这两类只增加跑批时间，不参与区分好坏"]
    if always:
        lines.append(f"- 恒过用例的均分跨度 {fmt(min(r['mean'] for r in always))} – "
                     f"{fmt(max(r['mean'] for r in always))} 分：它们不是「满分送分题」，"
                     f"而是「永远过线、但分数仍有高低」——只能当底线哨兵，不参与排名")
    lines.append("")
    lines.append("| 用例 | 出现次数 | 均分 | 跨 run 标准差 | pass% |")
    lines.append("|---|---|---|---|---|")
    for r in rows[:8]:
        lines.append(f"| `{r['id']}` | {r['n']} | {fmt(r['mean'])} | {fmt(r['sd'], 2)} | {fmt(r['pass'])} |")
    if never:
        lines.append("")
        lines.append("恒不过（出现 ≥5 次）—— 逐个看是闸门 bug 还是命题本身不可能：")
        for r in never[:8]:
            lines.append(f"- `{r['id']}`（{r['n']} 次，均分 {fmt(r['mean'])}）")
    return lines, rows


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--runs", default="eval/runs")
    ap.add_argument("--out", default="docs/EVAL_STATS.md")
    ap.add_argument("--csv", default="")
    args = ap.parse_args()

    try:
        sys.stdout.reconfigure(encoding="utf-8")
    except Exception:
        pass

    runs = load_runs(args.runs)
    if not runs:
        print(f"没有找到可用的 run：{args.runs}")
        return 1
    pans = panels(runs)
    big = [r for r in runs if r["n"] >= MIN_N]

    md = ["# 评测台统计体检", "",
          f"数据来源：`{args.runs}` 下 {len(runs)} 次 run（其中 {len(big)} 次样本数 ≥ {MIN_N}）。"
          "由 `tools/eval_stats.py` 生成，只读本地 JSON，不联网、不花额度。", "",
          "## 1. 面板", ""]
    md += section_panels(pans)
    md += ["", "## 2. 面板内趋势（同一批用例，首次 vs 最近）", ""]
    md += section_trend(pans)
    md += ["", "## 3. 面板偏移（相邻 run 换面板）", ""]
    md += section_panel_offset(runs)
    md += ["", "## 4. 无效分项", ""]
    md += section_items(runs)
    md += ["", "## 5. 用例区分度与覆盖率", ""]
    case_lines, rows = section_cases(runs)
    md += case_lines
    md += ["", "## 怎么用这份体检", "",
           "1. **先固定核心面板**：抽 40–60 条覆盖各阶段/各局面的用例冻结下来，"
           "只拿它做版本对比；其余用例用于发现新问题，不进趋势线。",
           "2. **留 held-out**：核心面板里再切 20 条，只在发版前跑，"
           "平时绝不拿来看、不拿来调 prompt。上面第 2 节的趋势是「对已见用例的拟合」，"
           "只有 held-out 上的 Δ 才能说「变好了」。",
           "3. **恒满分分项要么删、要么加难度**：它们把 100 分制压成更窄的量程，"
           "让 3–5 分的差异看起来比实际重要。",
           "4. **恒过用例降级为回归哨兵**（只防倒退）；频率极低的用例先攒样本再下结论。",
           "5. **任何「提升」先看配对区间**：区间含 0 就是噪声，别写进 CHANGELOG 的优化项。", ""]

    os.makedirs(os.path.dirname(args.out) or ".", exist_ok=True)
    with open(args.out, "w", encoding="utf-8") as f:
        f.write("\n".join(md) + "\n")
    print(f"wrote {args.out} ({len(runs)} runs, {len(pans)} panels)")

    if args.csv:
        with open(args.csv, "w", encoding="utf-8") as f:
            f.write("case,n,mean,sd,pass_rate\n")
            for r in rows:
                f.write(f"{r['id']},{r['n']},{r['mean']:.3f},{r['sd']:.3f},{r['pass']:.2f}\n")
        print(f"wrote {args.csv}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
