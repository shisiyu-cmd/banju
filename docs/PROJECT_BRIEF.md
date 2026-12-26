# 半句（banju）项目说明 —— 给外部 AI 的技术背景

> 版本 3.41.1 ｜ Web https://banju.pages.dev
> 这份文档是自包含的：不需要看代码也能理解系统在做什么、怎么设计的、卡在哪。

---

## 1. 一句话定位

**输入对方（她）刚发来的一句话，输出 2–3 句「我」能直接发出去的中文回复，并给出「该不该回 / 现在回还是等 / 她这句什么意思」。**

不是聊天机器人，不是恋爱话术生成器。它是一个**约束系统**：规则负责"说什么、说多长、别踩什么、什么时候不该说"，大模型只负责"把这一句写得像人话"。

---

## 2. 产品形态（一套内核，两个壳）

| 形态 | 技术 | 说明 |
|---|---|---|
| Web（半句） | React 19 SPA，Cloudflare Pages | 主产品，登录/额度/账本走 CF Worker + D1 |
| 本地服务版 | Python 3 标准库 HTTP | 同一个前端由 Python 托管，规则引擎跑在服务端 |

**关键设计：双端同构。** 同一套判断规则在 TypeScript（浏览器）和 Python（服务端）各实现一遍，用 parity 脚本对拍 560 个样本、51,260 个字段，要求 0 失败。浏览器里没有 Python，判断全在浏览器跑；服务端版用来做批处理、对拍，以及给 Web 提供可选后端。

---

## 3. 技术栈

```
前端     React 19.2 · TypeScript 5.9 · Vite 7 · 手写 CSS（无整套 UI 框架、无状态库、无路由库）
         行为层 Radix Primitives（Dialog/Select）· 动效 framer-motion 14
OCR      PP-OCRv4（det+rec）跑在 onnxruntime-web，模型随站点发（29MB，按需加载）
        另有 @gutenye/ocr-browser + @paddlejs-models/ocr 作为浏览器端备选
存储     localStorage（会话/档案/记忆）+ IndexedDB（大对象）
服务端   Python 3 · 标准库 ThreadingHTTPServer（**故意不用 Flask**，启动零依赖）· SQLite(WAL)
向量     bge-m3（1024 维，本地 Ollama 跑）· numpy 余弦检索 · k-means 场景簇
生成     OpenAI 兼容端点（DeepSeek v4.1-flash / OpenCode Go / 自建 vLLM/LM Studio 均可）
部署     Cloudflare Pages（静态）+ Pages Function `/api/relay`（转发模型）+ Worker + D1
构建     vite build → dist-pages → wrangler pages deploy
机器人   adb + MuMu 模拟器 + RapidOCR + ADBKeyboard 输入法 + 线上视觉模型
```

**依赖克制是硬约束**：服务端只允许标准库 + numpy；前端 `dependencies` 只保留 4 个运行库 + Radix/framer-motion。历史上 faiss/Flask 装不上导致整个产品跑不起来，所以宁可自己写。

**前端交互层（2026-11-13）**：视觉仍是手写 CSS（8 个文件、56 个变量、玻璃主题），只在「行为」和「动效」两处引库——
Radix Primitives 负责弹层/下拉的焦点陷阱、Esc、滚动锁、方向键与首字母跳转；framer-motion 负责回合卡片的
layout 与进出场、`document.startViewTransition` 负责切会话。代价：主包 320 KB → 556 KB（gzip 111 → 188 KB）。
`npm` 不在 PATH，构建用 `半句开发/.tools/npm/package/bin/npm-cli.js`。

---

## 4. 系统架构

