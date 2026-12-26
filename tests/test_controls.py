# -*- coding: utf-8 -*-
"""路由与知识层测试。"""

from __future__ import annotations

import unittest

import _base  # noqa: F401
import fusion_controls as controls
import fusion_knowledge as kb
import fusion_runtime as R


class TestKnowledge(unittest.TestCase):
    def test_counts(self):
        st = kb.stats()
        # 不写死条数：K 层会持续扩充（163 → 700）。
        # 断言「自洽」比断言「等于某个数」有用 —— 条数变了不该红，
        # 分片数和加载结果对不上才该红。
        self.assertGreaterEqual(st["principles"], 163)
        self.assertIsNone(st["error"], st["error"])
        self.assertEqual(sum(st["by_stage"].values()), st["principles"])
        self.assertEqual(st["fc"], 8)
        self.assertEqual(st["cp"], 10)
        self.assertEqual(st["theory"], 11)
        self.assertIsNone(st["error"])

    def test_every_scene_routable(self):
        for scene in kb.scenes():
            with self.subTest(scene=scene):
                self.assertTrue(kb.cp_of_scene().get(scene), "场景没有对应 CP")
                self.assertTrue(kb.fc_of_scene().get(scene), "场景没有对应 FC")

    def test_fc_hints_are_written_by_hand(self):
        for code, obj in kb.load()["fc"].items():
            with self.subTest(fc=code):
                self.assertTrue(obj.get("hints"), "每个能力必须有提示")
                self.assertTrue(obj.get("avoid"), "每个能力必须有禁区")
                self.assertNotIn("keywords", obj,
                                 "不该再有自动归类用的 keywords")

    def test_search_returns_hits(self):
        hits, backend = kb.search("她说她很累，被领导骂了", k=5)
        self.assertTrue(hits)
        self.assertIn(backend, ("dense", "sparse"))
        self.assertTrue(all("text" in h for h in hits))
        scores = [h["score"] for h in hits]
        self.assertEqual(scores, sorted(scores, reverse=True))

    def test_sparse_fallback_works(self):
        """把 dense 关掉也必须能检索 —— 没装 Ollama 的机器上是常态。"""
        old = kb._state["dense_ok"]
        try:
            kb._state["dense_ok"] = False
            kb._state["backend"] = "sparse"
            hits, backend = kb.search("明天几点见面", k=4)
            self.assertEqual(backend, "sparse")
            self.assertTrue(hits)
        finally:
            kb._state["dense_ok"] = old
            kb._state["backend"] = "dense"

    def test_scene_filter(self):
        """场景过滤走的是场景 → 阶段映射：emotion = conflict/longterm/base。"""
        want = set(kb.scene_to_stages()["emotion"])
        hits, _ = kb.search("她说她很累", k=5, scenes=["emotion"])
        self.assertTrue(hits)
        for h in hits:
            self.assertTrue(want & set(h["stages"]),
                            "命中的阶段应当落在 emotion 的阶段集合里：%r" % (h["stages"],))


