# -*- coding: utf-8 -*-
"""回合持久化测试：切走再切回来，记录必须还在。

这个 bug 是用户实测报的：「切换对话再切回来，记录就消失了」。
根因是只存了 messages（说了什么），没存结果卡（当时怎么判的），
前端切回来时既没结果可复原、也没接口去取。
"""

from __future__ import annotations

import unittest

import _base
import fusion_accounts as accounts
import fusion_limits as limits
import fusion_pipeline as pipeline
import fusion_web_context as ctx
import test_api as api

# 这一组验证的是「服务端存对话」的旧路径。默认已改为无状态，
# 所以先显式打开，跑完再还原 —— 不这样做会把两种模式混在一起测。
import fusion_config as _cfg
_orig_stateless = _cfg.STATELESS
_cfg.STATELESS = False



class TestTurnStore(unittest.TestCase):
    def setUp(self):
        limits.reset()
        self.uid = accounts.get_user_by_name("admin")["id"]
        self.conv = ctx.ensure_conv(self.uid, "回合测试")

    def test_saved_turn_roundtrip(self):
        before = len(ctx.turns(self.uid, self.conv["id"]))
        out = pipeline.analyze("明天几点见？", user_id=self.uid, conv="回合测试",
                               with_model=False)
        after = ctx.turns(self.uid, self.conv["id"])
        self.assertEqual(len(after), before + 1)
        last = after[-1]
        self.assertEqual(last["her"], "明天几点见？")
        self.assertEqual([b["name"] for b in last["blocks"]],
                         ["判断", "回不回", "怎么回", "下一步"])
        self.assertIn("reply", last["analysis"])
        self.assertEqual(out["blocks"][0]["body"], last["blocks"][0]["body"])

    def test_payload_is_slim(self):
        """别把 routing.systems 那一大坨也存进库。"""
        pipeline.analyze("在吗", user_id=self.uid, conv="回合测试",
                         with_model=False)
        last = ctx.turns(self.uid, self.conv["id"])[-1]
        self.assertNotIn("routing", last)
        self.assertNotIn("selected", last)
        self.assertIn("generation", last)

    def test_turns_are_per_conversation(self):
        other = ctx.ensure_conv(self.uid, "回合测试另一段")
        n_other = len(ctx.turns(self.uid, other["id"]))
        pipeline.analyze("她说明天没空", user_id=self.uid, conv="回合测试",
                         with_model=False)
        self.assertEqual(len(ctx.turns(self.uid, other["id"])), n_other,
                         "别的会话不该被写进来")
        self.assertGreaterEqual(len(ctx.turns(self.uid, self.conv["id"])), 1)


class TestHistoryApi(api.ServerCase):
    def setUp(self):
        limits.reset()
        self.tok = self.admin_token()

    def test_history_returns_turns(self):
        self.call("/api/analyze", {"text": "明天几点见？", "conv": "回合接口测试"},
                  token=self.tok)
        st, d = self.call("/api/history?conv=" + __import__("urllib.parse").parse.quote(
            "回合接口测试"), token=self.tok)
        self.assertEqual(st, 200)
        self.assertIn("turns", d, "切回会话要靠这个复原四段卡")
        self.assertTrue(d["turns"], "刚分析过一轮，turns 不该是空的")
        self.assertEqual(len(d["turns"][-1]["blocks"]), 4)

    def test_turns_survive_switch(self):
        """模拟：在 A 说了话 → 切到 B → 切回 A。"""
        a, b = "切换A", "切换B"
        self.call("/api/analyze", {"text": "在吗", "conv": a}, token=self.tok)
        self.call("/api/analyze", {"text": "你好", "conv": b}, token=self.tok)
        from urllib.parse import quote
        st, d = self.call("/api/history?conv=" + quote(a), token=self.tok)
        self.assertEqual(len(d["turns"]), 1)
        self.assertEqual(d["turns"][0]["her"], "在吗")


import atexit
atexit.register(lambda: setattr(_cfg, "STATELESS", _orig_stateless))

if __name__ == "__main__":
    unittest.main()