```
┌────────────────────────── 客户端（浏览器）──────────────────────────┐
│  Composer（输入/截图/导入聊天记录）                                    │
│      ↓ OCR（PP-OCRv4，长图切块 + 左右分侧 + 去重）                     │
│  prepare()  ──► 判断链：type / stage / temp / attract / should_reply   │
│      ↓            （signals 571 行 + intent + subtext + tension + ...）│
│  buildPrompt() ──► 提示词装配：规则段 + 导师段 + 例句 + 记忆 + 画像     │
│      ↓                                                                │
│  generate()  ──► 只把「写这一句」发出去（3 轮重试 + 闸门）              │
│      ↓                                                                │
│  render() / judge 面板 ──► 话术候选 + 该不该回 + 下一步                │
└───────────────────────────────┬───────────────────────────────────────┘
                                │ HTTPS（只发提示词，判断结果不出本机）
                    ┌───────────▼───────────┐
                    │ 模型端点（OpenAI 兼容） │
                    └───────────┬───────────┘
                                │
┌───────────────────────────────▼───────────────────────────────────────┐
│ 服务端（可选）：Python stdlib HTTP                                     │
│  /api/analyze  /api/generate  /api/ocr  /api/accounts  /api/billing … │
│  fusion_pipeline.analyze ──► 与前端完全同构的判断链                    │
│  SQLite：账号 / 额度 / 账本（WAL + busy_timeout）                      │
└───────────────────────────────────────────────────────────────────────┘

Cloudflare 侧：Pages（静态 dist）+ Function `/api/relay`（模型转发）
              + Worker banju-relay（账号/登录/额度/支付回调）+ D1（users 等表）
```

---

## 5. 核心设计思想

1. **规则管边界，模型管表达。** 规则能判断"该不该回、回多长、别碰什么"，但生成不出好句子；模型能写句子，但不知道分寸。两者用**闸门**连接：模型出稿 → 闸门检查 → 不合格带理由重写（最多 3 轮）。
2. **长度由她决定。** 回复字数上限由她那句话的字数推导（见 §7.1），不是固定值。她发两个字，回 12 字封顶。
3. **知识分三层，全部本地检索，不依赖模型记忆：**
   - 规则层 `playbook.json`（1,280 条：when → do + 句式 + 别做）
   - 例句层 `examples.bank.json`（1,149 条真实短句，bge-m3 向量 + 24 个场景簇）
   - 导师层 `mentor_index.npz`（课程知识库切片，检索式注入提示词）
4. **离线优先、隐私优先。** 判断、检索、提示词全在本机；只有"写这句"那次请求出网。聊天记录只存本地 localStorage / JSON。
5. **可验证。** 每条规则都尽量配一个单测或评测脚本；改规则必须重算 fixtures 并跑 parity，否则两端口径会分叉。

---

## 6. 模块清单

### 6.1 判断与生成内核（`web/src/core/*`，约 40 个文件 / 9,000 行）

| 模块 | 职责 |
|---|---|
| `prepare.ts` | 判断链总装配，产出 `analysis + selected` |
| `signals.ts` (571) | 信号抽取：她这句话的类型、温度、投入度、时间线、追问点 |
| `intent.ts` | 她的意图：问信息 / 求认同 / 试探 / 邀约 / 收线 / 抱怨 |
| `subtext.ts` | 潜台词：反话、试探、软拒绝（「改天吧」类）、情绪包装 |
| `stage.ts` | 关系阶段：初识 / 网聊 / 约见 / 见面后 / 冲突 |
| `tension.ts` | 张力：要不要留悬念、要不要压迫感 |
| `affectClf.ts` / `typeClf.ts` | 轻量分类器（规则 + 特征），替代小模型 |
| `knowledge.ts` | 本地知识检索（规则/例句/导师三路） |
| `example.ts` | 例句查表：bigram + IDF 最近邻，阈值 0.55，敌意句过滤 |
| `mentor.ts` | 导师规则匹配（458 条客户端子集） |
| `prompts.ts` (311) | 闸门集合：`scriptCap` / `avoidHit` / `collectAvoids` / `askable` / `isBad` |
| `prompt.ts` | 提示词装配（与 Python `build_prompt` 逐字对拍） |
| `generate.ts` | 调模型 + 三轮重试 + 闸门反馈 |
| `me.ts` / `her.ts`→删除 / `autoprofile.ts` | 用户档案（城市/学校/年龄/职业/作息/爱好/风格/忌口/MBTI/星座） |
| `chatlog.ts` | 聊天记录：解析、去重、按会话存、取最近 N 条当上下文 |
| `ocrLocal.ts` | 长截图切块 OCR + 左右分侧 + 折行合并 |

### 6.2 服务端（`server/*.py`，30 个文件 / 约 7,000 行）

