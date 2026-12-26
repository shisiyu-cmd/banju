# 接口文档

全部接口都在 `server/app.py` 里用 `@route(method, pattern)` 注册，
没注册的路径一律 404 JSON（`/api/` 不走单页回退 —— 否则调用方会在 `JSON.parse` 那里炸）。

## 约定

- **鉴权**：请求头 `X-Token: <token>`，也接受 `?token=` 和 Cookie `mrw_token`。
  访客模式（`MRW_GUEST=1`）下没有 token 自动给一个访客身份。
- **成功**：`200` + `{"ok": true, ...}`
- **失败**：`{"ok": false, "error": "人话原因"}`，状态码 400/401/404/429/500
- **限流**：分析接口每个 IP 每 `MRW_RATE_WINDOW` 秒最多 `MRW_RATE_LIMIT` 次，超了 429。
- 所有中文按 UTF-8，`Content-Type` 带 charset。

---

## 健康与身份

### `GET /api/health`（无需鉴权）

```json
{
  "ok": true,
  "version": "2.0.0",
  "model_mode": "auto",
  "providers": ["deepseek", "stub"],
  "model_name": "deepseek-v4.1-flash",
  "privacy": "strict",
  "knowledge": {"principles": 681, "stages": 10, "backend": "dense", "error": null}
}
```

`knowledge.error` 非空说明索引和分片对不上，需要重跑 `tools/build_k_index.py`。

### `POST /api/login`

```json
{"name": "alice", "password": "..."}
→ {"ok": true, "token": "...", "user": {...}}
```

15 分钟内对同一「用户名+IP」连错 5 次会被锁，返回 429。

### `POST /api/logout`
带 `X-Token` 即可，返回 `{"ok": true}`。

### `GET /api/me`
返回当前用户（`user` 含 `name/plan/quota/used_today/is_admin`）。

### `GET /api/me/export`
导出我的全部数据，`Content-Disposition: attachment`。
包含 `user / conversations / messages / clues / usage_today`，
**不含**密码哈希和 salt。

### `DELETE /api/me`
```json
{"password": "..."}
→ {"ok": true, "deleted": {"conversations": 2, "messages": 18, "clues": 4}}
```
密码确认后删除账号、会话、消息、档案、用量。不可撤销。

---

## 分析

### `POST /api/analyze`

```json
{
  "text": "她说她有点累了想早点回去",
  "context": ["她：今天加班到现在", "我：辛苦了"],
  "conv": "默认",
  "memory": {
    "profile": "同事介绍，做设计",
    "stage": "加了微信，聊过三次",
    "taboo": "别提前任"
  }
}
```

`memory` 可选：客户端从 localStorage 读出来的关系档案，服务端只格式化进提示，
**不落库**（见下文「关系档案」）。

响应（四段契约，**多一段都算违约**）：

```json
{
  "ok": true,
  "output": "【判断】...\n【回不回】...\n【怎么回】...\n【下一步】...",
  "blocks": [{"name": "判断", "body": "..."}, ...],
  "analysis": {"type": "B", "confidence": "high", "temp": "热", "attract": "中",
               "reply": {"should": true, "label": "回。现在发", "reason": "..."},
               "gate": {"advance": true, "temp_ok": true, "attract_ok": true,
                        "temp": "热", "attract": "未知", "missing": [],
                        "unknown": ["吸引"],
                        "reason": "吸引还没看清，可以往前走但别一次压太多"},
               "gate_text": "情绪 ✓ · 吸引 ✓ · 可以推进",
               "memory": {"count": 3, "temp": "热", "attract": "高",
                          "prev_temp": "温", "temp_trend": "上升",
                          "note": "情绪 温→热，吸引 中→高（最近几轮在升温）"},
               "shit_test": null, "cautions": []},
  "routing": {"scenes": ["emotion", "online"], "scene_names": ["情绪处理", "网聊节奏"],
              "capabilities": ["CP03"], "knowledge_votes": {"close": 1.04},
              "kb_changed": true, "knowledge_base_share": 0.0, "systems": {...}},
  "selected": {"hints": [...], "k_evidence": {...}},
  "generation": {"scripts": ["..."], "provider": "deepseek", "ms": 1086,
                  "layers": {"first": 2, "last": 1}, "stopped": null, "calls": 3},
  "quota": {"limit": 20, "used": 3, "left": 17},
  "elapsed_ms": 1102
}
```

