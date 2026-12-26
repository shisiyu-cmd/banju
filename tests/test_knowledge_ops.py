# -*- coding: utf-8 -*-
"""知识层数据完整性测试。

这些不是「功能」测试，是**数据不变量**：扩建 K 层（从 163 到 700）的过程里，
最容易出的事不是代码写错，而是写进去一批不该在里面的条目 ——
编号断档、阶段不在词表里、越界措辞混进来。这些检查成本很低，但没有就出事。
"""

from __future__ import annotations

import io
import json
import os
import re
import sys
import unittest

import _base  # noqa: F401
import fusion_knowledge as kb

ROOT = _base.ROOT
TOOLS = os.path.join(ROOT, "tools")
if TOOLS not in sys.path:
    sys.path.insert(0, TOOLS)


class TestShards(unittest.TestCase):
    def _entries(self):
        return kb.load()["k"]

    def test_ids_unique_and_sorted(self):
        entries = self._entries()
        ids = [e["id"] for e in entries]
        self.assertEqual(len(ids), len(set(ids)), "id 重复")
        nums = [int(i.lstrip("K")) for i in ids]
        self.assertEqual(nums, sorted(nums), "分片里 id 必须升序")

    def test_ids_need_not_be_contiguous(self):
        """编号允许断档。

        剔除条目（比如过红线的被 recheck 删掉）就会留洞。
        `build_k_index.load_all()` 以前用 range(1, len+1) 造编号再查表，
        一有洞就 KeyError，索引直接建不出来。
        """
        import build_k_index as bki
        entries = bki.load_all()
        self.assertEqual(len(entries), len(self._entries()))
        nums = [int(e["id"].lstrip("K")) for e in entries]
        self.assertEqual(nums, sorted(nums))

    def test_every_entry_has_valid_stages(self):
        valid = set(kb.stages())
        for e in self._entries():
            with self.subTest(id=e["id"]):
                stages = e.get("stages") or []
                self.assertTrue(stages, "没有阶段标签")
                self.assertLessEqual(len(stages), 3)
                for s in stages:
                    self.assertIn(s, valid, "阶段不在词表里")
                self.assertIn(e.get("primary"), valid)
                self.assertIn(e["primary"], stages, "primary 必须在 stages 里")

    def test_text_shape(self):
        for e in self._entries():
            with self.subTest(id=e["id"]):
                t = e["text"]
                self.assertGreaterEqual(len(t), 12)
                self.assertLessEqual(len(t), 60)
                self.assertFalse(re.search(r"\d", t), "不该有具体数字")

    def test_no_course_terms(self):
        """课程专有名词不能出现在 K 层。"""
        from expand_k import BANNED  # noqa: PLC0415
        low_bad = [w.lower() for w in BANNED]
        for e in self._entries():
            with self.subTest(id=e["id"]):
                low = e["text"].lower()
                hit = [w for w in low_bad if w in low]
                self.assertEqual(hit, [], "出现课程术语：%r" % hit)

    def test_no_red_line_phrasing(self):
        """越界措辞不能进 K 层。

        语料里确实有「被拒绝后继续争取」「保持厚脸皮」这类内容，
        提炼会把它带出来。这条测试是最后一道网 ——
        过了它不代表语义上没问题（那要靠人过 review CSV），
        但明确越界的措辞不许留在库里。
        """
        from expand_k import REJECT  # noqa: PLC0415
        for e in self._entries():
            with self.subTest(id=e["id"]):
                hit = [w for w in REJECT if w in e["text"]]
                self.assertEqual(hit, [], "出现越界措辞：%r" % hit)

    def test_value_policy_holds(self):
        """价值观策略（C 类狩猎式 / E 类引流营销）必须生效。

        这是用户拍板删掉的两类，删了就得一直删下去 ——
        下次扩库如果不调用 value_policy，这条测试会红。
        """
        from value_policy import reason  # noqa: PLC0415
        for e in self._entries():
            with self.subTest(id=e["id"]):
                self.assertIsNone(reason(e), "命中价值观策略：%s" % reason(e))


class TestIndexConsistency(unittest.TestCase):
    def test_index_matches_shards(self):
        st = kb.stats()
        self.assertIsNone(st["error"], st["error"])

    def test_search_returns_only_real_ids(self):
        known = {e["id"] for e in kb.load()["k"]}
        hits, _ = kb.search("她说她很累", k=5)
        for h in hits:
            self.assertIn(h["id"], known)

    def test_hit_carries_stage_and_scene(self):
        hits, _ = kb.search("明天几点见", k=3)
        self.assertTrue(hits)
        for h in hits:
            self.assertIn("stages", h)
            self.assertIn(h["primary"], kb.stages())
            self.assertIn(h["scene"], kb.scenes())


class TestRelabelFiles(unittest.TestCase):
    def test_review_csvs_are_utf8(self):
        """抽查表必须是 UTF-8，不然 Excel 打开是乱码。"""
        for name in ("label_review.csv", "relabel_review.csv",
                     "expand_review.csv"):
            path = os.path.join(ROOT, "experiments", name)
            if not os.path.exists(path):
                continue
            with io.open(path, encoding="utf-8") as fh:
                head = fh.readline()
            self.assertIn("text", head)


if __name__ == "__main__":
    unittest.main()

class TestExcludeArg(unittest.TestCase):
    """exclude 传单个 id 也要生效。

    之前 set(exclude) 对字符串会拆成字符集（{'K','0','1'}），
    留一法评测里「把自己排掉」静默失效，primary@1 直接变成 100%。
    """

    def test_string_exclude(self):
        import fusion_knowledge as kb
        e = kb.load()["k"][0]
        hits, _ = kb.search(e["text"], k=3, exclude=e["id"])
        self.assertFalse(any(h["id"] == e["id"] for h in hits))

    def test_list_exclude(self):
        import fusion_knowledge as kb
        e = kb.load()["k"][0]
        hits, _ = kb.search(e["text"], k=3, exclude=[e["id"]])
        self.assertFalse(any(h["id"] == e["id"] for h in hits))
