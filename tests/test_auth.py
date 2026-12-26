# -*- coding: utf-8 -*-
"""鉴权与限流测试。

这里守的是三条：
1. 会话会过期（不是签了就一直有效）
2. 登录失败太多次会被锁（不是无限猜）
3. 接口有限流（不是无限刷）
"""

from __future__ import annotations

import time
import unittest

import _base
import fusion_accounts as accounts
import fusion_config as cfg
import fusion_limits as limits
import test_api as api


class TestSessionTTL(unittest.TestCase):
    def setUp(self):
        limits.reset()
        self.u = accounts.get_user_by_name("admin")

    def test_fresh_token_works(self):
        tok, e = accounts.login("admin", "admin1234")
        self.assertIsNone(e)
        self.assertIsNotNone(accounts.user_by_token(tok))
        accounts.logout(tok)

    def test_expired_token_rejected(self):
        # 默认已改为「会话不过期」，这条要显式设定 TTL 才能验证过期逻辑
        old_ttl = cfg.SESSION_TTL_DAYS
        cfg.SESSION_TTL_DAYS = 30
        try:
            tok, _ = accounts.login("admin", "admin1234")
            c = accounts._conn()
            try:
                c.execute("UPDATE sessions SET seen=? WHERE token=?",
                          (time.time() - 400 * 86400.0, accounts._tok_hash(tok)))
                c.commit()
            finally:
                c.close()
            self.assertIsNone(accounts.user_by_token(tok),
                              "闲置超过 TTL 的会话必须失效")
            # 而且应该被删掉，不是永远留在库里
            c = accounts._conn()
            try:
                row = c.execute("SELECT 1 FROM sessions WHERE token=?",
                                (accounts._tok_hash(tok),)).fetchone()
            finally:
                c.close()
            self.assertIsNone(row)
        finally:
            cfg.SESSION_TTL_DAYS = old_ttl

    def test_token_not_stored_plaintext(self):
        """会话 token 只能以哈希形式落库。

        数据库文件是可以被拷走的（备份、云同步、U 盘）。
        明文 token 在库里 = 拿走文件就能冒充登录。
        """
        tok, e = accounts.login("admin", "admin1234")
        self.assertIsNone(e)
        c = accounts._conn()
        try:
            plain = c.execute("SELECT COUNT(*) FROM sessions WHERE token=?",
                              (tok,)).fetchone()[0]
            hashed = c.execute("SELECT COUNT(*) FROM sessions WHERE token=?",
                               (accounts._tok_hash(tok),)).fetchone()[0]
        finally:
            c.close()
        self.assertEqual(plain, 0, "库里存了明文 token")
        self.assertEqual(hashed, 1, "哈希形式的会话应该存在")
        accounts.logout(tok)

    def test_legacy_plaintext_sessions_migrated(self):
        """历史明文会话会被就地迁移，不需要用户重新登录。"""
        tok, _ = accounts.login("admin", "admin1234")
        c = accounts._conn()
        try:
            # 手动塞一条明文，模拟老版本留下的数据
            c.execute("INSERT INTO sessions(token,user_id,created,seen)"
                      " VALUES(?,?,?,?)",
                      ("legacy-plain-token-abc", self.u["id"], time.time(), time.time()))
            c.commit()
        finally:
            c.close()
        migrated = accounts.migrate_token_hash()
        self.assertGreaterEqual(migrated, 1)
        # 迁移后照样能用（拿原 token 去校验）
        self.assertIsNotNone(accounts.user_by_token("legacy-plain-token-abc"))
        accounts.logout(tok)

    def test_ttl_configurable_to_never(self):
        old = cfg.SESSION_TTL_DAYS
        cfg.SESSION_TTL_DAYS = 0
        try:
            tok, _ = accounts.login("admin", "admin1234")
            c = accounts._conn()
            try:
                c.execute("UPDATE sessions SET seen=0 WHERE token=?", (tok,))
                c.commit()
            finally:
                c.close()
            self.assertIsNotNone(accounts.user_by_token(tok),
                                 "TTL=0 表示永不过期")
            accounts.logout(tok)
        finally:
            cfg.SESSION_TTL_DAYS = old


class TestLoginLockout(api.ServerCase):
    def setUp(self):
        limits.reset()

    def test_locked_after_repeated_failures(self):
        for _ in range(cfg.LOGIN_MAX_FAILS):
            st, _d = self.call("/api/login", {"name": "admin", "password": "wrong"})
            self.assertEqual(st, 401)
        st, d = self.call("/api/login", {"name": "admin", "password": "admin1234"})
        self.assertEqual(st, 429, "连错之后即使密码对也该先锁一会儿")
        self.assertIn("秒", d["error"])

    def test_success_clears_counter(self):
        for _ in range(cfg.LOGIN_MAX_FAILS - 1):
            self.call("/api/login", {"name": "admin", "password": "wrong"})
        st, _d = self.call("/api/login", {"name": "admin", "password": "admin1234"})
        self.assertEqual(st, 200)
        # 成功后计数清零，再错一次也不该立刻锁
        st, _d = self.call("/api/login", {"name": "admin", "password": "wrong"})
        self.assertEqual(st, 401)


class TestRateLimit(api.ServerCase):
    def setUp(self):
        limits.reset()

    def test_analyze_rate_limited(self):
        old_limit, old_window = cfg.RATE_LIMIT, cfg.RATE_WINDOW
        # 窗口必须比一轮 analyze 长：真打模型时单次 40–50s，
        # 用 60s 窗口会在第 3、4 次之间过期，测试变成看运气。
        cfg.RATE_LIMIT, cfg.RATE_WINDOW = 3, 600
        try:
            codes = []
            for _ in range(4):
                st, _d = self.call("/api/analyze", {"text": "在吗", "conv": "限流测试"})
                codes.append(st)
            self.assertIn(429, codes, "超过速率应该返回 429：%r" % codes)
        finally:
            cfg.RATE_LIMIT, cfg.RATE_WINDOW = old_limit, old_window
            limits.reset()

    def test_window_frees_up(self):
        ok, _ = limits.hit("t|1", 2, 1)
        self.assertTrue(ok)
        ok, _ = limits.hit("t|1", 2, 1)
        self.assertTrue(ok)
        ok, wait = limits.hit("t|1", 2, 1)
        self.assertFalse(ok)
        self.assertGreaterEqual(wait, 1)


class TestLoginHandlerWiring(unittest.TestCase):
    def test_client_ip_trusts_last_hop_only(self):
        """X-Forwarded-For 只在明确声明「我在反代后面」时才认，且只看最后一跳。

        直连时这个头是调用方自己写的，信它等于换 IP 就能重置限流；
        所以默认 TRUST_PROXY=False，只看 TCP 对端。
        """

        class FakeH(object):
            headers = {"X-Forwarded-For": "1.2.3.4, 5.6.7.8"}
            client_address = ("9.9.9.9", 1234)

        import app as webapp
        from api import core

        saved = core.cfg.TRUST_PROXY
        try:
            core.cfg.TRUST_PROXY = True
            self.assertEqual(webapp._client_ip(FakeH()), "5.6.7.8")
            core.cfg.TRUST_PROXY = False
            self.assertEqual(webapp._client_ip(FakeH()), "9.9.9.9",
                             "默认不信任 XFF，否则限流形同虚设")
        finally:
            core.cfg.TRUST_PROXY = saved

        class NoFwd(object):
            headers = {}
            client_address = ("9.9.9.9", 1234)

        self.assertEqual(webapp._client_ip(NoFwd()), "9.9.9.9")


if __name__ == "__main__":
    unittest.main()
