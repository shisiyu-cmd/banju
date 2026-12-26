# -*- coding: utf-8 -*-
"""意图识别测试：她这句话在要什么。

这层的价值是「区分」——「她问周末有空吗」和「她抱怨你不找她」
不该回同一句话。判错了会把她往反方向带，所以只收高精度句式：
宁可漏，不可错。
"""

from __future__ import annotations

import unittest

import _base
import fusion_intent as intent
import fusion_model as model


class TestDetect(unittest.TestCase):
    def test_complaint(self):
        self.assertEqual(intent.detect("你最近怎么都不找我")[0],
                         "complaint_no_initiative")
        self.assertEqual(intent.detect("你是不是不想理我")[0],
                         "complaint_no_initiative")

    def test_preoccupied(self):
        self.assertEqual(intent.detect("我和闺蜜出去玩")[0], "preoccupied")
        self.assertEqual(intent.detect("我周末有事")[0], "preoccupied")

    def test_distress(self):
        self.assertEqual(intent.detect("被领导骂了一顿")[0], "distress")
        self.assertEqual(intent.detect("有点累了想早点回去")[0], "distress")

    def test_closing(self):
        for s in ("哦", "嗯", "晚安", "先这样"):
            self.assertEqual(intent.detect(s)[0], "closing", s)

    def test_relationship_check(self):
        self.assertEqual(intent.detect("我们是不是发展太快了")[0],
                         "relationship_check")

    def test_invite_push(self):
        self.assertEqual(intent.detect("明天几点见")[0], "invite_push")

    def test_leadin_stripped(self):
        """用户常写成「她说：……」，这层壳不该影响判断。"""
        self.assertEqual(intent.detect("她说：你最近怎么都不找我")[0],
                         "complaint_no_initiative")

    def test_unknown_returns_none(self):
        """判不出来就返回 None，不硬塞一个动作。"""
        self.assertIsNone(intent.detect("今天天气不错")[0])

    def test_directive_is_concrete(self):
        d, name = intent.directive("你最近怎么都不找我")
        self.assertEqual(name, "complaint_no_initiative")
        self.assertIn("承认", d)
        self.assertNotIn("原则", d, "动作要具体，不能是抽象原则")


class TestTemplateGate(unittest.TestCase):
    """「A 还是 B 你挑一个」是被用户一眼看穿的模板句。"""

    def test_template_rejected(self):
        self.assertEqual(model.is_bad("周六下午还是周日晚上 你挑一个"), "模板句")
        self.assertEqual(model.is_bad("三点或五点 你选一个"), "模板句")

    def test_normal_reply_passes(self):
        self.assertIsNone(model.is_bad("明天三点 老地方见"))

    def test_existing_rules_still_hold(self):
        self.assertEqual(model.is_bad("你说得对"), "套话")
        self.assertEqual(model.is_bad("你开心吗"), "问句")


class TestIntentInRouting(unittest.TestCase):
    """意图要真的进到给模型的提示里，且排在最前面。"""

    def test_action_first_hint(self):
        import fusion_pipeline as pipeline
        st = pipeline.prepare("你最近怎么都不找我", with_model=True)
        hints = st["for_model"].get("hints") or []
        self.assertTrue(hints, "应该有提示")
        self.assertIn("承认", hints[0], hints[:2])
        self.assertEqual(st["for_model"].get("intent"), "complaint_no_initiative")

    def test_no_intent_no_directive(self):
        import fusion_pipeline as pipeline
        st = pipeline.prepare("今天天气不错", with_model=True)
        self.assertIsNone(st["for_model"].get("intent"))


    def test_invite_push_expanded(self):
        """邀约的最早形态：「明天有空吗」比「我订了」更常见，原来一条都没命中。"""
        for s in ("明天有空吗", "周末一起去看那个展？", "那三点吧 老地方"):
            self.assertEqual(intent.detect(s)[0], "invite_push", s)

    def test_family_pressure(self):
        """家里催：压力来自家人，回法和普通「累」不同。"""
        for s in ("我妈又催我了", "我妈又催我结婚了，烦死了", "家里人一直念叨"):
            self.assertEqual(intent.detect(s)[0], "family_pressure", s)

    def test_cold_signal(self):
        """用户在描述她的冷淡，不是她发来的话 —— 要单独给动作。"""
        for s in ("她好像不太想理我", "她回了个嗯就没下文了"):
            self.assertEqual(intent.detect(s)[0], "cold_signal", s)

    def test_ping_and_reporting(self):
        self.assertEqual(intent.detect("在吗")[0], "ping")
        self.assertEqual(intent.detect("到家了")[0], "reporting")

    def test_distress_subject_guard(self):
        """「你是不是太累了」是在关心你，「扫地很累」是讲道理，都不是她在难受。"""
        self.assertEqual(intent.detect("你是不是工作太累了？")[0], None)
        self.assertEqual(intent.detect("他工作上很累")[0], None)
        self.assertEqual(intent.detect("有点累了想早点回去")[0], "distress")

    def test_closing_variants(self):
        for s in ("随便吧", "都行", "晚安 明天见"):
            self.assertEqual(intent.detect(s)[0], "closing", s)


if __name__ == "__main__":
    unittest.main()
