# CLAUDE.md — 半句 · 开发工作区

> 给接手这个仓库的人／AI 的第一份文件。看完这份再动手，能省掉至少一天踩坑。
> 目录已从 `modern-relationship-workbench` 更名为 **`半句开发`**（2026-12-01）。

---

## 1. 这是什么

**半句** 是一个中文社交聊天的「现场教练」：用户贴一段聊天记录／一张聊天截图／一句她刚说的话，
系统判定这句话的类型与阶段，给出三条可以直接发出去的话术，并附上风险提示。

围绕这个核心还有：

| 模块 | 作用 |
| --- | --- |
| 判断 + 三条话术 | 主链路。`POST /api/analyze`（流式）／`/api/turn` |
| 教练面板 | 投资比、三段循环（聊我／聊你／聊我们）、逗猫棒节奏、展示面门槛、线下模块 |
| 九周训练场 | 33 条打卡任务，纯本地存储 |
| 两种形态 | 网页版（主，引擎在云端 Worker）、本地 Python 服务（本机／局域网） |

**关键设计**：语料与判断链只存在于 Worker 里，前端只拿到渲染结果；`server/` 是同一套判定的
本地实现，没有外网也能跑（本机模式 `localmode.ts`）。

---

## 2. 目录地图

```
半句开发/
├─ server/            Python 本地服务（标准库 http.server，无框架）
│   ├─ app.py         入口：python server/app.py，默认 127.0.0.1:8770
│   ├─ fusion_*.py    判定引擎：pipeline / knowledge / examples / knowledge 检索
│   └─ fusion_config.py  VERSION 与运行参数（环境变量说明在文件头）
├─ web/               React 19 + Vite 前端
│   ├─ src/core/      纯函数判定层：coach / vertical / cadence / showcase / date / drill / signals
│   ├─ src/components/ UI：CoachPanel / DrillView / ProcessTrace / Composer / Landing …
│   ├─ src/{motion,coach,sheet,island,landing}.css   样式按域拆文件
│   └─ public/sw.js   Service Worker（CACHE_VERSION 跟版本号走）
├─ worker/            Cloudflare Worker「banju-api」（D1 + Workers AI + service binding → relay）
├─ deploy/worker/     Cloudflare Worker「banju-relay」（真正调模型的网关）
├─ data/              语料与索引：fixtures / distill / k_index / models / runtime
├─ eval/              332 条评测集（cases.mjs + check.mjs）
├─ tests/             39 个 unittest 文件，535 个用例（标准库，无 pytest）
├─ tools/             构建、打包、发布、检查脚本（见第 4 节）
└─ docs/              30+ 篇文档（PROJECT-OVERVIEW.md 是最全的入口）
```

---

## 3. 环境（这台机器上的真实情况）

| 项 | 事实 |
| --- | --- |
| Shell | Windows PowerShell **5.1**，没有 `pwsh` 命令；`&&` 不可用 |
| Python | `python` 在 PATH；中文输出必须 `python -X utf8` |
| Node | **不在 PATH**，在仓库外面：`..\.tools\node\node.exe`（即 `智能回复体\.tools\node\node.exe`） |
| npm | `npm.ps1` 被执行策略禁止 → 用 `node node_modules/npm/bin/npm-cli.js …` |
| 编码 | 源码一律 **UTF-8 无 BOM** |
| ffmpeg | 没装（ASR 走 faster-whisper 的 PyAV 解码） |

**最重要的一条**：**每个 pwsh 调用都是独立进程，环境变量不会继承**。
所有构建命令必须把环境变量写在同一条命令里（`release.py` 已经替你做了）。

---

## 4. 常用命令

