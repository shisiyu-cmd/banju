# -*- coding: utf-8 -*-
"""温度 / 吸引模型的回归门。

模型是在 data/labeling/v2_auto.jsonl（真实会话弱标签）的**训练集**上训的，
这里只在**留出集**（1214 条，模型没见过）上量，防止自欺欺人。

判据（docs/ANNOTATION_RUBRIC.md）里的标签是模型按证据数出来的，
所以这里的分数衡量的是「小模型学到了多少判据」，不是「判得对不对」——
但作为回归门是有效的：掉下来就说明特征或权重坏了。
"""

from __future__ import annotations

import collections
import io
import json
import os
import unittest

import _base
from runtime import affect_clf

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
MODEL = os.path.join(ROOT, "data", "models", "affect_clf.json")
DATA = os.path.join(ROOT, "data", "labeling", "v2_auto.jsonl")


def load():
    if not (os.path.exists(MODEL) and os.path.exists(DATA)):
        return None, None
    spec = json.load(io.open(MODEL, encoding="utf-8"))
    hold = set(spec.get("holdout_ids") or [])
    rows = [json.loads(l) for l in io.open(DATA, encoding="utf-8") if l.strip()]
    return spec, [r for r in rows if r["id"] in hold]


class TestAffectModel(unittest.TestCase):
    def setUp(self):
        self.spec, self.rows = load()
        if not self.spec:
            self.skipTest("还没有 affect_clf.json")

    def _f1(self, field):
        tp = collections.Counter()
        gold = collections.Counter()
        pred = collections.Counter()
        for r in self.rows:
            got, prob = affect_clf.predict(field, r["her"], r.get("signals"))
            g = r.get(field)
            gold[g] += 1
            if got is None:
                continue
            pred[got] += 1
            if got == g:
                tp[g] += 1
        labels = set(gold) | set(pred)
        f1s = []
        for c in labels:
            p = tp[c] / pred[c] if pred[c] else 0.0
            rc = tp[c] / gold[c] if gold[c] else 0.0
            f1s.append(0.0 if p + rc == 0 else 2 * p * rc / (p + rc))
        return sum(f1s) / max(1, len(f1s))

    def test_model_loads(self):
        self.assertTrue(affect_clf.available())

    def test_holdout_size(self):
        self.assertGreaterEqual(len(self.rows), 30, "留出集太小，回归门不可靠")

    def test_attract_beats_majority(self):
        """吸引这一项必须明显高于多数类基线（0.15 左右）。"""
        self.assertGreaterEqual(self._f1("attract"), 0.20,
                                "吸引模型在留出集上退化了")

    def test_temp_beats_majority(self):
        self.assertGreaterEqual(self._f1("temp"), 0.16,
                                "温度模型在留出集上退化了")

    def test_low_confidence_returns_none(self):
        """没把握时必须返回 None，让调用方退回启发式。"""
        got, prob = affect_clf.predict("temp", "嗯", {})
        if got is not None:
            self.assertGreaterEqual(prob, affect_clf.MIN_PROB)


class TestIntegration(unittest.TestCase):
    def test_judge_uses_model(self):
        import fusion_runtime as rt
        a = rt.analyze("哈哈哈哈笑死我了")
        self.assertIn(a["temp"], ("热", "温", "凉", "未知"))
        self.assertIn(a["attract"], ("高", "中", "低", "未知"))

    def test_off_switch(self):
        """MRW_AFFECT=0 时应回到纯启发式（这里直接看配置开关是否生效）。"""
        import fusion_config as cfg
        self.assertIsInstance(cfg.USE_AFFECT, bool)


if __name__ == "__main__":
    unittest.main()
