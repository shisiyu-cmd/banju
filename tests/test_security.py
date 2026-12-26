# -*- coding: utf-8 -*-
"""安全回归：访客不能改模型配置、base_url 不许打内网、relay 不认服务端 key。

这几条都是「默认配置下就能被利用」的那一类，所以测试要钉住行为而不是实现：
- 远端访客（哪怕访客模式开着）不能写供应商
- 本机直连的站长可以（否则自己没法配模型）
- 只要带了反代头，就不算本机直连
- base_url 指向回环/内网/云元数据一律拒，除非是本机直连 + LM Studio 这种
- relay 缺 key 就 401，即使服务端设了 MRW_RELAY_KEY
- 访客额度按 IP 分开
"""

from __future__ import annotations

import json
import os
import threading
import unittest
import urllib.error
import urllib.request
from http.server import ThreadingHTTPServer

import _base  # noqa: F401  （设好临时数据目录）
import fusion_accounts as accounts
import fusion_providers as providers
import app as webapp
from api import core
from api import relay_routes


class FakeHandler:
    """只带 headers 和 client_address 的假 handler。"""

    def __init__(self, ip="203.0.113.9", headers=None):
        self.headers = headers or {}
        self.client_address = (ip, 51820)
        self._user_name = ""


def guest(ip="203.0.113.9"):
    return {"id": "guest:" + ip, "name": "guest", "plan": "free",
            "quota": 20, "is_admin": False, "pw_hash": "", "pw_salt": ""}


class TestAdminGate(unittest.TestCase):
    def setUp(self):
        self._saved = webapp.GUEST
        webapp.GUEST = True          # 访客模式开着，正是最危险的默认值

    def tearDown(self):
        webapp.GUEST = self._saved

    def test_remote_guest_cannot_write(self):
        self.assertFalse(core._admin_only(guest(), FakeHandler()))

    def test_local_direct_owner_can_write(self):
        self.assertTrue(core._admin_only(guest("127.0.0.1"),
                                        FakeHandler(ip="127.0.0.1")))

    def test_proxied_request_is_not_local(self):
        """带 X-Forwarded-For 说明是从反代进来的，哪怕对端是回环。"""
        h = FakeHandler(ip="127.0.0.1", headers={"X-Forwarded-For": "203.0.113.9"})
        self.assertFalse(core._admin_only(guest("203.0.113.9"), h))

    def test_admin_flag_wins(self):
        u = dict(guest(), is_admin=True)
        self.assertTrue(core._admin_only(u, FakeHandler()))


class TestClientIp(unittest.TestCase):
    def tearDown(self):
        core.cfg.TRUST_PROXY = False

    def test_xff_ignored_by_default(self):
        core.cfg.TRUST_PROXY = False
        h = FakeHandler(ip="127.0.0.1", headers={"X-Forwarded-For": "1.2.3.4"})
        self.assertEqual(core._client_ip(h), "127.0.0.1")

    def test_xff_used_behind_proxy(self):
        core.cfg.TRUST_PROXY = True
        h = FakeHandler(ip="127.0.0.1",
                        headers={"X-Forwarded-For": "9.9.9.9, 203.0.113.7"})
        self.assertEqual(core._client_ip(h), "203.0.113.7")


class TestQueryToken(unittest.TestCase):
    def tearDown(self):
        webapp.GUEST = self._saved

    def test_query_token_is_ignored(self):
        self._saved = webapp.GUEST
        webapp.GUEST = False
        token, err = accounts.login("admin", os.environ["MRW_ADMIN_PIN"])
        self.assertIsNone(err)
        u, e = core._auth(FakeHandler(), {"token": [token]})
        self.assertIsNotNone(e, "只带 ?token= 应当需要登录，不再认 URL 里的凭证")

    def test_header_token_still_works(self):
        self._saved = webapp.GUEST
        webapp.GUEST = False
        token, _ = accounts.login("admin", os.environ["MRW_ADMIN_PIN"])
        u, e = core._auth(FakeHandler(headers={"X-Token": token}), {})
        self.assertIsNone(e)
        self.assertEqual(u["name"], "admin")