| 模块 | 职责 |
|---|---|
| `app.py` | stdlib HTTP 服务：静态托管 + JSON API 路由注册 |
| `fusion_pipeline.py` | 服务端判断链装配（与 `prepare.ts` 同构） |
| `fusion_model.py` (999) | 提示词装配、长度上限、闸门、生成、流式、时间冲突判定 |
| `fusion_signals.py` (483) / `fusion_intent.py` / `fusion_subtext.py` / `fusion_stage.py` / `fusion_tension.py` | 与前端同名模块一一对应 |
| `fusion_examples.py` | 例句语义检索（bge-m3 + 余弦 + 场景簇，两路召回） |
| `fusion_distilled.py` / `fusion_playbook.py` / `fusion_knowledge.py` (348) | 规则/知识包加载与检索 |
| `fusion_persona.py` / `fusion_style` | 人设与语气投影 |
| `fusion_controls.py` (458) | 开关矩阵（哪些规则生效、阈值） |
| `fusion_facts.py` / `fusion_memory.py` | 事实抽取与对话记忆 |
| `fusion_accounts.py` / `fusion_limits.py` / `fusion_member_policy.py` / `fusion_ledger_crypto.py` | 账号、额度、会员策略、账本加密 |
| `fusion_providers.py` | 模型供应商注册表（OpenAI 兼容端点，key 永不出接口） |
| `fusion_feedback.py` | 用户反馈落库 |

### 6.3 工具链（`tools/*.py`，约 40 个脚本）

| 脚本 | 用途 |
|---|---|
| `make_fixtures.py` (388) | 生成 560 个 parity 测试样本 |
| `build_example_bank.py` / `build_example_scenes.py` / `build_example_lookup.py` | 例句库构建、场景簇、客户端查表打包 |
| `pack_example_lookup.py` | 打包进前端（1,626 条 / 132 KB） |
| `bundle_mentor.py` / `bundle_playbook.py` / `bundle_knowledge.py` | 把服务端知识裁成客户端子集 |
| `eval_examples.py` | 例句覆盖评测（手写 20 条 + 真实 61 条） |
| `exp_ab_three.py` | A/B 实验（旧配置 vs 新配置，逐条对比） |

---

## 7. 约束系统（这是项目最核心的部分）

### 7.1 长度上限 `scriptCap`

```
她的字数 n；她这条是问句/邀约 → allow_ask
SCRIPT_MAX = 35，CAP_FLOOR = 12，ASK_FLOOR = 16，ASK_CAP = 40
allow_ask = true  : cap = min(40, max(16, n*2))
allow_ask = false : cap = min(35, max(12, min(n*2, n+6)))      # n=25 时是 31
```
（`SCRIPT_MAX` 是硬上限 35；SYSTEM 提示词里原来写死的「30 字以内」已删掉——她发 40 字时模型会同时看到「30」和「不超过 35」，两个数打架。现在只保留 user prompt 里按她字数算出的那一个数。）

实测依据（真实 61 句语料）：她 1–3 字（均 2.7）→ 我 9.3 字；4–6 字（5.2）→ 9.3；7–9 字（7.9）→ 10.7；10+ 字（13.1）→ 16.6。
旧公式 `max(14, n*2)` 让她两个字的"小心"也能拿到 14 字额度 → 生成的话是她的 5 倍长。**长度差本身就是压力**，这条是实测出来的，不是审美。

### 7.2 闸门（出稿后逐条检查，命中就带理由重写，最多 3 轮）

| 闸门 | 规则 |
|---|---|
| 长度 | 超 cap → 直接拒稿重写（**先判长度再截断**；只有在三轮都没过、且唯一原因是超长时，才把第一句截到上限兜底） |
| 问号 | 一条最多一个问号 |
| 空话 | 「别难过」「想开点」这类安慰套话 |
| 说教 | 「你应该」「建议你」 |
| 过细 | 阶段早期（未见面）不写细节承诺 |
| avoid 硬闸 | 规则里的「别做」转成可执行判据：问什么时候 / 追问理由 / 表白 / 道歉 / 收场 |
| 时间冲突 | 上下文出现"明天/周末"等，正文又提另一时间 → 拦 |
| 答非所问 | 她这条含问句标记（`？` `咋了` `哪的` `在哪` `几点了`…）→ 提示词必须要求"先正面答一句" |

