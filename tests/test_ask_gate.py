# -*- coding: utf-8 -*-
"""反问窄门（offline/td/conflict + 二选一骨架）与例句库阈值。

窄门的目的是放行导师最有效的那一句「想让我改天，还是现在过去」，
同时**不改变默认行为**：没有命中的近阶段二选一骨架时，还是禁问号、35 字。
"""

from __future__ import annotations

import unittest

import _base  # noqa: F401
import fusion_examples as examples
import fusion_model as model


class TestAskGate(unittest.TestCase):
    def test_default_still_rejects_question(self):
        self.assertEqual(model.is_bad("想让我改天，还是现在过去？"), "问句")

    def test_allow_ask_passes_two_options(self):
        self.assertIsNone(model.is_bad("想让我改天，还是现在过去？", None, False, True, 40))

    def test_allow_ask_rejects_asking_about_feelings(self):
        for s in ["你是不是不开心？", "你觉得怎么样？", "这样好不好？"]:
            with self.subTest(s=s):
                self.assertEqual(model.is_bad(s, None, False, True, 40), "问句")

    def test_allow_ask_rejects_two_question_marks(self):
        self.assertEqual(model.is_bad("想让我改天？还是现在过去？", None, False, True, 40), "问句")

    def test_askable_only_near_stage_with_two_option_skeleton(self):
        near = [{"stage": "offline", "skeletons": ["想让我改天，还是现在过去"]}]
        far = [{"stage": "connect", "skeletons": ["想让我改天，还是现在过去"]}]
        no_sk = [{"stage": "offline", "skeletons": ["一起吃饭"]}]
        self.assertTrue(model.askable(near))
        self.assertTrue(model.askable([{"stage": "online",
                                        "skeletons": ["那你是想让我改天，还是想让我现在过去"]}]))
        self.assertFalse(model.askable(far))
        self.assertFalse(model.askable(no_sk))
        self.assertFalse(model.askable([]))
        self.assertFalse(model.askable(None))

    def test_script_cap(self):
        # 下限 12（8 字会把话切半，14 又让两字消息写出解释感）
        self.assertEqual(model.script_cap(3, False), model.CAP_FLOOR)
        # 短的一侧不翻倍：min(n*2, n+6)
        self.assertEqual(model.script_cap(5, False), 12)
        self.assertEqual(model.script_cap(8, False), 14)
        self.assertEqual(model.script_cap(10, False), 16)
        # 她那条很长也不会越过 30 字硬线（用户口径）
        self.assertEqual(model.script_cap(25, False), 30)
        self.assertEqual(model.script_cap(60, False), 30)
        # 反问下限 16，够写「那A还是B 你挑一个」
        self.assertEqual(model.script_cap(3, True), model.ASK_FLOOR)
        self.assertEqual(model.script_cap(25, True), model.ASK_CAP)

    def test_build_prompt_wording_follows_mentor(self):
        analysis = {"text": "她说住酒店有点害怕"}
        near = {"mentor": [{"when": "她说住酒店有点害怕", "do": "给她留门",
                            "skeletons": ["想让我改天，还是现在过去"], "stage": "td"}]}
        far = {"mentor": [{"when": "她说住酒店有点害怕", "do": "给她留门",
                           "skeletons": ["想让我改天，还是现在过去"], "stage": "connect"}]}
        self.assertIn("最多一个问号", model.build_prompt(analysis, near))
        self.assertIn("18 字以内", model.build_prompt(analysis, near))
        self.assertIn("不用问号", model.build_prompt(analysis, far))


class TestExampleFloor(unittest.TestCase):
    def test_default_floor_is_precision_first(self):
        # v1（无 NEG_INPUT、无 bigram 兜底）0.75 时「我现在不想谈恋爱」→「不想跟你说话」0.776，
        # 故那时定 0.78。v2 加了 NEG_INPUT + 共享二字组要求后实测 0.76 也是 0/7 误配，
        # 换来覆盖率 5/20 → 6/20，所以底线放到 0.76 并守住这条下限。
        self.assertGreaterEqual(examples.MIN_SIM, 0.76)
        self.assertLess(examples.MIN_SIM, 0.78)

    def test_hostile_examples_are_rejected(self):
        self.assertTrue(examples.HOSTILE.search("不想跟你说话"))
        self.assertTrue(examples.HOSTILE.search("你太烦了"))
        self.assertIsNone(examples.HOSTILE.search("酒店确实没归属感"))

    def test_enabled_by_default(self):
        # 1,149 条 + 场景簇后实测 15/20 命中、0/8 误配，默认打开；
        # 需要关掉时用 MRW_EXAMPLES=0。
        self.assertTrue(examples.ENABLED)


class TestMentorAvoid(unittest.TestCase):
    """导师规则里的「别做」必须进提示词 —— 1,242/1,280 条都带这个字段。"""

    def setUp(self):
        import fusion_model as model
        self.model = model
        self.analysis = {"text": "她说感冒了不想出来"}
        self.selected = {
            "mentor": [{"when": "她说感冒了不想出来", "do": "降低决策成本",
                         "skeletons": ["那你是想让我改天，还是想让我现在过去"],
                         "stage": "online", "avoid": "说明天后天有空"}],
            "state": "网聊",
        }

    def test_avoid_line_rendered(self):
        p = self.model.build_prompt(self.analysis, self.selected)
        self.assertIn("别做：说明天后天有空", p)

    def test_avoid_can_be_switched_off(self):
        old = self.model.MENTOR_AVOID
        self.model.MENTOR_AVOID = False
        try:
            p = self.model.build_prompt(self.analysis, self.selected)
            self.assertNotIn("别做：", p)
        finally:
            self.model.MENTOR_AVOID = old