```powershell
# 本地服务（浏览器打开 http://127.0.0.1:8770）
python -X utf8 server/app.py

# 前端开发
cd web; node ..\.tools\node\node.exe ..\node_modules\npm\bin\npm-cli.js run dev

# 类型检查（改前端必跑）
cd web; node ..\.tools\node\node.exe ..\node_modules\npm\bin\npm-cli.js run typecheck

# 判定引擎回归（24 条断言，改 core/ 必跑）
..\.tools\node\node.exe tools\coach_check.mjs

# 全量测试（535 用例；-j 8 约 52 秒，串行约 220 秒）
python -X utf8 tests\run_all.py -j 8
python -X utf8 tests\run_all.py test_api        # 只跑一个文件

# 评测集（不扣线上额度）
..\.tools\node\node.exe eval\check.mjs

# 线上 Worker 冒烟（11 条断言，只打公开端点）
..\.tools\node\node.exe tools\worker_smoke.mjs
```

**一键发布**（构建 → 自检 → relay → Worker → Pages → 线上核对）：

```powershell
python -X utf8 tools\release.py                    # 全量
python -X utf8 tools\release.py --build-only       # 只构建+自检，不部署
python -X utf8 tools\release.py --skip-relay --skip-worker   # 只发前端
```

它内部会强制注入 `MRW_REMOTE=1`、`VITE_API_BASE=https://banju-api.example.workers.dev`、
`VITE_TURNSTILE_SITE_KEY=…`，并把 `TEMP/TMP` 指到仓库内（esbuild 写系统 Temp 会 Access denied）。
**不要绕过它手敲构建再部署**——2026-11-29 就因为环境变量漏了一条，把「没有 API 地址」的产物发了上线。

---

## 5. 版本号

单一来源 `version.json`，改完跑：

```powershell
python -X utf8 tools\sync_version.py
```

它同步 8 处：`server/fusion_config.py`、`web/package.json`、`web/package-lock.json`、
`web/public/sw.js`（CACHE_VERSION）、`worker/src/index.ts`、`worker/src/turn.ts`（CACHE_VER）、
两份 `wrangler.toml`。`release.py` 会先校验这 8 处一致，不一致直接拒绝发布。

---

## 6. 代码约定

1. **判定逻辑只写纯函数**，放 `web/src/core/`，一个文件一件事，导出 `xxxOf(input)` 形式；
   每加规则就往 `tools/coach_check.mjs` 加一条断言。现在的基线是 24 条全过。
2. **服务端与前端不许各写一套判定**：`server/fusion_*` 是本地实现，前端 `core/` 是同一套规则的 TS 版；
   改规则两边都要动，`npm run parity` 会比对。
3. **语料不进前端包**：`tools/check_bundle_priv.py` 会扫产物里有没有语料/密钥，CI 里跑。
4. **每次上线**在 `deploy/DEPLOYED.md` 顶部追加一条（改了什么／部署号／回滚点／踩坑），
   `CHANGELOG.md` 同步一节。
5. 中文注释、中文文案是产品的一部分，不要翻成英文。

---

## 7. 踩过的坑（都真踩过）

| 坑 | 表现 | 正确做法 |
| --- | --- | --- |
| PowerShell 改中文源码 | `-replace … \| Set-Content` 会按 GBK 解码再写回，文件变乱码 | 用 `edit` 工具或 Python 显式 `encoding="utf-8"` 读写 |
| Service Worker 缓存 | 前端改了、线上看不出变化（`CACHE_VERSION` 没变 → 旧 JS 一直命中） | 验证前先 `navigator.serviceWorker.getRegistrations()` 全 `unregister()` + `caches.delete` |
| 预览域调接口 | `*.pages.dev` 的预览子域调 Worker 被 CORS 挡 | 验收一律用生产域 `banju.pages.dev` |
| esbuild 写 Temp | 受限终端 `Access is denied` | `TEMP/TMP` 指到仓库内（`release.py` 已做） |
| `worker_audit_check.mjs` | 接到 `2>&1 \|` 管道里会报 `NativeCommandError` 并显示 exit 1（其实是通过） | 重定向到文件再读 `$LASTEXITCODE` |
| `*.workers.dev` 被墙 | 本机 DNS 返回 `199.59.149.230`，页面能开、点判断连不上 | 见第 9 节：建议绑自有域名 |
| 时区偏一小时 | 在 UTC+9 机器上跑 `npm run parity`，`现在 N 点`整体比期望多 1 小时（432 个字段红），其它字段全对 | `data/fixtures/kernel.json` 是在 **UTC+8** 生成的；`parity.mjs` 与 `tests/test_parity.py` 都会把 `TZ` 兜底成 `Asia/Shanghai` |
| 删了 `web/dist` 就跑测试 | `test_api` 里 11 条静态文件用例全红（`/`、`/sw.js`、`/icons/*`） | `test_api.TestFrontendBuild` 故意要求产物存在；跑测试前先 `python -X utf8 tools/release.py --build-only` |