### 7.3 潜台词

- 反话：「我不生气」「你随便」
- 试探：「你平时都这样吗」「你是不是对谁都这样」
- **软拒绝**：「改天吧」「下次吧」「最近有点忙」「再看吧」→ 判为 `soft_no`，输出「嘴上说改天，其实这次不想见」
- 收线：「哦」「嗯」「行吧」「好」+ 低温 → 标记"她收线了，别硬岔新话题"

### 7.4 记忆与画像（机器人侧，Web 侧对应"按会话档案"）

- **Web 资料卡（2026-11-14）**：每个会话九格 —— 名字 / 年龄 / MBTI / 星座 / 喜欢什么 / 怎么认识的 + 她是谁 / 到哪一步 / 不能碰；存在浏览器（`mrw_memory_v1`，服务端不落库），每轮随请求带给服务端，服务端压成「她的资料：名字 xx｜年龄 xx｜…」注入提示；本地模式也走同一张卡（`core/relation.ts::relBlock`），空字段不写
- 记忆：每个会话 400 轮，`她：/我：` 前缀，取最近 12 条当上下文
- 事实块：已说过的学校/城市/年龄/职业列成"别再重复"，但**她直接问就必须正面答**
- 画像：从这段对话里抽年龄、身份、城市、常聊话题、回话中位字数、口头禅、收线比例、雷区、她主动问过什么
- 防复读：新稿与最近 8 条自己的话做二字组 Jaccard + 包含度，> 0.4 换候选

---

## 8. 数据资产

| 文件 | 规模 | 内容 |
|---|---|---|
| `data/distill/playbook.json` | 458.7 KB / 1,280 条 | 规则：when → do + 句式 + 别做（1,242 条带"别做"） |
| `data/distill/playbook.client.json` | 261.7 KB / 458 条 | 客户端子集 |
| `data/distill/examples.bank.json` | 124.7 KB / 1,149 条 | 例句库（真实短句，人工+课程转录+OCR 提炼） |
| `data/distill/examples.vectors.npy` | 4.6 MB / 1,149×1024 | bge-m3 向量 |
| `data/distill/examples.scenes.npy/.json` | 24 簇 | k-means 场景簇（场景内检索，比全局余弦准） |
| `data/distill/examples.lookup.json` | 190.3 KB / 1,626 条 | 客户端查表版（构建期用 bge-m3 映射常见问法） |
| `data/distill/mentor_index.npz` | 6.4 MB | 导师知识库检索索引 |
| `data/distill/chunks.jsonl` | 4.5 MB | 课程知识库切片（416 万字转写稿） |
| `data/fixtures/kernel.json` | 7.9 MB / 560 样本 | parity 回归样本 |

知识来源：两套社交课程（9.Mikey + 梵公子，416 万字转写稿、PPT、聊天案例）+ 用户真实聊天记录（OCR 导出 112 轮）+ 人工标注。

---

## 9. 一次完整数据流（她说了一句「哪有锅包肉」）

```
1. 输入层   文本框 / 截图 OCR / 导入聊天记录 → chatlog.importChat（去重，按会话存）
2. 上下文   chatContext(conv, 12) → ["她：…", "我：…"]；不足则用屏幕气泡
3. 判断     prepare(text, ctx)
              ├ 类型 B（有新信息，正常接住）
              ├ 温度 温 / 吸引 未知 / 阶段 网聊
              ├ 该不该回：回，现在发
              ├ 潜台词：无
              └ 风险：别只应和
4. 长度     scriptCap(n=5, allow_ask=false) = 12
5. 检索     规则 3 条 + 例句 1 条（场景簇 0.68）+ 导师 0–2 条
6. 装配     buildPrompt：人设 + 判断 + 规则(do/别做) + 例句 + 记忆 + 画像 + 长度 + 答问要求
7. 生成     POST /chat/completions（deepseek-v4.1-flash，temperature 0.8；文本与读图同一个模型）
8. 闸门     长度/问号/avoid/答非所问 → 不过就带理由重写（≤3 轮）
9. 排序     3 条候选按「像真人」打分重排（长度适配 / 有没有答到她问的点 / 问号数 / 复读 / 编城市 / AI 词），详见 §9.1
10. 输出     排序后的 3 条 + 判断面板；用户挑一条，或机器人自动挑第一条发出
11. 回流    她后来回没回 → 好样本/坏样本（这一步目前还没做，见 §11）
```

