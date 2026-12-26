# Changelog

## 6.0.0（2026-12-26）— 开源首发：Prompt OS v6.0 可执行写作编译器 + 桌面端 4 通道通用 Agent 旗舰桥接

- **Prompt OS v6.0 可执行提示词编译器（`worker/src/writingCompiler.ts`、`data/distill/compiled_prompt_engine_v6_neon.json`）**：覆盖 12 大核心战局 × 5 套 = 60 套原子级造句公式 + 144 条 4 步思维推导链，动态匹配异轨推导链并零延迟运行于 Cloudflare Worker。
- **桌面端 4 通道通用 Agent 旗舰桥接（`desktop/agent-bridge.cjs`、`web/src/agentBridge.ts`）**：`/api/turn` 新增 `compile_only` 与 `finalize_raw` 协议，桌面端支持本机 Agent CLI（`agy`/`claude`/`codex`/`gemini`）、火山方舟豆包 Ark / OpenAI 兼容旗舰 API、本机 Ollama / LM Studio，以及豆包/Gemini 桌面端零风控剪贴板一键复制作战包与一键回填三轨。
- **双脑法医级局势研判与四库 RAG**：L1 规则内核 + L2 语义仲裁 + 高危 6 类边界双脑会诊，结合原则库、实战打法、3,091 条脱敏高纯度对话对与 242 场多轮实战棋谱。
- **全链路提示词收口**：9 选 3 女生视角终选裁判补齐意图与雷区输入、教练 `/api/ask` 移除粉红大象禁词墙、`vision.js` 朋友圈破冰与草稿改写同步升级 v6.0。
- **开源发布清洗**：基于 MIT 协议以纯净单提交历史发布，彻底剥离私有运维日志、个人路径、第三方逐字稿与生产密钥。
