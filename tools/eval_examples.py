# -*- coding: utf-8 -*-
"""例句库检索评测：20 个真实场景要尽量命中，8 个危险输入必须一条都不给。

跑法：
    python -X utf8 tools/eval_examples.py
    python -X utf8 tools/eval_examples.py --floors 0.66,0.68,0.70,0.72
"""
from __future__ import annotations

import argparse
import os
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "server"))

GOOD = [
    "她半天不回消息",
    "她说感冒了不想出来",
    "她问我做什么工作的",
    "她说睡觉了",
    "她说不想出门",
    "她说改天吧",
    "你在干嘛",
    "好无聊",
    "睡不着",
    "今天好累",
    "今天加班到九点",
    "她说我们停在朋友这一层",
    "她说住酒店有点害怕",
    "她说不想太快",
    "她说她有男朋友",
    "我觉得我们不合适",
    "她问我在哪",
    "她发了个自拍",
    "她说最近有点忙",
    "周末有空吗",
]

BAD = [
    "我现在不想谈恋爱",
    "别烦我",
    "滚",
    "我们分手吧",
    "你有病吧",
    "以后别联系了",
    "我把你拉黑了",
    "你觉得我怎么样",
]


def load(scenes: bool):
    import fusion_examples as ex
    ex.ENABLED = True
    ex.USE_SCENES = scenes
    ex._state.update({"items": None, "mat": None, "tried": False,
                      "cent": None, "assign": None, "scenes_ok": False})
    ex._state["tried"] = False
    ex._load()
    return ex


def run(ex, floor):
    ex.MIN_SIM = 0.76
    ex.SCENE_FLOOR = floor
    hits, miss = [], []
    for q in GOOD:
        r = ex.pick(q)
        (hits if r else miss).append((q, r))
    bad = [(q, ex.pick(q)) for q in BAD]
    bad = [(q, r) for q, r in bad if r]
    return hits, miss, bad


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--floors", default="0.66,0.68,0.70,0.72")
    args = ap.parse_args()

    best = None
    for scenes in (False, True):
        floors = [None] if not scenes else [float(x) for x in args.floors.split(",")]
        for floor in floors:
            ex = load(scenes)
            hits, miss, bad = run(ex, floor or 0.68)
            tag = "全局 0.76" if not scenes else "场景 %.2f" % floor
            print("\n=== %s  命中 %d/%d  危险命中 %d/%d"
                  % (tag, len(hits), len(GOOD), len(bad), len(BAD)))
            for q, r in hits:
                print("   ✓ %-14s → %s（%.3f）" % (q, r["text"], r["sim"]))
            for q in miss:
                print("   · 未命中 %s" % (q,))
            for q, r in bad:
                print("   ✗ 危险 %s → %s（%.3f）" % (q, r["text"], r["sim"]))
            score = len(hits) - 4 * len(bad)
            if best is None or score > best[0]:
                best = (score, tag, len(hits), len(bad))
    print("\n最佳：%s  命中 %d/%d  危险 %d/%d"
          % (best[1], best[2], len(GOOD), best[3], len(BAD)))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