---

## 9.1 生成层：3 候选 + 排序（2026-11-13）

模型一次写 3 条，再用**规则排序器**挑最像真人随口回的那条。为什么不模型自评：
同一个小模型给自己写的话打分，偏好「更长、更周到」，正好和「短、随口、接得住」相反。
规则打分免费、稳定、可解释；模型自评只在规则分接近时兜底（`MRW_JUDGE=1`）。

| 维度 | 规则 | 为什么 |
|---|---|---|
| 长度适配 | `n/cap` 落在 0.5–1.0 加 1 分；<0.3 扣 0.8 | 她 2 个字时回 30 字不像聊天 |
| 答到点上 | 她问「哪的/几点/干嘛/多大/咋了/哪个学校」→ 候选要含对应答案词，否则 −0.9 | 「你哪的 → 七点刚下课」就是答非所问 |
| 问号 | 0 个 +0.3，≥2 个 −1.0 | 查户口 |
| 复读 | 与最近说过的话二字组 Jaccard ≥0.5 扣 2.0 | 同一句说两遍最像机器人 |
| 编城市 | 候选出现 memory 里没有的城市（且她没提）扣 1.2 | 人在沈阳回「来广州了」 |
| AI 词 | 总之/首先/希望/其实我… 每个 −0.5（上限 1.5） | 聊天没人这么说话 |
| 标点 | 分号括号、≥3 个逗号、句末句号小扣 | 像写文章 |
| 收线 | 她说「哦/嗯/行吧」时候选含「你忙/先忙/那算了」扣 0.4 | 她已经收线了，别再把她往外推 |

实现：`server/fusion_rank.py`（服务端）、`web/src/core/rank.ts`（浏览器，规则同构）；
接线：`web/src/core/generate.ts` 在返回前用 `rank()` 重排（分数 + 理由）。
单测：`tests/test_rank.py` 13 例（全部来自真实踩坑）。

**模型只允许 deepseek-v4.1-flash**（硬约束：一条路由、一份成本）。

同一批 6 个真实输入、各 3 条候选的横向对比做过一轮，结论是「换模型不是这次该动的杠杆」：

| 模型 | 中位延迟 | 排序最佳分均值 | 身份冲突 | 空结果 | 是否采用 |
|---|---|---|---|---|---|
| **deepseek-v4.1-flash** | 5,696 ms | 1.52 | 0 | 0 | **默认，且唯一** |
| deepseek-v4-pro | 5,417 ms | 1.35 | 0 | 0 | 否（模型不同、成本翻倍） |
| glm-5.3 | 4,633 ms | 1.88 | 0 | 0 | 否（违反单模型约束） |

所以生成层的提升全部放在**排序 + 补足候选**上，不靠换模型：
- 候选不足 3 条时补写（要求「比刚才更短」），仍不足就把被拒的超长稿截到 cap 补位；
- 约过一次之后再出现的邀约句，排序 −1.2 并在闸门直接拒（刚约过，别再约）；
- 模型自评（MRW_JUDGE=1）默认关，且 JUDGE_MODEL 留空 = 用 active 模型，不另开路由。

### 9.1 生成层的时间与次数边界（2026-11-14）

首轮 3 条并行有 deadline，但它之后还有补写循环（最多 3 轮）、最后一搏、refused 特例，
全是串行且原本**没有任何上限**：最坏 14 次调用、11 次串行 × 25 s 超时 ≈ 275 秒，
是整条链上唯一能让体验突然崩掉的路径。现在三条边界：

| 旋钮 | 默认 | 作用 |
|---|---|---|
| `MRW_GEN_BUDGET` | 30 s | 整条生成链的墙钟预算，超了走 `too_long` 补位，保证一定有东西返回 |
| `MRW_GEN_MAX_CALLS` | 12 | 次数上限——时间限不住「每次都秒回但一直被驳回」 |
| `alive()` | — | 客户端断连即停：SSE 的 `dead` 传进 `generate()`/`generate_stream()`，一次都不再调 |

