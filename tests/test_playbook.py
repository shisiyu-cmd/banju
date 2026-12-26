# -*- coding: utf-8 -*-
"""动作库测试：原则要能落成「这一句怎么起手」。

背景：只给抽象原则时，12 条完全不同的话里出现了 3 条
「周六还是周日 你挑一个」。原因不是模型笨，是它没拿到起手式。
"""

from __future__ import annotations

import unittest

import _base
import fusion_model as model
import fusion_pipeline as pipeline
import fusion_playbook as playbook


class TestMoves(unittest.TestCase):
    def test_every_move_has_do_and_skeleton(self):
        for key, mv in playbook.MOVES.items():
            with self.subTest(move=key):
                self.assertTrue(mv.get("do"), "动作要有可执行说明")
                self.assertTrue(mv.get("skeletons"), "动作要有骨架")
                for sk in mv["skeletons"]:
                    self.assertIn("<", sk, "骨架要留占位符，否则就是硬编码的话术")

    def test_intent_wins_over_type(self):
        mv = playbook.pick(intent="complaint_no_initiative", mtype="B")
        self.assertEqual(mv["name"], "先认，再给时间点")

    def test_type_fallback(self):
        mv = playbook.pick(intent=None, mtype="Q")
        self.assertEqual(mv["name"], "先答，答完就停")

    def test_stage_fallback(self):
        mv = playbook.pick(intent=None, mtype=None, stage="emotion")
        self.assertIn("接住", mv["do"])

    def test_default(self):
        mv = playbook.pick()
        self.assertTrue(mv["do"])


class TestPromptCarriesMove(unittest.TestCase):
    def test_move_in_prompt(self):
        st = pipeline.prepare("你最近怎么都不找我", with_model=True)
        move = st["for_model"].get("move") or {}
        self.assertEqual(move["name"], "先认，再给时间点")
        prompt = model.build_prompt(st["a"], st["for_model"], st["ctx_in"], None)
        self.assertIn("这一轮怎么接", prompt)
        self.assertIn("照这个结构写", prompt)

    def test_prompt_has_no_course_text(self):
        """动作和骨架是我们自己写的，不能夹带课程原文。"""
        import fusion_member_policy as policy
        for key, mv in playbook.MOVES.items():
            blob = mv["do"] + "".join(mv["skeletons"]) + mv.get("avoid", "")
            self.assertEqual(policy.audit(blob), [],
                             "动作库夹带了课程原文：%s" % key)


class TestParseRobust(unittest.TestCase):
    """模型经常把标签写歪，解析要兜住。"""

    def test_same_line(self):
        self.assertEqual(model.parse("方法：接人物 话术：阿姨催得勤"),
                         ("接人物", "阿姨催得勤"))

    def test_prefix_only(self):
        self.assertEqual(model.parse("话术：明天见")[1], "明天见")

    def test_residue_rejected(self):
        self.assertEqual(model.parse("方法：X\n话术：话")[1], "")

    def test_fenced(self):
        self.assertEqual(model.parse("```\n方法：A\n话术：周三老地方\n```")[1],
                         "周三老地方")


if __name__ == "__main__":
    unittest.main()
