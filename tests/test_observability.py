# -*- coding: utf-8 -*-
"""可观测性测试：日志能不能写、指标能不能读、Prometheus 格式对不对。"""

from __future__ import annotations

import io
import json
import os
import unittest

import _base
import fusion_obs as obs
import test_api as api


class TestMetrics(api.ServerCase):
    def test_json_snapshot(self):
        self.call("/api/health")
        st, d = self.call("/api/metrics")
        self.assertEqual(st, 200)
        self.assertGreaterEqual(d["counters"]["http_requests_total"], 1)
        self.assertIn("p50", d["latency_ms"])
        self.assertIn("by_path", d)
        self.assertIn("knowledge", d)
        self.assertEqual(d["knowledge"]["principles"] > 600, True)

    def test_prometheus_text(self):
        self.call("/api/health")
        req = __import__("urllib.request").request.Request(
            self.base + "/metrics", method="GET")
        with __import__("urllib.request").request.urlopen(req, timeout=30) as r:
            body = r.read().decode("utf-8")
            self.assertIn("text/plain", r.headers.get("Content-Type", ""))
        self.assertIn("mrw_http_requests_total", body)
        self.assertIn("# TYPE mrw_http_requests_total counter", body)
        self.assertIn("mrw_request_duration_ms", body)

    def test_counters_increase(self):
        before = obs.snapshot()["counters"]["http_requests_total"]
        self.call("/api/health")
        after = obs.snapshot()["counters"]["http_requests_total"]
        self.assertGreater(after, before)


class TestLogFile(api.ServerCase):
    def test_request_logged_as_jsonl(self):
        self.call("/api/health")
        path = os.path.join(_base.cfg.RUNTIME_DIR, "app.log")
        self.assertTrue(os.path.exists(path), "日志文件没建出来")
        lines = [l for l in io.open(path, encoding="utf-8") if l.strip()]
        self.assertTrue(lines)
        rec = json.loads(lines[-1])
        for key in ("ts", "event", "path", "status", "ms"):
            self.assertIn(key, rec, "日志缺字段 %s" % key)
        self.assertEqual(rec["event"], "http")

    def test_log_never_raises(self):
        """日志写失败不能让请求失败。"""
        old = obs._LOG_PATH
        try:
            obs._LOG_PATH = r"Z:\definitely\not\a\path\app.log"
            obs.log("test", note="should not raise")
        finally:
            obs._LOG_PATH = old


class TestPercentiles(unittest.TestCase):
    def test_pct(self):
        vals = list(range(1, 101))
        self.assertEqual(obs._pct(vals, 50), 50.5)
        self.assertAlmostEqual(obs._pct(vals, 99), 99.0, places=1)
        self.assertEqual(obs._pct([], 50), 0.0)
        self.assertEqual(obs._pct([7], 95), 7.0)


if __name__ == "__main__":
    unittest.main()