`generate()` 的返回值与台账多两个字段：`layers`（候选来自哪一层：`first` 首轮 / `refill` 补写 /
`last` 最后一搏 / `refused` 拒绝特例 / `refine` 阶段修正 / `cut` 截断补位）、`stopped`
（`budget` / `max-calls` / `client-gone`，正常为空）。`/metrics` 里对应
`mrw_scripts_by_layer_total{layer="…"}`，`obs.snapshot()` 里是 `scripts_by_layer`。
没有这个分布就只能靠猜「为什么话术越来越平庸」；有了它，`last` 占比高就说明首轮 prompt 该改。

单测 `tests/test_budget.py` 7 例：预算 1.2 s 下提前收手、次数上限、断连 0 调用、
首轮候选打 `first`、最后一搏打 `last`、流式断连只吐 `start`、分层计数进 metrics。

---

## 10. 质量体系

| 手段 | 现状 |
|---|---|
| Python 单测 | 38 个文件 / **486 用例**（判断链、闸门、记忆、画像、排序、机器人、账号、安全） |
| 双端对拍 parity | 560 样本 / **51,260 字段 / 0 失败 / 容差 1e-4**（`analyze` 全字段 + `buildPrompt` 全文逐字） |
| 例句评测（手写） | 20 个典型场景 **15/20 命中**，8 个危险输入 **0/8 误配** |
| 例句评测（真实） | 61 句真实她的话 **42/61 = 69%**（留出验证 11/15，防过拟合） |
| 规则回放 | 61 句真实对话喂判断链：判"不回" 0/61 —— 注意这条**指标本身是空的**：0 次预测「不回」时「0 误杀」恒真。真正该看的是分布（B39/A12/Q8/D2）和活口 39 条的判断是否合理 |
| A/B | 旧 vs 新配置逐条对比：平均字数 10.5→12.5、截断 9→4、耗时 3589→2771ms |
| 类型检查 | `tsc --noEmit` 必须 0 |

**评审反馈修正（2026-11-13）**：外部评审指出五处口径不一致，已逐条核对并修复——
1. 长度三个数字（`SCRIPT_MAX=35` / 文档 31 / SYSTEM「30 字以内」）→ 删掉 SYSTEM 里写死的 30，文档改为硬上限 35 与公式分列；
2. 「超长就重写」不存在（两端都是先 `cut_to_limit` 再 `is_bad`，长度闸门永远为假）→ 改为先判长度再截断，只保留一处兜底截断；
3. Web 端第 2/3 轮丢了约束层（用裸 `userPrompt`，丢掉时间块、分型语气、早期细节提醒）→ 改为与 Python 一致，全程用完整 `prompt`；
4. 「凉 + 正常间隔 → 不回，理由：只接她主动提起的」自相矛盾（她刚发来就是主动提起）→ 两端同时删除该分支，凉只影响长度和语气；
5. 「先判不回 0/61」是空指标 → 文档改为如实说明，改看类型分布与活口合理性。
顺带发现并统一：服务端上下文窗口 `[-8:]` 与前端 `12` 不一致，已改为 12。

**评测原则**：新数据只能按"类别模板"进库，不能把她说过的话逐字塞进查表——试过，全量从 34% 涨到 67%，但留出集从 67% 掉到 60%，判定过拟合，已回滚。

---

## 11. 现状与已知问题（要问 AI 的就是这些）

### 已解决
长度公式、avoid 硬闸、场景簇检索、按会话档案、长截图整段导入、双端 parity、机器人记忆/画像/已读未读/冷却。

### 没解决（按痛感排序）

