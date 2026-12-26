# 半句 · Banju

> **她说半句，你接下半句。**
> 一套面向中文微信沟通的 **AI 临场研判与话术编译工作台** —— 融合 **Prompt OS v6.0 可执行提示词编译器**、**双脑法医级局势研判**、**四库语义向量检索** 与 **桌面端 4 通道通用 Agent 旗舰桥接**。

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![Prompt OS](https://img.shields.io/badge/Prompt%20OS-v6.0.0-brightgreen.svg)](#prompt-os-v60-%E5%8F%AF%E6%89%A7%E8%A1%8C%E6%8F%90%E7%A4%BA%E8%AF%8D%E7%BC%96%E8%AF%91%E5%99%A8)
[![Stack](https://img.shields.io/badge/Stack-React%2019%20%7C%20Electron%20%7C%20Cloudflare%20Workers%20%7C%20Python-blueviolet.svg)](#%E9%A1%B9%E7%9B%AE%E7%BB%93%E6%9E%84)

> **English Summary**: **Banju (半句)** is an open-source Chinese social-communication workbench featuring **Prompt OS v6.0** (a compiled procedural writing engine with 60 atomic writing recipes & 144 4-step worked derivations across 12 battlegrounds), a **dual-brain forensic situation analyzer**, a **4-index semantic RAG corpus** (principles, playbooks, 3,091 distilled dialogue pairs, 242 multi-turn chessbooks), and a **4-channel Desktop Universal Agent Bridge** (local CLIs like Antigravity/Claude/Codex/Gemini, OpenAI-compatible/Volcengine Ark Doubao APIs, local Ollama/LM Studio, and zero-risk clipboard bridge).

---

## 核心特性

### 1. Prompt OS v6.0 · 可执行提示词编译器
传统聊天 AI 往往只把“她的原话 + 抽象要求”丢给模型，小模型极易写出“喝温水、多休息、我能理解你的感受”这类客服/心理医生腔。

半句采用 **离线训练编译 + 线上零延迟执行** 架构：
- **12 大高频战局全覆盖**（`SHIT_TEST`、`PARTNER_DEFENSE`、`VALUE_FLEX`、`PRIVATE_ASD`、`LATE_NIGHT`、`PLAYFUL_BLAME`、`COLD_RECOVER`、`SOFT_EXCUSE`、`DATE_CLOSE`、`VULNERABLE`、`FIRST_OPEN`、`DAILY_FLIRT`）；
- **60 套原子级造句公式 + 144 条 4 步思维推导链**（[compiled_prompt_engine_v6_neon.json](data/distill/compiled_prompt_engine_v6_neon.json) → 零依赖内嵌于 [worker/src/writingCompiler.ts](worker/src/writingCompiler.ts)）：明确教大模型 **① 拎哪个词 → ② 先毙掉哪类直男/AI 错答 → ③ 往哪个心理方向拐弯 → ④ 压成 6–16 字微信口语**；
- **三轨并发探索 + 女生视角 9 选 3 终选 + 共享防雷闸门**：自动拦截模板腔、连环问诊、低位备胎退让、越界冒犯与事实编造。

### 2. 双脑法医级局势研判（L1 规则内核 + L2 语义仲裁）
- **毫秒级 L1 规则内核**（Python [server/](server/) 与 TypeScript [web/src/core/](web/src/core/) 双向对拍）：识别消息类型、温度、吸引度、投资比、时间回复间隔（秒回/轮回/断联破冰）、前文未闭合伏笔与硬边界止损；
- **L2 语义仲裁 + 高危双脑会诊**（[worker/src/judgeArbiter.ts](worker/src/judgeArbiter.ts)）：先做“证据 → 反面假设排查 → 定论”推演，精准区分“撒娇拉黑玩笑 vs 明确拒联”、“真难受脆弱 vs 日常吐槽”、“假性矜持 vs 真拒绝”。

### 3. 桌面端 4 通道「通用 Agent 旗舰桥接」
让 **半句负责大脑编排**（60 句关系记忆 + L2 研判 + 四库 RAG + v6.0 编译包），把 **最终执笔交给任意旗舰大模型或 Agent**（[desktop/agent-bridge.cjs](desktop/agent-bridge.cjs)）：
1. **本机 Agent CLI 直连**：原生支持 `agy`（Antigravity CLI）、`claude`（Claude Code）、`codex`（Codex CLI）、`gemini`（Gemini CLI）与自定义命令行；
2. **豆包旗舰 Ark API / 任意 OpenAI 兼容接口**：内置火山方舟豆包（`ark.cn-beijing.volces.com/api/v3`）、DeepSeek、Gemini OpenAI 兼容端点、OpenRouter 预设；
3. **本机 Ollama / LM Studio 直连（离线免费）**：支持挂载自微调 GGUF 模型（如 `Qwen3.5-9B` LoRA），内置本地回环 SSRF 保护；
4. **消费级豆包 / Gemini 桌面端零风控剪贴板桥**：一键复制作战 Prompt 包 → 粘贴发给桌面端后复制回复 → 一键读取剪贴板拆回 A/B/C 三轨卡片并过半句官方防雷闸门。

### 4. 微信贴边伴随与多模态读图
- **Windows 微信贴边停靠**：自动吸附微信窗口右侧、支持快捷键一键截图/OCR 识别聊天气泡与自动过滤群聊/公众号（[desktop/wechat-dock.cjs](desktop/wechat-dock.cjs)、[desktop/wechat-filter.cjs](desktop/wechat-filter.cjs)）；
- **朋友圈与聊天截图识别**（[deploy/worker/src/vision.js](deploy/worker/src/vision.js)）：自动提取表情包/撤回/时间隔条情绪线索与朋友圈破冰细节。

---

## 快速开始

### 方式一：本地网页工作台（最简单，3 分钟跑起来）

```bash
# 1. 克隆仓库
git clone https://github.com/shisiyu-cmd/banju.git
cd banju

# 2. 安装前端依赖并启动（内置本地规则引擎，支持 BYOK 直连任意 OpenAI 兼容 API）
cd web
npm install
npm run dev
```

打开浏览器访问 `http://localhost:5173`，在右上角 **设置 → 引擎** 中填入你自己的模型 API Key（DeepSeek / 豆包 Ark / OpenRouter / 本地 Ollama 等，Key 仅保存在浏览器本机）即可直接使用。

> 如需运行 Python 本地后端（完整本地语义检索 + 静态托管）：
> ```bash
> pip install numpy
> python server/app.py
> ```

### 方式二：Electron 桌面端（支持微信贴边 + 4 通道通用 Agent 桥接）

```bash
# 1. 在仓库根目录构建前端资源
cd web && npm install && npm run build && cd ..

# 2. 安装并启动桌面端
cd desktop
npm install
npm start
```

打开桌面端 **设置 → 外观与引擎 → 桌面端 · 通用 Agent 旗舰桥接**，点击「一键检测本机」即可自动识别本机 CLI / Ollama 模型，或配置豆包 Ark / 剪贴板零风控桥。

### 方式三：自部署到 Cloudflare Workers + Pages（\$0/月免费额度可跑）

1. 复制 `.env.example` 参考所有环境变量说明；
2. 在 [worker/wrangler.toml](worker/wrangler.toml) 与 [deploy/worker/wrangler.toml](deploy/worker/wrangler.toml) 中填入你自己的 `account_id` 与 D1 `database_id`（`npx wrangler d1 create banju-api` / `banju`）；
3. 创建 4 个 Cloudflare Vectorize 索引（1024 维 `cosine`：`banju-k` / `banju-pb` / `banju-pairs` / `banju-cases`）；
4. 写入模型密钥（如 `npx wrangler secret put UPSTREAM_KEY`、`SEARCH_KEY`、`ADMIN_KEY`）；
5. 依次部署 `deploy/worker`（`banju-relay`）、`worker`（`banju-api`）与 `web`（Cloudflare Pages）。

---

## 系统架构

```mermaid
flowchart LR
  U["Web / Electron 桌面端<br/>(60句本地档案 + 微信贴边 + Agent桥接)"] -->|"POST /api/analyze (SSE)"| API["banju-api Worker<br/>L1规则内核 + L2双脑仲裁 + 四库RAG"]
  API -->|"Vectorize + Workers AI"| KB["四层云端知识库<br/>原则 / 实战打法 / 3,091对话对 / 242棋谱"]
  API -->|"Prompt OS v6.0 编译器"| COMP["writingCompiler.ts<br/>12战局 × 60公式 × 144推导链"]
  COMP -->|"云端默认模式"| RELAY["banju-relay Worker<br/>异构双写 + 女生视角9选3 + 教练/读图"]
  COMP -->|"桌面端 compile_only=true"| BRIDGE["desktop/agent-bridge.cjs<br/>CLI / 豆包Ark / Ollama / 剪贴板桥"]
  BRIDGE -->|"finalize_raw 回炉门禁"| API
```

---

## 项目结构

```text
banju/
├── web/                # React 19 + TypeScript + Vite 前端工作台（含本地内核与 Agent 桥接 UI）
├── desktop/            # Electron 桌面端（微信贴边、OCR、4 通道通用 Agent 桥接）
├── worker/             # Cloudflare Worker 核心引擎（Prompt OS v6.0、L2 研判、四库 RAG、闸门排序）
├── deploy/             # Cloudflare Relay Worker（问教练 / 读图 / 沙盘 / 账号限流）与 Pages 代理
├── server/             # Python 本地后端与规则内核（与 web/src/core 双向对拍）
├── data/               # 脱敏知识库、3,091 对答、242 场实战棋谱、v6.0 Neon 编译产物与对拍夹具
├── plugin/             # 结构化规则与知识库参考包
├── finetune/           # Colab Pro 离线蒸馏 & Prompt Engine v6.0 进化训练 Notebook
├── tools/              # 回归测试、编译器生成、打包与隐私防泄漏校验工具
└── docs/               # Prompt OS 宪法与设计原则文档
```

---

## 测试与验证

```bash
# 根依赖安装（Worker 打包与回归脚本使用 esbuild）
npm install

# 1. Prompt OS 三维路由、防幻觉与闸门回归（37 项）
node tools/test_mikey_router.mjs

# 2. 教练决策引擎回归（30 项）
node tools/coach_check.mjs

# 3. Worker 缓存、闸门与全链路审计回归
node tools/worker_audit_check.mjs

# 4. 桌面端 4 通道 Agent 桥接与微信过滤回归
node desktop/test-agent-bridge.cjs
node desktop/test-wechat-filter.cjs
```

---

## 隐私与安全声明

- **本地优先**：关系档案、对话上下文与个人 API Key 默认仅保存在用户本机浏览器 / 桌面端存储；
- **严格边界**：遇到对方明确拒联（拉黑、别联系等）强制进入体面止损模式，拒绝骚扰与纠缠；
- **开源合规**：本仓库为纯净脱敏开源版，不含任何个人真实聊天记录、第三方原始逐字稿或生产密钥。

## 开源协议

基于 [MIT License](./LICENSE) 开源，欢迎 Star、Fork、提 Issue 与 PR！
