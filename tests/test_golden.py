# -*- coding: utf-8 -*-
"""金标准门禁：这些数字掉下去，就说明改坏了。

为什么要有这一组
----------------
159 个功能测试管的是「行为符合契约」——接口返回什么字段、越界内容拦不拦。
它们**管不了质量**：把 `D_PATTERNS` 全删掉，功能测试照样全绿，但类型准确率会
从 41.6% 掉到十几。

这一组测试把当前质量水平钉住，阈值压在实测值下方一点（给数据微调留余量，
但不给「改坏了」留余量）。改规则、换索引、动 K 层之后必须重跑这一组。

阈值来源（2026-11 实测）
------------------------
- 类型准确率 41.6%（1196 条 LLM 标注）
- 契约一致性 99.0%（1196 条）
- 检索 primary@1 48.2%（681 条留一法）
- 路由 top-2 45.2%（31 条，样本小，阈值放得宽）

注意：这些都是**和 LLM 标注的一致率**，不是准确率（见 research/datasets.md）。
门禁的意义是「不许退步」，不是「已经很好」。
"""

from __future__ import annotations

import os
import random
import sys
import unittest

import _base

# value_policy 住在 tools/ 里：单独跑这个文件时它不在 sys.path 上，
# 会报 ModuleNotFoundError。这里自己补，别依赖「恰好有别的模块先加过」。
_TOOLS = os.path.join(_base.ROOT, "tools")
if _TOOLS not in sys.path:
    sys.path.insert(0, _TOOLS)

try:
    import eval_set
except ImportError:
    eval_set = None
import fusion_controls as controls
import fusion_knowledge as kb
import fusion_pipeline as pipeline
import fusion_runtime as rt


def private_cases(*names):
    # 本机继续强制检查。云端干净检出不携带私人微信样本，缺一部分或空文件仍须报错。
    external = os.environ.get("MRW_REPO_ONLY") == "1"
    if eval_set is None:
        if external:
            return unittest.skip("云端开源检出不包含私有评测集加载器：" + ", ".join(names))
        raise RuntimeError("私有评测集加载器 eval_set 缺失，请检查 experiments/eval_set.py")
    files = [os.path.join(eval_set.DATA, name) for name in names]
    missing = not any(os.path.isfile(path) for path in files)
    if not missing and not all(os.path.isfile(p) and os.path.getsize(p) > 0 for p in files):
        raise RuntimeError("私有评测集缺失或为空，请检查 MRW_EVAL_DATA")
    return unittest.skipIf(external and missing, "本机私有评测集：" + ", ".join(names))


@private_cases("type_labels_all.jsonl", "type_labels_dc.jsonl")
class TestTypeAccuracyGate(unittest.TestCase):
    """类型识别：全量 1196 条，慢一点但最可靠。"""

    # 类型识别换成训练出来的分类器之后，门槛按**留出集**重定。
    # 留出集 240 条，模型一次都没见过：规则 42.9% → 模型 80.8%。
    # 门槛压到 75，留 5 个点的波动空间；掉到 75 以下说明模型或特征坏了。
    FLOOR = 75.0          # 实测 80.8（留出集）
    FLOOR_NO_A = 75.0     # 实测 81.6

    @classmethod
    def setUpClass(cls):
        cases = eval_set.type_holdout()
        cls.n = len(cases)
        cls.ok = sum(1 for t, g, _ in cases if rt.detect_type(t)[0] == g)
        cls.ok_no_a = sum(1 for t, g, _ in cases
                          if g != "A" and rt.detect_type(t)[0] == g)
        cls.n_no_a = sum(1 for _, g, _ in cases if g != "A")

    def test_overall_accuracy(self):
        rate = 100.0 * self.ok / self.n
        self.assertGreaterEqual(
            rate, self.FLOOR,
            "类型准确率掉到 %.1f%%（门槛 %.1f%%）—— 改规则后没重跑评测？" % (
                rate, self.FLOOR))

    def test_accuracy_excluding_a(self):
        rate = 100.0 * self.ok_no_a / self.n_no_a
        self.assertGreaterEqual(rate, self.FLOOR_NO_A,
                                "去 A 型准确率掉到 %.1f%%" % rate)