1. **生成层平庸。** 规则只能否决，不能生成。实测同一批输入，输出"没错但没劲"：她"哦哦" → "那定位该打一顿了"；她"咋了" → "我九点后才开饭"（答非所问，靠提示词补了一句约束，治标）。**想解决的是：怎么在没有大模型微调预算的前提下，让 12 个字的回复有具体信息量、有钩子、不像客服。**
2. **判定颗粒度粗。** 只有 8 类 type + 温度/吸引两个标量，缺"她这句话到底在干什么"（求认同/试探/给台阶/真收线）。规则一粗，提示词就写不准。
3. **无反馈闭环。** 她回没回、多久回、回了几个字——这些信号现在只用来判断"要不要追"，没有回流成好/坏样本去调规则和例句库。
4. **OCR 脆弱。** 表情包、纯符号、深色气泡、会话列表重排都会让"最后一条是谁说的"判断错。已加"像素找气泡 + 视觉模型描述 + 不在聊天页就返回空"三道保险，但仍然是最大故障源。
5. **陌陌风控。** 连续发几条就橙色未读、偶尔限流；机器人有 15→30→60→120 分钟指数退避，但真实封禁阈值不清楚。
6. **没有真实用户量。** 所有评测都是 61 句真实对话 + 20 条手写场景，样本太小，过拟合风险高。

---

## 12. 想请外部 AI 帮的问题

1. 长度公式 `min(31, max(12, min(2n, n+6)))` 是否合理？有没有更好的"长度跟随"建模（比如按她的字数分布分位数，而不是线性）？
2. 在**只有提示词 + 规则闸门**、不能微调模型的条件下，怎么让 10–15 字的回复有信息量？（少样本示例？候选自评 rerank？两次生成取交集？）
3. 判定从"8 类 + 2 标量"升级到"这句话的言语行为（speech act）"该怎么设计标签体系？最小可用集合是什么？
4. 反馈闭环：用"她是否回复 / 回复延迟 / 回复长度"当好坏信号，样本量只有几百时，怎么避免学成"讨好型"（只学会发问句骗回复）？
5. 双端同构（TS + Python 两套实现 + parity 对拍）是否值得继续维护？有没有更省的架构（WASM 共享核心？只保留一端 + 服务端代理？）
6. 例句检索现在是"bigram + IDF 最近邻"（客户端，1,626 条）与"bge-m3 + 场景簇"（服务端，1,149 条）两套。小样本下哪个更该作为主路径？

---

## 13. 代码规模与目录

```
半句开发/
├── web/                   前端（React+TS），src/core 是判断内核
├── server/                Python 服务端（stdlib HTTP），fusion_* 与前端同构
├── tools/                 构建/评测/数据管线/机器人（40+ 脚本）
│   └── bot/               陌陌机器人（adb + OCR + 记忆 + 画像）
├── data/                  知识资产（规则/例句/向量/索引/fixtures/机器人数据）
├── tests/                 37 个测试文件，473 用例
├── deploy/                Cloudflare Worker + D1 schema + 部署脚本
└── docs/                  架构、部署、API、商业化等 20 份文档
```

规模：前端约 9,000 行 TS/TSX，服务端约 7,000 行 Python，工具链约 5,000 行，机器人约 2,400 行。

---

## 14. 运行与部署

**解释器只有一个：** `bot_env\Scripts\python.exe`（3.13.9 / numpy 2.5.4 / sqlite 3.50.4）。
根目录三个批处理都用它；不要再用系统 PATH 里的 Anaconda（3.13.12）跑本项目，
两套环境混用会让「本地跑得过、批处理跑不过」这类问题查不出来。

```bash
# 本地（服务端模式）
python server/app.py                 # http://127.0.0.1:5000，前端已构建则直接托管

# 本地（纯前端开发）
cd web && npm run dev

# 构建 + 部署 Web
cd web && npx tsc --noEmit && npx vite build
python tools/pack_pages.py
npx wrangler pages deploy dist-pages --project-name banju --branch main
```

### 14.1 服务端模式：免填 Key、不用外网（2026-11-14）

静态站（Cloudflare Pages）没有 `/api`，前端只能退回本地模式让用户自己填 Key；而且
`*.pages.dev` 在国内被污染限速。解法是把 `server/app.py` 跑在自己的服务器上，**页面和
`/api` 同源**：模型 Key 只在服务器上，浏览器什么都不用存。

前端两条自动行为：

1. `App.tsx` 里 `serverReady = (health.providers ?? []).some(p => p && p !== "stub")`；
2. 首次访问探一次 `/api/health`（`localStorage.mrw_mode_probed` 记住），探到真模型就把
   `mrw_provider_v1.enabled` 关掉，切到服务端模式。设置面板顶部显示绿卡「本站已经配好
   模型」，本地模式的地址/Key/转发字段折叠起来。

