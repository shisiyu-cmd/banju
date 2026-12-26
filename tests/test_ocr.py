# -*- coding: utf-8 -*-
"""聊天截图识别（OCR）的测试。

要点：
1. 没有「能看图」的模型时，要明确告诉用户去配，而不是报个语焉不详的错
2. 图片只在内存里过一次，不落盘
3. 模型吐出来的东西要能被粘贴解析器接住（脏输出也能拆）
"""

from __future__ import annotations

import json
import unittest

import _base
import fusion_model as model
import fusion_paste as paste
import fusion_providers as prov
import test_api as api

PNG_1PX = (
    "data:image/png;base64,"
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="
)


class TestVisionRegistry(unittest.TestCase):
    def test_guess_vision(self):
        self.assertTrue(prov.guess_vision("gpt-4o-mini"))
        self.assertTrue(prov.guess_vision("qwen2.5-vl-7b"))
        self.assertTrue(prov.guess_vision("gemini-2.0-flash"))
        self.assertFalse(prov.guess_vision("deepseek-v4.1-flash"))
        self.assertFalse(prov.guess_vision("kimi-k2"))

    def test_vision_ready_needs_key(self):
        st = prov.load()
        saved = json.loads(json.dumps(st))
        try:
            # 内置 DeepSeek 不是 vision，所以一开始没有可用视觉模型
            self.assertIsNone(prov.vision_ready())
            prov.upsert({"name": "看图", "base_url": "https://x/v1",
                         "model": "gpt-4o-mini", "api_key": "sk-1"})
            got = prov.vision_ready()
            self.assertIsNotNone(got)
            self.assertEqual(got["model"], "gpt-4o-mini")
        finally:
            prov.save(saved)


class TestOcrParsing(unittest.TestCase):
    """模型抄出来的东西要能进下游。"""

    def test_typical_output(self):
        raw = "她：在吗\n我：在的\n她：明天有空吗"
        got = paste.parse(raw)
        self.assertEqual(got["lines"], ["她：在吗", "我：在的", "她：明天有空吗"])

    def test_messy_output(self):
        raw = "张三 15:32\n在吗\n我 15:33\n在的\n[图片]"
        got = paste.parse(raw)
        self.assertTrue(any("在吗" in ln for ln in got["lines"]))
        self.assertFalse(any("[图片]" in ln for ln in got["lines"]))

    def test_code_fence_stripped(self):
        """有的模型爱加 ``` 围栏，ocr_image 要剥掉。"""
        import re
        raw = "```\n她：在吗\n```"
        cleaned = re.sub(r"^```[a-zA-Z]*\s*|\s*```$", "", raw).strip()
        self.assertEqual(paste.parse(cleaned)["lines"], ["她：在吗"])


class TestOcrApi(api.ServerCase):
    def test_rejects_non_image(self):
        st, d = self.call("/api/ocr", {"image": "not-an-image"},
                          token=self.admin_token())
        self.assertEqual(st, 400)
        self.assertIn("图片", d["error"])

    def test_rejects_oversize(self):
        """超过上限要在接口层被拦（不是让 HTTP 层直接断连接）。"""
        import app as webapp
        old = webapp.MAX_IMAGE_B64
        webapp.MAX_IMAGE_B64 = 1000
        try:
            big = "data:image/png;base64," + ("A" * 2000)
            st, d = self.call("/api/ocr", {"image": big}, token=self.admin_token())
            self.assertEqual(st, 400)
            self.assertIn("太大", d["error"])
        finally:
            webapp.MAX_IMAGE_B64 = old

    def test_http_layer_allows_bigger_body_for_ocr(self):
        """256KB 的全局上限不能把截图挡在门外。"""
        import app as webapp
        self.assertGreater(webapp.MAX_IMAGE_B64, webapp.MAX_BODY)

    def test_no_vision_model_explains(self):
        """没有视觉模型时，错误要能指路。"""
        saved_vision = []
        st = prov.load()
        try:
            for it in st["items"]:
                saved_vision.append((it["id"], it.get("vision")))
                it["vision"] = False
            prov.save(st)
            code, d = self.call("/api/ocr", {"image": PNG_1PX},
                                token=self.admin_token())
            self.assertEqual(code, 400)
            self.assertIn("能看图", d["error"])
        finally:
            cur = prov.load()
            for it in cur["items"]:
                for pid, v in saved_vision:
                    if it["id"] == pid:
                        it["vision"] = v
            prov.save(cur)


if __name__ == "__main__":
    unittest.main()