---

## 8. 当前状态（2026-12-01）

| 项 | 值 |
| --- | --- |
| 版本 | `3.44.61` |
| 生产站点 | https://banju.pages.dev （Cloudflare Pages，项目 `banju`） |
| 最近部署 | Pages `caa07abf`（过程动画四步节奏收口） |
| Worker | `banju-api`，Version ID `249ec46c-182c-46fb-8726-9e384ffac4bc`，健康接口 `/api/health` 返回 `3.44.61` |
| 回滚点 | Pages `ee2afb4d`；Worker `73bc53b8-…` |
| git | 分支 `main`，工作区**干净**；远端 `origin` = https://github.com/shisiyu-cmd/banju ，已推送
| 回归 | `tests/run_all.py -j 8` → **535 用例全过（约 52s）**；`tools/coach_check.mjs` 24 条全过；parity 560 样本 0 失败 |
| 仓库体积 | 0.80 GB（已清理 2.67 GB 构建垃圾；`web/dist` 34.6 MB 保留，因为测试与本地服务要用） |

最近一轮做掉的四件事：本地 OCR 换自研 PP-OCRv4（opencv 的 10.29 MB chunk 消失，只剩 5.8 KB）、
`tools/release.py` 一键发布、测试并行化（220s → 52s）、过程动画（`ProcessTrace` 四步 + 顶栏进度线）。

---

## 9. 交接待办（建议顺序）

1. **提交状态**：工作区干净，历史改动已全部入库（`git log` 最近一条即交接整理）。开新东西前先开分支或小步提交，
   别再把几十项改动攒成一条。
2. **自有域名**：`*.workers.dev` 与 `*.pages.dev` 在国内不稳定（实测 workers.dev 已被 DNS 污染）。
   给 Worker 绑 `api.<你的域名>`、给 Pages 绑根域，然后改 `VITE_API_BASE` 与 `worker/wrangler.toml` 的 `routes`。
3. **`server/fusion_examples.py:155 _embed()` 提速**：单次 6 秒（输入 800 字，`timeout=6.0`），
   是 `/api/analyze` 慢的主要原因。压输入长度会动召回，改前先跑 `eval/check.mjs` 看分数。
4. **继续补 Mikey 方法论**：`docs/MIKEY-WANGLIAO.md` 记了已落地的五个模块，
   原始转写在 `docs/transcripts/*.txt`（whisper 转写，有错字，引用前对一遍）。

---

## 10. 文档索引

| 想看什么 | 读哪篇 |
| --- | --- |
| 全局架构与数据流 | `docs/PROJECT-OVERVIEW.md`（2026-12-02 交接版，含账号/资源/命令） |
| **密钥、账号、管理员权限** | `docs/HANDOFF-SECRETS.md`（本地，gitignored，别提交） |
| 梵公子课程全量转写 | `docs/transcripts/梵公子/`（108 篇 txt；同名 json 是逐句时间戳，未入 git） |
| 判定原理与打分口径 | `docs/ARCHITECTURE.md`、`docs/QUALITY.md` |
| 接口 | `docs/API.md`（设计说明）、`docs/API-SURFACE.md`（全部端点 + 上传点 + 体积上限） |
| 部署（含 Cloudflare 细节） | `docs/DEPLOY_CN.md`、`deploy/DEPLOYED.md`（上线流水账） |
| 上线历史与踩坑 | `deploy/DEPLOYED.md` 顶部，越新越靠上 |
| 方法论（Mikey 网聊/约会） | `docs/MIKEY-WANGLIAO.md` + `docs/transcripts/` |
| 动效体系 | `docs/MOTION.md` |
| 评测 | `docs/EVAL.md`、`docs/EVAL_STATS.md` |