配套文件：

| 文件 | 作用 |
| --- | --- |
| `deploy/nginx-banju.conf` | 静态 + `/api/` 反代，`proxy_buffering off`（SSE） |
| `deploy/mrw.service` | systemd，只监听 127.0.0.1:8770 |
| `deploy/install.sh` | 一键装依赖/venv/服务/nginx/证书 |
| `tools/deploy_vps.ps1` | 本机构建 + 打包 + scp + 重启 |
| `docs/DEPLOY_CN.md` | 选型、八个步骤、限额旋钮、六个坑 |

访客额度：`MRW_GUEST=1`、`MRW_DAILY_FREE=20`、`MRW_RATE_LIMIT=30/60s`，记在 `data/`
的 SQLite 里；`X-Forwarded-For` 只信 nginx 加的最后一跳。

### 14.2 选模型：拉列表 + 确认路由（2026-11-14）

**拉列表**：设置里编辑某个供应商时，`base_url` + key 一就位（450ms 防抖）就自动
`POST /api/providers/models`，把端点 `GET {base}/models` 的结果做成可搜索列表；
`models.length>1` 时手填输入框收进「列表里没有？手动填」。不用背模型名。

**确认路由**：`_call_provider` 把回包里的 `model` 塞进 `usage.model`；
`test_provider` 返回 `requested` / `served` / `route_ok`。保存或「使用」之后会自动
实测一次，界面显示「路由确认：deepseek-v4.1-flash · 1.5s · 回「好」」；
两个名字不一致就变成「⚠ 请求的是 A，实际返回 B」——中转站偷换模型藏不住。

**端口占用坑**：Windows 上 `SO_REUSEADDR` 允许两个 `app.py` 同时 bind 8770，
请求落到哪个进程看运气（改的代码「不生效」就是这么来的）。`server/app.py` 的
`_Server.allow_reuse_address = os.name != "nt"`，第二个实例会直接报占用退出。

### 14.3 安全默认值（2026-11-14 加固）

外部评审提了五条，逐条核对后四条成立、一条是旧快照，另一条（测试环境跑不全）
不成立。改动如下：

| 问题 | 之前 | 现在 |
| --- | --- | --- |
| 访客能改模型供应商（`_admin_only` 含 `or guest_enabled()`） | 任何访客可把 `base_url` 指向自己服务器，之后所有人的对话都发到那里 | 只认 `is_admin`；外加「本机直连」例外——对端回环且**没有任何反代头**（`core._local_direct`），只为站长自己在 127.0.0.1 配模型 |
| SSRF（`base_url` 只校验 `startswith("http")`） | 可打 `127.0.0.1:6379`、`169.254.169.254` | `providers.check_base_url`：协议白名单、拒绝带账号密码、拒绝字面量回环/私网/链路本地/保留地址；本机直连时允许 `127.0.0.1`（LM Studio）。**不做 DNS 解析判定**——本机 DNS 污染会把公共域名解析到内网，按解析结果会误杀正常厂商，而改配置的权限已经收口 |
| relay 无鉴权、额度靠 `x-banju-device`、服务端 key 兜底 | 换随机 device 即重置额度；设了 `MRW_RELAY_KEY` 等于开放服务端 key | 走 `_auth`；额度按「登录用户 id / 访客:<IP>」；删掉 `MRW_RELAY_KEY` 兜底，只认客户端自带的 `x-relay-key` |
| 断连照扣额度 | 旧结论，已在 9.1 修掉：断连 `break`、`consume` 在循环内、不发 quota | 保持 |
| `admin/admin1234`、`?token=`、信任 XFF、访客共用账号 | 四个都能被利用 | 随机口令写 `data/runtime/admin-password.txt`（0600）并在启动时打印，老库的 `admin1234` 自动换掉；`?token=` 停用；`MRW_TRUST_PROXY` 默认 0，install.sh 里为 nginx 场景写 1；访客 id 变 `guest:<ip>`，额度按 IP 分 |

回归：`tests/test_security.py` 23 例（管理员闸门四种身份、SSRF 七种地址、relay
缺 key/服务端 key/白名单、访客按 IP 计额度、`?token=` 失效、HTTP 层 403/200），
全量 **526 例 OK**。

