# -*- coding: utf-8 -*-
"""会话记忆测试：这段关系走到哪了。

记忆不是「把原文存下来」（那叫日志），是能从几轮结论里读出
「她现在比上次热 / 吸引从 未知 变成 中」。这组用例守的就是这个。
"""

from __future__ import annotations

import unittest

import _base
import fusion_memory as mem
import fusion_pipeline as pipeline
import fusion_web_context as ctx
import fusion_accounts as accounts

# 这一组验证的是「服务端存对话」的旧路径。默认已改为无状态，
# 所以先显式打开，跑完再还原 —— 不这样做会把两种模式混在一起测。
import fusion_config as _cfg
_orig_stateless = _cfg.STATELESS
_cfg.STATELESS = False



def turn(temp, attract, ts=1000.0):
    return {"ts": ts, "analysis": {"temp": temp, "attract": attract}}


class TestTrend(unittest.TestCase):
    def test_rising(self):
        self.assertEqual(mem.trend(["凉", "温", "热"], mem.TEMP_LEVEL), "上升")

    def test_falling(self):
        self.assertEqual(mem.trend(["热", "温", "凉"], mem.TEMP_LEVEL), "回落")

    def test_flat(self):
        self.assertEqual(mem.trend(["温", "温", "温"], mem.TEMP_LEVEL), "持平")

    def test_unknown_values_ignored(self):
        """「未知」「—」不参与比较：不知道就不猜。"""
        self.assertEqual(mem.trend(["未知", "未知"], mem.ATTRACT_LEVEL), None)
        self.assertEqual(mem.trend(["未知", "中", "未知"], mem.ATTRACT_LEVEL), None)

    def test_single_value_has_no_trend(self):
        self.assertIsNone(mem.trend(["热"], mem.TEMP_LEVEL))


class TestFromTurns(unittest.TestCase):
    def test_empty(self):
        got = mem.from_turns([])
        self.assertEqual(got["count"], 0)
        self.assertIsNone(got["temp"])
        self.assertIsNone(got["attract"])

    def test_last_known_values(self):
        got = mem.from_turns([turn("热", "中"), turn("凉", "未知")])
        self.assertEqual(got["count"], 2)
        self.assertEqual(got["temp"], "凉", "取最后一次知道的")
        self.assertEqual(got["attract"], "中", "未知不覆盖已知")


class TestMerge(unittest.TestCase):
    def test_counts_up(self):
        before = mem.from_turns([turn("温", "中")])
        after = mem.merge(before, {"temp": "热", "attract": "高"})
        self.assertEqual(after["count"], 2)
        self.assertEqual(after["prev_temp"], "温")
        self.assertEqual(after["temp"], "热")
        self.assertEqual(after["temp_trend"], "上升")

    def test_note_reads_like_sentence(self):
        before = mem.from_turns([turn("温", "中")])
        after = mem.merge(before, {"temp": "热", "attract": "中"})
        self.assertIn("情绪 温→热", after["note"])
        self.assertIn("吸引 中", after["note"])

    def test_no_previous(self):
        after = mem.merge(None, {"temp": "热", "attract": "中"})
        self.assertEqual(after["count"], 1)
        self.assertEqual(after["note"], "情绪 热，吸引 中")


class TestPipelineMemory(unittest.TestCase):
    def setUp(self):
        self.uid = accounts.get_user_by_name("admin")["id"]
        conv = ctx.ensure_conv(self.uid, "记忆测试")
        import sqlite3
        import fusion_config as cfg
        c = sqlite3.connect(cfg.DB_PATH)
        c.execute("DELETE FROM turns WHERE conv_id=?", (conv["id"],))
        c.commit()
        c.close()

    def test_second_turn_sees_first(self):
        first = pipeline.analyze("她说她有点累了想早点回去", user_id=self.uid,
                                 conv="记忆测试", with_model=False)
        m1 = first["analysis"]["memory"]
        self.assertEqual(m1["count"], 1)
        self.assertIsNone(m1["prev_temp"])

        second = pipeline.analyze("周末一起去看那个展？", user_id=self.uid,
                                  conv="记忆测试", with_model=False)
        m2 = second["analysis"]["memory"]
        self.assertEqual(m2["count"], 2)
        self.assertIsNotNone(m2["prev_temp"], "第二轮应该记得第一轮的温度")
        self.assertTrue(m2["note"])

    def test_judgment_block_mentions_trend(self):
        pipeline.analyze("她说她有点累了想早点回去", user_id=self.uid,
                         conv="记忆测试", with_model=False)
        out = pipeline.analyze("周末一起去看那个展？", user_id=self.uid,
                               conv="记忆测试", with_model=False)
        judge = [b["body"] for b in out["blocks"] if b["name"] == "判断"][0]
        self.assertIn("这段：", judge)
        self.assertIn("轮", judge)

    def test_contract_still_four_blocks(self):
        out = pipeline.analyze("在吗", user_id=self.uid, conv="记忆测试",
                               with_model=False)
        self.assertEqual(len(out["blocks"]), 4)


import atexit
atexit.register(lambda: setattr(_cfg, "STATELESS", _orig_stateless))

if __name__ == "__main__":
    unittest.main()
