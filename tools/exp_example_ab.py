"""A/B：现有提示词 vs 现有提示词 + 1 条「例句库」里的可发短句（<=35 字）。

与 exp_raw_retrieval.py 同样的 8 个场景、同样的 prompt 构建，只把「原文节选」换成
「例句库命中句」，用来判断例句库这条路线值不值得接进产品。
"""
from __future__ import annotations

import json
import os
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
PROJ = os.path.dirname(HERE)
sys.path.insert(0, os.path.join(PROJ, "server"))
sys.path.insert(0, HERE)

import fusion_model as model  # noqa: E402
import fusion_pipeline as pipeline  # noqa: E402
import fusion_providers as providers  # noqa: E402
from example_search import Bank  # noqa: E402

SCENARIOS = [
    ("我这两天感冒了，不想出门", ["我：周末出来逛逛？"]),
    ("我觉得我们现在就是朋友", ["我：昨天聊得挺开心的"]),
    ("我们是不是太快了", ["我：那今晚我订个房间"]),
    ("住酒店我有点害怕", ["我：晚上别回去了"]),
    ("今天这套好看吗", ["她：刚下班拍的"]),
    ("你是做什么工作的呀", []),
    ("这周末有点忙，再看看", ["我：那周六下午？"]),
    ("我现在不想谈恋爱", ["我：我们认识也一个多月了"]),
]


def main() -> int:
    bank = Bank()
    chain = model.probe()
    if not chain:
        print("NO PROVIDER:", model.unavailable_reason())
        return 2
    item = providers.resolve(chain[0])

    rows = []
    for text, ctx in SCENARIOS:
        out = pipeline.analyze(text, context=ctx, with_model=False)
        analysis, selected = out["analysis"], out["selected"]
        base = model.build_prompt(analysis, selected, ctx)
        stage = (selected.get("scenes") or [None])[0]
        hits = bank.search(text, stage=stage, k=1)
        ex = hits[0][1]["text"] if hits else ""
        score = hits[0][0] if hits else 0.0

        var = base
        if ex:
            var = base + "\n\n参考说法（同类场景里一句能直接发的话，学落点，别照抄）：\n" + ex

        res = {}
        for tag, prompt in (("A 现有", base), ("C +例句", var)):
            t0 = time.time()
            try:
                raw, _ = model._call_provider(item, model.SYSTEM, prompt)
                method, script = model.parse(raw)
                gate = model.is_bad(script)
            except Exception as exc:  # noqa: BLE001
                method, script, gate = "", f"<error {exc}>", "error"
            res[tag] = {"method": method, "script": script, "gate": gate,
                        "ms": int((time.time() - t0) * 1000)}

        rows.append({"text": text, "hit": ex, "score": score, "A": res["A 现有"], "C": res["C +例句"]})
        print("=" * 74)
        print(f"[{text}]  例句命中={score}  {ex or '（无命中）'}")
        print(f"  A 现有  : {res['A 现有']['script']}")
        print(f"  C +例句 : {res['C +例句']['script']}   闸门={res['C +例句']['gate']}")
        sys.stdout.flush()

    covered = [r for r in rows if r["hit"]]
    print("=" * 74)
    print(f"覆盖 {len(covered)}/{len(rows)}；改动 {sum(1 for r in rows if r['A']['script'] != r['C']['script'])}/{len(rows)}")
    with open(os.path.join(HERE, "exp_example_ab.out.json"), "w", encoding="utf-8") as fh:
        json.dump(rows, fh, ensure_ascii=False, indent=1)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
