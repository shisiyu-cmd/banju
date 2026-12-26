# -*- coding: utf-8 -*-
"""推进门槛测试：情绪 + 吸引都到位才推进 —— 但「未知」不算没到位。

这条规则是用户定的：
- 只看「她主动问时间」就叫人去约，是最容易砸的一种建议 → 明确低/凉要拦
- 判不出来的时候挡着人不让走，是把系统的无能变成用户的损失 → 未知放行

改了门槛，这些用例会先红。
"""

from __future__ import annotations

import unittest

import _base
import fusion_pipeline as pipeline
import fusion_render as render
import fusion_runtime as runtime
import fusion_signals as signals
import fusion_stage as stage_ladder


class TestTemperatureScale(unittest.TestCase):
    """温度只有三档，名字要能一眼分辨：热 > 温 > 凉。"""

    def test_passthrough(self):
        self.assertEqual(runtime._quick_temp({"temp_prior": "热"}), "热")
        self.assertEqual(runtime._quick_temp({"temp_prior": "温"}), "温")
        self.assertEqual(runtime._quick_temp({"temp_prior": "凉"}), "凉")

    def test_legacy_scale_still_maps(self):
        self.assertEqual(runtime._quick_temp({"temp_prior": "高"}), "热")
        self.assertEqual(runtime._quick_temp({"temp_prior": "中"}), "温")
        self.assertEqual(runtime._quick_temp({"temp_prior": "低"}), "凉")

    def test_system_message(self):
        self.assertEqual(runtime._quick_temp({"temp_prior": "—"}), "—")


class TestAdvanceGate(unittest.TestCase):
    def gate(self, temp, attract, should=True, stop=False, evidence="medium"):
        return runtime.advance_gate({
            "temp": temp, "attract": attract, "attract_evidence": evidence,
            "reply": {"should": should}, "stop_contact": stop,
        })

    def test_advance_when_both_known(self):
        self.assertTrue(self.gate("热", "高")["advance"])
        self.assertTrue(self.gate("温", "中")["advance"])

    def test_unknown_attraction_still_advances(self):
        """判不出来 ≠ 没戏。放行，但记下「看不清」。"""
        g = self.gate("热", "未知")
        self.assertTrue(g["advance"])
        self.assertIn("吸引", g["unknown"])
        self.assertEqual(g["missing"], [])

    def test_low_attraction_blocks(self):
        g = self.gate("热", "低")
        self.assertFalse(g["advance"])
        self.assertEqual(g["missing"], ["吸引"])

    def test_cold_temperature_blocks(self):
        g = self.gate("凉", "高")
        self.assertFalse(g["advance"])
        self.assertEqual(g["missing"], ["情绪"])

    def test_no_reply_blocks(self):
        self.assertFalse(self.gate("热", "高", should=False)["advance"])

    def test_stop_contact_blocks(self):
        g = self.gate("热", "高", stop=True)
        self.assertFalse(g["advance"])
        self.assertIn("停止", g["reason"])

    def test_unknown_reason_is_gentle(self):
        self.assertIn("别一次压太多", self.gate("热", "未知")["reason"])