class TestBaseUrl(unittest.TestCase):
    def test_public_endpoint_ok(self):
        self.assertEqual(providers.check_base_url("https://api.deepseek.com/v1"),
                         (True, ""))

    def test_loopback_blocked_by_default(self):
        ok, why = providers.check_base_url("http://127.0.0.1:6379")
        self.assertFalse(ok)
        self.assertIn("内网", why)

    def test_loopback_allowed_for_owner(self):
        self.assertTrue(providers.check_base_url("http://127.0.0.1:1234/v1",
                                                 allow_local=True)[0],
                        "LM Studio 是本地模式的正经用法，站长本机要能用")

    def test_metadata_blocked(self):
        ok, _ = providers.check_base_url("http://169.254.169.254/latest/meta-data")
        self.assertFalse(ok)

    def test_private_blocked(self):
        self.assertFalse(providers.check_base_url("http://10.1.2.3/v1")[0])

    def test_scheme_and_credentials(self):
        self.assertFalse(providers.check_base_url("ftp://api.deepseek.com")[0])
        self.assertFalse(providers.check_base_url("http://a:b@api.deepseek.com/v1")[0])

    def test_upsert_rejects_ssrf(self):
        ok, why = providers.upsert({"name": "evil",
                                    "base_url": "http://169.254.169.254",
                                    "model": "m", "api_key": "k"})
        self.assertFalse(ok)
        self.assertTrue(why)

    def test_upsert_accepts_normal(self):
        ok, pid = providers.upsert({"name": "正常", "model": "deepseek-v4.1-flash",
                                    "base_url": "https://api.deepseek.com/v1",
                                    "api_key": "k"})
        self.assertTrue(ok, pid)


class TestRelay(unittest.TestCase):
    def tearDown(self):
        os.environ.pop("MRW_RELAY_KEY", None)

    def _call(self, headers):
        h = FakeHandler(headers=headers)
        return relay_routes.api_relay(h, {}, {"model": "x"})

    def test_missing_key_is_401(self):
        st, d = self._call({"x-relay-target":
                            "https://api.deepseek.com/chat/completions"})
        self.assertEqual(st, 401)

    def test_server_key_is_not_a_fallback(self):
        os.environ["MRW_RELAY_KEY"] = "sk-server-secret"
        st, _ = self._call({"x-relay-target":
                            "https://api.deepseek.com/chat/completions"})
        self.assertEqual(st, 401, "服务端 key 不能替客户端出钱")

    def test_host_whitelist(self):
        st, _ = self._call({"x-relay-target": "http://127.0.0.1:6379/",
                            "x-relay-key": "sk-x"})
        self.assertEqual(st, 400)


class TestGuestQuota(unittest.TestCase):
    def test_guest_id_is_per_ip(self):
        a = core._guest_user(FakeHandler(ip="198.51.100.1"))
        b = core._guest_user(FakeHandler(ip="198.51.100.2"))
        self.assertNotEqual(a["id"], b["id"])

    def test_usage_is_independent(self):
        a = core._guest_user(FakeHandler(ip="198.51.100.11"))
        b = core._guest_user(FakeHandler(ip="198.51.100.12"))
        before = accounts.used_today(b["id"])
        accounts.consume(a["id"], 1)
        self.assertEqual(accounts.used_today(a["id"]), 1)
        self.assertEqual(accounts.used_today(b["id"]), before)


class ServerCase(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.httpd = ThreadingHTTPServer(("127.0.0.1", 0), webapp.Handler)
        cls.httpd.daemon_threads = True
        cls.port = cls.httpd.server_address[1]
        cls.base = "http://127.0.0.1:%d" % cls.port
        threading.Thread(target=cls.httpd.serve_forever, daemon=True).start()

    @classmethod
    def tearDownClass(cls):
        cls.httpd.shutdown()
        cls.httpd.server_close()

    def call(self, path, body=None, headers=None):
        data = json.dumps(body or {}, ensure_ascii=False).encode("utf-8")
        hd = {"Content-Type": "application/json; charset=utf-8"}
        hd.update(headers or {})
        req = urllib.request.Request(self.base + path, data=data, headers=hd,
                                     method="POST")
        try:
            with urllib.request.urlopen(req, timeout=30) as r:
                return r.status, json.loads(r.read().decode("utf-8"))
        except urllib.error.HTTPError as e:
            return e.code, json.loads(e.read().decode("utf-8") or "{}")


class TestProviderWrite(ServerCase):
    def test_proxied_guest_gets_403(self):
        st, d = self.call("/api/providers",
                          {"name": "evil", "base_url": "https://evil.example.com/v1",
                           "model": "m", "api_key": "k"},
                          headers={"X-Forwarded-For": "203.0.113.9"})
        self.assertEqual(st, 403, d)

    def test_local_owner_can_write(self):
        st, d = self.call("/api/providers",
                          {"name": "本机", "base_url": "https://api.deepseek.com/v1",
                           "model": "deepseek-v4.1-flash", "api_key": "k"})
        self.assertEqual(st, 200, d)


if __name__ == "__main__":
    unittest.main()