class TestKnowledgeVotes(unittest.TestCase):
    """知识票：检索要真能改写路由，而且不能凭噪声改写。

    检索命中带的是**语料阶段**（approach/online/conflict…），投票前先换成场景。
    `base` 是贯穿型，换不成具体场景，不参与投票。
    """

    def _hits(self, *pairs):
        """pairs 是 (stage, score)。stage 必须能映射到场景，否则不会投票。"""
        return [{"id": "K%04d" % i, "primary": st, "stages": [st],
                 "score": sc, "text": "x"}
                for i, (st, sc) in enumerate(pairs, 1)]

    def test_flat_retrieval_does_not_vote(self):
        # 分数几乎一样 = 检索没有定论，不能凭噪声投票
        votes, info = controls.knowledge_votes(
            self._hits(("online", 0.579), ("offline", 0.574), ("conflict", 0.565)),
            weight=2.0)
        self.assertEqual(votes, {})
        self.assertFalse(info["conclusive"])
        self.assertLess(info["margin"], controls.MIN_MARGIN)

    def test_clear_margin_votes_for_one_scene(self):
        # conflict → emotion，offline → date，online → online
        votes, info = controls.knowledge_votes(
            self._hits(("conflict", 0.72), ("offline", 0.55), ("online", 0.51)),
            weight=2.0)
        self.assertEqual(list(votes), ["emotion"])
        self.assertTrue(info["conclusive"])
        self.assertGreater(votes["emotion"], 0)

    def test_vote_scales_with_margin(self):
        weak, _ = controls.knowledge_votes(
            self._hits(("conflict", 0.60), ("offline", 0.575)), weight=2.0)
        strong, _ = controls.knowledge_votes(
            self._hits(("conflict", 0.80), ("offline", 0.50)), weight=2.0)
        self.assertGreater(strong["emotion"], weak.get("emotion", 0))

    def test_at_most_one_scene_gets_a_vote(self):
        votes, _ = controls.knowledge_votes(
            self._hits(("conflict", 0.8), ("offline", 0.3), ("online", 0.2)),
            weight=2.0)
        self.assertLessEqual(len(votes), 1, "给多个场景发牌等于把噪声摊平")

    def test_base_does_not_vote(self):
        """贯穿型阶段不投场景票 —— 它不属于任何具体场景。"""
        votes, info = controls.knowledge_votes(
            self._hits(("base", 0.9), ("base", 0.5), ("base", 0.4)), weight=2.0)
        self.assertEqual(votes, {})
        self.assertGreaterEqual(info.get("skipped_crosscutting", 0), 3)

    def test_zero_weight_disables(self):
        votes, _ = controls.knowledge_votes(
            self._hits(("conflict", 0.9), ("offline", 0.2)), weight=0)
        self.assertEqual(votes, {})

    def test_default_weight_is_on(self):
        """知识票默认开，重排默认关。

        这两个默认值都是评测跑出来的，而且改过。记录在此，免得被谁悄悄改回去：

        - 票默认 2.0：31 条案例上 top-2 从 13 → 16，0 例变差。
          早先那次「+0.0」的结论作废 —— 那一臂实际跑的是字符 n-gram 后退检索。
        - 重排默认 0：不是怕错，是作用空间只有 2/31，换完 1 对 1 错。
        """
        self.assertEqual(controls.KNOWLEDGE_WEIGHT, 2.0)
        self.assertEqual(controls.KNOWLEDGE_REORDER, 0.0)

    def test_reorder_off_by_default(self):
        a = R.analyze("秘密 气不")
        a["signals"]["has_context"] = False
        hits = self._hits(("online", 0.80), ("conflict", 0.50))
        r = controls.route(a, query="x", k_hits=hits)
        self.assertFalse(r.get("kb_reordered"), "默认不重排")

    def test_reorder_fires_when_constraint_met(self):
        a = R.analyze("秘密 气不")
        a["signals"]["has_context"] = False
        base = controls.route(a)
        # 取规则的第二位，给它一个明显更强的检索分，看能不能被提上来
        if len(base["scenes"]) < 2:
            self.skipTest("这条规则只给了一个场景")
        second = base["scenes"][1]
        stage = {"emotion": "conflict", "online": "online", "date": "offline",
                 "close": "close", "opening": "approach", "boundary": "recover"}[second]
        hits = self._hits((stage, 0.90), ("base", 0.10))
        # weight=0 单独测重排：否则票先把集合改了，就分不清是谁起的作用
        r = controls.route(a, query="x", k_hits=hits, reorder=1.0, weight=0.0)
        self.assertTrue(r.get("kb_reordered"))
        self.assertEqual(r["scenes"][0], second)
        self.assertEqual(set(r["scenes"]), set(base["scenes"]), "只换序，不改集合")

    def test_reorder_ignores_scene_outside_set(self):
        a = R.analyze("秘密 气不")
        a["signals"]["has_context"] = False
        base = controls.route(a)
        outside = [s for s in ("opening", "online", "date", "close", "emotion",
                               "attract", "test", "boundary")
                   if s not in base["scenes"]]
        stage = {"opening": "approach", "online": "online", "date": "offline",
                 "close": "close", "emotion": "conflict", "boundary": "recover",
                 "attract": "offline", "test": "online"}[outside[0]]
        hits = self._hits((stage, 0.95), ("base", 0.10))
        r = controls.route(a, query="x", k_hits=hits, reorder=1.0, weight=0.0)
        self.assertFalse(r.get("kb_reordered"),
                         "不在规则前二里的场景不能被重排提上来")
        self.assertEqual(r["scenes"], base["scenes"])

    def test_vote_can_change_scenes_when_enabled(self):
        a = R.analyze("我们周六见吧")
        a["signals"]["has_context"] = False
        hits = self._hits(("conflict", 0.95), ("offline", 0.30))
        # 规则本来选 date，这里给 emotion 一个碾压级的强票，应能看到改写
        r = controls.route(a, query="我们周六见吧", k_hits=hits, weight=9.0)
        self.assertEqual(r["knowledge_votes"].get("emotion", 0) > 0, True)
        self.assertIn("rules_scenes", r)

    def test_annotate_keeps_scenes(self):
        a = R.analyze("我今天特别累")
        a["signals"]["has_context"] = False
        r = controls.route(a)
        before = list(r["scenes"])
        controls.annotate_knowledge(r, self._hits(("online", 0.9), ("offline", 0.2)))
        self.assertEqual(r["scenes"], before, "annotate 只记录，不许改场景")
        self.assertTrue(r["knowledge_top"])