**判断为「不回」时不调用模型**，`generation.scripts` 为空，也不计次。

`generation.layers` 说明这几条候选是哪一层救回来的：`first` 首轮并行 / `refill` 补写 /
`last` 最后一搏 / `refused` 拒绝特例 / `refine` 阶段修正 / `cut` 超长截断补位。
`generation.stopped` 非空表示这轮是被边界掐断的（`budget` 总预算 / `max-calls` 次数上限 /
`client-gone` 客户端已断开），`calls` 是实际模型调用次数。
这几个字段同时进台账与 `/metrics`（`mrw_scripts_by_layer_total`），用来判断「话术平庸」
到底该改首轮 prompt 还是闸门。

`text` 最长 2000 字。`context` 最多取最后 8 句。

### `analysis.skill`（social-wingman v23 全量判断，客户端可直接用）

四段文本之外，`analysis.skill` 里放着 skill 自己那套结构化结论，字段与
`sw.py when / steps / repeat / slope / ledger / features / open / vet`
一一对应，前端可以不再自己算：

| 键 | 对应 | 内容 |
| --- | --- | --- |
| `when` / `when_line` | `sw.py when` | 能不能发、下一个窗口、24 小时分数曲线（`scores`） |
| `steps` | `sw.py steps` | 三步剧本 `{ok, missing, turns[3], note, stage}` |
| `repeat` | `sw.py repeat` | 与上文「我：」的重合度、撞得最重的那句 |
| `slope` | `sw.py slope` | 走势（会话段数、她/我条数斜率、升温/在凉） |
| `ledger` | `sw.py ledger` | 消息/会话/她的占比/首次回复中位数/谁开场谁收尾 |
| `features_full` | `sw.py features` | 116 项特征（信号 61 / 时间 12 / 账本 17 / 记忆 12 / 质量 13 / 汇总 1） |
| `features_groups` | 同上 | 按 6 组切开，前端做折叠面板用 |
| `open` | `sw.py open` | 该不该我先开口 `{can_open, reasons, window, subject, invest, mine[3], inside, cap}` |
| `vet` | `sw.py vet` | 候选话术体检 `{ok, passed, total, skipped, errors, warns, verdict}`；`skipped=true` 表示这轮没话术（判不回），不是不合格 |

**硬约束只有一条是硬的：主话术 ≤30 字。** `script_cap`（12–35）只是建议值，
`hard_rules()` 会打印成「≤30 字（她这句字少，建议 ≤12）」，但超过 30 才算错。

`analysis.profile` 是档案里真正影响判断的那几位（对应 skill 的 rec）：
`{name, channel, stage, inside, taboo, mine_streak, last_speaker, her_msgs, me_msgs}`。
请求里没带就按缺的算（`stage=null`、`mine_streak=0`），不拿默认值假装知道。

### `POST /api/analyze/stream`

同样的请求体，返回 `text/event-stream`（chunked）。事件顺序：

| 事件 | 内容 | 什么时候发 |
|---|---|---|
| `meta` | `{blocks: [判断, 回不回], analysis, routing}` | 判断和路由算完（几十毫秒） |
| `start` | `{text: "deepseek"}` | 模型开始生成 |
| `delta` | `{text: "片段"}` | 每吐几个字 |
| `done` | 完整结果，和 `/api/analyze` 同构 | 生成结束并过完输出护栏 |
| `quota` | `{limit, used, left}` | done 之后 |
| `error` | `{error: "..."}` | 生成失败（判断结论仍然有效） |

客户端示例（`fetch` + `ReadableStream`，用不了 `EventSource` 是因为它只支持 GET）：

```js
const res = await fetch("/api/analyze/stream", {
  method: "POST",
  headers: {"Content-Type": "application/json", "X-Token": token},
  body: JSON.stringify({text, conv}),
});
const reader = res.body.getReader();
const dec = new TextDecoder();
let buf = "";
for (;;) {
  const {value, done} = await reader.read();
  if (done) break;
  buf += dec.decode(value, {stream: true});
  let i;
  while ((i = buf.indexOf("\n\n")) >= 0) {
    const chunk = buf.slice(0, i); buf = buf.slice(i + 2);
    // 解析 event: / data: 两行
  }
}
```

