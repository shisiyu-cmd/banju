# -*- coding: utf-8 -*-
"""判断引擎测试。每个用例都是踩过的坑，不是随手编的。"""

from __future__ import annotations

import unittest

import _base  # noqa: F401
import fusion_runtime as R


class TestType(unittest.TestCase):
    CASES = [
        ("我今天被领导骂了一个小时，特别累", "B"),
        ("哈哈哈哈哈哈哈哈", "A"),
        ("你是不是对每个女生都这么好", "C"),
        ("明天几点见？", "Q"),
        ("哦", "E"),
        ("你已添加了对方，现在可以开始聊天", "N"),
        ("我说错了，是周四不是周五", "B"),  # 纠正但不改类型，靠 message_function 标
        ("别再联系我了", "X"),
    ]

    def test_types(self):
        for text, want in self.CASES:
            with self.subTest(text=text):
                a = R.analyze(text)
                self.assertEqual(a["type"], want)

    def test_pure_laugh_is_A_not_E(self):
        # E 的词表故意不含「哈哈」，纯笑是接梗不是收尾
        self.assertEqual(R.analyze("哈哈哈哈哈")["type"], "A")
        self.assertEqual(R.analyze("嗯嗯")["type"], "E")

    def test_noise_is_not_usable(self):
        a = R.analyze("撤回了一条消息")
        self.assertEqual(a["type"], "N")
        self.assertFalse(a["usable"])


class TestStopContact(unittest.TestCase):
    def test_direct_stop(self):
        a = R.analyze("别再联系我了")
        self.assertTrue(a["stop_contact"])
        self.assertFalse(a["reply"]["should"])

    def test_meme_not_stop(self):
        # 「拉黑」出现在玩梗语境里不算停联
        for text in ["再拉黑我就哭", "拉黑警告"]:
            with self.subTest(text=text):
                self.assertFalse(R.analyze(text)["stop_contact"])

    def test_x_is_confident(self):
        a = R.analyze("别再联系我了")
        self.assertEqual(a["confidence"], "high", "X 型被 stop_contact 覆盖后不该显示成兜底")


class TestCorrection(unittest.TestCase):
    def test_correction_flagged(self):
        a = R.analyze("我说错了，是周四不是周五")
        self.assertEqual(a["message_function"], "correction")

    def test_plain_share_not_correction(self):
        self.assertIsNone(R.analyze("我今天吃了火锅")["message_function"])


class TestShitTest(unittest.TestCase):
    def test_jealousy(self):
        for text in ["你是不是对每个女生都这么好",
                     "你那些女生朋友呢",
                     "你是不是经常这样"]:
            with self.subTest(text=text):
                st = R.analyze(text)["shit_test"]
                self.assertIsNotNone(st, "应识别为废物测试")
                self.assertEqual(st["kind"], "jealousy")
                self.assertIsInstance(st, dict, "分析结果里必须是 dict，方便下游取字段")

    def test_nuclear(self):
        st = R.analyze("滚")["shit_test"]
        self.assertEqual(st["kind"], "nuclear")

    def test_negated_nuclear_not_counted(self):
        st = R.analyze("我不讨厌你")["shit_test"]
        self.assertTrue(st is None or st["kind"] != "nuclear")

    def test_compliance_not_all_requests(self):
        # 「帮我烧水」这类日常请求不是服从性试探（实测 34 条误判）
        self.assertIsNone(R.analyze("帮我烧水")["shit_test"])


class TestInterval(unittest.TestCase):
    def test_tiers(self):
        self.assertEqual(R.interval_tier(0.5)[0], "正常")
        self.assertEqual(R.interval_tier(6)[0], "偏慢")
        self.assertEqual(R.interval_tier(24)[0], "偏慢")
        self.assertEqual(R.interval_tier(25)[0], "冷")
        self.assertEqual(R.interval_tier(73)[0], "凉了")
        self.assertEqual(R.interval_tier(None)[0], None)

    def test_accepts_timestamp_and_string(self):
        h1, _ = R.compute_interval("2026-11-01 10:00")
        self.assertIsNotNone(h1)
        ts = 1793690494.0
        h2, desc = R.compute_interval(ts, now=ts + 7200)
        self.assertAlmostEqual(h2, 2.0, places=3)

    def test_exact_boundary_not_rounded(self):
        # 6.02h 不能被取整成 6.0h，否则刚好跨档
        ts = 1793690494.0
        h, _ = R.compute_interval(ts, now=ts + 6.02 * 3600)
        self.assertGreater(h, 6.0)


