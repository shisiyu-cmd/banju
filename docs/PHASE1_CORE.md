# -*- coding: utf-8 -*-
"""阶段 1：把 Python 判断内核移植成 TypeScript。

目标不是「写一份差不多的 TS」，而是**逐字段一致**：拿 Python 当参考答案，
每个字段都对拍。差一个字符就算失败，因为用户感知到的就是「它变笨了」。

模块映射
--------
    server/runtime/type_clf.py      → web/src/core/typeClf.ts
    server/runtime/affect_clf.py    → web/src/core/affectClf.ts
    server/runtime/lexicon.py       → web/src/core/lexicon.ts
    server/runtime/detectors.py     → web/src/core/detectors.ts
    server/runtime/scoring.py       → web/src/core/scoring.ts
    server/runtime/decide.py        → web/src/core/decide.ts
    server/runtime/gate.py          → web/src/core/decide.ts（合并）
    server/runtime/judge.py         → web/src/core/judge.ts
    server/fusion_signals.py        → web/src/core/signals.ts
    server/fusion_intent.py         → web/src/core/intent.ts
    server/fusion_subtext.py        → web/src/core/subtext.ts
    server/fusion_render.py         → web/src/core/render.ts
    server/fusion_model.py::build_prompt → web/src/core/prompt.ts
    server/fusion_controls.py（潜台词改判）→ web/src/core/controls.ts
    server/fusion_knowledge.py（sparse 检索）→ web/src/core/knowledge.ts
    server/fusion_member_policy.py → web/src/core/policy.ts
    server/fusion_controls.py（route）→ web/src/core/route.ts
    server/fusion_playbook.py → web/src/core/playbook.ts
    server/fusion_pipeline.py::prepare（前半段）→ web/src/core/prepare.ts
    server/fusion_distilled.py（字面路径）→ web/src/core/mentor.ts

对拍
----
    python -X utf8 tools/make_fixtures.py     # 生成参考答案
    cd web && npm run parity                  # TS vs Python

当前状态（560 条样本 / 50,500 个字段，全部一致）：

    ✅ 类型（含分类器与窄硬规则）
    ✅ 温度 / 吸引（含分类器覆盖与回退）
    ✅ 间隔分档、回不回、推进门槛
    ✅ features、cautions、判断依据文本
    ✅ 意图（12 类，含上文冲突改判）
    ✅ 潜台词（protest / fake_ok / indiff / bait）
    ✅ 四段输出（判断 / 回不回 / 怎么回 / 下一步）
    ✅ 提示词拼装（发给模型的那段 user message）

**知识检索已搬**（`knowledge.ts`）：字符 2-gram + TF-IDF 余弦，与 Python 逐条一致
（命中 id、顺序、场景过滤全对；分数最大偏差 1e-4，来自 Python 侧的 `round(…,4)`）。

**能力路由已搬**（`route.ts`）：场景打分 → CP → FC → hints/avoid/goals/move，
两遍路由（先规则、再带知识票），`prepare.ts` 已能独立产出 `for_model`。

**导师做法已搬**（`mentor.ts`）：字符二元组 + IDF 的字面检索，
与 Python 的 LSA 关闭态逐条一致。语义混合的代价见 `tools/mentor_quality.py`
（top-1 一致率 87.5%）。
"""

## CI 里怎么跑

`tests/test_parity.py` 会自动找 node：有就跑对拍，没有就跳过。
所以 `python -X utf8 tests\run_all.py -q` 一条命令就把两边都验了。

单独跑：

    cd web
    npm run parity          # 全部 16,240 个字段
    npm run parity:clf      # 只跑两个分类器（最快）
    npm run fixtures        # 重新生成参考答案（改了 Python 内核之后必须跑）


## 体积（客户端实测）

| 资源 | 原始 | gzip |
|---|---|---|
| 判断内核（全部 TS 模块） | 21 KB | 6 KB |
| 知识库正文（681 条原则 + 能力映射） | 120 KB | 32 KB |
| 检索 IDF 表 | 170 KB | 36 KB |
| 类型分类器权重 | 323 KB | 53 KB |
| 温度/吸引分类器权重 | 45 KB | 13 KB |
| **合计（整包实测）** | **784 KB** | **159 KB** |

关键取舍：**完整索引不随包分发**。
`data/k_index.json`（850 KB）里的文档向量是可复算的 —— 正文 + 场景名 + IDF，
启动时算一遍逐项一致（681 篇逐项验证）。所以只带 IDF 表（170 KB），
省掉 680 KB。代价是启动多花十几毫秒。
