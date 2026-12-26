# -*- coding: utf-8 -*-
"""反馈闭环测试：复制=采纳、换个说法=不采纳，权重跟着变。"""

from __future__ import annotations

import json
import os
import tempfile
import unittest

import _base
import fusion_feedback as feedback


class TestWeight(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp()
        self._old = feedback.PATH
        feedback.PATH = os.path.join(self.tmp, "fb.json")
        feedback._CACHE = None

    def tearDown(self):
        feedback.PATH = self._old
        feedback._CACHE = None

    def test_new_rule_is_neutral(self):
        self.assertEqual(feedback.weight("D9999"), 1.0)

    def test_copied_raises_weight(self):
        for _ in range(6):
            feedback.bump(["D0001"], "copied")
        self.assertGreater(feedback.weight("D0001"), 1.2)

    def test_retried_lowers_weight(self):
        for _ in range(6):
            feedback.bump(["D0002"], "retried")
        self.assertLess(feedback.weight("D0002"), 0.85)

    def test_bounds(self):
        for _ in range(50):
            feedback.bump(["D0003"], "copied")
        self.assertLessEqual(feedback.weight("D0003"), 1.4)
        for _ in range(50):
            feedback.bump(["D0004"], "retried")
        self.assertGreaterEqual(feedback.weight("D0004"), 0.7)

    def test_stats(self):
        feedback.bump(["A", "B"], "copied")
        feedback.bump(["A"], "retried")
        s = feedback.stats()
        self.assertEqual(s["copied"], 2)
        self.assertEqual(s["retried"], 1)

    def test_empty_is_noop(self):
        self.assertEqual(feedback.bump([], "copied"), 0)
        self.assertFalse(os.path.exists(feedback.PATH))

    def test_persisted(self):
        feedback.bump(["C1"], "copied")
        data = json.load(open(feedback.PATH, encoding="utf-8"))
        self.assertEqual(data["C1"]["copied"], 1)


class TestRetrievalUsesWeight(unittest.TestCase):
    """采纳过的做法，检索分要更高 —— 用同一段查询验证排序变化。"""

    def setUp(self):
        import fusion_distilled as d
        self.d = d
        self.tmp = tempfile.mkdtemp()
        self._old_path = d.PATH
        self._old_vec = d.VEC_PATH
        self._old_fb = feedback.PATH
        self.playbook = os.path.join(self.tmp, "playbook.json")
        with open(self.playbook, "w", encoding="utf-8") as f:
            json.dump({
                "rules": [
                    {"id": "D1", "when": "她抱怨你不主动找她",
                     "do": "先承认一件具体的事再给时间", "skeletons": [],
                     "avoid": "", "stage": "online"},
                    {"id": "D2", "when": "她抱怨你不主动理她",
                     "do": "先承认一下再约时间", "skeletons": [],
                     "avoid": "", "stage": "online"},
                ],
                "phrases": [],
            }, f, ensure_ascii=False)
        d.PATH = self.playbook
        d.VEC_PATH = os.path.join(self.tmp, "none.npz")
        d.reload()
        feedback.PATH = os.path.join(self.tmp, "fb.json")
        feedback._CACHE = None

    def tearDown(self):
        self.d.PATH = self._old_path
        self.d.VEC_PATH = self._old_vec
        feedback.PATH = self._old_fb
        feedback._CACHE = None
        self.d.reload()

    def test_boost_changes_order(self):
        base = [r["id"] for r in self.d.search("她抱怨你不主动找我", k=2, min_score=0.05)]
        self.assertEqual(base[0], "D1")
        for _ in range(8):
            feedback.bump(["D2"], "copied")
        for _ in range(8):
            feedback.bump(["D1"], "retried")
        after = [r["id"] for r in self.d.search("她抱怨你不主动找我", k=2, min_score=0.05)]
        self.assertEqual(after[0], "D2", "被采纳过的应排到前面：%s" % after)


if __name__ == "__main__":
    unittest.main()