> 部署时 nginx 必须 `proxy_buffering off`，否则流式会退化成「最后一次性吐出来」。
> 见 [DEPLOY.md](DEPLOY.md)。

---

## 关系档案（memory）

档案**只存在浏览器的 localStorage**，服务端没有存储、没有接口、不写日志。
每轮分析时由前端读出来，放进请求体：

```json
{
  "text": "在吗",
  "conv": "默认",
  "memory": {"profile": "同事介绍，做设计", "stage": "加了微信", "taboo": "别提前任"}
}
```

- `memory` 可选；每个字段上限 400 字，空字段不进提示
- 档案文本也会过外发审计：里面出现课程原文会返回 **400**。
  不加这一道，用户把原文粘进档案框就绕过了整条边界
- 前端存储键 `mrw_memory_v1`，结构 `{"会话名": {profile, stage, taboo}}`；
  会话改名时档案跟着迁移，删除会话时一起删

> v2.1 之前这两个接口存在过（`GET/POST /api/memory`），v2.2 已下线，现在返回 404。

---

## 模型供应商

用户自己维护的一份列表，每条都是一个 **OpenAI 兼容端点**。

### GET /api/providers
`json
{"ok": true, "active": "deepseek", "active_name": "DeepSeek",
 "items": [{"id":"deepseek", "name":"DeepSeek", "kind":"openai",
             "base_url":"https://api.deepseek.com", "model":"deepseek-v4.1-flash",
             "enabled":true, "builtin":true, "has_key":true, "ready":true}]}
`

**永远不返回 api_key**，只返回 has_key。

### POST /api/providers
新增或更新（管理员）。
`json
{"name": "OpenCode", "base_url": "https://api.opencode.ai/v1",
 "model": "kimi-k2", "api_key": "sk-..."}
`
- 不传 id 就是新增；传了就是更新
- pi_key 传空字符串 = **保持原值**
- 最多 12 条
- base_url 必须是 http(s)://

### `POST /api/providers/active`
`{"id": "p-opencode-1234"}` —— 切换当前使用的模型。

### `POST /api/providers/models`
拉这个端点支持的模型列表（内部走 `GET {base}/models`），让用户在列表里选，不用手打。

```json
{"id": "p-opencode-go-4432"}
→ {"ok": true, "count": 30,
   "models": [{"id": "deepseek-v4.1-flash", "name": "DeepSeek V4.1 Flash"}, ...]}
```

编辑已有供应商时 `api_key` 可以留空（用存着的那个）。
key 不对返回 400 并说明；端点返回的不是 OpenAI 结构也会明确说。

### `POST /api/providers/test`
`{"id": "deepseek"}` —— 真的发一次最短请求：

```json
{"ok": true, "ms": 1222, "sample": "好",
 "usage": {"tokens_in": 12, "tokens_out": 2, "model": "deepseek-v4.1-flash"},
 "requested": "deepseek-v4.1-flash",
 "served": "deepseek-v4.1-flash",
 "route_ok": true}
```

`requested` 是我们请求的模型名，`served` 是端点回包里自报的 `model`。
中转站经常把 A 请求转给 B，这两个不一样就是被换了模型——界面会标红提示，
不再只是「通了」。失败时返回 `{"ok": false, "error": "..."}`。

### `DELETE /api/providers?id=xxx`
删除。内置的 `deepseek` 删不掉（可以禁用），否则「恢复默认」没有落点。

---

## 输入解析

### `POST /api/parse`
把微信 / 抖音复制出来的一大段解析成对话行。

```json
{"text": "张三  15:32\n在吗\n\n我  15:33\n在的", "source": "auto"}
```

```json
{"ok": true, "source": "wechat",
 "lines": ["她：在吗", "我：在的"],
 "turns": ["在吗", "在的"],
 "notes": ["去掉 2 处时间戳"],
 "dropped": []}
```

`source` 可以是 `auto / wechat / chat / plain`。会丢掉时间戳、系统提示
（「以下为新消息」「对方撤回了一条消息」）和 `[图片]` 这类占位符。

