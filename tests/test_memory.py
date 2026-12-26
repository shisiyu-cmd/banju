# -*- coding: utf-8 -*-
"""关系档案（memory）测试。

**档案只存在浏览器本地。** 服务端每轮从请求体里接一段文本，
格式化成提示用掉，不落库、不写日志、不进导出。

所以这组测试守三件事：
1. 格式化只写有内容的字段
2. 客户端带上来的档案要进提示，而且排在对话前面
3. 服务端确实没有存它（这条最重要——用户要的就是这个）
"""

from __future__ import annotations

import unittest

import _base
import fusion_accounts as accounts
import fusion_limits as limits
import fusion_model as model
import fusion_pipeline as pipeline
import fusion_web_context as ctx
import test_api as api


class TestMemoryBlock(unittest.TestCase):
    def test_empty(self):
        self.assertEqual(ctx.memory_block({}), "")
        self.assertEqual(ctx.memory_block(None), "")

    def test_only_filled_fields(self):
        block = ctx.memory_block({"profile": "做设计", "taboo": "别提前任"})
        self.assertIn("她是谁：做设计", block)
        self.assertIn("不能碰：别提前任", block)
        self.assertNotIn("到哪一步", block, "空字段不该出现")

    def test_length_capped(self):
        block = ctx.memory_block({"profile": "啊" * 2000})
        self.assertLessEqual(len(block), ctx.MEM_LIMIT + 16)

    def test_card_fields(self):
        """资料卡：名字/年龄/MBTI/星座/喜欢/怎么认识 六项都要进块。"""
        block = ctx.memory_block({
            "name": "小雨", "age": "26", "mbti": "infp",
            "zodiac": "天秤", "likes": "火锅、猫", "met": "朋友介绍",
        })
        self.assertIn("她的资料：", block)
        for want in ("名字 小雨", "年龄 26", "MBTI infp", "星座 天秤",
                     "喜欢 火锅、猫", "怎么认识 朋友介绍"):
            self.assertIn(want, block)

    def test_card_empty_fields_skipped(self):
        """没填的项不写：写「星座 无」等于告诉模型这里没有信息。"""
        block = ctx.memory_block({"name": "小雨", "age": "", "mbti": None})
        self.assertIn("名字 小雨", block)
        self.assertNotIn("星座", block)
        self.assertNotIn("MBTI", block)
        self.assertNotIn("年龄", block)

    def test_non_dict_is_safe(self):
        """前端传错类型不能把请求搞崩。"""
        self.assertEqual(ctx.memory_block("一段字符串"), "")
        self.assertEqual(ctx.memory_block(["a", "b"]), "")


class TestMemoryPrompt(unittest.TestCase):
    def test_memory_prepended(self):
        analysis = {"text": "明天几点见？"}
        selected = {"state": "", "goal": [], "hints": ["给具体时间"], "avoid": []}
        with_mem = model.build_prompt(analysis, selected, context=[],
                                      memory="她是谁：同事介绍")
        without = model.build_prompt(analysis, selected, context=[], memory="")
        self.assertIn("关系档案", with_mem)
        self.assertIn("同事介绍", with_mem)
        self.assertNotIn("关系档案", without)
        self.assertLess(with_mem.index("关系档案"), with_mem.index("对话"))


class TestMemoryNotStored(api.ServerCase):
    """用户要求：记忆不存服务器。这里把它钉死。"""

    def setUp(self):
        limits.reset()
        self.tok = self.admin_token()

    def test_analyze_accepts_memory_but_does_not_persist(self):
        body = {"text": "明天几点见？", "conv": "本地档案测试",
                "memory": {"profile": "同事介绍，做设计", "stage": "刚加微信"}}
        st, d = self.call("/api/analyze", body, token=self.tok)
        self.assertEqual(st, 200)

        # 库里不该出现任何档案痕迹
        c = accounts._conn()
        try:
            tables = [r[0] for r in c.execute(
                "SELECT name FROM sqlite_master WHERE type='table'").fetchall()]
        finally:
            c.close()
        self.assertNotIn("memories", tables, "服务端不该再建 memories 表")

    def test_memory_endpoint_gone(self):
        st, d = self.call("/api/memory?conv=x", token=self.tok)
        self.assertEqual(st, 404, "档案接口已下线，返回 404 而不是留个空壳")

    def test_principle_pasted_into_memory_is_blocked(self):
        """档案框是用户自由输入，把课程原文粘进去不能就这样发给模型。"""
        text = _base.principle_texts()[0]
        st, d = self.call("/api/analyze",
                          {"text": "在吗", "conv": "审计测试",
                           "memory": {"profile": text}}, token=self.tok)
        self.assertEqual(st, 400)
        self.assertIn("课程原文", d["error"])


class TestMemoryReachesPipeline(unittest.TestCase):
    def test_state_carries_memory(self):
        state = pipeline.prepare("明天几点见？", with_model=False,
                                 memory={"profile": "同事介绍"})
        self.assertIn("同事介绍", state["memory"])


if __name__ == "__main__":
    unittest.main()
