# Changelog

## 6.1.0（2026-12-27）— Prompt OS v6.1 双轨活人引擎 + 野生真实微信双盲评测精修

- **双轨分流写作引擎（`worker/src/promptOS.ts`、`worker/src/mikeyPrompt.ts`、`worker/src/turn.ts`）**：新增 `MIKEY_LIGHT_CORE` 日常活人轻轨（`isLightHumanTrack`），将日常碎聊、短笑与暖心晚安从 2,400 字重装情感战法墙中解放（提示词瘦身 `-48%`～`-59%`，去除网课表演欲、爹味与无端硬约）；高张力废测、抬价、有对象、私密矜持、撤约、约会收口与真难受继续走高框架重轨。`compileTurnPacket` 输出 `track_mode`，`turn_cache` 升级 `CACHE_VER = "6.1.0"`。
- **野生真实微信路由与伏笔修复（`worker/src/writingCompiler.ts`、`worker/src/mikeyPrompt.ts`、`worker/src/conversationDigest.ts`）**：修复单字 `酒` 误匹配「酒店」落入 `LATE_NIGHT`；「睡不着/失眠」与校园/作息轻度「崩溃」按语境分流；暖心晚安不误判成 `COLD_RECOVER`；`conversationDigest` 升级两级 `isInviteLoop` 消除单人餐饮虚假未闭合约定；补齐真实口语的身材调侃废测、临时回家洗头撤约、明早见应约、追问「去不去」与「下次请我 / 一起多呆」召回。
- **零自相矛盾重轨 + 反霸总/爹味门禁（`worker/src/writingCompiler.ts`、`worker/src/turn.ts`、`tools/test_mikey_router.mjs`）**：重轨在节奏收拍时自动切换 `C|稳住留白公式`；`CRINGE_BOSS` 新增拦截野生实测踩雷词；路由回归扩充至 45/45。

## 6.0.0（2026-12-26）— 开源首发：Prompt OS v6.0 可执行写作编译器 + 桌面端 4 通道通用 Agent 旗舰桥接

- **Prompt OS v6.0 可执行提示词编译器（`worker/src/writingCompiler.ts`、`data/distill/compiled_prompt_engine_v6_neon.json`）**：覆盖 12 大核心战局 × 5 套 = 60 套原子级造句公式 + 144 条 4 步思维推导链，动态匹配异轨推导链并零延迟运行于 Cloudflare Worker。
- **桌面端 4 通道通用 Agent 旗舰桥接（`desktop/agent-bridge.cjs`、`web/src/agentBridge.ts`）**：`/api/turn` 新增 `compile_only` 与 `finalize_raw` 协议，桌面端支持本机 Agent CLI（`agy`/`claude`/`codex`/`gemini`）、火山方舟豆包 Ark / OpenAI 兼容旗舰 API、本机 Ollama / LM Studio，以及豆包/Gemini 桌面端零风控剪贴板一键复制作战包与一键回填三轨。
- **双脑法医级局势研判与四库 RAG**：L1 规则内核 + L2 语义仲裁 + 高危 6 类边界双脑会诊，结合原则库、实战打法、3,091 条脱敏高纯度对话对与 242 场多轮实战棋谱。
- **全链路提示词收口**：9 选 3 女生视角终选裁判补齐意图与雷区输入、教练 `/api/ask` 移除粉红大象禁词墙、`vision.js` 朋友圈破冰与草稿改写同步升级 v6.0。
- **开源发布清洗**：基于 MIT 协议以纯净单提交历史发布，彻底剥离私有运维日志、个人路径、第三方逐字稿与生产密钥。
