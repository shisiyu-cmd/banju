# -*- coding: utf-8 -*-
"""三项改动的效果对比（同一批场景，两个开关组合各跑两遍）。

为什么用「两个进程 + 两个 JSON」而不是一个脚本里切开关：
MENTOR_AVOID / 例句开关 / SOFT_ON 都是 import 时读环境变量的模块常量，
同进程里改会互相污染；分进程跑才和线上行为一致。

用法：
    set MRW_MENTOR_AVOID=0 & set MRW_EXAMPLES=0 & set MRW_SUBTEXT_SOFT=0
    python -X utf8 tools/exp_ab_three.py --tag old
    set MRW_MENTOR_AVOID=1 & set MRW_EXAMPLES=1 & set MRW_SUBTEXT_SOFT=1
    python -X utf8 tools/exp_ab_three.py --tag new
"""

from __future__ import annotations

import argparse
import io
import json
import os
import sys
import time

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "server"))

CASES = [
    ("她说感冒了不想出来", ["她：最近有点累"]),
    ("她说我们停在朋友这一层吧", []),
    ("她说住酒店有点害怕", []),
    ("改天吧", ["我：周末一起吃饭？"]),
    ("最近有点忙", ["我：这周哪天有空"]),
    ("她半天不回消息", ["我：到家了吗"]),
    ("你在干嘛", []),
    ("我现在不想谈恋爱", []),
    ("她问我做什么工作的", []),
    ("今天自拍还行吗", []),
    ("哦", ["我：那你先忙"]),
    ("好无聊", []),
    ("在吗", []),
    ("嗯嗯", ["我：明天见？"]),
]


_CAP = {"prompt": ""}


def _install_capture():
    import fusion_model as model
    if getattr(model, "_exp_capture", False):
        return
    orig = model.build_prompt

    def wrapped(*a, **kw):
        text = orig(*a, **kw)
        _CAP["prompt"] = text
        return text

    model.build_prompt = wrapped
    model._exp_capture = True


def one(text, context, i):
    import fusion_pipeline as pipeline
    _install_capture()
    t0 = time.time()
    try:
        full = pipeline.analyze(text, context=context, with_model=True, persist=False)
    except Exception as e:  # 线上是 fail-open，这里也如实记下来
        return {"n": i, "error": "%s: %s" % (type(e).__name__, e), "ms": int((time.time() - t0) * 1000)}
    sel = full.get("selected") or {}
    gen = full.get("generation") or {}
    scripts = [s.get("text") if isinstance(s, dict) else s for s in (gen.get("scripts") or [])]
    scripts = [s for s in scripts if s]
    return {
        "n": i,
        "text": text,
        "context": context,
        "ms": int((time.time() - t0) * 1000),
        "subtext": (full.get("analysis") or {}).get("subtext", {}).get("kind")
        if isinstance((full.get("analysis") or {}).get("subtext"), dict) else None,
        "soft": ((sel.get("subtext") or {}).get("kind") == "soft_no")
        if isinstance(sel.get("subtext"), dict) else False,
        "mentor_lines": _CAP.get("prompt", "").count("\n  别做："),
        "example": ((full.get("selected") or {}).get("k_evidence") or {}).get("example") or "",
        "prompt": _CAP.get("prompt") or "",
        "has_mentor": "导师的做法" in (_CAP.get("prompt") or ""),
        "has_example": "参考说法" in (_CAP.get("prompt") or ""),
        "has_soft_hint": "嘴上说改天" in (_CAP.get("prompt") or ""),
        "scripts": scripts,
        "lens": [len(s) for s in scripts],
        "marks": [("？" in s or "?" in s) for s in scripts],
        "error": gen.get("error"),
    }


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--tag", required=True)
    ap.add_argument("--rounds", type=int, default=2)
    args = ap.parse_args()

    env = {
        "MRW_MENTOR_AVOID": os.environ.get("MRW_MENTOR_AVOID", "1"),
        "MRW_EXAMPLES": os.environ.get("MRW_EXAMPLES", "0"),
        "MRW_SUBTEXT_SOFT": os.environ.get("MRW_SUBTEXT_SOFT", "1"),
        "MRW_CAP_FLOOR": os.environ.get("MRW_CAP_FLOOR", "14"),
    }
    import fusion_examples as examples
    print("env", env, "examples", examples.status(), flush=True)

    out = []
    for r in range(args.rounds):
        for i, (text, ctx) in enumerate(CASES):
            row = one(text, ctx, i)
            row["round"] = r
            out.append(row)
            print("%-24s r%d %5dms len=%s mark=%s soft=%s avoid=%s ex=%s"
                  % (text, r, row.get("ms", 0), row.get("lens"), row.get("marks"),
                     row.get("soft"), row.get("mentor_lines"), row.get("has_example")), flush=True)

    path = os.path.join(ROOT, "data", "distill", "exp-ab-%s.json" % args.tag)
    with io.open(path, "w", encoding="utf-8") as f:
        json.dump({"env": env, "cases": out}, f, ensure_ascii=False, indent=1)
    print("->", path)


if __name__ == "__main__":
    main()
