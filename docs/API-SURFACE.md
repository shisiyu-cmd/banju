# 半句 · 接口总览（含全部「上传」点）

> 交接用途：接手时要知道**所有能进数据的地方**（前端 → 服务端、服务端 → 云端、人 → 后台）。
> 三张「面」+ 一条 Pages 转发 + 一堆构建期上传，全部列在这里。
> 更新日期 2026-12-02（版本 3.44.61）。

---

## 0. 三个面

| 面 | base URL | 源码 | 谁在调 | 鉴权 |
| --- | --- | --- | --- | --- |
| **本地服务** | `http://127.0.0.1:8770`（`启动.bat`） | `server/`（Python 标准库） | 本地网页、桌面端、手机同局域网 | token（Bearer 或 cookie）/ 访客按 IP / admin |
| **API Worker** | `https://banju-api.example.workers.dev` | `worker/src/` | 线上前端 | 设备或账号额度（D1）+ Turnstile + 浏览器 UA 闸门 |
| **网关 Worker** | `https://banju-relay.example.workers.dev` | `deploy/worker/src/` | `banju-api`（service binding）、注册/登录/后台页面 | Bearer token / `x-admin-key` / IP 限速 |
| Pages 转发 | `https://<pages 域>/api/relay` | `deploy/pages/functions/api/relay.js` | 早期前端直连兜底 | 同 relay |

> 前端真正会调的：`/api/turn`、`/api/analyze`、`/api/analyze/stream`、`/api/health`、`/api/feedback`、
> `/api/me`、`/api/ocr`、`/api/parse`、`/api/conversations*`、`/api/facts*`、`/api/login`、`/api/logout`、
> `/api/providers*`（见 `web/src/api.ts`）。**线上只走 `banju-api`，`/api/ocr` 只在本地服务版有。**

---

## 1. 本地服务 `server/`（47 个路由，按模块）

### 1.1 分析主链

| 方法 | 路径 | 入参 | 说明 |
| --- | --- | --- | --- |
| POST | `/api/analyze` | `{her, mine?, context[], memory{}, now?}` | 一次完整判断 + 三条话术（`server/api/analyze_routes.py:99`） |
| POST | `/api/analyze/stream` | 同上 | SSE 流式：`meta` → `delta`×N → `done`（`:140`） |

### 1.2 会话 / 解析 / 反馈

| 方法 | 路径 | 入参 | 说明 |
| --- | --- | --- | --- |
| GET | `/api/conversations` | — | 会话列表 |
| POST | `/api/conversations/reorder` | `{ids: []}` | 排序 |
| POST | `/api/conversations/rename` | `{id, name}` | 改名 |
| DELETE | `/api/conversations` | `{id}` | 删会话 |
| GET | `/api/history` | `?conv=` | 历史消息 |
| POST | `/api/parse` | `{text, source}` | **文本粘贴入口**：把聊天记录解析成 turn 列表 |
| POST | `/api/ocr` | `{image: "data:image/..."}` | **图片上传入口**（见 §4.1） |
| POST | `/api/feedback` | `{turn_id, kind, ...}` | 反馈，用于规则加权 |

### 1.3 事实 / 线索

| 方法 | 路径 | 入参 |
| --- | --- | --- |
| POST | `/api/facts/extract` | `{conv_id, messages[]}` |
| GET | `/api/facts` | `?conv_id=` |
| DELETE | `/api/facts` | `{conv_id}` |
| POST | `/api/clues/clear` | `{conv_id}` |

### 1.4 账号

| 方法 | 路径 | 入参 |
| --- | --- | --- |
| POST | `/api/login` | `{name, pw}`（PBKDF2，失败有锁定 `server/fusion_limits.py`） |
| POST | `/api/logout` | `{}` |
| GET | `/api/me` | — |
| GET | `/api/me/export` | —（导出自己的数据） |
| DELETE | `/api/me` | —（注销） |

### 1.5 管理（仅本地直连或 admin）

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET / POST | `/api/admin/users` | 列表 / 建号 |
| POST | `/api/admin/quota` | 改额度、套餐 |
| GET | `/api/admin/ledger` | 成本台账 |

