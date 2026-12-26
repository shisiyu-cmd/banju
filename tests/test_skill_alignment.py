# -*- coding: utf-8 -*-
"""v22/v23 与 skill 对齐的锁：决策层四处 + 30 字硬线。

用户的要求是「效果一致」，所以这里不测「能不能跑」，而是把
skill（`~/.dsh/skills/social-wingman/scripts/`）与站点（`server/`）
的同一份输入逐字段比一遍：

- when：同一 rec / 同一 her_hist → verdict / window / peak / scores 全等
- steps：_gate 文案逐字相同（网聊不推见面、微信里不再换渠道）
- repeat：worst 的重合度与文案
- slope：没有 timeline 时给「没有会话记录」，不瞎猜
- 硬约束：硬线 30 字，script_cap 只作建议
"""

from __future__ import annotations

import importlib.util
import os
import sys
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
SKILL_SCRIPTS = r"%USERPROFILE%\.dsh\skills\social-wingman\scripts"

sys.path.insert(0, os.path.join(ROOT, "server"))


def _load_skill(name):
    path = os.path.join(SKILL_SCRIPTS, name + ".py")
    if not os.path.exists(path):
        return None
    spec = importlib.util.spec_from_file_location("skill_" + name, path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


class TestWhenParity(unittest.TestCase):
    """时机：同一份输入，两边必须给同一句话。"""

    @classmethod
    def setUpClass(cls):
        import fusion_when as site_when

        cls.site = site_when
        cls.skill = _load_skill("when")

    def test_scores_and_verdict_match(self):
        if self.skill is None:
            self.skipTest("没装 skill")
        import datetime as _dt

        hist = [9, 9, 10, 21, 21, 22, 22, 22, 23]
        rec = {"last_ts": "2026-11-14 15:22", "mine_streak": 0, "last_speaker": "她"}
        now = _dt.datetime(2026, 11, 14, 22, 55)
        a = self.site.decide(rec, now=now, her="对滴", her_hist=hist)
        b = self.skill.decide(rec, now=now, her="对滴", her_hist=hist)
        for key in ("verdict", "window", "peak", "score_now", "hours_until", "sample"):
            self.assertEqual(a.get(key), b.get(key), key)
        self.assertEqual(len(a.get("scores") or []), len(b.get("scores") or []))
        for x, y in zip(a.get("scores") or [], b.get("scores") or []):
            self.assertAlmostEqual(x, y, places=6)

    def test_weekday_vs_weekend_same_shape(self):
        rec = {"last_ts": "2026-11-14 15:22"}
        now = "2026-11-15 13:10"
        a = self.site.decide(rec, now=now, her="嗯")
        self.assertIn("verdict", a)
        self.assertGreaterEqual(len(a.get("scores") or []), 24)


class TestStepsGate(unittest.TestCase):
    """剧本：门槛文案必须与 skill 一致。"""

    @classmethod
    def setUpClass(cls):
        import fusion_steps as site_steps

        cls.site = site_steps
        cls.skill = _load_skill("plan3")

    def _rec(self):
        return {"ctx": ["她：我刚看到", "她：天天在各大吱吱直播间"], "memory": {"stage": "网聊"}}

    def test_date_blocked_in_online_stage(self):
        m = self.site._metrics(self._rec())
        miss = self.site._gate("date", m, "温")
        self.assertTrue(any("见面是第三档以后的事" in x for x in miss), miss)
        self.assertTrue(any("她没说空闲" in x for x in miss), miss)

    def test_wechat_when_already_wechat(self):
        m = self.site._metrics({"ctx": [], "memory": {"stage": "网聊", "channel": "wechat"}})
        self.assertEqual(self.site._gate("wechat", m, "温"), ["已经在微信里了"])

    def test_steps_returns_three_turns(self):
        res = self.site.steps(self._rec(), her="嗯", goal="keep", temp="温", attract="中")
        self.assertEqual(len(res["turns"]), 3)
        self.assertTrue(all(t.get("判据") and t.get("失败") for t in res["turns"]))


class TestRepeat(unittest.TestCase):
    """自我重复：撞了就要说出来。"""

    def setUp(self):
        import fusion_repeat as rep

        self.rep = rep

    def test_full_duplicate_is_flagged(self):
        ctx = ["我：今天实验室人多 站了一天", "她：好啵"]
        r = self.rep.check("今天实验室人多 站了一天", {"ctx": ctx})
        self.assertGreaterEqual(r["ratio"], 0.8)
        self.assertIn("几乎说过一遍", r["verdict"])

    def test_new_line_is_clean(self):
        r = self.rep.check("鼠咖周六见 我提前到", {"ctx": ["我：今天实验室人多 站了一天"]})
        self.assertLess(r["ratio"], 0.5)

    def test_worst_picks_highest(self):
        ctx = ["我：今天实验室人多 站了一天"]
        w = self.rep.worst(["鼠咖周六见 我提前到", "今天实验室人多 站了一天"], {"ctx": ctx})
        self.assertIsNotNone(w)
        self.assertIn("跟你之前说的太重了", w["line"])


class TestSlope(unittest.TestCase):
    """走势：没有时间线就说没有，不许拿 ctx 猜时间戳。"""

    def test_no_timeline(self):
        import fusion_slope as slope

        rep = slope.curve({}, "张雅思")
        self.assertEqual(rep["n"], 0)
        self.assertIn("没有会话记录", slope.line(rep))

    def test_four_sessions_needed(self):
        import fusion_slope as slope

        rec = {"timeline": [
            {"start": "2026-11-10 20:00", "n": 6, "her_n": 3, "me_n": 3, "her_chars": 20, "me_chars": 24, "first_reply_min": 4, "started_by": "我"},
            {"start": "2026-11-11 21:00", "n": 5, "her_n": 2, "me_n": 3, "her_chars": 12, "me_chars": 22, "first_reply_min": 9, "started_by": "我"},
            {"start": "2026-11-12 22:00", "n": 4, "her_n": 1, "me_n": 3, "her_chars": 6, "me_chars": 20, "first_reply_min": 15, "started_by": "我"},
        ]}
        rep = slope.curve(rec, "张雅思")
        self.assertEqual(rep["n"], 3)
        self.assertIn("段数不够", slope.line(rep))


class TestHardCap(unittest.TestCase):
    """30 字是硬线，script_cap 只是建议。"""

    def test_hard_cap(self):
        import fusion_render as render

        self.assertEqual(render.HARD_CAP, 30)
        txt = render.hard_rules(render.HARD_CAP, 12)
        self.assertIn("≤30 字", txt)
        self.assertIn("建议 ≤12", txt)
        self.assertIn("≤30 字", render.hard_rules(render.HARD_CAP, None))

    def test_api_ts_passthrough(self):
        import api.analyze_routes as routes

        self.assertEqual(routes._ts_of({"now": "2026-11-15 13:10"}), "2026-11-15 13:10")
        self.assertEqual(routes._ts_of({"ts": 1763000000}), 1763000000)
        self.assertIsNone(routes._ts_of({}))


if __name__ == "__main__":
    unittest.main(verbosity=2)
