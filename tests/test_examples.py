# -*- coding: utf-8 -*-
"""例句库测试。

三条承诺：
1. 不命中（或没装例句库、或 Ollama 挂了）时，提示词里一个字都不多；
2. 命中时只多一行，且是 ≤35 字的成品话；
3. 检索失败绝不影响生成 —— pick() 只返回 None，不抛异常。
"""

from __future__ import annotations

import unittest

import _base
import fusion_examples as examples
import fusion_model as model


def _selected():
    return {
        "state": "网聊",
        "move": {"do": "接住她的点", "skeletons": ["先接住，再给一句自己的"]},
        "k_evidence": {"count": 0, "scenes": [], "note": "", "example": ""},
    }


class TestPick(unittest.TestCase):
    def test_empty_text_returns_none(self):
        self.assertIsNone(examples.pick(""))

    def test_ollama_down_returns_none(self):
        """后端不可达只丢一次超时预算，然后冷却期内直接返回 None。"""
        import time
        old, old_on = examples.OLLAMA, examples.ENABLED
        examples.OLLAMA, examples.ENABLED = "http://127.0.0.1:9", True
        try:
            examples._cache.clear()
            examples._down_until.pop("http://127.0.0.1:9", None)
            self.assertIsNone(examples.pick("她说感冒了不想出来"))
            t0 = time.monotonic()
            self.assertIsNone(examples.pick("她说今天加班好累"))
            self.assertLess(time.monotonic() - t0, 0.05)
        finally:
            examples._down_until.pop("http://127.0.0.1:9", None)
            examples.OLLAMA, examples.ENABLED = old, old_on
            examples._cache.clear()

    def test_disabled_switch(self):
        old = examples.ENABLED
        examples.ENABLED = False
        try:
            self.assertIsNone(examples.pick("她说感冒了不想出来"))
        finally:
            examples.ENABLED = old


class TestPromptInjection(unittest.TestCase):
    def test_no_example_no_line(self):
        user = model.build_prompt({"signals": {}}, _selected())
        self.assertNotIn("参考说法", user)

    def test_example_adds_one_line(self):
        user = model.build_prompt({"signals": {}}, _selected(),
                                  example={"text": "感冒就老实待着 我改天再约", "sim": 0.8})
        self.assertIn("参考说法（同类场景里一句能直接发的话，学落点，别照抄）：感冒就老实待着 我改天再约", user)
        self.assertEqual(user.count("参考说法"), 1)

    def test_empty_example_ignored(self):
        user = model.build_prompt({"signals": {}}, _selected(), example={"text": "", "sim": 0.0})
        self.assertNotIn("参考说法", user)


if __name__ == "__main__":
    unittest.main()