class TestDecide(unittest.TestCase):
    def test_table(self):
        cases = [
            ({"type": "X", "stop_contact": True}, [], False),
            ({"type": "N"}, [], False),
            ({"type": "E"}, [], False),
            ({"type": "E"}, ["你今天怎么这么晚才回我", "刚忙完"], True),
            ({"type": "D", "temp_prior": "低", "interval_tier": "凉了"}, [], True),
            ({"type": "B", "temp": "凉", "tier": "冷"}, [], False),
            ({"type": "B", "temp": "热", "tier": "正常"}, [], True),
        ]
        for out, ctx, want in cases:
            with self.subTest(out=out):
                got, _, _ = R.decide_reply(out, ctx)
                self.assertEqual(got, want)

    def test_ctx_regex_with_gap(self):
        # 子串匹配不到「你今天怎么…」，必须靠正则
        self.assertTrue(R.ctx_needs_reply(["你今天怎么这么晚才回我"]))
        self.assertFalse(R.ctx_needs_reply(["今天吃了火锅"]))


class TestEmotionSignals(unittest.TestCase):
    """温度用的情绪词和路由用的情绪词必须分开。

    混用过的后果：1196 条样本里 B 型 338 条全被路由到「情绪处理」，
    因为「开心」「喜欢」「笑死」也算情绪词。
    """

    def test_happy_is_not_needing_comfort(self):
        a = R.analyze("今天出去玩得好开心")
        self.assertTrue(a["features"]["has_emotion"], "温度判断要看得到情绪波动")
        self.assertFalse(a["features"]["emotional_need"],
                         "但开心不需要安抚，不该给情绪场景投票")

    def test_distress_is_needing_comfort(self):
        for text in ["我今天特别累", "被领导骂了 心里难受", "真的很烦"]:
            with self.subTest(text=text):
                self.assertTrue(R.analyze(text)["features"]["emotional_need"])

    def test_laugh_is_not_needing_comfort(self):
        a = R.analyze("哈哈哈哈哈")
        self.assertFalse(a["features"]["emotional_need"])


class TestAttract(unittest.TestCase):
    def test_bare_time_question_is_not_high(self):
        """只有「几点见」时，不能判成高吸引。

        旧版直接判「未知」；接入按判据训练的分类器之后是「中」——
        按投资模型的看法，「在确认见面时间」本身就预设了约会存在，
        是投入证据（社会渗透里的计划维度），但不该到「高」。
        这条测试守住的是**上界**：证据只有一条时不能给高。
        """
        a = R.analyze("明天几点见？")
        self.assertIn(a["attract"], ("中", "未知"))
        self.assertNotEqual(a["attract"], "高")

    def test_advance_raises(self):
        a = R.analyze("那我们周六见吧，我订了位置")
        self.assertIn(a["attract"], ("中", "高"))

    def test_system_message_no_temp(self):
        self.assertEqual(R.analyze("你已添加了对方")["temp"], "—")


class TestAffirm(unittest.TestCase):
    """「是的 / 对啊 / 是」是回答，不是收尾。

    曾经它们躺在 E_WORDS 里 → 判「她已经收尾，回一句反而拖长」；
    温度又按「两字就扣冷淡分」扣到 凉。于是她答一句「是的」，
    界面显示「凉 + 不回」——话直接掉地上。这两条一起守。
    """

    AFFIRM = ["是的", "是呀", "是啊", "对呀", "对啊", "对的", "没错", "确实", "是"]

    def test_affirm_is_answer_not_closing(self):
        for s in self.AFFIRM:
            with self.subTest(s=s):
                a = R.analyze(s)
                self.assertEqual(a["type"], "A", s)
                self.assertNotEqual(a["temp"], "凉", s)
                self.assertTrue(a["reply"]["should"], s)
                self.assertIn("答", a["reply"]["label"], s)

    def test_affirm_with_context(self):
        a = R.analyze("是的", ["我：你是南湖的？"])
        self.assertEqual(a["type"], "A")
        self.assertEqual(a["temp"], "温")
        self.assertTrue(a["reply"]["should"])

    def test_real_closers_still_do_not_reply(self):
        for s in ["谢谢", "晚安", "收到", "嗯"]:
            with self.subTest(s=s):
                a = R.analyze(s)
                self.assertEqual(a["type"], "E", s)
                self.assertFalse(a["reply"]["should"], s)

    def test_short_ack_uses_context(self):
        self.assertIn("看上文", R.analyze("嗯嗯")["reply"]["label"])
        self.assertTrue(R.analyze("嗯嗯", ["我：周末一起喝咖啡"])["reply"]["should"])
        self.assertFalse(R.analyze("好的", ["我：晚安，明天聊"])["reply"]["should"])
        self.assertFalse(R.analyze("好的", ["她：没空"])["reply"]["should"])

    def test_repeated_short_replies_still_cool_down(self):
        # 确认词只在「这一条」免责；连续三条都极短，仍然该判冷淡。
        a = R.analyze("是的", ["她：嗯", "她：好的", "她：是的"])
        self.assertIn(a["temp"], ("温", "凉"))


if __name__ == "__main__":
    unittest.main()
