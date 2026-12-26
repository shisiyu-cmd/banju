# -*- coding: utf-8 -*-
"""HTTP 层测试：在进程内起一个真服务，用真请求打。

不 mock handler —— 这层最容易出的问题是路由、鉴权、配额和静态文件的路径处理，
mock 掉就什么都测不到了。
"""

from __future__ import annotations

import json
import threading
import unittest
import urllib.error
import urllib.request
from http.server import ThreadingHTTPServer

import _base
import fusion_accounts as accounts
import app as webapp


class ServerCase(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.httpd = ThreadingHTTPServer(("127.0.0.1", 0), webapp.Handler)
        cls.httpd.daemon_threads = True
        cls.port = cls.httpd.server_address[1]
        cls.base = "http://127.0.0.1:%d" % cls.port
        cls.thread = threading.Thread(target=cls.httpd.serve_forever, daemon=True)
        cls.thread.start()

    @classmethod
    def tearDownClass(cls):
        cls.httpd.shutdown()
        cls.httpd.server_close()

    def call(self, path, body=None, token=None, raw=None):
        method = "POST" if body is not None or raw is not None else "GET"
        data = raw if raw is not None else (
            json.dumps(body, ensure_ascii=False).encode("utf-8") if body else None)
        headers = {}
        if data:
            headers["Content-Type"] = "application/json; charset=utf-8"
        if token:
            headers["X-Token"] = token
        req = urllib.request.Request(self.base + path, data=data,
                                     headers=headers, method=method)
        try:
            with urllib.request.urlopen(req, timeout=60) as r:
                return r.status, json.loads(r.read().decode("utf-8"))
        except urllib.error.HTTPError as e:
            raw_body = e.read().decode("utf-8")
            try:
                return e.code, json.loads(raw_body)
            except ValueError:
                return e.code, {"raw": raw_body}

    def admin_token(self):
        u = accounts.get_user_by_name("admin")
        for _ in range(3):
            st, d = self.call("/api/login",
                              {"name": "admin", "password": "admin1234"})
            if st == 200:
                return d["token"]
        self.fail("管理员登录失败")


class TestHealth(ServerCase):
    def test_health(self):
        st, d = self.call("/api/health")
        self.assertEqual(st, 200)
        self.assertTrue(d["ok"])
        self.assertGreaterEqual(d["knowledge"]["principles"], 163,
                                "K 层只增不减，掉了说明分片或加载出问题了")
        self.assertIn("providers", d)
        # 前端要区分「有本地模型的人」和「没有的人」，这两个字段不能少
        self.assertIn("active_model", d)
        self.assertIn("active_provider", d)

    def test_health_reports_ledger(self):
        st, d = self.call("/api/health")
        self.assertIn("ledger", d)
        self.assertTrue(d["ledger"]["ok"])


class TestAuth(ServerCase):
    def test_guest_by_default(self):
        st, d = self.call("/api/me")
        self.assertEqual(st, 200)
        self.assertTrue(d["user"]["name"])

    def test_login_and_logout(self):
        tok = self.admin_token()
        st, d = self.call("/api/me", token=tok)
        self.assertEqual(d["user"]["name"], "admin")
        self.call("/api/logout", {}, token=tok)
        st, d = self.call("/api/me", token=tok)
        # guest 模式下失效 token 会退回访客，但不该是 admin
        self.assertNotEqual((d.get("user") or {}).get("name"), "admin")

    def test_guest_off_returns_401(self):
        old = webapp.GUEST
        try:
            webapp.GUEST = False
            st, d = self.call("/api/me")
            self.assertEqual(st, 401)
        finally:
            webapp.GUEST = old

    def test_bad_password(self):
        st, d = self.call("/api/login", {"name": "admin", "password": "wrong-pass"})
        self.assertEqual(st, 401)


class TestAnalyze(ServerCase):
    def test_analyze_ok(self):
        st, d = self.call("/api/analyze", {"text": "我今天被领导骂了一个小时，特别累",
                                           "context": [], "conv": "接口测试"})
        self.assertEqual(st, 200)
        self.assertEqual([b["name"] for b in d["blocks"]],
                         ["判断", "回不回", "怎么回", "下一步"])
        self.assertIn("quota", d)

    def test_empty_text(self):
        st, d = self.call("/api/analyze", {"text": "   "})
        self.assertEqual(st, 400)

    def test_too_long(self):
        st, d = self.call("/api/analyze", {"text": "啊" * 2001})
        self.assertEqual(st, 400)

    def test_bad_json(self):
        st, d = self.call("/api/analyze", raw=b"{not json")
        self.assertEqual(st, 400)

    def test_no_reply_does_not_consume_quota(self):
        tok = self.admin_token()
        st, before = self.call("/api/me", token=tok)
        used0 = before["user"]["used_today"]
        self.call("/api/analyze", {"text": "别再联系我了", "conv": "配额测试"},
                  token=tok)
        st, after = self.call("/api/me", token=tok)
        self.assertEqual(after["user"]["used_today"], used0,
                         "判断为不回、没调模型，不该消耗额度")


class TestStream(ServerCase):
    """流式接口：先给判断，再逐字给那句话。

    直接读原始字节而不是走 json.loads —— SSE 不是 JSON，
    解析器会把整个响应当成一个坏 JSON。
    """

    def _stream(self, path, body, token=None):
        data = json.dumps(body, ensure_ascii=False).encode("utf-8")
        headers = {"Content-Type": "application/json; charset=utf-8"}
        if token:
            headers["X-Token"] = token
        req = urllib.request.Request(self.base + path, data=data,
                                     headers=headers, method="POST")
        events = []
        with urllib.request.urlopen(req, timeout=120) as r:
            ctype = r.headers.get("Content-Type", "")
            # chunked 由 http.client 自动拆好，这里读到的就是 SSE 明文
            buf = ""
            for raw in r:
                buf += raw.decode("utf-8")
                while "\n\n" in buf:
                    chunk, buf = buf.split("\n\n", 1)
                    ev, datas = "message", []
                    for line in chunk.split("\n"):
                        if line.startswith("event:"):
                            ev = line[6:].strip()
                        elif line.startswith("data:"):
                            datas.append(line[5:].strip())
                    if datas:
                        try:
                            events.append((ev, json.loads("\n".join(datas))))
                        except ValueError:
                            pass
        return ctype, events

    def test_stream_emits_meta_and_done(self):
        ctype, events = self._stream("/api/analyze/stream",
                                     {"text": "明天几点见？", "conv": "流式接口测试"})
        self.assertIn("text/event-stream", ctype)
        names = [e for e, _ in events]
        self.assertIn("meta", names, "第一段应该先给判断")
        self.assertIn("done", names)
        self.assertLess(names.index("meta"), names.index("done"),
                        "meta 必须先于 done")
        meta = dict(events)["meta"]
        self.assertEqual([b["name"] for b in meta["blocks"]], ["判断", "回不回"])
        done = dict(events)["done"]
        self.assertEqual([b["name"] for b in done["blocks"]],
                         ["判断", "回不回", "怎么回", "下一步"])

    def test_stream_requires_auth(self):
        """严格模式下，流式接口和普通接口一样要鉴权。

        默认开着访客模式（没有 token 就是访客），所以这里临时关掉 ——
        测的是「关掉访客之后流式端点会不会漏鉴权」，不是访客模式的策略。
        """
        old = webapp.GUEST
        webapp.GUEST = False
        try:
            data = json.dumps({"text": "在吗"}, ensure_ascii=False).encode("utf-8")
            req = urllib.request.Request(
                self.base + "/api/analyze/stream", data=data,
                headers={"Content-Type": "application/json",
                         "X-Token": "definitely-not-a-valid-token"},
                method="POST")
            with self.assertRaises(urllib.error.HTTPError) as ctx:
                urllib.request.urlopen(req, timeout=30)
            self.assertEqual(ctx.exception.code, 401)
        finally:
            webapp.GUEST = old

    def test_stream_rejects_empty_text(self):
        st, d = self.call("/api/analyze/stream", {"text": "  "})
        self.assertEqual(st, 400)
        self.assertFalse(d["ok"])


class TestModelUnavailable(ServerCase):
    """锁死后端但它不可用时，接口要能自己说清楚，而不是 500。"""

    def setUp(self):
        import fusion_config as cfg
        self.cfg = cfg
        self.saved = cfg.MODEL_PROVIDER
        self.saved_key = cfg.api_key

    def tearDown(self):
        import fusion_model as model
        self.cfg.MODEL_PROVIDER = self.saved
        self.cfg.api_key = self.saved_key
        model.probe._cache = None

    def _lock_deepseek_without_key(self):
        import fusion_model as model
        self.cfg.MODEL_PROVIDER = "deepseek"
        # 把注册表里的 key 清掉，模拟「什么都没配」
        import fusion_providers as prov
        st = prov.load()
        for it in st["items"]:
            it["api_key"] = ""
        prov.save(st)
        self.cfg.api_key = lambda: ""
        model.probe._cache = None

    def test_health_explains(self):
        self._lock_deepseek_without_key()
        st, d = self.call("/api/health")
        self.assertEqual(st, 200)
        self.assertEqual(d["providers"], [])
        self.assertEqual(d["model_mode"], "forced:deepseek")
        self.assertIn("key", d["model_unavailable"])

    def test_analyze_still_judges(self):
        """没模型也要给判断，只是不给话术。"""
        self._lock_deepseek_without_key()
        st, d = self.call("/api/analyze", {"text": "别再联系我了", "conv": "无模型"})
        self.assertEqual(st, 200)
        self.assertIn("不再联系", d["blocks"][3]["body"])

    def test_analyze_reports_model_error(self):
        self._lock_deepseek_without_key()
        st, d = self.call("/api/analyze",
                          {"text": "明天几点见？", "conv": "无模型2"})
        self.assertEqual(st, 200)
        gen = d["generation"]
        self.assertEqual(gen["scripts"], [])
        self.assertIn("key", gen["error"])
        body = [b["body"] for b in d["blocks"] if b["name"] == "怎么回"][0]
        self.assertIn("没有可用的模型", body,
                      "配置问题要和「写得不好」区分开，用户才能自己修")


class TestQuota(ServerCase):
    def test_quota_exhausted(self):
        accounts.create_user("quota_u", "123456", quota=1)
        st, d = self.call("/api/login", {"name": "quota_u", "password": "123456"})
        tok = d["token"]
        accounts.consume(accounts.get_user_by_name("quota_u")["id"], 5)
        st, d = self.call("/api/analyze", {"text": "明天几点见？"}, token=tok)
        self.assertEqual(st, 429)
        self.assertIn("quota", d)


class TestAdmin(ServerCase):
    def test_non_admin_forbidden(self):
        accounts.create_user("plain_u", "123456")
        st, d = self.call("/api/login", {"name": "plain_u", "password": "123456"})
        tok = d["token"]
        for path in ["/api/admin/users", "/api/admin/ledger"]:
            with self.subTest(path=path):
                st, _ = self.call(path, token=tok)
                self.assertEqual(st, 403)

    def test_admin_users_and_quota(self):
        tok = self.admin_token()
        st, d = self.call("/api/admin/users", token=tok)
        self.assertEqual(st, 200)
        self.assertTrue(any(u["name"] == "admin" for u in d["items"]))

        # 用 free 档用户测额度，pro 档有 500 的下限（管理员默认 pro）
        accounts.create_user("quota_free", "123456")
        st, d = self.call("/api/admin/quota",
                          {"name": "quota_free", "quota": 50}, token=tok)
        self.assertEqual(st, 200)
        self.assertEqual(d["user"]["quota"], 50)

    def test_pro_plan_has_floor(self):
        st, d = self.call("/api/admin/quota",
                          {"name": "admin", "quota": 5,
                           "plan": "pro"}, token=self.admin_token())
        self.assertEqual(st, 200)
        self.assertGreaterEqual(d["user"]["quota"], 500,
                                "pro 档不该被 5 次这种小额度卡死")

    def test_quota_unknown_user(self):
        st, d = self.call("/api/admin/quota", {"name": "nobody", "quota": 5},
                          token=self.admin_token())
        self.assertEqual(st, 404)

    def test_ledger_admin_only(self):
        tok = self.admin_token()
        st, d = self.call("/api/admin/ledger", token=tok)
        self.assertEqual(st, 200)
        self.assertTrue(d["chain_ok"])
        self.assertIn("totals", d)

    def test_create_user_validation(self):
        tok = self.admin_token()
        st, d = self.call("/api/admin/users", {"name": "x", "password": "1"},
                          token=tok)
        self.assertEqual(st, 400)


class TestFrontendBuild(unittest.TestCase):
    """前端产物缺失时必须显式报出来，不能静默退回旧版。"""

    def test_dist_present(self):
        import app
        self.assertTrue(app.static_root(), "web/dist 不存在，先跑 build-web.bat")

    def test_missing_dist_is_none(self):
        import app
        import fusion_config as cfg
        old = cfg.WEB_DIST
        try:
            cfg.WEB_DIST = "Z:/definitely/not/built"
            self.assertIsNone(app.static_root())
        finally:
            cfg.WEB_DIST = old


class TestStatic(ServerCase):
    def _get(self, path):
        req = urllib.request.Request(self.base + path)
        with urllib.request.urlopen(req, timeout=10) as r:
            return r.status, r.read()

    def test_index_served(self):
        st, body = self._get("/")
        html = body.decode("utf-8")
        self.assertEqual(st, 200)
        self.assertIn("半句", html)

    def test_spa_fallback(self):
        """没有扩展名的路径回 index.html，刷新深层路由不会 404。"""
        st, body = self._get("/some/deep/route")
        self.assertEqual(st, 200)
        self.assertIn("半句", body.decode("utf-8"))

    def test_built_assets_reachable(self):
        """dist 里的 hashed 资源必须真能取到。

        这一条同时是一道护栏：忘了 npm run build 就会挂在这里，
        而不是让用户打开页面看到白屏。
        """
        import os
        import re
        import fusion_config as cfg
        index = os.path.join(cfg.WEB_DIST, "index.html")
        self.assertTrue(os.path.isfile(index),
                        "web/dist 不存在，先在 web/ 下跑 npm run build")
        html = open(index, encoding="utf-8").read()
        assets = re.findall(r'(?:src|href)="(/assets/[^"]+)"', html)
        self.assertTrue(assets, "index.html 里应当引用 /assets/ 下的产物")
        for a in assets:
            with self.subTest(asset=a):
                st, body = self._get(a)
                self.assertEqual(st, 200)
                self.assertGreater(len(body), 100)

    def test_public_files(self):
        for path in ["/manifest.webmanifest", "/icons/icon-192.png", "/sw.js"]:
            with self.subTest(path=path):
                st, body = self._get(path)
                self.assertEqual(st, 200)
                self.assertGreater(len(body), 20)

    def test_traversal_no_leak(self):
        """穿越路径不能读到 dist 之外的文件。

        注意看着是 200 也不要紧：normpath 会把 `/../x` 折成 `/x`，
        结果落在 dist 内找不到、回退到单页壳子，这不算漏洞。
        真正要断言的是「响应里没有源码」。
        """
        for path in ["/../server/app.py", "/..%2f..%2fetc%2fpasswd",
                     "/%2e%2e/server/fusion_config.py",
                     "/assets/../../server/app.py"]:
            with self.subTest(path=path):
                try:
                    req = urllib.request.Request(self.base + path)
                    with urllib.request.urlopen(req, timeout=10) as r:
                        body = r.read().decode("utf-8", "replace")
                        code = r.status
                except urllib.error.HTTPError as e:
                    body = e.read().decode("utf-8", "replace")
                    code = e.code
                self.assertIn(code, (200, 400, 404))
                for needle in ("import fusion", "DEEPSEEK_API_KEY",
                               "sqlite3.connect", "PBKDF2"):
                    self.assertNotIn(needle, body,
                                     "响应里出现了服务端源码片段：%s" % needle)

    def test_unknown_api_is_json_404(self):
        st, d = self.call("/api/nope")
        self.assertEqual(st, 404)
        self.assertIn("error", d)


if __name__ == "__main__":
    unittest.main()
