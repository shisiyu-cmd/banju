# -*- coding: utf-8 -*-
"""上文冲突识别（conflict_repair / conflict_soft）的测试。

为什么单开一个文件：这是**第一个看上文**的意图判断。
「明天再说吧」单独看什么都没有，跟在一次失约后面就是台阶。
这类规则最容易误伤（把普通的收尾判成冲突），所以用例写得细。
"""

from __future__ import annotations

import unittest

import _base
import fusion_intent as intent

CONFLICT = ["她：你昨天放我鸽子", "我：临时有事", "她：行吧，你忙"]
WARM = ["她：今天那个展好可爱", "我：你拍照了吗", "她：拍了超多"]
NEUTRAL = ["她：今天天气不错", "我：是啊"]


class TestConflictRecent(unittest.TestCase):
    def test_detects_complaint(self):
        ok, why = intent.conflict_recent(CONFLICT)
        self.assertTrue(ok)
        self.assertTrue(why)

    def test_ignores_normal_chat(self):
        self.assertFalse(intent.conflict_recent(WARM)[0])
        self.assertFalse(intent.conflict_recent(NEUTRAL)[0])

    def test_old_turns_ignored(self):
        """只看最近几句：三天前吵过架不影响今天。"""
        long_hist = CONFLICT + ["她：今天吃了火锅", "我：哪家"] * 3
        self.assertFalse(intent.conflict_recent(long_hist[-2:])[0])


class TestConflictIntent(unittest.TestCase):
    def test_neutral_line_becomes_repair(self):
        """核心用例：「明天再说吧」+ 冲突上文 = 台阶，不是邀约。"""
        name, _ = intent.detect("明天再说吧", CONFLICT)
        self.assertEqual(name, "conflict_repair")

    def test_same_line_without_conflict(self):
        """同一句话，温和上文下不该有意图。"""
        self.assertIsNone(intent.detect("明天再说吧", WARM)[0])

    def test_content_intent_not_overridden(self):
        """冲突不该盖掉句子的实际内容。"""
        self.assertEqual(intent.detect("好累啊", CONFLICT)[0], "distress")
        self.assertEqual(intent.detect("明天有空吗", CONFLICT)[0], "invite_push")

    def test_pure_ack_is_soft(self):
        for s in ("哦", "嗯", "行"):
            self.assertEqual(intent.detect(s, CONFLICT)[0], "conflict_soft", s)

    def test_no_history_unchanged(self):
        """不带上文时，行为和以前完全一致。"""
        self.assertEqual(intent.detect("明天有空吗")[0], "invite_push")
        self.assertEqual(intent.detect("哦")[0], "closing")

    def test_directive_present(self):
        action, name = intent.directive("明天再说吧", CONFLICT)
        self.assertEqual(name, "conflict_repair")
        self.assertIn("认下", action)


class TestRoutingWiring(unittest.TestCase):
    def test_directive_goes_first(self):
        """冲突动作必须排在提示最前面，否则会被别的提示盖过去。"""
        import fusion_controls as controls
        import fusion_runtime as rt
        a = rt.analyze("明天再说吧", context=CONFLICT)
        a["context"] = CONFLICT
        routed = controls.route(a, query="明天再说吧")
        self.assertEqual(routed["intent"], "conflict_repair")
        self.assertEqual(routed["hints"][0], routed["action"])

    def test_warm_context_unchanged(self):
        import fusion_controls as controls
        import fusion_runtime as rt
        a = rt.analyze("明天再说吧", context=WARM)
        a["context"] = WARM
        routed = controls.route(a, query="明天再说吧")
        self.assertIsNone(routed["intent"])


if __name__ == "__main__":
    unittest.main()