### `POST /api/ocr`
识别聊天截图。返回结构和 `/api/parse` 一样。

```json
{"image": "data:image/png;base64,iVBORw0KGgo..."}
```

- 只接受 `data:image/...`，上限 6MB（HTTP 层对 `/api/ocr` 单独放宽，
  其他接口仍是 256KB）
- 需要一个**勾了「能看图」**的供应商；没有就返回 400 并说明怎么配
- **图片不落盘、不写日志、不进数据库**，只在这次请求的内存里过一遍
- 识别结果会再走一遍 `/api/parse` 的规则，模型抄得脏也能拆

返回里多两个字段：`provider`（用的哪个模型）和 `raw`（模型原始输出，截断 2000 字）。

---

## 会话与历史

### `GET /api/conversations`
`{"ok": true, "items": [{"id":1, "name":"默认", "created":..., "seen":...}]}`

### `POST /api/conversations/rename`
```json
{"from": "新对话 1", "to": "小林"}
→ {"ok": true, "items": [...]}
```
重名返回 400。会话名是用户对这段关系的称呼，改名不动消息。

### `DELETE /api/conversations?conv=小林`
删除会话及其消息、线索，返回删掉的行数和新列表。不可撤销。

### `GET /api/history?conv=默认`
`{"ok": true, "messages": [{"role":"her|suggestion", "text":"...", "ts":...}], "clues": [...]}`

### `POST /api/clues/clear`
`{"conv": "默认"}` — 清掉这个会话的短期线索。

---

## 知识层

### `GET /api/knowledge`
条数、阶段分布、FC/CP/T 概况。`strict` 模式下只给数量，**不给原文**。

### `GET /api/explain?conv=默认&id=12`
owner 模式下的解释（为什么这么判），需要管理员。

---

## skill 能力（v23 对齐）

这一组把引擎的判断过程摊开——分析接口只给结论，这里给「为什么」。全部是本地计算，**不调模型、不扣额度**。

### `POST /api/skill/vet`

体检。给整段输出（`text`）或候选话术（`scripts`）。

```
{"text": "【判断】…【回不回】…【怎么回】…【下一步】…"}
{"scripts": ["周五出来吃个饭吧"], "her": "对滴", "context": ["她：对滴"], "cap": 30}
```

返回 31 项检查（E / J / D / S / N / G / C 七组）：

```
{"ok": true, "report": {"ok": false, "passed": 8, "total": 9,
  "errors": [{"code": "E01", "msg": "缺少段落：…"}], "warns": [], "lines": ["…"]}}
```

### `POST /api/skill/open`

现在该不该主动开话题、开什么。

```
{"her": "对滴", "context": ["她：对滴"], "now": "2026-11-15 22:30",
 "memory": {"stage": "网聊", "inside": ["云养名额"]}}
```

返回 `can_open`、`reasons`、`window`、`subject{advice,why,avoid}`、`invest`、`mine[3]`、`inside`、`cap`（话术建议长度）。

### `POST /api/skill/refusal`

推进（加微信 / 见面 / 约时间）被挡之后，判断**是被哪一条挡住的**，以及这一句该怎么调。

```
{"her": "你是不是对谁都这么说",
 "context": ["她：在干嘛", "我：周末出来喝一杯", "她：你是不是对谁都这么说"],
 "memory": {"stage": "网聊"}}
```

返回体是 `{ok, refusal}`，字段都在 `refusal` 里：`pushed`、`refused`、`refusal`（hard / soft / deflect / none）、`push`（我们推的那句）、
`reply`（她这一句）、`causes[]`、`primary`、`secondary[]`、`confidence`、`stop`、`lines[]`。

五类归因（`primary.key`）：

| key | 含义 | 典型原话 | 该改什么 |
|---|---|---|---|
| `asd` | ASD：怕自己显得随便 | 「太快了吧 我们才刚聊」 | 不解释不加压，把答应的成本降下来（顺路、人多、时间她定） |
| `misread` | 误区：她误读了我们的意图 | 「你是不是对谁都这么说」 | 不辩论不自证，话变短、事做实 |
| `stage` | 阶段不够，越级推进 | 初识就提见面 → 「再说吧」 | 退回换信息，等阶梯过第三档 |
| `tempo` | 节奏/时机不对 | 「最近加班 忙死了」 | 换时段、给窗口、别连发 |
| `real_no` | 真拒 | 连推两次都被挡 | 停，不再补救（`stop: true`） |

