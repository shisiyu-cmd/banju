# -*- coding: utf-8 -*-
"""做法手册检索测试。

这层是「从课程里蒸馏出来的做法」，和 K 层原则互补：
原则定方向，做法定起手。检索零依赖（字符二元组 + IDF），毫秒级。
"""

from __future__ import annotations

import json
import os
import tempfile
import unittest

import _base
import fusion_distilled as distilled


RULEBOOK = {
    "rules": [
        {"id": "D0001", "when": "她抱怨你最近不主动找她",
         "do": "先承认一件具体的事，再给一个到点的时间",
         "skeletons": ["这周回慢了，<时间>我给你打电话"],
         "avoid": "别解释苦衷", "stage": "online"},
        {"id": "D0002", "when": "她已经有安排要和朋友出去",
         "do": "接她说的细节，把下次埋一句",
         "skeletons": ["<她的安排>玩得开心，<下次>归我"],
         "avoid": "别问什么时候有空", "stage": "online"},
        {"id": "D0003", "when": "她说累了想早点回去",
         "do": "只回应情绪和那件事，不给方案",
         "skeletons": ["<具体点>，换谁都<情绪词>"],
         "avoid": "别劝", "stage": "emotion"},
    ],
    "phrases": ["<对方的顾虑>，那我<替代方案>"],
}


class TestSearch(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp()
        self.path = os.path.join(self.tmp, "playbook.json")
        with open(self.path, "w", encoding="utf-8") as f:
            json.dump(RULEBOOK, f, ensure_ascii=False)
        self._old = distilled.PATH
        distilled.PATH = self.path
        distilled.reload()

    def tearDown(self):
        distilled.PATH = self._old
        distilled.reload()

    def test_returns_relevant_rule(self):
        hits = distilled.search("你最近怎么都不找我", k=2, min_score=0.05)
        self.assertTrue(hits, "应该命中「抱怨不主动」那条")
        self.assertEqual(hits[0]["id"], "D0001")

    def test_stage_boosts(self):
        a = distilled.search("她说累了想早点回去", k=3, min_score=0.05)
        self.assertTrue(a)
        self.assertEqual(a[0]["id"], "D0003")

    def test_empty_query(self):
        self.assertEqual(distilled.search(""), [])
        self.assertEqual(distilled.search(None), [])

    def test_no_match_returns_empty(self):
        self.assertEqual(distilled.search("量子力学导论", min_score=0.05), [])

    def test_missing_file_is_safe(self):
        distilled.PATH = os.path.join(self.tmp, "nope.json")
        distilled.reload()
        self.assertEqual(distilled.size(), 0)
        self.assertEqual(distilled.search("随便"), [])

    def test_phrase(self):
        self.assertIn("<", distilled.phrase_for(0))


class TestRealPlaybook(unittest.TestCase):
    """仓库里那份真手册（如果已生成）也要能被读出来。"""

    def test_loads_when_present(self):
        distilled.reload()
        if distilled.size() == 0:
            self.skipTest("还没有生成 playbook.json")
        self.assertGreater(distilled.size(), 10)




class TestPlaybookContent(unittest.TestCase):
    """手册里每条做法都要能过外发检查：和课程原文撞 8 字的一律不该在。"""

    def test_no_course_fragments(self):
        import fusion_distilled as d
        import fusion_member_policy as policy
        d.reload()
        if d.size() == 0:
            self.skipTest("还没有生成 playbook.json")
        bad = []
        for r in d._load()["rules"]:
            blob = r["when"] + r["do"] + (r.get("avoid") or "") + "".join(
                r.get("skeletons") or [])
            hit = policy.audit(blob)
            if hit:
                bad.append((r.get("id"), hit))
        self.assertEqual(bad, [], "做法手册里还有课程原文片段：%s" % bad[:3])

    def test_rules_have_stage(self):
        import fusion_distilled as d
        d.reload()
        if d.size() == 0:
            self.skipTest("还没有生成 playbook.json")
        stages = {r.get("stage") for r in d._load()["rules"]}
        self.assertTrue(stages <= {"base", "approach", "connect", "online",
                                   "offline", "td", "close", "longterm",
                                   "conflict", "recover"}, stages)


if __name__ == "__main__":
    unittest.main()