class TestAttractionFromContext(unittest.TestCase):
    """吸引主要看上下文投入；证据不够就写未知。"""

    def test_no_signal_is_unknown(self):
        got = runtime.attract_prior("嗯", "E", {"has_advance": [], "has_invest": [],
                                                "has_protest": []})
        self.assertEqual(got[0], "未知", got)

    def test_concrete_plan_is_high(self):
        """她说「周六见吧，我订了位置」—— 单个强信号就够。"""
        a = runtime.analyze("那我们周六见吧，我订了位置")
        self.assertEqual(a["attract"], "高", a["attract_reason"])

    def test_withdrawal_is_low(self):
        a = runtime.analyze("随便吧")
        self.assertEqual(a["attract"], "低", a["attract_reason"])

    def test_history_makes_attraction_visible(self):
        hist = [
            {"role": "her", "text": "我最近好累", "ts": 1000},
            {"role": "suggestion", "text": "怎么啦", "ts": 1060},
            {"role": "her", "text": "加班 项目赶", "ts": 1090},
            {"role": "her", "text": "你呢 最近忙吗", "ts": 1120},
        ]
        a = runtime.judge("周末一起去看那个展？", hist=hist)
        self.assertIn(a["attract_prior"], ("中", "高"), a["attract_reason"])

    def test_slow_reply_lowers_attraction(self):
        hist = [
            {"role": "her", "text": "在吗", "ts": 1000},
            {"role": "suggestion", "text": "在", "ts": 1100},
            {"role": "her", "text": "哦", "ts": 1000 + 6 * 3600},
        ]
        a = runtime.judge("哦", hist=hist)
        self.assertEqual(a["attract_prior"], "低", a["attract_reason"])


class TestSignalsExtraction(unittest.TestCase):
    def test_latency_measured(self):
        hist = [
            {"role": "suggestion", "text": "在吗", "ts": 1000},
            {"role": "her", "text": "在", "ts": 1600},
        ]
        lat = signals.her_latency_hours(hist)
        self.assertEqual(len(lat), 1)
        self.assertAlmostEqual(lat[0], 0.17, places=1)

    def test_withdraw_detected(self):
        sig = signals.extract([], current="随便吧")
        self.assertTrue(sig["withdraw"])

    def test_horsemen_detected(self):
        sig = signals.extract([], current="你每次都这样")
        self.assertIn("批评", sig["horsemen"])

    def test_no_false_intimate(self):
        """「你在干嘛」里的「嘛」不能算亲昵 —— 这个词太常见了。"""
        sig = signals.extract([{"role": "her", "text": "你在干嘛", "ts": 1}])
        self.assertFalse(sig["intimate"])


class TestNextStepGate(unittest.TestCase):
    def _a(self, **kw):
        base = {"type": "B", "tier": "正常", "temp": "热", "attract": "高",
                "attract_evidence": "medium",
                "reply": {"should": True, "label": "回。现在发"},
                "signals": {}, "shit_test": None, "message_function": None,
                "stop_contact": False,
                # 默认给一个「已经到约会阶段」的画像：这一组测的是门槛逻辑，
                # 不是在测阶段识别；阶段拦截的用例在下面单列。
                "stage": {"name": "约会"}}
        base.update(kw)
        return base

    def test_blocked_says_hold(self):
        got = render.next_step(self._a(temp="凉", attract="低"), {"scenes": []},
                               ["好"], {}, {"advance": False,
                                            "missing": ["情绪", "吸引"],
                                            "unknown": []})
        self.assertIn("先别", got)

    def test_unknown_gives_low_pressure_step(self):
        got = render.next_step(self._a(attract="未知"), {"scenes": []}, ["好"], {},
                               {"advance": True, "missing": [], "unknown": ["吸引"]})
        self.assertTrue("半步" in got or "轻" in got or "压力" in got, got)

    def test_open_gate_suggests_invite(self):
        got = render.next_step(self._a(), {"scenes": []}, ["好"], {},
                               {"advance": True, "missing": [], "unknown": []})
        self.assertIn("邀约", got)

    def test_chat_stage_does_not_invite(self):
        """网聊阶段门槛过了也不许在话术里塞邀约 —— 和 fusion_meet.meet_hint 一个口径。

        以前这里无条件给「时间 + 地点」，用户照着发出去就是砸。
        """
        got = render.next_step(self._a(stage={"name": "网聊"}), {"scenes": []},
                               ["好"], {},
                               {"advance": True, "missing": [], "unknown": []})
        self.assertIn("不约", got)
        self.assertNotIn("邀约", got)

    def test_chat_stage_unknown_invite_also_held(self):
        got = render.next_step(self._a(attract="未知", stage={"name": "初识"}),
                               {"scenes": []}, ["好"], {},
                               {"advance": True, "missing": [], "unknown": ["吸引"]})
        self.assertNotIn("邀约", got)
        self.assertNotIn("由头", got)

    def test_stop_contact_beats_everything(self):
        got = render.next_step(self._a(stop_contact=True), {"scenes": []}, [], {},
                               {"advance": True, "missing": [], "unknown": []})
        self.assertIn("不再联系", got)

    def test_d_type_does_not_advance(self):
        got = render.next_step(self._a(type="D"), {"scenes": []}, ["好"], {},
                               {"advance": True, "missing": [], "unknown": []})
        self.assertIn("不追问", got)