`confidence` 上限 95%：归因是判断，不是证据。`causes[].lines` 给的三句可直接发（≤30 字、无问号）。
同一个结论也出现在 `/api/analyze` 的 `analysis.skill.refusal`，并渲染进【下一步】第一行之后。

### `POST /api/skill/features`

116 项特征、6 组（信号 61 / 时间 12 / 账本 17 / 记忆 12 / 质量 13 / 汇总 1）。

```
{"her": "对滴", "context": ["她：对滴"], "now": "2026-11-15 22:30", "group": "时间"}
```

`group` 省略时返回全部与分组。

### `POST /api/skill/ledger`

账本：会话切分（间隔 6 小时）、她的投入占比、首条回复时长、走势。

```
{"her": "对滴", "context": ["她：对滴"], "conv": "默认"}
```

### `GET /api/skill/eval`

历史回放：17 条真实局面，现在还对几条（缓存 10 分钟）。`?limit=5` 只跑前 5 条。

### `GET /api/skill/trace`

决策记录：最近 N 轮当时怎么判的（`?n=20`）。每轮分析落一条，
存 `data/runtime/traces.jsonl`，保留最近 2000 条。

### `POST /api/skill/rank`

一句话候选打分排序（对应 `sw.py rank`）。请求 `{her, scripts: [..]}`，
每条返回 `score` 与 `why`（要点：长度是否对着她那句、是否接住内容、有没有踩红线）。

### `POST /api/skill/plan`

三步剧本（对应 `sw.py steps`）。请求 `{her, context?, goal?}`，
返回 `{ok, missing, turns: [{n, 目标, 动作, 判据, 失败}], note, stage}`；
`goal` 可选 `wechat`（换微信）/`date`（约见面），缺省按当前阶段推。

### `POST /api/skill/stage`

阶段阶梯（对应 `sw.py stage`）。请求 `{her, context?}`，
返回 `{stage, index, total, next, can_advance, missing: [..], text}`，
`text` 就是 `sw.py stage` 打印的那段「阶梯：网聊（2/5） → 下一档 暧昧；✗ …」。

### `POST /api/skill/kb`

原则检索（对应 `sw.py kb`）。请求 `{query, k?}`，
返回 `{backend, hits: [{id, score, title}]}`；`backend` 为 `sparse` 时是字符 2-gram + IDF
余弦（无 numpy 也能跑），`dense` 时才用向量索引。

---

## 管理

| 接口 | 说明 |
|---|---|
| `GET /api/admin/users` | 用户列表（需要管理员） |
| `POST /api/admin/users` | 建用户 `{name, password, admin?, quota?}` |
| `POST /api/admin/quota` | 改配额 `{name, quota?, plan?}` |
| `GET /api/admin/ledger` | 计费台账，校验 HMAC 链 |

---

## 可观测

### `GET /api/metrics`
```json
{"ok": true,
 "uptime_s": 312, "counters": {"http_requests_total": 41, "http_errors_total": 0, ...},
 "error_rate": 0.0,
 "latency_ms": {"p50": 12.3, "p95": 108.6, "p99": 220.1, "max": 260.0, "samples": 41},
 "by_path": {"/api/health": 20, "/api/analyze": 12},
 "by_status": {"200": 40, "404": 1},
 "knowledge": {...}, "model": {"forced": false, "providers": ["deepseek"]},
 "log_file": "data/runtime/app.log"}
```

### `GET /metrics`
Prometheus 文本格式（`text/plain; version=0.0.4`），指标前缀 `mrw_`。

---

## 错误码

| 码 | 含义 | 客户端该做什么 |
|---|---|---|
| 400 | 参数不对（空文本、超长、坏 JSON） | 修参数，别重试 |
| 401 | 没登录 / 会话过期 | 重新登录 |
| 404 | 接口不存在 | 检查路径 |
| 429 | 限流或当日额度用完 | 看 `error` 里的秒数/额度 |
| 500 | 服务内部错 | 看日志 `app.log`，报 `rid` |
| 503 | 前端没构建 | 双击 `build-web.bat` |
