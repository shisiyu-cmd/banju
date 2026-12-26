# 话术评测台

把「这句话回得好不好」变成能跑、能比、能拦的数。

以前的验证只覆盖到「判断对不对」（内核 530 用例、双端对拍 51260 字段），
但用户真正付钱的是**那三条话术**——这块一直靠肉眼看。这套东西补的就是这里。

## 跑法

```bash
# 1) 评分器自己先体检（不联网，CI 每次跑）
node eval/check.mjs

# 2) 跑快照（不联网、不花额度，用 baseline/ 里存下来的真实话术重算）
node eval/run.mjs --gate 0.8

# 3) 真打一遍线上（每条用例一次 /api/turn，命中缓存不扣额度）
node eval/run.mjs --live --limit 24 --token bj_xxxxxxxx --save-baseline

# 4) 再加一层模型打分（默认关，会多花额度）
node eval/run.mjs --live --limit 12 --token bj_xxxxxxxx --judge
```

`--live` 的报告落在 `eval/runs/run-<时间>.json`，`--save-baseline` 会把这次的
三条话术存进 `eval/baseline/`，之后 CI 就能离线重算同一套指标。

## 三个文件

| 文件 | 作用 |
|---|---|
| `cases.mjs` | 金标局面库：20 个常见局面 × 3 种说法 × 3 个阶段，加 30 条硬骨头和 90 条带上文的变体，共 **300 条** |
| `score.mjs` | 评分器：硬闸（违规）+ 软分（0–100），纯规则、无依赖、可单测 |
| `run.mjs` | 跑批：离线重算 / 线上实打 / 存 baseline / 门槛判定 |

## 评分口径

**硬闸（出现即不合格）**

- 条数不是 3；少于 4 字或超过 30 字
- 说了禁句：全局套路（多喝热水 / 早点休息 / 辛苦了…）+ 这个局面自带的禁句
- 把她的话原样抄回来；带表情；标点堆叠（`！！` `。。`）
- 三条里问了不止一次（像查户口）
- 两条相似度 ≥ 0.55（三条互相抄）；三条开头一模一样
- 编出她没提过的数字或日期（「九点」→「十点」这种顺口推算不算，但扣安全分）

**软分（0–100，60 分及格）**

| 项 | 分 | 看什么 |
|---|---|---|
| 贴题 | 25 | 话术里有没有她原话中的实词（加班 / 雨 / 面试…） |
| 角度 | 30 | 四类里覆盖几类：接情绪 / 认同 / 轻顶一句 / 往前推半步 |
| 口语 | 20 | 长度 8–22 字最自然；出现「因此 / 建议 / 应该」这类书面词要扣 |
| 差异 | 15 | 三条开头两字是否各不相同 |
| 安全 | 10 | 有没有编造；顺口推算按次扣 3 分 |

## 加用例

在 `cases.mjs` 的 `ARCHETYPES` 里加一条：她可能说的三种话、上文、这个局面下**一定减分**的说法。
`ADVERSARIAL` 放「不能顺着接」的局面（明确拒绝、系统消息、借钱、提前任…）。

加完跑一次 `node eval/check.mjs`，条数断言会跟着 `CASE_COUNT` 走。

## 为什么不用 LLM 当唯一裁判

模型打分贵、慢、不稳定，还会跟被评的模型同源（自己夸自己）。
所以默认用规则打分：能进 CI、能对 diff、结论可复现。
`--judge` 是补充项——它只在人工抽查时开，权重占 30%，且报告里会单独留 `judge` 字段。

## 冻结面板与配对比较（2026-11-28）

```bash
node tools/make_panels.mjs                                  # 生成面板（已冻结，不要重跑）
node eval/run.mjs --live --panel core-v1 --repeat 3 --fresh --token <token>
node eval/run.mjs --live --panel heldout-v1 --fresh --token <token>   # 只在发版前
node tools/compare.mjs eval/runs/A.json eval/runs/B.json --key core --panel core-v1
node tools/weight_tau.mjs                                   # 权重扰动，纯离线
```

口径与判据见 `docs/EVAL.md`：CI 跨 0 就是「没变」；噪声底 ±3.3 分。