class TestPipelineGate(unittest.TestCase):
    def test_gate_in_analysis(self):
        out = pipeline.analyze("明天几点见？", with_model=False)
        gate = out["analysis"]["gate"]
        self.assertIn("advance", gate)
        self.assertIn("unknown", gate)
        # 判不出吸引 → 仍然可以往下走
        self.assertTrue(gate["advance"], gate)

    def test_four_blocks_only(self):
        out = pipeline.analyze("她说她有点累了想早点回去", with_model=False)
        self.assertEqual([b["name"] for b in out["blocks"]],
                         ["判断", "回不回", "怎么回", "下一步"])

    def test_gate_text_present(self):
        out = pipeline.analyze("在吗", with_model=False)
        self.assertIn("情绪", out["analysis"]["gate_text"])


if __name__ == "__main__":
    unittest.main()

class TestStageLadder(unittest.TestCase):
    """阶段是顺序的：一次只上一档，而且情绪和吸引都到位才准许进下一档。"""

    def test_order_is_linear(self):
        self.assertEqual(stage_ladder.next_stage("初识"), "网聊")
        self.assertEqual(stage_ladder.next_stage("网聊"), "暧昧")
        self.assertEqual(stage_ladder.next_stage("暧昧"), "约会")
        self.assertIsNone(stage_ladder.next_stage("关系"))
        self.assertIsNone(stage_ladder.next_stage("摩擦"))

    def test_no_advance_while_cold(self):
        lad = stage_ladder.ladder({"her_count": 3}, 3, temp="凉", attract="高")
        self.assertEqual(lad["stage"], "网聊")
        self.assertFalse(lad["can_advance"])
        self.assertTrue(any("温度" in m for m in lad["missing"]), lad["missing"])

    def test_no_advance_without_attraction(self):
        lad = stage_ladder.ladder({"plans": 1, "her_count": 5}, 5,
                                  temp="热", attract="低", current="暧昧")
        self.assertEqual(lad["stage"], "暧昧")
        self.assertFalse(lad["can_advance"])
        self.assertTrue(any("吸引" in m for m in lad["missing"]), lad["missing"])

    def test_saved_stage_stops_a_jump(self):
        """她一句「周六见」不能把关系直接拽到约会：存档在网聊就只走网聊这一步。"""
        lad = stage_ladder.ladder({"plans": 1, "plan_specific": True, "her_count": 1}, 1,
                                  temp="热", attract="高", current="网聊")
        self.assertEqual(lad["detected"], "约会")
        self.assertEqual(lad["stage"], "网聊")
        self.assertTrue(lad["jumped"])
        self.assertIn("跨档", "跨档" if lad["jumped"] else "")

    def test_friction_pauses_the_ladder(self):
        lad = stage_ladder.ladder({"horsemen": ["批评"]}, 3, temp="热", attract="高")
        self.assertEqual(lad["stage"], "摩擦")
        self.assertIsNone(lad["next"])
        self.assertFalse(lad["can_advance"])
        self.assertTrue(lad["hold"])

    def test_can_advance_when_everything_is_there(self):
        lad = stage_ladder.ladder({"her_count": 4, "disclose_her": 1}, 4,
                                  temp="温", attract="中", current="网聊")
        self.assertEqual(lad["stage"], "网聊")
        self.assertTrue(lad["can_advance"], lad)
        self.assertEqual(lad["next"], "暧昧")
