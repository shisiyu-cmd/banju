# -*- coding: utf-8 -*-
"""类型分类器的运行时测试。

训练在 experiments/train/，推理在 server/runtime/type_clf.py ——
两边特征必须逐字一致，否则线上线下的分布对不上，这是这类流水线最常见的坑。
"""

from __future__ import annotations

import os
import sys
import unittest

import _base
import fusion_runtime as rt
from runtime import type_clf

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))


class TestRuntimeCli(unittest.TestCase):
    def test_model_available(self):
        self.assertTrue(type_clf.available(), "data/models/type_clf.json 不存在，先跑训练脚本")

    def test_predict_shape(self):
        typ, prob = type_clf.predict("哈哈哈哈")
        self.assertIn(typ, ("A", "B", "C", "D", "E", "Q", "N"))
        self.assertTrue(0.0 < prob <= 1.0)

    def test_known_easy_cases(self):
        """几条几乎不可能判错的。"""
        self.assertEqual(type_clf.predict("哈哈哈哈")[0], "A")
        self.assertEqual(type_clf.predict("你是不是不喜欢我")[0], "C")

    def test_feature_parity_with_training(self):
        """运行时特征函数必须和训练侧一致。"""
        sys.path.insert(0, os.path.join(ROOT, "experiments", "train"))
        try:
            import common
        except Exception:
            self.skipTest("训练脚手架不在")
        samples = ["[捂脸]之前假期在家都有门禁", "好的呢", "明天几点见？",
                   "被领导骂了 好委屈", "哈哈哈哈哈哈哈"]
        for s in samples:
            self.assertEqual(common.vectorize(s), type_clf._vectorize(s),
                             "特征不一致：%s" % s)


class TestDetectTypeIntegration(unittest.TestCase):
    def test_narrow_rules_win(self):
        """单字、系统消息这类确定性判断不允许模型推翻。"""
        self.assertEqual(rt.detect_type("哦")[0], "E")
        self.assertEqual(rt.detect_type("嗯")[0], "E")

    def test_scheduling_question_is_q(self):
        for s in ("明天几点见？", "啥时候面完", "你在哪呢"):
            self.assertEqual(rt.detect_type(s)[0], "Q", s)

    def test_fallback_when_model_missing(self):
        """模型文件缺失时必须退回老规则，而不是崩掉。"""
        old_model, old_tried = type_clf._MODEL, type_clf._TRIED
        try:
            type_clf._MODEL, type_clf._TRIED = None, True
            typ, why = rt.detect_type("我在三里屯")
            self.assertEqual(typ, "B")
            self.assertTrue(why)
        finally:
            type_clf._MODEL, type_clf._TRIED = old_model, old_tried

    def test_reason_mentions_model(self):
        typ, why = rt.detect_type("我在三里屯")
        self.assertTrue(any("模型" in w for w in why), why)


if __name__ == "__main__":
    unittest.main()