class TestRouting(unittest.TestCase):
    def _route(self, text, ctx=None):
        a = R.analyze(text, context=ctx)
        a["signals"]["has_context"] = bool(ctx)
        return controls.route(a, query=text)

    def test_emotional_share_routes_emotion(self):
        r = self._route("我今天被领导骂了一个小时，特别累")
        self.assertEqual(r["scenes"][0], "emotion")
        self.assertIn("FC02", r["fc"])
        # 关键：不能把邀约类提示混进情绪场景
        self.assertNotIn("FC07", r["fc"][:2])

    def test_happy_share_routes_online(self):
        """开心不需要安抚，主场景应该是网聊节奏而不是情绪处理。"""
        r = self._route("今天出去玩得好开心 拍了好多照片")
        self.assertEqual(r["scenes"][0], "online")

    def test_plain_share_routes_online(self):
        r = self._route("我今天去公司楼下吃了那个面")
        self.assertEqual(r["scenes"][0], "online")

    def test_advance_routes_date(self):
        r = self._route("那我们周六见吧")
        self.assertIn("date", r["scenes"])

    def test_shit_test_routes_test(self):
        r = self._route("你是不是对每个女生都这么好")
        self.assertIn("test", r["scenes"])

    def test_stop_routes_boundary(self):
        r = self._route("别再联系我了")
        self.assertIn("boundary", r["scenes"])

    def test_hints_capped(self):
        for text in ["我今天特别累", "明天几点见", "哈哈哈哈", "别再联系我了"]:
            with self.subTest(text=text):
                r = self._route(text)
                self.assertLessEqual(len(r["hints"]), 4)
                self.assertGreaterEqual(len(r["hints"]), 1)
                self.assertLessEqual(len(r["avoid"]), 3)

    def test_every_hint_is_whitelisted(self):
        import fusion_member_policy as policy
        for text in ["我今天特别累", "明天几点见", "哈哈哈哈", "哦",
                     "你是不是对每个女生都这么好", "别再联系我了"]:
            with self.subTest(text=text):
                r = self._route(text)
                for h in r["hints"]:
                    self.assertTrue(policy.allowed(h), h)

    def test_expression_off_when_no_reply(self):
        r = self._route("哦")
        self.assertFalse(r["systems"]["expression"]["enabled"])
        self.assertFalse(r["systems"]["knowledge"]["enabled"])

    def test_knowledge_on_when_reply(self):
        r = self._route("明天几点见？")
        self.assertTrue(r["systems"]["knowledge"]["enabled"])

    def test_closing_but_withholding_routes_emotion(self):
        """「哦」遇到上文闹脾气，不该走收束场景。"""
        r = self._route("哦", ["你今天怎么这么晚才回我", "刚忙完"])
        self.assertIn("emotion", r["scenes"])
        self.assertNotIn("close", r["scenes"][:1])

    def test_memory_flag(self):
        self.assertFalse(self._route("哦")["systems"]["memory"]["enabled"])
        self.assertTrue(self._route("哦", ["你今天怎么这么晚才回我"])["systems"]["memory"]["enabled"])

    def test_knowledge_boost(self):
        r = self._route("我今天特别累")
        # conflict → emotion，online → online
        hits = [{"primary": "conflict", "stages": ["conflict"], "score": 0.7},
                {"primary": "online", "stages": ["online"], "score": 0.2}]
        out = controls.boost_from_knowledge(dict(r), hits)
        self.assertEqual(out["knowledge_top"], "emotion")
        self.assertIn("emotion", out["knowledge_scenes"][0]["scene"])


if __name__ == "__main__":
    unittest.main()
