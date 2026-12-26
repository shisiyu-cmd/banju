# -*- coding: utf-8 -*-
"""推进被拒的归因（fusion_refusal）。

五类原因：ASD / 误区 / 阶段 / 节奏 / 真拒。这里锁的是「哪一类占上风」，
不是分数本身——分数可以调，判错方向会让人照着错的方向改话术。
"""
from __future__ import annotations

import os
import sys
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
sys.path.insert(0, os.path.join(ROOT, "server"))

import fusion_refusal as refusal  # noqa: E402


def _assess(ctx, her, stage="网聊", temp="温", attract="中", **kw):
    a = {"stage": stage, "temp": temp, "attract": attract}
    a.update(kw)
    return refusal.assess({"ctx": list(ctx)}, her=her, a=a)


def _key(res):
    return ((res or {}).get("primary") or {}).get("key")


class TestCauses(unittest.TestCase):
    def test_asd(self):
        """她说「太快了」——怕自己显得随便，不是对你没兴趣。"""
        r = _assess(['她：天天在各大吱吱直播间', "我：周六那家鼠咖一起去吧", "她：太快了吧 我们才刚聊"],
                    "太快了吧 我们才刚聊")
        self.assertTrue(r["pushed"])
        self.assertTrue(r["refused"])
        self.assertEqual(_key(r), "asd")
        self.assertFalse(r["stop"])

    def test_misread(self):
        """她在审你「是不是对谁都这么说」——这是意图被误读。"""
        r = _assess(['她：在干嘛', "我：周末出来喝一杯", "她：你是不是对谁都这么说"],
                    "你是不是对谁都这么说", temp="凉", attract="低")
        self.assertEqual(_key(r), "misread")

    def test_tempo(self):
        """她拿忙当理由，且没有 ASD 词——是时间问题。"""
        r = _assess(["我：周六见个面吧", "她：最近加班 忙死了"], "最近加班 忙死了")
        self.assertEqual(_key(r), "tempo")

    def test_stage(self):
        """初识就提见面，她「再说吧」——阶段不够。"""
        r = _assess(["她：你好", "我：周末见一面吧", "她：再说吧"], "再说吧", stage="初识", temp="温", attract="未知")
        self.assertEqual(_key(r), "stage")

    def test_real_no(self):
        """连推两次都被挡：是真拒，要停。"""
        r = _assess(["我：周末见个面吧", "她：不了", "我：那下周呢", "她：不太方便"], "不太方便")
        self.assertEqual(_key(r), "real_no")
        self.assertTrue(r["stop"])

    def test_no_push_no_verdict(self):
        """没推进过，就不该有归因——否则等于没事找事。"""
        r = _assess(["她：今天好累", "我：早点睡"], "早点睡")
        self.assertFalse(r["pushed"])
        self.assertEqual(refusal.text_lines(r), [])

    def test_accepted(self):
        """她答应了，别硬解释成「她其实在拒」。"""
        r = _assess(["我：周末出来坐坐", "她：好啊 几点"], "好啊 几点")
        self.assertTrue(r["pushed"])
        self.assertFalse(r["refused"])


class TestOutput(unittest.TestCase):
    def test_confidence_capped(self):
        """归因是判断不是证据：把握不写 100%。"""
        r = _assess(["我：周六见一面", "她：太快了吧 我们才刚聊"], "太快了吧 我们才刚聊")
        self.assertLessEqual(r["confidence"], 95)

    def test_lines_shape(self):
        r = _assess(["我：周六见一面", "她：太快了吧 我们才刚聊"], "太快了吧 我们才刚聊")
        text = "\n".join(refusal.text_lines(r))
        self.assertIn("归因：", text)
        self.assertIn("调整：", text)

    def test_fix_scripts_are_usable(self):
        """调整建议里给的三句，要能直接发：不超 30 字、不带问号、不带感叹号。"""
        cases = [
            ['我：周六见一面', '她：太快了吧 我们才刚聊'],
            ['我：周末出来喝一杯', '她：你是不是对谁都这么说'],
            ['我：周六见个面吧', '她：最近加班 忙死了'],
        ]
        for ctx in cases:
            r = _assess(ctx, ctx[-1][2:])
            for c in r["causes"]:
                for s in c.get("lines") or []:
                    self.assertLessEqual(len(s), 30, s)
                    self.assertNotIn("？", s)
                    self.assertNotIn("?", s)
                    self.assertNotIn("！", s)


class TestDrift(unittest.TestCase):
    """她没拒，但也没按我们预期的方向走。"""

    def test_topic_switch(self):
        r = _assess(["我：我今天在鼠咖看到一只三花的 特别像你说的那只", "她：我在看新出的那个剧"],
                    "我在看新出的那个剧")
        self.assertFalse(r.get("refused"))
        self.assertEqual((r.get("drift") or {}).get("kind"), "换话题")

    def test_answer_is_not_drift(self):
        """我问「几点下班」她答「六点半」——这是答案，不是换话题。"""
        r = _assess(["我：那你平时都几点下班", "她：六点半 到家七点多"], "六点半 到家七点多")
        self.assertIsNone(r.get("drift"))

    def test_engaged_reply_is_not_drift(self):
        r = _assess(["我：今天实验室人多 站了一天", "她：我们那边也是 天天五点抢座"],
                    "我们那边也是 天天五点抢座")
        self.assertIsNone(r.get("drift"))

    def test_short_reply(self):
        r = _assess(["我：那你平时都几点下班呀", "她：嗯"], "嗯")
        self.assertEqual((r.get("drift") or {}).get("kind"), "没接")


if __name__ == "__main__":
    unittest.main()
