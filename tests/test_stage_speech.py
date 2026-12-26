# -*- coding: utf-8 -*-
"""话术也要按阶段审：这一档不该说的话，vet 必须拦。

用户的原话：说的话也要考虑阶梯吧，不然说错话怎么办。
所以这里锁住三件事：
- 网聊阶段提见面/酒店 → 硬拦（forbid）
- 阶梯没到位（hold）时，连「出来坐坐」都不许说
- 本档该说的话不能被误伤（否则人就不敢用它了）
"""

from __future__ import annotations

import importlib.util
import os
import unittest

SKILL = os.environ.get("MRW_WINGMAN_SCRIPT") or os.path.abspath(os.path.join(
    os.path.dirname(__file__), "..", "..", ".dsh", "skills", "social-wingman", "scripts", "sw.py",
))


def _load():
    spec = importlib.util.spec_from_file_location("sw_skill", SKILL)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


@unittest.skipIf(os.environ.get("MRW_REPO_ONLY") == "1" and not os.path.isfile(SKILL),
                 "外部 social-wingman 脚本在本机验收")
class TestStageSpeech(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.sw = _load()

    def test_wangliao_forbids_meeting_and_hotel(self):
        for text in ("周六我陪你去酒店慢慢挑", "明天出来吃个饭吧", "要不见一面"):
            hits = self.sw._stage_flags([text], "网聊")
            self.assertTrue(hits, text)
            self.assertEqual(hits[0][1], "forbid", text)

    def test_hold_blocks_even_soft_invites(self):
        hits = self.sw._stage_flags(["周末要不要出来坐坐"], "约会", hold=True)
        self.assertTrue(hits)
        self.assertEqual(hits[0][1], "forbid")

    def test_in_stage_scripts_are_not_flagged(self):
        for text in ("挑不到就别买 养这个得一眼喜欢",
                     "我相册里也有只更离谱的 等下发你",
                     "每天准点看鼠鼠 你比它准时"):
            self.assertEqual(self.sw._stage_flags([text], "网聊"), [], text)

    def test_meining_stage_hotel_is_only_a_warning(self):
        hits = self.sw._stage_flags(["订个房间 我们慢慢聊"], "暧昧")
        self.assertTrue(hits)
        self.assertEqual(hits[0][1], "forbid")  # 暧昧还不到私密空间

    def test_meeting_stage_watch_not_block(self):
        hits = self.sw._stage_flags(["第一次见面就订酒店吧"], "约会")
        self.assertTrue(hits)
        self.assertEqual(hits[0][1], "watch")


if __name__ == "__main__":
    unittest.main()
