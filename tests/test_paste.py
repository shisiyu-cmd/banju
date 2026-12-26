# -*- coding: utf-8 -*-
"""粘贴解析测试。

样本都是真实客户端复制出来的形状：微信 PC、抖音、已经手动整理过的。
这类解析器的价值全在「奇怪的边角」，所以测试里专门放了几种脏数据。
"""

from __future__ import annotations

import unittest

import _base
import fusion_paste as paste


class TestWechat(unittest.TestCase):
    def test_nickname_time_blocks(self):
        raw = """张三  15:32
在吗

我  15:33
在的

张三  15:34
明天有空吗"""
        got = paste.parse(raw)
        self.assertEqual(got["source"], "wechat")
        self.assertEqual(got["lines"], ["她：在吗", "我：在的", "她：明天有空吗"])
        self.assertIn("去掉 3 处时间戳", got["notes"])

    def test_zero_width_char_means_wechat(self):
        raw = "张三  15:32\u200b\n在吗"
        self.assertEqual(paste.detect_source(raw), "wechat")
        self.assertEqual(paste.parse(raw)["turns"], ["在吗"])

    def test_system_lines_dropped(self):
        raw = """张三  15:32
在吗

以上是新消息
[图片]
对方撤回了一条消息"""
        got = paste.parse(raw)
        self.assertIn("她：在吗", got["lines"])
        self.assertTrue(got["dropped"], "系统提示应该被丢掉并记录下来")
        self.assertFalse(any("撤回" in ln for ln in got["lines"]))


class TestInlineChat(unittest.TestCase):
    def test_douyin_style(self):
        raw = """小明😀: 在吗
我: 在
小明😀: 周末有空吗"""
        got = paste.parse(raw)
        self.assertEqual(got["source"], "chat")
        self.assertEqual(got["lines"], ["她：在吗", "我：在", "她：周末有空吗"])

    def test_semantic_speaker_preserved(self):
        raw = "她：今天好累\n我：那就早点休息"
        got = paste.parse(raw)
        self.assertEqual(got["lines"], ["她：今天好累", "我：那就早点休息"])

    def test_custom_me_marks(self):
        raw = "老王: 我在楼下\n小李: 马上下来"
        got = paste.parse(raw, me_marks=["老王"])
        self.assertEqual(got["lines"], ["我：我在楼下", "她：马上下来"])


class TestPlain(unittest.TestCase):
    def test_plain_text_defaults_to_her(self):
        raw = "明天几点见？"
        got = paste.parse(raw)
        self.assertEqual(got["source"], "plain")
        self.assertEqual(got["lines"], ["她：明天几点见？"])

    def test_mixed_time_only_lines(self):
        raw = "10:20\n在吗\n10:21\n在"
        got = paste.parse(raw, source="wechat")
        self.assertEqual(got["lines"], ["她：在吗", "她：在"])

    def test_empty(self):
        got = paste.parse("")
        self.assertEqual(got["lines"], [])


class TestMessy(unittest.TestCase):
    def test_qr_and_links_dropped_only_if_placeholder(self):
        raw = "张三: [表情]\n张三: 你看这个 https://example.com"
        got = paste.parse(raw)
        self.assertEqual(got["lines"], ["她：你看这个 https://example.com"])

    def test_colon_inside_text_kept(self):
        raw = "她说：我不知道该怎么办"
        got = paste.parse(raw)
        self.assertEqual(got["lines"], ["她：我不知道该怎么办"])

    def test_blank_input_no_crash(self):
        self.assertEqual(paste.parse("\n\n\n")["lines"], [])


if __name__ == "__main__":
    unittest.main()