### 1.6 模型 Provider

`GET /api/providers`、`POST /api/providers`、`POST /api/providers/active`、
`POST /api/providers/models`、`POST /api/providers/test`、`DELETE /api/providers`
（用户在设置里填自己的 Key 时走这组；Key 只存本地库）

### 1.7 中转与用量

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/relay/usage` | 今天用了多少 |
| POST | `/api/relay` | 转发到远端模型（账号额度） |

### 1.8 skill（插件/评测用，11 条）

`POST /api/skill/vet|open|refusal|features|ledger|rank|plan|stage|kb`、`GET /api/skill/eval|trace`

### 1.9 观测与静态

`GET /api/health`、`GET /api/metrics`、`GET /metrics`（Prometheus 文本）、`GET /api/knowledge`、`GET /api/explain`；
其余路径由 `server/api/static_site.py` 托管 `web/dist`（`/`、`/assets/*`、`/sw.js`、`/icons/*`）。

---

## 2. API Worker `banju-api`（5 个端点）

| 方法 | 路径 | 体积上限 | 鉴权 | 说明 |
| --- | --- | --- | --- | --- |
| GET | `/api/health` | — | 无 | `{version, engine, quota, turnstile, ip_salt_custom}` |
| GET | `/api/quota` | — | 设备/账号 | 今天剩余次数 |
| POST | `/api/search` | **16 KB** | `x-search-key`（`SEARCH_KEY`） | 内部知识检索，给 relay 的 `/api/ask` 用；没配 Key 直接 404 |
| POST | `/api/turn` | **64 KB** | 额度 + Turnstile + UA | 轻量：判断 + 三条（线上前端主用） |
| POST | `/api/analyze` | **200 KB** | 同上 | 完整：支持 `text/event-stream`（`event: meta/delta/done`） |

细节：

- **浏览器 UA 闸门**：`POST /api/analyze` 与 `/api/turn` 的 UA 不含 `Mozilla/5.0` → **403「需要浏览器访问」**
  （`worker/src/index.ts:437-445`；`tools/worker_smoke.mjs` 专门用 `curl/8.5.0` 验证这条）。
- **限长**：`readJsonBody(req, limit)`（`worker/src/index.ts:103`）先看 `Content-Length` 早拒，
  再对真实流累计计数，超了抛 `413 请求体太大`。
- **额度**：先原子占额（`reserve`，`:217`）再干活；并发只有一个能成功。
- **降级**：上游写话术失败时，**HTTP 仍是 200**，用响应体里的 `gen_error` 说明原因（前端据此提示）。
- **缓存**：`CACHE_VER` 在 `worker/src/turn.ts:142`，改生成逻辑要跟着动。

---

## 3. 网关 Worker `banju-relay`（21 条路径 + 后台 11 个动作）

### 3.1 账号与邮箱（自助注册）

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| POST | `/api/auth/code` | 发邮箱验证码（Turnstile + 频率限制） |
| POST | `/api/auth/code/verify` | 校验验证码 |
| POST | `/api/auth/invite` | 邀请码校验 `{code}` |
| POST | `/api/auth/register` | 注册（`DEFAULT_DAYS=7`、`DEFAULT_QUOTA=15`） |
| GET | `/api/auth/verify` | 邮件里点开的验证链接 |
| POST | `/api/auth/login` | 登录，返回 Bearer token |
| POST | `/api/auth/forgot` | 发重置邮件 |
| POST | `/api/auth/reset` | 用 token 重置密码 |
| GET | `/api/auth/me` | 当前账号（含到期降级后的套餐） |
| POST | `/api/auth/logout` | 注销 |

### 3.2 业务

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/health` | relay 自身健康 |
| GET | `/api/config` | 公开配置（Turnstile site key、套餐文案等） |
| POST | `/api/relay` | **模型转发**：收 OpenAI 兼容 body，计量后转发上游 |
| POST | `/api/ask` | 问答教练：拼知识库命中 → 锁模型生成 → 扣次数 |
| GET | `/api/me` | 查额度（响应头带 `x-banju-used/limit/plan`） |
| POST | `/api/feedback` | 反馈（**≤24 KB**，`deploy/worker/src/feedback.js:135`） |
| GET | `/api/plans` | 套餐列表 |
| POST | `/api/order` | 下单 |
| GET | `/api/order` | 查订单状态 |
| POST | `/api/redeem` | 兑换码 |

### 3.3 管理后台（页面 `/admin`，请求头 `x-admin-key`）

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/admin/overview` | 概览：客户数、在用、今日调用 |
| GET / POST | `/api/admin/users` | 列表 / 建号（生成 `bj_…`） |
| PATCH | `/api/admin/users` | 加额度、加天数、换套餐、停用 |
| DELETE | `/api/admin/users` | 删号（连同用量） |
| — | `/api/admin/codes` | 账号码相关 |
| GET / POST / PATCH | `/api/admin/invites` | 邀请码：列表 / 批量生成 / 作废 |
| — | `/api/admin/orders` | 订单 |
| — | `/api/admin/turns` | 最近的判断样本与准率 |
| GET | `/api/admin/errors` | 错误日志 |
| POST | `/api/admin/errors/test` | 造一条测试错误 |

### 3.4 限制

- **请求体 ≤200 KB**（`deploy/worker/src/index.js:175`），超了 413。
- **IP 限速**：`RELAY_IP_LIMIT` / `RELAY_IP_BURST`（可选 secret，没配则不限）。
- **发信**：`MAIL_PROVIDER=gas`，走 `GAS_URL` + `GAS_SECRET` 的 Apps Script 桥（换 brevo/resend 要改代码 + 重部署）。

---

## 4. 「上传」点全清单（**重点**）

| # | 上传什么 | 从哪进来 | 限制 | 落到哪 | 备注 |
| --- | --- | --- | --- | --- | --- |
| 1 | **聊天截图（base64）** | `POST /api/ocr`（**仅本地服务版**） | 必须是 `data:image/...`；**≤6 MB base64**（≈4.5 MB 原图，`server/api/core.py:62`、`chat_routes.py:193-205`） | 不落盘：调模型 OCR 成文字后立刻丢弃图片 | 线上前端**不走这个**，用下面第 2 条 |
| 2 | **截图在浏览器里直接 OCR** | `web/src/core/ocrLocal.ts`（PP-OCRv4，onnxruntime-web） | det 长边缩到 960；图片不出浏览器 | 浏览器内存 | 首次会下载 `/ocr/*.onnx`（4.6 MB + 10.6 MB），之后走 HTTP 缓存 |
| 3 | **粘贴的聊天文本** | `POST /api/parse`、`/api/analyze`、`/api/analyze/stream`、`/api/turn` | 本地 **256 KB**；api `/api/turn` **64 KB**、`/api/analyze` **200 KB**（`server/api/core.py:60`、`worker/src/index.ts:507/632`） | 本地 SQLite `data/runtime/workbench.db`；线上只进 D1 缓存/额度表 | 原文不出服务器（投影只外发统计） |
| 4 | **反馈** | `POST /api/feedback`（两处都有） | relay **≤24 KB** | D1（relay）/ 本地 SQLite | 用于规则加权与准率统计 |
| 5 | **前端产物** | `wrangler pages deploy dist-pages` | CF 单文件 25 MB / 单次 2 万文件 | Cloudflare Pages（项目 `banju`） | `tools/pack_pages.py` 先打成 82 文件 |
| 6 | **Worker 脚本** | `wrangler deploy -c worker/wrangler.toml` | CF 脚本体积上限（免费 3 MB / 付费 10 MB，按压缩后算；当前 `worker/dist/worker.js` 约 2.4 MB 未压缩） | Workers（`banju-api` / `banju-relay`） | 由 `tools/release.py` 串起来 |
| 7 | **语料与索引** | 构建期 `tools/build_knowledge.py`、`build_k_index.py`、`expand_k.py`、`make_fixtures.py` | — | 仓库 `data/` + 打进 Worker 包 | **语料只进 Worker，绝不进前端包**（`check_bundle_priv.py` 扫 6 条特征串） |
| 8 | **数据库导入/改数** | `wrangler d1 execute <db> --remote --command/--file` | D1 单库 5 GB（免费额度） | D1 `banju` / `banju-api` | 后台 `/admin` 是它的 UI 版 |
| 9 | **本地数据库** | `server/` 自己写 | — | `data/runtime/workbench.db`（SQLite） | 删了会重建 |
| 10 | **密钥** | `wrangler secret put NAME --name <worker>` | — | Cloudflare 加密存储 | 明文只在本机 gitignored 文件里（见 `docs/HANDOFF-SECRETS.md`） |

> **没有开放的对象存储上传**：`worker/wrangler.toml` 里的 `[[r2_buckets]]` 是注释掉的示例，
> 目前**没有任何 R2 / S3 / OSS 桶**，也没有「用户上传文件」的接口。能进数据的只有上面 10 条。

---

## 5. 鉴权与限流矩阵

| 面 | 匿名能干什么 | 有 token | 管理员 |
| --- | --- | --- | --- |
| 本地服务 | `MRW_GUEST=1`（默认）时按 `guest:<ip>` 给访客额度；`MRW_GUEST=0` 时全部 401 | 按账号额度 | `/api/admin/*` 仅 `admin` 或本地直连 |
| banju-api | 按**设备**每天 `FREE_PER_DAY=40`、按 IP `FREE_PER_DAY_IP=120`；不安全 UA 直接 403 | 按账号额度（relay 的 `users.quota_daily`） | 无 |
| banju-relay | 注册/登录/找回走 Turnstile；`/api/ask`、`/api/relay` 要 token | Bearer token | `x-admin-key` = `ADMIN_KEY` |

额度响应头（relay / api）：`x-banju-used`、`x-banju-limit`、`x-banju-plan`。

---

## 6. 错误约定

| 情况 | 表现 |
| --- | --- |
| 本地服务 | `{"error": "..."}` + 4xx/5xx（`server/api/core.py:70` 的 `err()`） |
| api 体积超限 | `413 {"error":"请求体太大"}` |
| api 非浏览器 UA | `403 {"error":"需要浏览器访问"}` |
| api 上游失败 | **200** + `gen_error` 字段（前端展示原因，不算请求失败） |
| relay 体积超限 | `413 {"error":"请求体太大"}` |
| relay 未授权 | `401`；后台口令错 `401` |
| 前端 | 统一转成中文 `ApiError`（`web/src/api.ts`） |

---

## 7. 怎么自己验一遍

```powershell
# 本地服务
curl.exe -s http://127.0.0.1:8770/api/health
curl.exe -s -X POST http://127.0.0.1:8770/api/analyze -H "content-type: application/json" `
  -d '{\"her\":\"今天加班到九点\"}'

# 线上 api（记得带浏览器 UA，否则 403）
curl.exe -s https://banju-api.example.workers.dev/api/health
curl.exe -s -X POST https://banju-api.example.workers.dev/api/turn `
  -H "content-type: application/json" -H "user-agent: Mozilla/5.0" `
  -d '{\"text\":\"今天加班到九点\"}'

# 线上冒烟（11 条断言，含 413 / UA 闸门 / relay 连通）
..\.tools\node\node.exe tools\worker_smoke.mjs

# 后台
curl.exe -s https://banju-relay.example.workers.dev/api/admin/overview `
  -H "x-admin-key: <ADMIN_KEY>"
```

> 注：`tools/worker_smoke.mjs` 里对 relay 的判定是「坏账号码 → 401 → api 降级成 200 + `gen_error`」，
> 所以看到 200 不等于账号通过，要看 `gen_error`。

---

## 8. 改接口时的规矩

1. **两边一起改**：本地 `server/api/*.py` 与线上 `worker/src/index.ts` 是两套实现，前端只认一套字段。
2. **加字段可以，改字段名要同步 `web/src/api.ts` 与 `web/src/types.ts`**，否则线上静默丢数据。
3. **改生成逻辑记得动 `CACHE_VER`**（`worker/src/turn.ts:142`），否则 D1 里旧缓存会继续返回。
4. 新增需要「上传」的能力前先读 §4：**目前没有对象存储**，加图片/文件存储要新建 R2 桶并配 binding。