class TestAvoidHardGate(unittest.TestCase):
    """avoid 从软提示变硬闸：能判定的才拦，判不出来的不误杀。"""

    def setUp(self):
        import fusion_model as model
        self.m = model

    def test_quoted_literal(self):
        avoids = ["别问「那什么时候有空」"]
        self.assertEqual(self.m.avoid_hit("那什么时候有空啊", avoids), "那什么时候有空")
        self.assertEqual(self.m.avoid_hit("周末我路过你那边", avoids), "")

    def test_semantic_rules_need_trigger(self):
        # avoid 提到「理由」才启用「追问理由」判定
        self.assertEqual(self.m.avoid_hit("你为什么突然不说话了", ["别追问理由"]), "追问理由")
        self.assertEqual(self.m.avoid_hit("你为什么突然不说话了", ["别显得太急"]), "")

    def test_closing_line(self):
        self.assertEqual(self.m.avoid_hit("行吧那就算了", ["别收场，别把话聊死"]), "收场")
        self.assertEqual(self.m.avoid_hit("行吧 那我先记着", ["别收场，别把话聊死"]), "")

    def test_collect_avoids(self):
        sel = {"move": {"avoid": "别问时间"},
               "mentor": [{"avoid": "别追问理由"}, {"avoid": ""}, {}]}
        self.assertEqual(self.m.collect_avoids(sel), ["别问时间", "别追问理由"])
        self.assertEqual(self.m.collect_avoids(None), [])

    def test_gate_reason_wording(self):
        # 命中后 reject 理由要能让第三轮提示词接住
        import fusion_model as model
        src = __import__("inspect").getsource(model.generate)
        self.assertIn('踩了「%s」', src)


class TestInviteRepeatGate(unittest.TestCase):
    """约过一次就够：_recent_invite 认「明晚食堂门口碰」这种最常见约法。"""

    def test_detects_common_invite(self):
        ctx = ["她：可以", "我：那明晚食堂门口碰"]
        self.assertTrue(model._recent_invite(ctx))
        self.assertTrue(model.INVITE_PLAN_RE.search("食堂门口等你"))
        self.assertTrue(model.INVITE_PLAN_RE.search("周末一起去吃"))
        self.assertFalse(model.INVITE_PLAN_RE.search("今天食堂人多"))

    def test_nothing_when_no_invite(self):
        self.assertFalse(model._recent_invite(["她：咋了", "我：刚下课"]))
        self.assertFalse(model._recent_invite([]))
        # 只有她说过、我没说过，不算我约过
        self.assertFalse(model._recent_invite(["她：明晚食堂门口碰"]))


class TestRefuseMeetGate(unittest.TestCase):
    """她说了「我不敢」，模型再写「我先到 / 明晚见」必须被拒。"""

    def test_detects_refusal_words(self):
        self.assertTrue(model.REFUSE_MEET_RE.search("我不敢"))
        self.assertTrue(model.REFUSE_MEET_RE.search("有点怕 先不见吧"))
        self.assertTrue(model.REFUSE_MEET_RE.search("还没准备好"))
        self.assertFalse(model.REFUSE_MEET_RE.search("我在食堂"))

    def test_context_and_current_line(self):
        ctx = ["她：是 到时候我找你", "她：我不敢"]
        self.assertTrue(model._her_refused_meet(ctx))
        self.assertTrue(model._her_refused_meet([], "我不敢"))
        self.assertFalse(model._her_refused_meet(["她：好", "我：那先这样"]))

    def test_gate_is_wired_into_generate(self):
        import inspect
        src = inspect.getsource(model.generate)
        self.assertIn("她说了不敢见，连提都别提", src)
        self.assertIn("_her_refused_meet", src)

    def test_meet_topic_words_are_blocked(self):
        # 只拦「见/碰」不够：实测模型会写「我坐靠门那桌」「那我自己吃 你看着来」
        self.assertTrue(model.MEET_TOPIC_RE.search("我坐靠门那桌"))
        self.assertTrue(model.MEET_TOPIC_RE.search("食堂十块吃到撑"))
        self.assertTrue(model.MEET_TOPIC_RE.search("明晚六点"))
        self.assertFalse(model.MEET_TOPIC_RE.search("那我不催你"))
        self.assertFalse(model.MEET_TOPIC_RE.search("哈哈 你慢慢来"))
        # 撤回压力的话必须放行：去掉「见面/碰头」两个词，否则「那就不见」也被拦。
        self.assertFalse(model.MEET_TOPIC_RE.search("那就不见 不勉强"))
        # 她拒绝了还聊吃什么，等于还在按食堂那场安排走。
        self.assertTrue(model.MEET_TOPIC_RE.search("那我先替你尝个咸淡"))
        self.assertTrue(model.MEET_TOPIC_RE.search("我今晚泡面都吃第三碗了"))

    def test_strip_invites_drops_my_plans(self):
        ctx = ["她：我不敢", "我：明晚六点 别迟到啊", "我：那我先到 你随意", "她：好"]
        left = model._strip_invites(ctx)
        self.assertEqual(left, ["她：我不敢", "她：好"])


if __name__ == "__main__":  # pragma: no cover
    unittest.main()