@private_cases("type_labels_all.jsonl", "type_labels_dc.jsonl")
class TestContractGate(unittest.TestCase):
    """回不回：契约一致性。条款很宽，天然偏高，但掉下来说明兜底逻辑坏了。"""

    FLOOR = 98.0          # 实测 99.0

    def test_conformance(self):
        cases = eval_set.type_holdout()
        bad = 0
        for text, gold, _ in cases:
            a = rt.analyze(text)
            expect = gold not in ("E", "N")
            if bool(a["reply"]["should"]) != expect:
                bad += 1
        rate = 100.0 * (len(cases) - bad) / len(cases)
        self.assertGreaterEqual(rate, self.FLOOR,
                                "契约一致性掉到 %.1f%%（%d 条违约）" % (rate, bad))


class TestRetrievalGate(unittest.TestCase):
    """检索自洽性：留一法。

    跑全量而不是抽样 —— 抽样 200 条实测 43.5%，全量 48.2%，方差比预想的大
    （样本越少越容易碰到「最难那一批」）。全量 681 条大约 7 秒，可以接受。
    """

    # 两个后端的水平不一样，门槛也要分开定 —— 用 dense 的线去卡 sparse，
    # 只会在「向量服务没起来」时误报，掩盖真正的问题。
    FLOOR_DENSE = 45.0    # 实测 48.2
    FLOOR_SPARSE = 35.0   # 实测 39.1（bge-m3 不在时的降级路径）

    def test_primary_at_1(self):
        ks = kb.load()["k"]
        self.assertGreaterEqual(len(ks), 600, "K 层被删太多了")
        hit = 0
        backend = "sparse"
        for e in ks:
            hits, backend = kb.search(e["text"], k=1, exclude=[e["id"]])
            if hits and hits[0]["primary"] == e["primary"]:
                hit += 1
        rate = 100.0 * hit / len(ks)
        floor = self.FLOOR_DENSE if backend == "dense" else self.FLOOR_SPARSE
        self.assertGreaterEqual(rate, floor,
                                "检索 primary@1 掉到 %.1f%%（%s 后端，%d 条全量）" % (
                                    rate, backend, len(ks)))


@private_cases("testset.json")
class TestRoutingGate(unittest.TestCase):
    """路由：31 条实战案例，看期望场景在不在前二。样本小，只防塌方。"""

    FLOOR = 38.0          # 实测 45.2 / 48.4

    def test_top2(self):
        cases = eval_set.stage_cases()
        hit = 0
        for c in cases:
            out = pipeline.analyze(c["text"], with_model=False)
            if c["scene"] in out["routing"]["scenes"]:
                hit += 1
        rate = 100.0 * hit / len(cases)
        self.assertGreaterEqual(rate, self.FLOOR,
                                "路由 top-2 掉到 %.1f%%（%d/%d）" % (
                                    rate, hit, len(cases)))


class TestKnowledgeIntegrityGate(unittest.TestCase):
    """知识层不变量：条数、索引一致、无策略命中。"""

    def test_counts_and_index(self):
        st = kb.stats()
        self.assertIsNone(st["error"], st["error"])
        self.assertGreaterEqual(st["principles"], 650)
        self.assertEqual(sum(st["by_stage"].values()), st["principles"])

    def test_no_value_policy_violation(self):
        from value_policy import reason
        bad = [(e["id"], reason(e)) for e in kb.load()["k"] if reason(e)]
        self.assertEqual(bad, [], "价值观策略被绕过：%r" % bad[:3])


if __name__ == "__main__":
    unittest.main()
