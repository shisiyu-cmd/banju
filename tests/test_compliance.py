# -*- coding: utf-8 -*-
"""数据合规测试：导出权、删除权。

《个人信息保护法》给了用户两种权利：
- 第十五条：查阅、复制个人信息 → GET /api/me/export
- 第四十七条：删除 → DELETE /api/me

这两条不是「有更好」，是合规底线。所以测试写死：导出必须完整、
删除必须干净（连会话和用量一起）。
"""

from __future__ import annotations

import json
import unittest
import urllib.request

import _base
import fusion_accounts as accounts
import fusion_limits as limits
import test_api as api

# 这一组验证的是「服务端存对话」的旧路径。默认已改为无状态，
# 所以先显式打开，跑完再还原 —— 不这样做会把两种模式混在一起测。
import fusion_config as _cfg
_orig_stateless = _cfg.STATELESS
_cfg.STATELESS = False



class TestExport(api.ServerCase):
    def setUp(self):
        limits.reset()
        self.tok = self._fresh_user("exportuser")

    def _fresh_user(self, name):
        try:
            accounts.create_user(name, "pass1234")
        except Exception:
            pass
        tok, e = accounts.login(name, "pass1234")
        self.assertIsNone(e)
        return tok

    def test_export_contains_my_data(self):
        self.call("/api/analyze", {"text": "明天几点见？", "conv": "导出测试"},
                  token=self.tok)
        req = urllib.request.Request(
            self.base + "/api/me/export",
            headers={"X-Token": self.tok}, method="GET")
        with urllib.request.urlopen(req, timeout=30) as r:
            self.assertIn("attachment", r.headers.get("Content-Disposition", ""))
            data = json.loads(r.read().decode("utf-8"))
        self.assertEqual(data["user"]["name"], "exportuser")
        for key in ("conversations", "messages", "clues"):
            self.assertIn(key, data, "导出缺 %s" % key)
        # 关系档案不在导出里：它只存在浏览器本地，服务端从来没有过
        self.assertNotIn("memories", data)
        self.assertTrue(any(c["name"] == "导出测试" for c in data["conversations"]))
        self.assertTrue(len(data["messages"]) >= 1)
        # 关系档案是用户自己写的，必须在副本里


    def test_export_does_not_leak_password_material(self):
        req = urllib.request.Request(
            self.base + "/api/me/export",
            headers={"X-Token": self.tok}, method="GET")
        with urllib.request.urlopen(req, timeout=30) as r:
            raw = r.read().decode("utf-8")
        self.assertNotIn("pw_hash", raw)
        self.assertNotIn("pw_salt", raw)
        self.assertNotIn("pass1234", raw)


class TestDelete(api.ServerCase):
    def setUp(self):
        limits.reset()
        self.name = "deleteuser"
        try:
            accounts.create_user(self.name, "pass1234")
        except Exception:
            pass
        self.tok, _ = accounts.login(self.name, "pass1234")
        self.uid = accounts.get_user_by_name(self.name)["id"]

    def _delete(self, password):
        data = json.dumps({"password": password}, ensure_ascii=False).encode("utf-8")
        req = urllib.request.Request(
            self.base + "/api/me", data=data,
            headers={"Content-Type": "application/json", "X-Token": self.tok},
            method="DELETE")
        try:
            with urllib.request.urlopen(req, timeout=30) as r:
                return r.status, json.loads(r.read().decode("utf-8"))
        except urllib.error.HTTPError as e:
            return e.code, json.loads(e.read().decode("utf-8"))

    def test_requires_password(self):
        st, d = self._delete("")
        self.assertEqual(st, 400)
        self.assertIsNotNone(accounts.get_user(self.uid), "无密码不该删掉账号")

    def test_wrong_password_rejected(self):
        st, d = self._delete("nope")
        self.assertEqual(st, 401)
        self.assertIsNotNone(accounts.get_user(self.uid))

    def test_delete_removes_everything(self):
        self.call("/api/analyze", {"text": "明天几点见？", "conv": "删除测试"},
                  token=self.tok)
        st, d = self._delete("pass1234")
        self.assertEqual(st, 200)
        self.assertIsNone(accounts.get_user(self.uid), "账号还在")
        self.assertIsNone(accounts.user_by_token(self.tok), "会话 token 还有效")
        convs = [c for c in __import__("fusion_web_context").list_convs(self.uid)]
        self.assertEqual(convs, [], "会话数据没删干净")
        snap = __import__("fusion_web_context").export_user(self.uid)
        self.assertEqual(snap["messages"], [], "消息没删干净")
        self.assertEqual(snap["clues"], [], "线索没删干净")
        c = accounts._conn()
        try:
            n = c.execute("SELECT COUNT(*) n FROM clues WHERE user_id=?",
                          (self.uid,)).fetchone()["n"]
        finally:
            c.close()
        self.assertEqual(n, 0, "线索没删干净")


import atexit
atexit.register(lambda: setattr(_cfg, "STATELESS", _orig_stateless))

if __name__ == "__main__":
    unittest.main()
