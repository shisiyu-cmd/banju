# -*- coding: utf-8 -*-
"""编排与输出契约测试。"""

from __future__ import annotations

import unittest

import _base
import fusion_member_policy as policy
import fusion_model as model
import fusion_pipeline as pipeline

# 这一组验证的是「服务端存对话」的旧路径。默认已改为无状态，
# 所以先显式打开，跑完再还原 —— 不这样做会把两种模式混在一起测。
import fusion_config as _cfg
_orig_stateless = _cfg.STATELESS
_cfg.STATELESS = False



class TestOutputContract(unittest.TestCase):
    """四段输出是硬契约，多一段少一段都是违约。"""

    def test_four_blocks_in_order(self):
        out = pipeline.analyze("我今天被领导骂了一个小时，特别累", with_model=False)
        names = [b["name"] for b in out["blocks"]]
        self.assertEqual(names, ["判断", "回不回", "怎么回", "下一步"])

    def test_output_has_no_citation(self):
        out = pipeline.analyze("哈哈哈哈哈哈哈哈", with_model=False)
        for bad in ["参考", "课程", "原文", "来源", "根据"]:
            self.assertNotIn(bad, out["output"])

    def test_judgment_has_three_parts(self):
        out = pipeline.analyze("我今天特别累", with_model=False)
        judge = out["blocks"][0]["body"]
        for k in ("温度", "吸引", "已知", "推测", "未知"):
            self.assertIn(k, judge)

    def test_attract_unknown_is_stated(self):
        out = pipeline.analyze("明天几点见？", with_model=False)
        self.assertIn("未知", out["blocks"][0]["body"])

    def test_no_reply_has_no_script(self):
        out = pipeline.analyze("别再联系我了", with_model=True)
        self.assertIsNone(out["generation"], "判断为不回时不该调用模型")
        self.assertIn("不回", out["blocks"][1]["body"])

    def test_no_reply_next_step_forbids_contact(self):
        out = pipeline.analyze("别再联系我了", with_model=False)
        nxt = out["blocks"][3]["body"]
        self.assertIn("不再联系", nxt)
        for word in ["过几天", "再发", "再联系一次"]:
            self.assertNotIn(word, nxt)


class TestNoModelCall(unittest.TestCase):
    def test_expression_off_skips_model(self):
        calls = []
        old = model.generate
        try:
            model.generate = lambda *a, **k: calls.append(1) or {
                "scripts": ["不该出现"], "method": "", "methods": [],
                "provider": "fake", "usage": {}, "cost": 0.0, "ms": 0, "error": None}
            out = pipeline.analyze("哦", with_model=True)
            self.assertEqual(calls, [], "E 型收尾不该触发模型")
            self.assertIsNone(out["generation"])
        finally:
            model.generate = old

    def test_stub_provider_runs_end_to_end(self):
        """一个模型都没配时，流程仍然要能走完（用 stub）。"""
        out = pipeline.analyze("明天几点见？", with_model=True)
        self.assertIsNotNone(out["generation"])
        self.assertIn(out["generation"]["provider"], ("deepseek", "stub"))
        self.assertTrue(out["output"])


class TestAuditInPipeline(unittest.TestCase):
    def test_pipeline_blocks_leak(self):
        """如果投影被污染，pipeline 必须直接失败而不是把原文发出去。"""
        leak = _base.principle_texts()[0]
        old = policy.project_selected

        def dirty(routed, analysis, privacy=None):
            p = old(routed, analysis, privacy)
            p["hints"] = list(p.get("hints") or []) + [leak]
            return p

        try:
            policy.project_selected = dirty
            import fusion_member_policy as same
            with self.assertRaises(AssertionError):
                pipeline.analyze("我今天特别累", with_model=False)
            self.assertIs(same, policy)
        finally:
            policy.project_selected = old


class TestMemory(unittest.TestCase):
    def test_history_feeds_context(self):
        import fusion_accounts as accounts
        u = accounts.get_user_by_name("guest") or accounts.create_user("memtest", "123456")
        pipeline.analyze("你今天怎么这么晚才回我", user_id=u["id"], conv="记忆测试",
                         with_model=False)
        out = pipeline.analyze("哦", user_id=u["id"], conv="记忆测试", with_model=False)
        self.assertTrue(out["analysis"]["reply"]["should"],
                        "上文有情绪时，「哦」应该判成要回")
        self.assertTrue(out["routing"]["systems"]["memory"]["enabled"])

    def test_stale_context_dropped(self):
        """几小时前的旧话不能被当成上文带进来。

        真实翻车：「你是不是对每个女生都这么好」被答成「明天十点老地方见」，
        原因是同一会话里两小时前聊过约见，旧消息被当成上下文。
        """
        import time
        import fusion_accounts as accounts
        import fusion_config as cfg
        import fusion_web_context as ctx

        u = accounts.get_user_by_name("guest") or accounts.create_user("ttlu", "123456")
        conv = ctx.ensure_conv(u["id"], "旧话测试")
        old_ts = time.time() - (cfg.CONTEXT_TTL_MIN + 10) * 60
        ctx.add_message(u["id"], conv["id"], "her", "明天十点老地方见", ts=old_ts)

        out = pipeline.analyze("你是不是对每个女生都这么好",
                               user_id=u["id"], conv="旧话测试", with_model=False)
        self.assertEqual(out["analysis"]["type"], "C")
        self.assertNotIn("十点", " ".join(out.get("context") or []))

    def test_recent_context_kept(self):
        import fusion_accounts as accounts
        import fusion_web_context as ctx

        u = accounts.get_user_by_name("guest") or accounts.create_user("ttlu2", "123456")
        conv = ctx.ensure_conv(u["id"], "新话测试")
        ctx.add_message(u["id"], conv["id"], "her", "你今天怎么这么晚才回我")
        out = pipeline.analyze("哦", user_id=u["id"], conv="新话测试", with_model=False)
        self.assertTrue(out["analysis"]["reply"]["should"])

    def test_clue_extracted_and_returned(self):
        import fusion_web_context as ctx
        clues = ctx.extract_clues("我明天要加班到很晚")
        self.assertTrue(clues)
        self.assertEqual(clues[0]["kind"], "plan")
        self.assertEqual(ctx.extract_clues("今天天气不错"), [])

    def test_clue_expiry(self):
        import fusion_accounts as accounts
        import fusion_web_context as ctx
        u = accounts.get_user_by_name("guest") or accounts.create_user("clueu", "123456")
        conv = ctx.ensure_conv(u["id"], "线索测试")
        ctx.add_clues(u["id"], conv["id"], "我明天要加班")
        self.assertTrue(ctx.clues(u["id"], conv["id"]))
        self.assertEqual(ctx.clues(u["id"], conv["id"], ttl_days=-1), [])


class TestPipelinePrivacy(unittest.TestCase):
    def test_result_carries_no_principle(self):
        out = pipeline.analyze("我今天特别累，被领导骂了", with_model=False)
        import json
        ev = (out["selected"].get("k_evidence") or {}).get("example")
        _base.assert_no_principle(self, json.dumps(
            {"selected": out["selected"], "routing": out["routing"],
             "output": out["output"]}, ensure_ascii=False), allow=[ev])


import atexit
atexit.register(lambda: setattr(_cfg, "STATELESS", _orig_stateless))

if __name__ == "__main__":
    unittest.main()
