# -*- coding: utf-8 -*-
"""长期记忆测试。

三个要点：
1. 同一 (subject, predicate) 出现新说法 → 旧的**失效**而不是删除
2. 检索三个因子：语义 / 时间 / 同实体
3. 抽取失败不能影响主链路（它跑在后台线程里）
"""

from __future__ import annotations

import os
import sqlite3
import tempfile
import time
import unittest

import _base
import fusion_accounts as accounts
import fusion_config as cfg
import fusion_facts as facts
import fusion_web_context as ctx

# 这一组验证的是「服务端存对话」的旧路径。默认已改为无状态，
# 所以先显式打开，跑完再还原 —— 不这样做会把两种模式混在一起测。
import fusion_config as _cfg
_orig_stateless = _cfg.STATELESS
_cfg.STATELESS = False



class FactsCase(unittest.TestCase):
    def setUp(self):
        self.uid = accounts.get_user_by_name("admin")["id"]
        self.conv = ctx.ensure_conv(self.uid, "事实测试")
        facts.init()
        facts.clear(self.uid, self.conv["id"])

    def tearDown(self):
        facts.clear(self.uid, self.conv["id"])


class TestWriteAndInvalidate(FactsCase):
    def test_add_and_list(self):
        facts.add(self.uid, self.conv["id"],
                  {"kind": "preference", "subject": "她", "predicate": "喜欢",
                   "object": "火锅", "text": "她喜欢吃火锅"})
        items = facts.list_facts(self.uid, self.conv["id"])
        self.assertEqual(len(items), 1)
        self.assertEqual(items[0]["text"], "她喜欢吃火锅")

    def test_new_value_invalidates_old(self):
        facts.add(self.uid, self.conv["id"],
                  {"kind": "person", "subject": "她妈", "predicate": "提到",
                   "object": "催婚", "text": "她妈在催婚"})
        _, invalid = facts.add(self.uid, self.conv["id"],
                               {"kind": "person", "subject": "她妈",
                                "predicate": "提到", "object": "不催了",
                                "text": "她妈不催了"})
        self.assertEqual(len(invalid), 1)
        live = facts.list_facts(self.uid, self.conv["id"])
        self.assertEqual([f["text"] for f in live], ["她妈不催了"])
        # 失效的不删除：还能查到历史
        allf = facts.list_facts(self.uid, self.conv["id"], include_expired=True)
        self.assertEqual(len(allf), 2)

    def test_same_value_does_not_invalidate(self):
        f = {"kind": "preference", "subject": "她", "predicate": "喜欢",
             "object": "火锅", "text": "她喜欢吃火锅"}
        facts.add(self.uid, self.conv["id"], f)
        _, invalid = facts.add(self.uid, self.conv["id"], f)
        self.assertEqual(invalid, [])

    def test_empty_fact_rejected(self):
        fid, _ = facts.add(self.uid, self.conv["id"], {})
        self.assertIsNone(fid)


class TestSearch(FactsCase):
    def test_semantic_hit(self):
        facts.add(self.uid, self.conv["id"],
                  {"subject": "她妈", "predicate": "提到", "object": "催婚",
                   "text": "她妈在催婚"})
        facts.add(self.uid, self.conv["id"],
                  {"subject": "她", "predicate": "喜欢", "object": "火锅",
                   "text": "她喜欢吃火锅"})
        hits = facts.search(self.uid, self.conv["id"], "她妈妈还催吗")
        self.assertTrue(hits)
        self.assertIn("催婚", hits[0]["text"])

    def test_entity_boost(self):
        f = facts.add(self.uid, self.conv["id"],
                      {"subject": "她妈", "predicate": "提到", "object": "身体",
                       "text": "她妈身体不好"})
        hits = facts.search(self.uid, self.conv["id"], "她妈最近怎么样")
        self.assertTrue(hits)
        self.assertEqual(hits[0]["text"], "她妈身体不好")

    def test_expired_not_returned(self):
        facts.add(self.uid, self.conv["id"],
                  {"subject": "她妈", "predicate": "提到", "object": "催婚",
                   "text": "她妈在催婚"})
        facts.add(self.uid, self.conv["id"],
                  {"subject": "她妈", "predicate": "提到", "object": "不催",
                   "text": "她妈不催了"})
        hits = facts.search(self.uid, self.conv["id"], "她妈催婚")
        texts = [h["text"] for h in hits]
        self.assertNotIn("她妈在催婚", texts)


class TestExtract(FactsCase):
    def test_extract_parses_and_writes(self):
        """规则先落库，模型结果去重合并：同一条事实只留一行。"""
        payload = ('{"facts":[{"kind":"person","subject":"她妈","predicate":"催",'
                   '"object":"婚","text":"她妈在催婚","confidence":0.8}]}')

        got = facts.extract(self.uid, self.conv["id"], None,
                            ["我妈又催我了"], client=lambda p: payload)
        texts = [f["text"] for f in facts.list_facts(self.uid, self.conv["id"])]
        self.assertEqual(texts, ["她妈在催婚"], "规则和模型抽到同一条，应去重")

    def test_rules_work_without_model(self):
        """模型不可用时也必须记住事实（这是后台抽取的兜底）。"""
        got = facts.extract(self.uid, self.conv["id"], None,
                            ["我妈又催我结婚了"],
                            client=lambda p: (_ for _ in ()).throw(RuntimeError("429")))
        self.assertTrue(got, "规则没抽到任何事实")
        self.assertTrue(facts.list_facts(self.uid, self.conv["id"]))

    def test_garbage_output_is_safe(self):
        got = facts.extract(self.uid, self.conv["id"], None, ["她：在吗"],
                            client=lambda p: "抱歉我做不到")
        self.assertEqual(got, [])

    def test_enqueue_without_worker_does_not_block(self):
        """入队必须立即返回，不能等模型。"""
        t0 = time.time()
        facts.enqueue(self.uid, self.conv["id"], None, ["她：在吗"])
        self.assertLess(time.time() - t0, 0.5)


class TestPromptInjection(unittest.TestCase):
    def test_facts_reach_prompt(self):
        import fusion_model as model
        import fusion_pipeline as pipeline
        uid = accounts.get_user_by_name("admin")["id"]
        conv = "事实注入测试"
        row = ctx.ensure_conv(uid, conv)
        facts.clear(uid, row["id"])
        facts.add(uid, row["id"], {"subject": "她", "predicate": "喜欢",
                                   "object": "火锅", "text": "她喜欢吃火锅"})
        st = pipeline.prepare("今天吃什么好", conv=conv, user_id=uid, with_model=True)
        prompt = model.build_prompt(st["a"], st["for_model"], st["ctx_in"], None)
        self.assertIn("她以前说过", prompt)
        self.assertIn("火锅", prompt)
        facts.clear(uid, row["id"])


import atexit
atexit.register(lambda: setattr(_cfg, "STATELESS", _orig_stateless))

if __name__ == "__main__":
    unittest.main()
