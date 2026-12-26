# 已知差异（TS 预览内核 ↔ Python 线上内核）

线上 `/api/analyze` 走 **Python 内核**（`server/`），能力已经与 social-wingman v23 对齐；
`web/src/core/*.ts` 是同一套判断的前端镜像，用于本地预览、离线演示和 `web/scripts/parity.mjs`
的逐字段对拍。两者之间**允许存在**下面这些已查清原因的差异，其余任何差异都算回归。

对拍命令：

```bash
python -X utf8 tools/make_fixtures.py           # 重新生成 560 条夹具
node web/scripts/parity.mjs                     # 通过 51259 / 失败 0 / 已知差异 1
```

差异登记在 `web/scripts/parity.mjs` 的 `KNOWN_DIFFS` 里，**新增一条之前必须先写清原因**：
写不清就是回归，不是差异。

| 夹具 | 字段 | 现象 | 原因 |
| --- | --- | --- | --- |
| `s552` | `blocks` | python 命中 `[D0241] 对方通话分心或在做别事 1.345`，TS 命中 `[D0396] 聊到旅行或海时 1.01` | TS 的 `analyze` 把 `advance` 放进了 `signals`，`scoreScenes` 的 `SIGNAL_VOTES` 里 `advance` 一票会给「约会」加 1 分，把 `online` 挤到第二 → mentor 检索的 `stage` 从 `online` 变成 `date`，`D0241` 拿不到 `×1.35` 的阶段加权。Python 侧 `a["signals"]` 里从来没有 `advance`（它单独挂在 `a["advance"]` 上），这一票永远不触发 |

## 已修掉的假差异（留档，避免重复踩）

- **`gate.reason` 6 条（`c301`–`c305`、`s546`）**：对拍脚本拿的是**未路由**的 `got.gate`。
  路由会把「检索没判准」的吸引力从高降成中并重算门槛，服务端也是 route 之后才算，
  所以必须比 `gotR.gate`。改 `parity.mjs` 的 `const gg = gotR.gate ?? got.gate` 后消失。
- **账本行（`her_count`/`my_count`）**：TS 只读 `analysis.her_count`，而 Python 在字段缺失时
  退回数上下文行。`web/src/core/render.ts` 补齐同样的兜底后一致。
- **阶梯 ✓/✗（`s552` 早期版本）**：同上，`sig.her_count` 需要按上下文行数兜底。
- **阶段判定（`hints`）**：TS 原来「出现周末/请你」就算约会，Python 的 v18 规则要求
  `plan_strong` 或 `plan_specific` 且不是 `plan_tease`。`web/src/core/stage.ts` 已对齐。
