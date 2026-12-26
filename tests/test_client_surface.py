# -*- coding: utf-8 -*-
"""「核心技术价值不外发到浏览器」的回归门。

和 test_policy 的区别：
  test_policy 管的是**课程原文**（K 层原则）
  这个文件管的是**导师做法**（蒸馏出来的方法：when / do / skeletons）

这两样都是产品的核心。浏览器能开 DevTools，发过去就等于公开。
"""

from __future__ import annotations

import json
import unittest

import _base
import fusion_member_policy as policy
import fusion_pipeline as pipeline


class TestClientView(unittest.TestCase):
    def setUp(self):
        self.out = pipeline.analyze("她跟我说最近压力好大，想辞职", with_model=False)

    def test_no_mentor_in_response(self):
        s = json.dumps(self.out["selected"], ensure_ascii=False)
        for key in ("mentor", "skeletons", "hints", "avoid", "action", "goal"):
            self.assertNotIn('"%s"' % key, s, "客户端不该收到 %s" % key)

    def test_no_mentor_text(self):
        """不只是键名：导师做法的正文也不能出现。"""
        s = json.dumps(self.out, ensure_ascii=False)
        for m in (self.out.get("_mentor_texts") or []):
            self.assertNotIn(m, s)
        # 用运行时真正选出的那条来验
        state_mentor = (self.out.get("selected") or {}).get("mentor")
        self.assertIsNone(state_mentor)

    def test_client_keeps_what_ui_needs(self):
        sel = self.out["selected"]
        for key in ("state", "scenes", "capabilities", "k_evidence", "systems"):
            self.assertIn(key, sel, "界面要用的 %s 被删多了" % key)

    def test_internal_view_still_has_method(self):
        """服务端内部视图必须保留做法 —— 剥的是外发，不是能力。"""
        st = pipeline.prepare("她跟我说最近压力好大，想辞职", with_model=False)
        fm = st["for_model"]
        self.assertTrue(fm.get("move") or fm.get("hints") or fm.get("mentor"),
                        "内部视图丢了做法，模型就没东西可写了")

    def test_subtext_label_stripped(self):
        sel = policy.client_view({"subtext": {"kind": "protest",
                                              "label": "嘴上放你走，其实在等你留",
                                              "directive": "给一个具体时间承诺"}})
        self.assertEqual(sel["subtext"], {"kind": "protest"})


class TestPromptStillRich(unittest.TestCase):
    def test_prompt_carries_methodology(self):
        """给模型的提示里应该有做法 —— 否则质量会掉。"""
        import fusion_model as model
        st = pipeline.prepare("她跟我说最近压力好大，想辞职", with_model=False)
        prompt = model.build_prompt(st["a"], st["for_model"],
                                    st["ctx_in"], None)
        self.assertTrue(len(prompt) > 200)


if __name__ == "__main__":
    unittest.main()
