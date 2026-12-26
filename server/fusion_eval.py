# -*- coding: utf-8 -*-
"""历史回放（对齐 social-wingman v23 的 eval 子命令）。

17 条真实局面，逐条跑判断层（不花额度），看 **类型 / 回不回** 对不对。
它不是单元测试：断言的是「引擎在这句话上会不会判错」，改了判断逻辑先跑它。

case 形状（data/eval/cases.jsonl）：:

    {"her": "对滴", "ctx": ["我：…"], "expect_type": "A", "expect_should": true}
"""
from __future__ import annotations

import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import fusion_config as cfg

CASES = os.path.join(cfg.DATA_DIR, "eval", "cases.jsonl")


def load(path=None):
    p = path or CASES
    out = []
    try:
        with open(p, encoding="utf-8") as f:
            for ln in f:
                ln = ln.strip()
                if not ln:
                    continue
                try:
                    out.append(json.loads(ln))
                except Exception:
                    continue
    except Exception:
        return []
    return out


def _type_code(a):
    t = a.get("type")
    if isinstance(t, dict):
        return str(t.get("code") or t.get("name") or "")
    return str(t or "")


def run(cases=None, limit=None):
    """跑回放，返回 {total, passed, accuracy, rows[]}。"""
    import fusion_pipeline as pipeline

    items = cases if cases is not None else load()
    if limit:
        items = items[:int(limit)]
    rows, passed = [], 0
    for c in items:
        her = c.get("her") or ""
        ctx = c.get("ctx") or []
        try:
            st = pipeline.prepare(her, context=ctx, with_model=False)
            a = st.get("a") if isinstance(st, dict) and "a" in st else st
        except Exception as e:
            rows.append({"her": her, "ok": False, "error": "%s: %s" % (type(e).__name__, e)})
            continue
        got_type = _type_code(a)
        got_should = ((a.get("reply") or {}).get("should"))
        want_type = c.get("expect_type")
        want_should = c.get("expect_should")
        ok_type = (want_type is None or got_type == str(want_type))
        ok_should = (want_should is None or bool(got_should) == bool(want_should))
        ok = ok_type and ok_should
        passed += 1 if ok else 0
        rows.append({
            "her": her, "ok": ok,
            "type": got_type, "expect_type": want_type, "type_ok": ok_type,
            "should": got_should, "expect_should": want_should, "should_ok": ok_should,
        })
    total = len(rows)
    return {"total": total, "passed": passed,
            "accuracy": round(passed / float(total), 3) if total else 0.0,
            "rows": rows}


def lines(rep):
    out = ["历史回放：%d 条，通过 %d 条（%.1f%%）"
           % (rep["total"], rep["passed"], rep["accuracy"] * 100)]
    for r in rep["rows"]:
        if r.get("ok"):
            continue
        if r.get("error"):
            out.append("  ✗ %s —— 跑挂了：%s" % (r.get("her"), r["error"]))
            continue
        bits = []
        if not r.get("type_ok"):
            bits.append("类型 %s（应 %s）" % (r.get("type"), r.get("expect_type")))
        if not r.get("should_ok"):
            bits.append("回不回 %s（应 %s）" % (r.get("should"), r.get("expect_should")))
        out.append("  ✗ %s —— %s" % (r.get("her"), "；".join(bits)))
    return out
