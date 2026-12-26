# -*- coding: utf-8 -*-
"""供应商注册表测试。

用户要能自己加模型（比如 opencode go 这种订阅），所以这一层守的是：
1. key 永远不会从接口漏出去
2. 内置那条删不掉（否则界面上「恢复默认」没落点）
3. 选中的供应商真的会被 probe 用到
"""

from __future__ import annotations

import os
import shutil
import tempfile
import unittest

import _base
import fusion_config as cfg
import fusion_model as model
import fusion_providers as prov
import test_api as api


class RegCase(unittest.TestCase):
    """每个用例一份独立的注册表文件，互不干扰。"""

    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix="mrw-prov-")
        self.saved = (cfg.DATA_DIR, cfg.RUNTIME_DIR)
        cfg.DATA_DIR = self.tmp
        cfg.RUNTIME_DIR = os.path.join(self.tmp, "runtime")
        os.makedirs(cfg.RUNTIME_DIR, exist_ok=True)
        model.probe._cache = None

    def tearDown(self):
        cfg.DATA_DIR, cfg.RUNTIME_DIR = self.saved
        model.probe._cache = None
        shutil.rmtree(self.tmp, ignore_errors=True)


class TestRegistry(RegCase):
    def test_default_has_builtin_deepseek(self):
        st = prov.load()
        self.assertEqual([i["id"] for i in st["items"]], ["deepseek"])
        self.assertEqual(st["active"], "deepseek")

    def test_public_never_exposes_key(self):
        data = prov.public()
        for it in data["items"]:
            self.assertNotIn("api_key", it)
            self.assertIn("has_key", it)
        self.assertNotIn("sk-", str(data))

    def test_add_and_select(self):
        ok, pid = prov.upsert({"name": "OpenCode", "base_url": "https://api.x.com/v1",
                               "model": "kimi-k2", "api_key": "sk-abc"})
        self.assertTrue(ok)
        prov.set_active(pid)
        got = prov.resolve()
        self.assertEqual(got["model"], "kimi-k2")
        self.assertEqual(got["api_key"], "sk-abc")

    def test_empty_key_keeps_existing(self):
        """改模型名的时候不该逼用户重填 key。"""
        ok, pid = prov.upsert({"name": "X", "base_url": "https://a/v1",
                               "model": "m1", "api_key": "sk-1"})
        prov.upsert({"id": pid, "name": "X", "model": "m2"})
        got = prov.resolve(pid)
        self.assertEqual(got["model"], "m2")
        self.assertEqual(got["api_key"], "sk-1", "空 key 要保留原值")

    def test_cannot_delete_builtin(self):
        ok, why = prov.remove("deepseek")
        self.assertFalse(ok)
        self.assertIn("不能删", why)
        # 但可以禁用
        prov.upsert({"id": "deepseek", "enabled": False})
        self.assertIsNone(prov.resolve("deepseek"))

    def test_bad_base_url_rejected(self):
        ok, why = prov.upsert({"name": "坏", "base_url": "api.x.com",
                               "model": "m", "api_key": "k"})
        self.assertFalse(ok)
        self.assertIn("http", why)

    def test_probe_uses_active(self):
        ok, pid = prov.upsert({"name": "A", "base_url": "https://a/v1",
                               "model": "a", "api_key": "k"})
        prov.set_active(pid)
        cfg.MODEL_PROVIDER = ""
        model.probe._cache = None
        self.assertEqual(model.probe()[0], pid)

    def test_disabled_provider_skipped(self):
        ok, pid = prov.upsert({"name": "B", "base_url": "https://b/v1",
                               "model": "b", "api_key": "k"})
        prov.upsert({"id": pid, "enabled": False})
        model.probe._cache = None
        self.assertNotIn(pid, model.probe())


class TestProviderApi(api.ServerCase):
    def test_list_masks_key(self):
        tok = self.admin_token()
        st, d = self.call("/api/providers", token=tok)
        self.assertEqual(st, 200)
        self.assertTrue(d["items"])
        for it in d["items"]:
            self.assertNotIn("api_key", it)

    def test_add_test_delete(self):
        tok = self.admin_token()
        st, d = self.call("/api/providers",
                          {"name": "测试端点", "base_url": "http://127.0.0.1:9/v1",
                           "model": "m", "api_key": "sk-x"}, token=tok)
        self.assertEqual(st, 200)
        pid = d["id"]
        self.assertTrue(any(i["id"] == pid for i in d["items"]))

        st, t = self.call("/api/providers/test", {"id": pid}, token=tok)
        self.assertEqual(st, 200)
        self.assertFalse(t["ok"], "连不上的端点要如实报错")
        self.assertTrue(t.get("error"))

        import json as _json
        import urllib.request as _u
        req = _u.Request(self.base + "/api/providers?id=" + pid, method="DELETE",
                         headers={"X-Token": tok})
        with _u.urlopen(req, timeout=30) as r:
            d = _json.loads(r.read())
        self.assertFalse(any(i["id"] == pid for i in d["items"]))

    def test_health_reports_active_model(self):
        st, d = self.call("/api/health")
        self.assertEqual(st, 200)
        self.assertIn("active_model", d)
        self.assertIn("active_provider", d)


if __name__ == "__main__":
    unittest.main()
