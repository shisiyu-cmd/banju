# -*- coding: utf-8 -*-
"""无状态模式：服务端不存任何对话内容。

产品决定：服务器只保存账号、密码哈希、剩余额度。
她说过的话、事实记忆，一律留在用户自己的设备上。

这里守住三件事：
1. 分析完不往库里写消息/回合/线索/事实
2. 上文和事实都从请求里来
3. 换回有状态模式仍然工作（MRW_STATELESS=0）
"""

from __future__ import annotations

import sqlite3
import unittest

import _base
import fusion_accounts as accounts
import fusion_config as cfg
import fusion_facts as facts
import fusion_pipeline as pipeline


def _admin_id():
    accounts.init()
    return accounts.get_user_by_name("admin")["id"]


def _rows(table):
    c = sqlite3.connect(cfg.DB_PATH)
    try:
        return c.execute("SELECT COUNT(*) FROM %s" % table).fetchone()[0]
    finally:
        c.close()


class TestStateless(unittest.TestCase):
    def setUp(self):
        self.old = cfg.STATELESS
        cfg.STATELESS = True

    def tearDown(self):
        cfg.STATELESS = self.old

    def test_nothing_written(self):
        facts.init()
        before = {t: _rows(t) for t in ("messages", "turns", "facts", "clues")}
        pipeline.analyze("她今天说想辞职", conv="无状态测试",
                         user_id=_admin_id(), with_model=False)
        after = {t: _rows(t) for t in ("messages", "turns", "facts", "clues")}
        self.assertEqual(before, after, "无状态模式下不该往库里写任何对话内容")

    def test_context_comes_from_request(self):
        a = pipeline.prepare("明天再说吧",
                             context=["她：你昨天放我鸽子", "我：临时有事"],
                             with_model=False)["a"]
        self.assertTrue(a.get("context"), "客户端带来的上文应该被用上")

    def test_facts_come_from_request(self):
        st = pipeline.prepare("她妈最近还催吗", with_model=False,
                              facts_in=[{"text": "她妈在催婚", "kind": "person"}])
        facts = st["routed"].get("facts") or []
        self.assertTrue(facts, "客户端带的事实应该进路由结果")
        self.assertEqual(facts[0]["text"], "她妈在催婚")

    def test_quota_still_counted(self):
        """不存对话，但额度还是要记 —— 那是服务端唯一的用户数据。"""
        self.assertIn("usage", [r[0] for r in
                                sqlite3.connect(cfg.DB_PATH).execute(
                                    "SELECT name FROM sqlite_master WHERE type='table'")])


class TestStatefulStillWorks(unittest.TestCase):
    def setUp(self):
        self.old = cfg.STATELESS
        cfg.STATELESS = False

    def tearDown(self):
        cfg.STATELESS = self.old

    def test_writes_when_enabled(self):
        before = _rows("messages")
        pipeline.analyze("她今天说想辞职", conv="有状态测试",
                         user_id=_admin_id(), with_model=False)
        self.assertGreater(_rows("messages"), before,
                           "打开有状态模式后应该照旧落库")


class TestSessionNeverExpires(unittest.TestCase):
    def test_default_ttl_is_zero(self):
        self.assertEqual(cfg.SESSION_TTL_DAYS, 0,
                         "默认不该让会话过期")


if __name__ == "__main__":
    unittest.main()
