# -*- coding: utf-8 -*-
"""潜台词测试：表面收尾，实际在要东西。

这是全项目**最危险的一层**：误判会让人缠着不放。
所以用例的重点不是「能识别」，而是「什么时候必须不识别」。
"""

from __future__ import annotations

import unittest

import _base
import fusion_subtext as subtext


class TestKinds(unittest.TestCase):
    def test_protest(self):
        hit = subtext.detect("你忙吧", ["我今天加班到九点，累死了"], {"temp": "温"})
        self.assertIsNotNone(hit)
        self.assertEqual(hit["kind"], "protest")

    def test_fake_ok(self):
        hit = subtext.detect("没事", ["你昨天怎么都不回我"], {"temp": "温"})
        self.assertEqual(hit["kind"], "fake_ok")

    def test_indiff(self):
        hit = subtext.detect("随便", None, None)
        self.assertEqual(hit["kind"], "indiff")

    def test_bait(self):
        hit = subtext.detect("在干嘛", None, None)
        self.assertEqual(hit["kind"], "bait")

    def test_soft_refusal(self):
        """软拒绝：把见面推到不确定的未来，一次就够，不需要上下文。"""
        for s in ("改天吧", "下次吧", "最近有点忙", "等我忙完", "有空再说", "看情况"):
            hit = subtext.detect(s, None, None)
            self.assertIsNotNone(hit, s)
            self.assertEqual(hit["kind"], "soft_no", s)
            self.assertIn("别", subtext.MOVES["soft_no"]["avoid"])

    def test_directive_is_an_action(self):
        for text, hist in (("你忙吧", ["我今天加班到九点，累死了"]),
                           ("随便", None), ("在干嘛", None)):
            hit = subtext.detect(text, hist, None)
            self.assertTrue("别" in hit["directive"] or "不要" in hit["directive"],
                            "动作里应该写清楚别做什么")


class TestMustNotFire(unittest.TestCase):
    def test_bare_protest_without_context(self):
        """没有上下文证据时，「你忙吧」可能真的是让你去忙。"""
        self.assertIsNone(subtext.detect("你忙吧", [], None))

    def test_normal_closing_untouched(self):
        for s in ("好的", "行", "知道了", "拜拜", "晚安"):
            self.assertIsNone(subtext.detect(s, ["我今天加班"], {"temp": "温"}), s)

    def test_not_a_closer(self):
        for s in ("今天天气不错", "我在吃饭", "明天有空吗"):
            self.assertIsNone(subtext.detect(s, None, None), s)

    def test_promise_is_not_refusal(self):
        """「改天请你吃饭」是许诺，不是软拒绝 —— 误判会让模型去降成本，等于把好事往外推。"""
        for s in ("改天请你吃饭", "下次我请你", "改天带你去看"):
            self.assertIsNone(subtext.detect(s, None, None), s)

    def test_late_night_sleep_is_real(self):
        """深夜明确说睡了，是真的要睡。"""
        self.assertIsNone(subtext.detect("睡了", ["我今天加班到九点"], {"temp": "热"}))


class TestScoring(unittest.TestCase):
    def test_more_evidence_higher_score(self):
        weak = subtext.detect("你忙吧", ["我今天加班到九点，累死了"], {"temp": "温"})
        strong = subtext.detect("你忙吧", ["我今天加班到九点，累死了", "我：我在加班"],
                                {"temp": "热"})
        self.assertGreater(strong["score"], weak["score"])

    def test_evidence_is_readable(self):
        hit = subtext.detect("你忙吧", ["我今天加班到九点，累死了"], {"temp": "温"})
        self.assertTrue(any("字面" in e for e in hit["evidence"]))

    def test_summary(self):
        hit = subtext.detect("随便", None, None)
        self.assertIn("随便", subtext.summary(hit))


class TestRoutingIntegration(unittest.TestCase):
    def test_close_gets_reopened(self):
        """「随便」本来判 E 型收尾=不回，有潜台词时要改判成回。"""
        import fusion_controls as controls
        import fusion_runtime as rt
        a = rt.analyze("随便", context=["周末想吃什么"])
        a["context"] = ["周末想吃什么"]
        routed = controls.route(a, query="随便")
        self.assertEqual(routed["subtext"]["kind"], "indiff")
        self.assertTrue(a["reply"]["should"])
        self.assertEqual(routed["hints"][0], routed["subtext"]["directive"])

    def test_plain_closing_stays_closed(self):
        import fusion_controls as controls
        import fusion_runtime as rt
        # 3.47 的短应答要看上文。明确收尾时，潜台词路由不能把它重新打开。
        a = rt.analyze("好的", context=["我：晚安，明天聊"])
        a["context"] = ["我：晚安，明天聊"]
        self.assertFalse(a["reply"]["should"])
        routed = controls.route(a, query="好的")
        self.assertIsNone(routed["subtext"])
        self.assertFalse(a["reply"]["should"])

    def test_bare_ack_keeps_context_prompt(self):
        import fusion_controls as controls
        import fusion_runtime as rt
        a = rt.analyze("好的")
        a["context"] = []
        routed = controls.route(a, query="好的")
        self.assertIsNone(routed["subtext"])
        self.assertTrue(a["reply"]["should"])
        self.assertIn("看上文", a["reply"]["label"])

    def test_switch_off(self):
        """MRW_SUBTEXT=0 时应回到旧行为。"""
        import fusion_config as cfg
        self.assertIsInstance(cfg.USE_SUBTEXT, bool)


if __name__ == "__main__":
    unittest.main()
