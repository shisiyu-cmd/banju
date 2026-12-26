# -*- coding: utf-8 -*-
"""生成层的三条边界：总预算、客户端断开、候选来源分层。

这三条都对应同一个真实风险：补写循环没有上限时，一次请求能串起十几次
模型调用，用户在界面上就是「卡死」；浏览器关掉之后服务端还在为没人看的
请求付费；而「候选是哪一层救回来的」没有数据就只能拍脑袋加规则。
"""

from __future__ import annotations

import time
import unittest

import _base  # noqa: F401
import fusion_config as cfg
import fusion_model as model

_GOOD = ["行 那就周四", "周四记下了", "嗯"]
_QUESTION = "要不要一起出去走走?"


class _FakeProvider(object):
    """把网络调用换成可编程的假函数。

    generate() 里对 provider 的依赖只有三处：probe() 选出谁、
    providers.resolve() 拿配置、_call_provider() 真正发请求。
    三个一起换掉，就不用起服务、也不用 key。
    """

    def __init__(self, fn, sleep=0.0):
        self.fn = fn
        self.sleep = sleep
        self.calls = 0

    def __enter__(self):
        self.saved = (model.probe, model.providers.resolve, model._call_provider)
        self.saved_cfg = (cfg.GEN_BUDGET, cfg.GEN_MAX_CALLS, cfg.MODEL_TIMEOUT)

        model.probe = lambda: ["deepseek"]

        def resolve(pid=None):
            return {"id": pid or "deepseek", "model": "deepseek-v4.1-flash",
                    "base_url": "http://127.0.0.1:1", "api_key": "test"}
        model.providers.resolve = resolve

        def call(item, system, user, session=None):
            self.calls += 1
            if self.sleep:
                time.sleep(self.sleep)
            text = self.fn(self.calls, user)
            return text, {"tokens_in": 8, "tokens_out": 4}
        model._call_provider = call
        return self

    def __exit__(self, *exc):
        (model.probe, model.providers.resolve, model._call_provider) = self.saved
        (cfg.GEN_BUDGET, cfg.GEN_MAX_CALLS, cfg.MODEL_TIMEOUT) = self.saved_cfg
        return False


def _analysis(text="在吗"):
    return {"text": text, "type": "D", "temp": "温", "attract": "中",
            "reply": {"should": True, "label": "回。现在发"},
            "signals": {}, "features": {}}


def _selected():
    return {"hints": [], "avoid": [], "goal": "", "systems": {}}


class TestBudget(unittest.TestCase):
    def test_wall_clock_budget_stops_serial_refills(self):
        """首轮之外还有补写/最后一搏/拒绝特例，必须有一个总墙钟上限。

        每次调用 0.25 秒、永远被闸门驳回 —— 没有预算的话这轮会跑到
        GEN_MAX_CALLS 次（12 × 0.25 = 3 秒以上），有了预算就该在 1.2 秒
        附近收手。
        """
        cfg.GEN_BUDGET = 1.2
        cfg.GEN_MAX_CALLS = 50
        cfg.MODEL_TIMEOUT = 25
        with _FakeProvider(lambda n, u: _QUESTION, sleep=0.25) as fake:
            t0 = time.time()
            out = model.generate(_analysis(), _selected(), want=2)
            elapsed = time.time() - t0
        self.assertEqual(out["scripts"], [])
        self.assertEqual(out["stopped"], "budget")
        self.assertLess(elapsed, 3.0, "预算 1.2 秒，实际跑了 %.1f 秒" % elapsed)
        self.assertLess(fake.calls, 50)

    def test_call_count_cap(self):
        """每次都秒回但一直被驳回：光靠时间限不住，要有一个次数上限。"""
        cfg.GEN_BUDGET = 30
        cfg.GEN_MAX_CALLS = 3
        with _FakeProvider(lambda n, u: _QUESTION) as fake:
            out = model.generate(_analysis(), _selected(), want=2)
        self.assertEqual(fake.calls, 3)
        self.assertEqual(out["calls"], 3)
        self.assertEqual(out["stopped"], "max-calls")

    def test_client_gone_stops_before_any_call(self):
        """浏览器已经走了：一次模型都不该调。"""
        cfg.GEN_BUDGET = 30
        cfg.GEN_MAX_CALLS = 12
        with _FakeProvider(lambda n, u: _GOOD[0]) as fake:
            out = model.generate(_analysis(), _selected(), want=2,
                                 alive=lambda: False)
        self.assertEqual(fake.calls, 0)
        self.assertEqual(out["stopped"], "client-gone")
        self.assertEqual(out["scripts"], [])


class TestLayers(unittest.TestCase):
    def test_candidates_from_first_round_are_labelled(self):
        cfg.GEN_BUDGET = 30
        cfg.GEN_MAX_CALLS = 12
        with _FakeProvider(lambda n, u: _GOOD[(n - 1) % 2]):
            out = model.generate(_analysis(), _selected(), want=2)
        self.assertEqual(len(out["scripts"]), 2)
        self.assertEqual(out["layers"], {"first": 2})
        self.assertIsNone(out["stopped"])

    def test_last_ditch_candidate_is_labelled(self):
        """前八次都写超长，最后一搏才给一句短的 —— 这条要记成 last，不是 first。"""
        cfg.GEN_BUDGET = 30
        cfg.GEN_MAX_CALLS = 12

        def fn(n, user):
            # 首轮 2 次 + 补写 3 轮 × 2 次 = 8 次全超长，第 9 次才是最后一搏
            return "行 那就周四" if n >= 9 else ("啊" * 30)

        with _FakeProvider(fn):
            out = model.generate(_analysis(), _selected(), want=2)
        self.assertTrue(out["scripts"], "至少该救回一条")
        self.assertIn("last", out["layers"])
        self.assertNotIn("first", out["layers"])

    def test_stream_stops_when_client_is_gone(self):
        """流式：alive 为假时连 stub 的前缀模拟都不该继续吐。"""
        cfg.MODEL_PROVIDER = "stub"
        model.probe._cache = None
        try:
            events = list(model.generate_stream(
                _analysis(), _selected(), alive=lambda: False))
        finally:
            cfg.MODEL_PROVIDER = ""
            model.probe._cache = None
        self.assertEqual([e for e, _ in events], ["start"])


class TestLayerMetrics(unittest.TestCase):
    def test_layer_counter_shows_up_in_snapshot(self):
        import fusion_obs as obs
        before = obs.snapshot().get("scripts_by_layer", {}).get("last", 0)
        obs.model_call(ok=True, provider="deepseek", ms=10, layers={"last": 2})
        after = obs.snapshot().get("scripts_by_layer", {}).get("last", 0)
        self.assertEqual(after - before, 2)
        self.assertIn('layer="last"', obs.prometheus())


if __name__ == "__main__":
    unittest.main()
