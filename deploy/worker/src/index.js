// 半句 · 后端（Cloudflare Worker）
//
// 一个 Worker 同时干四件事：
//   1. /api/relay      模型转发（解决跨域 + 计量）
//   2. /api/ask        问答教练（知识库检索 + 锁模型生成，扣账号额度）
//   3. /api/me         用户查自己的额度
//   4. /api/admin/*    管理员：建号、改额度、停用、看用量
//   5. /admin          管理员后台页面（直接返回 HTML，不用另外部署）
//
// 数据都在 D1。不存对话内容、不存 Key。
//
// 环境变量（wrangler secret put KEY）：
//   ADMIN_KEY  管理员口令（进 /admin 要用）
//   MAX_PER_DAY  没有账号的设备每天次数上限，默认 20
//   UPSTREAM_KEY 服务器兜底 Key（可选，留空就要求用户自带）
//   UPSTREAM_URL 用兜底 Key 时固定转发的地址，默认 OpenCode Go 的 chat 接口
//   UPSTREAM_MODEL 用兜底 Key 时锁死的模型，默认 deepseek-v4.1-flash
//   CUSTOM_LLM_URL 专属微调模型热插拔地址（可选，https OpenAI 兼容接口；配了即优先接管，离线/超时自动毫秒级降级）
//   CUSTOM_LLM_KEY 专属微调模型访问密钥（可选）
//   CUSTOM_LLM_MODEL 专属微调模型名（默认 banju-qwen35-9b）
//   CUSTOM_LLM_TIERS 允许接管的档位，逗号分隔（默认 draft，可填 draft,critic,arbiter 或 all）
//   CUSTOM_LLM_TIMEOUT_MS 专属节点快速熔断超时毫秒（默认 6500，范围 1500..25000）
//   SEARCH_KEY 问答检索的内部口令（与 banju-api 的 SEARCH_KEY 同一把，已弃用）
//   语料直接打进 relay 包本地检索，不再跨 Worker 调 banju-api
//   （实测 Worker→Worker 走 workers.dev 域名被 CF 内部路由拦成 404 空 body）

import { coachEvents, readCoachStream, visibleAnswer } from "./coachStream.js";
import { register, verifyEmail, login, forgot, reset, me as authMe, logout } from "./auth.js";
import { ACCOUNT_HTML } from "./account_page.js";
import { ADMIN_HTML } from "./admin_page.js";
import { health, logError, listErrors, countRecentErrors, clearErrors, recordProviderAttempts, readProviderMetrics } from "./observability.js";
import { rateLimit } from "./ratelimit.js";
import { requestCode, verifyCode } from "./signup.js";
import { checkRequest as inviteCheck, adminInvites } from "./invites.js";
import { feedback, adminTurns, kbWinScores } from "./feedback.js";
import {
  publicSupportConfig,
  submitTicket,
  countOpenTickets,
  adminTickets,
  adminSupport,
} from "./tickets.js";
import {
  submitSample,
  adminSamples,
  syncSamplesToGitHub,
  countPendingSamples,
} from "./samples.js";
import { CACHE_TTL_S as VISION_TTL, handleVision } from "./vision.js";
import { handleDistill, handleReport, handleSpar } from "./studio.js";
import {
  plans as billingPlans,
  createOrder,
  orderStatus,
  redeem,
  adminCodes,
  adminOrders,
  effective,
  FREE,
} from "./billing.js";
import { search as knowledgeSearch } from "../../../web/src/core/knowledge";

const ALLOWED_HOSTS = new Set([
  "opencode.ai",
  "api.openai.com",
  "api.deepseek.com",
  "openrouter.ai",
  "api.anthropic.com",
  "api.groq.com",
  "open.bigmodel.cn",
  "ark.cn-beijing.volces.com",
  "api-inference.modelscope.cn",
  "dashscope.aliyuncs.com",
]);

// 走服务器兜底 Key 时（= 用户在用「我们服务端的 API」），
// 模型和目标地址都由服务端决定：前端不给选择，按通道顺序自动降级。
const DEEPSEEK_UPSTREAM_URL = "https://api.deepseek.com/chat/completions";
const OPENROUTER_UPSTREAM_URL = "https://openrouter.ai/api/v1/chat/completions";
const DASHSCOPE_UPSTREAM_URL = "https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions";
const MODELSCOPE_UPSTREAM_URL = "https://api-inference.modelscope.cn/v1/chat/completions";
const ARK_UPSTREAM_URL = "https://ark.cn-beijing.volces.com/api/v3/chat/completions";
const GROQ_UPSTREAM_URL = "https://api.groq.com/openai/v1/chat/completions";
const HOSTED_UPSTREAM_URL = "https://open.bigmodel.cn/api/paas/v4/chat/completions";
const HOSTED_MODEL = "glm-4.7-flash";
const HOSTED_FALLBACK_MODELS = ["glm-4-flash"];
const CUSTOM_LLM_DEFAULT_MODEL = "banju-qwen35-9b";
const CUSTOM_LLM_DEFAULT_TIMEOUT_MS = 6_500;
const CUSTOM_LLM_COOLDOWN_MS = 90_000;
const PRIVATE_HOST_RE = /^(?:localhost|127\.|10\.|192\.168\.|169\.254\.|0\.0\.0\.0|172\.(?:1[6-9]|2\d|3[01])\.|\[?::1\]?$)/i;

/**
 * 解析专属微调模型热插拔通道配置（CUSTOM_LLM_URL / KEY / MODEL / TIERS / TIMEOUT_MS）。
 * - 强制要求 https 且拦截内网/回环主机（防 SSRF）；
 * - 支持裸域名 / `/v1` / 完整 `/v1/chat/completions`；
 * - 未配置或配置非法时返回 null，完全不影响原有托管通道。
 */
export function parseCustomLlm(env) {
  const raw = String(env?.CUSTOM_LLM_URL || "").trim();
  if (!raw) return null;
  let url;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== "https:") return null;
  if (!url.hostname || PRIVATE_HOST_RE.test(url.hostname)) return null;
  const p = url.pathname.replace(/\/+$/, "");
  if (!p) url.pathname = "/v1/chat/completions";
  else if (p === "/v1") url.pathname = "/v1/chat/completions";

  const model = String(env.CUSTOM_LLM_MODEL || CUSTOM_LLM_DEFAULT_MODEL).trim() || CUSTOM_LLM_DEFAULT_MODEL;
  const key = String(env.CUSTOM_LLM_KEY || "").trim();
  const rawTiers = String(env.CUSTOM_LLM_TIERS || "draft")
    .split(/[\s,]+/)
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  const tiers = new Set(rawTiers.length ? rawTiers : ["draft"]);
  const rawTimeout = Number(env.CUSTOM_LLM_TIMEOUT_MS);
  const timeoutMs = Number.isFinite(rawTimeout) && rawTimeout > 0
    ? Math.max(1500, Math.min(25_000, Math.round(rawTimeout)))
    : CUSTOM_LLM_DEFAULT_TIMEOUT_MS;
  return { url, model, key, tiers, timeoutMs };
}

function customTargetFor(env, tier = "draft", forceModel = "") {
  const cfg = parseCustomLlm(env);
  if (!cfg) return null;
  const cleanTier = String(tier || "draft").trim().toLowerCase();
  if (!forceModel && !cfg.tiers.has("all") && !cfg.tiers.has(cleanTier)) return null;
  return {
    url: cfg.url,
    model: forceModel || cfg.model,
    key: cfg.key,
    tier: cleanTier,
    isCustom: true,
    timeoutMs: cfg.timeoutMs,
  };
}

/** 返回托管通道的多源目标列表（支持专属微调模型热插拔前置 + draft/critic/arbiter 分级自动降级） */
function hostedTargetsFor(env, tier = "draft", allowPin = false) {
  const rawTier = String(tier || "draft").trim();
  if (allowPin && rawTier.toLowerCase().startsWith("pin:")) {
    const rest = rawTier.slice(4);
    const sep = rest.indexOf(":");
    const prov = (sep > 0 ? rest.slice(0, sep) : rest).trim().toLowerCase();
    const model = sep > 0 ? rest.slice(sep + 1).trim() : "";
    if (prov === "custom") {
      const ct = customTargetFor(env, "draft", model || " ");
      if (ct) {
        if (!model) ct.model = parseCustomLlm(env)?.model || CUSTOM_LLM_DEFAULT_MODEL;
        return [ct];
      }
    }
    if (sep > 0 && model) {
      if (prov === "ark" && env.ARK_API_KEY) {
        return [{ url: new URL(ARK_UPSTREAM_URL), model, key: env.ARK_API_KEY, tier: "draft" }];
      }
      if (prov === "groq" && env.GROQ_API_KEY) {
        return [{ url: new URL(GROQ_UPSTREAM_URL), model, key: env.GROQ_API_KEY, reasoning: "none", tier: "draft" }];
      }
      if (prov === "modelscope" && env.MODELSCOPE_API_KEY) {
        return [{ url: new URL(MODELSCOPE_UPSTREAM_URL), model, key: env.MODELSCOPE_API_KEY, tier: "draft" }];
      }
      if (prov === "dashscope" && env.DASHSCOPE_API_KEY) {
        return [{ url: new URL(DASHSCOPE_UPSTREAM_URL), model, key: env.DASHSCOPE_API_KEY, tier: "draft" }];
      }
      if (prov === "zhipu" && env.UPSTREAM_KEY) {
        return [{ url: new URL(HOSTED_UPSTREAM_URL), model, key: env.UPSTREAM_KEY, tier: "draft" }];
      }
    }
  }
  const lowTier = rawTier.toLowerCase();
  const cleanTier =
    lowTier === "critic"
      ? "critic"
      : lowTier === "arbiter"
        ? "arbiter"
        : lowTier === "draft_alt"
          ? "draft_alt"
          : lowTier === "selector"
            ? "selector"
            : lowTier === "free_batch"
              ? "free_batch"
              : "draft";

  // 离线零成本全量知识蒸馏专用通道（严格只走 Groq / 智谱，绝不消耗魔搭每日 500 次话术配额与火山余额）
  if (allowPin && cleanTier === "free_batch") {
    const freeTargets = [];
    if (env.GROQ_API_KEY) {
      const groqUrl = new URL(GROQ_UPSTREAM_URL);
      freeTargets.push({ url: groqUrl, model: "openai/gpt-oss-120b", key: env.GROQ_API_KEY, reasoning: "low", tier: "draft" });
      freeTargets.push({ url: groqUrl, model: "qwen/qwen3.8-27b", key: env.GROQ_API_KEY, reasoning: "none", tier: "draft" });
    }
    if (env.UPSTREAM_KEY) {
      const zhipuUrl = new URL(HOSTED_UPSTREAM_URL);
      for (const model of [...new Set([env.UPSTREAM_MODEL || HOSTED_MODEL, ...HOSTED_FALLBACK_MODELS].filter(Boolean))]) {
        freeTargets.push({ url: zhipuUrl, model, key: env.UPSTREAM_KEY, tier: "draft" });
      }
    }
    if (freeTargets.length) return freeTargets;
  }

  // 专用 L2 语义仲裁通道（半句 4.0）：
  // 1) 阿里云百炼 deepseek-v4.1-flash（长上下文+轻思考实测 2-4s，不超时）→ qwen3.7-plus（深度备援）
  // 2) Groq Qwen3.8-27B / gpt-oss-120b 备援
  // 3) 智谱 glm-4-flash 永久免费兜底 → 魔搭 Qwen4-35B-A3B
  if (cleanTier === "arbiter") {
    const arbTargets = [];
    const customArb = customTargetFor(env, "arbiter");
    if (customArb) arbTargets.push(customArb);
    if (env.DASHSCOPE_API_KEY) {
      const dsUrl = new URL(DASHSCOPE_UPSTREAM_URL);
      arbTargets.push({ url: dsUrl, model: "deepseek-v4.1-flash", key: env.DASHSCOPE_API_KEY, tier: "critic" });
      arbTargets.push({ url: dsUrl, model: "qwen3.7-plus", key: env.DASHSCOPE_API_KEY, tier: "critic" });
    }
    if (env.GROQ_API_KEY) {
      const groqUrl = new URL(GROQ_UPSTREAM_URL);
      arbTargets.push({ url: groqUrl, model: "qwen/qwen3.8-27b", key: env.GROQ_API_KEY, reasoning: "none", tier: "critic" });
      arbTargets.push({ url: groqUrl, model: "openai/gpt-oss-120b", key: env.GROQ_API_KEY, reasoning: "low", tier: "critic" });
    }
    if (env.UPSTREAM_KEY) {
      const zhipuUrl = new URL(HOSTED_UPSTREAM_URL);
      for (const model of [...new Set(["glm-4-flash", env.UPSTREAM_MODEL || HOSTED_MODEL].filter(Boolean))]) {
        arbTargets.push({ url: zhipuUrl, model, key: env.UPSTREAM_KEY, tier: "critic" });
      }
    }
    if (env.MODELSCOPE_API_KEY) {
      const msUrl = new URL(MODELSCOPE_UPSTREAM_URL);
      arbTargets.push({ url: msUrl, model: "Qwen/Qwen4-35B-A3B", key: env.MODELSCOPE_API_KEY, tier: "critic" });
    }
    if (env.ARK_API_KEY) {
      const arkUrl = new URL(ARK_UPSTREAM_URL);
      arbTargets.push({ url: arkUrl, model: "deepseek-v4-flash-ga-260731", key: env.ARK_API_KEY, tier: "critic" });
    }
    if (arbTargets.length) return arbTargets;
  }

  // 异构双脑 L2 会诊副通道（arbiter_alt）：高危/边界局用与 deepseek 异构的 qwen3.7-plus 做 2nd Opinion 法医复核
  if (cleanTier === "arbiter_alt") {
    const arbAltTargets = [];
    if (env.DASHSCOPE_API_KEY) {
      const dsUrl = new URL(DASHSCOPE_UPSTREAM_URL);
      arbAltTargets.push({ url: dsUrl, model: "qwen3.7-plus", key: env.DASHSCOPE_API_KEY, tier: "critic" });
    }
    if (env.GROQ_API_KEY) {
      const groqUrl = new URL(GROQ_UPSTREAM_URL);
      arbAltTargets.push({ url: groqUrl, model: "qwen/qwen3.8-27b", key: env.GROQ_API_KEY, reasoning: "none", tier: "critic" });
      arbAltTargets.push({ url: groqUrl, model: "openai/gpt-oss-120b", key: env.GROQ_API_KEY, reasoning: "low", tier: "critic" });
    }
    if (env.UPSTREAM_KEY) {
      const zhipuUrl = new URL(HOSTED_UPSTREAM_URL);
      arbAltTargets.push({ url: zhipuUrl, model: "glm-4-flash", key: env.UPSTREAM_KEY, tier: "critic" });
    }
    if (env.MODELSCOPE_API_KEY) {
      const msUrl = new URL(MODELSCOPE_UPSTREAM_URL);
      arbAltTargets.push({ url: msUrl, model: "Qwen/Qwen4-35B-A3B", key: env.MODELSCOPE_API_KEY, tier: "critic" });
    }
    if (arbAltTargets.length) return arbAltTargets;
  }

  // 双路探索副通道（draft_alt）：经 16 场景消融实测，deepseek-v4.1-flash（高探索温度 0.92）微信口语松弛度与速度均优于 qwen3.7-plus，
  // 且能彻底消除 qwen3.7-plus 担任 selector 终选时的同源偏见（形成 deepseek 写 + qwen3.7 独立裁判的黄金异构分工）！
  if (cleanTier === "draft_alt") {
    const altTargets = [];
    if (env.DASHSCOPE_API_KEY) {
      const dsUrl = new URL(DASHSCOPE_UPSTREAM_URL);
      altTargets.push({ url: dsUrl, model: "deepseek-v4.1-flash", key: env.DASHSCOPE_API_KEY, tier: "draft" });
      altTargets.push({ url: dsUrl, model: "qwen3.7-plus", key: env.DASHSCOPE_API_KEY, tier: "draft" });
    }
    if (env.MODELSCOPE_API_KEY) {
      const msUrl = new URL(MODELSCOPE_UPSTREAM_URL);
      altTargets.push({ url: msUrl, model: "ZhipuAI/GLM-5.2", key: env.MODELSCOPE_API_KEY, tier: "draft" });
      altTargets.push({ url: msUrl, model: "Qwen/Qwen3.5-397B-A17B", key: env.MODELSCOPE_API_KEY, tier: "draft" });
    }
    if (env.GROQ_API_KEY) {
      const groqUrl = new URL(GROQ_UPSTREAM_URL);
      altTargets.push({ url: groqUrl, model: "qwen/qwen3.8-27b", key: env.GROQ_API_KEY, reasoning: "none", tier: "draft" });
    }
    if (env.UPSTREAM_KEY) {
      const zhipuUrl = new URL(HOSTED_UPSTREAM_URL);
      altTargets.push({ url: zhipuUrl, model: "glm-4-flash", key: env.UPSTREAM_KEY, tier: "draft" });
    }
    if (altTargets.length) return altTargets;
  }

  // 女生视角 9 选 3 极速语义裁判通道（selector）：只吐 5-10 token 编号，优先用与 deepseek 异构的 qwen3.7-plus 避开同源偏见
  if (cleanTier === "selector") {
    const selTargets = [];
    if (env.DASHSCOPE_API_KEY) {
      const dsUrl = new URL(DASHSCOPE_UPSTREAM_URL);
      selTargets.push({ url: dsUrl, model: "qwen3.7-plus", key: env.DASHSCOPE_API_KEY, tier: "critic" });
      selTargets.push({ url: dsUrl, model: "deepseek-v4.1-flash", key: env.DASHSCOPE_API_KEY, tier: "critic" });
    }
    if (env.GROQ_API_KEY) {
      const groqUrl = new URL(GROQ_UPSTREAM_URL);
      selTargets.push({ url: groqUrl, model: "qwen/qwen3.8-27b", key: env.GROQ_API_KEY, reasoning: "none", tier: "critic" });
    }
    if (env.UPSTREAM_KEY) {
      const zhipuUrl = new URL(HOSTED_UPSTREAM_URL);
      selTargets.push({ url: zhipuUrl, model: "glm-4-flash", key: env.UPSTREAM_KEY, tier: "critic" });
    }
    if (selTargets.length) return selTargets;
  }

  // 二审精修（critic）：优先阿里云百炼 deepseek-v4.1-flash / qwen3.7-plus → Groq → 智谱，不消耗魔搭 ~500 次/天配额
  if (cleanTier === "critic") {
    const criticTargets = [];
    const customCritic = customTargetFor(env, "critic");
    if (customCritic) criticTargets.push(customCritic);
    if (env.DASHSCOPE_API_KEY) {
      const dsUrl = new URL(DASHSCOPE_UPSTREAM_URL);
      criticTargets.push({ url: dsUrl, model: "deepseek-v4.1-flash", key: env.DASHSCOPE_API_KEY, tier: "critic" });
      criticTargets.push({ url: dsUrl, model: "qwen3.7-plus", key: env.DASHSCOPE_API_KEY, tier: "critic" });
    }
    if (env.GROQ_API_KEY) {
      const groqUrl = new URL(GROQ_UPSTREAM_URL);
      criticTargets.push({ url: groqUrl, model: "qwen/qwen3.8-27b", key: env.GROQ_API_KEY, reasoning: "none", tier: "critic" });
      criticTargets.push({ url: groqUrl, model: "openai/gpt-oss-120b", key: env.GROQ_API_KEY, reasoning: "low", tier: "critic" });
    }
    if (env.UPSTREAM_KEY) {
      const zhipuUrl = new URL(HOSTED_UPSTREAM_URL);
      for (const model of [...new Set([env.UPSTREAM_MODEL || HOSTED_MODEL, ...HOSTED_FALLBACK_MODELS].filter(Boolean))]) {
        criticTargets.push({ url: zhipuUrl, model, key: env.UPSTREAM_KEY, tier: "critic" });
      }
    }
    if (env.MODELSCOPE_API_KEY) {
      const msUrl = new URL(MODELSCOPE_UPSTREAM_URL);
      criticTargets.push({ url: msUrl, model: "Qwen/Qwen4-35B-A3B", key: env.MODELSCOPE_API_KEY, tier: "critic" });
    }
    if (env.ARK_API_KEY) {
      const arkUrl = new URL(ARK_UPSTREAM_URL);
      criticTargets.push({ url: arkUrl, model: env.ARK_CRITIC_MODEL || env.ARK_MODEL || "deepseek-v4-pro-ga-260813", key: env.ARK_API_KEY, tier: "critic" });
    }
    if (criticTargets.length) return criticTargets;
  }

  const targets = [];
  const customDraft = customTargetFor(env, cleanTier);
  if (customDraft) targets.push(customDraft);
  if (env.DASHSCOPE_API_KEY) {
    const dsUrl = new URL(DASHSCOPE_UPSTREAM_URL);
    // 阿里云千问百炼主力（严格仅调用用户指定的 deepseek-v4.1-flash 与 qwen3.7-plus）：
    // - 写话术（draft）：deepseek-v4.1-flash（1.0s，微信短句推拉感极自然）→ qwen3.7-plus（1.7s）
    // - 额度用尽（403/429）自动熔断并无感切换到下方魔搭 GLM-5.2 / Groq / 智谱
    for (const model of ["deepseek-v4.1-flash", "qwen3.7-plus"]) {
      targets.push({ url: dsUrl, model, key: env.DASHSCOPE_API_KEY, tier: cleanTier });
    }
  }
  if (env.MODELSCOPE_API_KEY) {
    const msUrl = new URL(MODELSCOPE_UPSTREAM_URL);
    // 魔搭社区每日 ~500 次免费旗舰备援（接在阿里云百炼之后，大幅延长可用天数）：
    // ZhipuAI/GLM-5.2（2.1s）→ Qwen3.5-397B-A17B（397B 满血旗舰）→ Qwen4-35B-A3B（1.0s）
    for (const model of ["ZhipuAI/GLM-5.2", "Qwen/Qwen3.5-397B-A17B", "Qwen/Qwen4-35B-A3B"]) {
      targets.push({ url: msUrl, model, key: env.MODELSCOPE_API_KEY, tier: cleanTier });
    }
  }
  if (env.DEEPSEEK_API_KEY) {
    targets.push({
      url: new URL(DEEPSEEK_UPSTREAM_URL),
      model: env.DEEPSEEK_MODEL || "deepseek-chat",
      key: env.DEEPSEEK_API_KEY,
    });
  }
  if (env.OPENROUTER_API_KEY) {
    targets.push({
      url: new URL(OPENROUTER_UPSTREAM_URL),
      model: env.OPENROUTER_MODEL || "deepseek/deepseek-chat-v3-0324",
      key: env.OPENROUTER_API_KEY,
    });
  }
  if (env.ARK_API_KEY) {
    const arkUrl = new URL(ARK_UPSTREAM_URL);
    // 实测 5 模型 × 6 场景盲测：
    // - 写话术（draft）首选 doubao-seed-character（平均 2.9s，真人微信短句口语最自然、人机味最轻）
    // - 二审精修与问教练（critic / ask）首选 deepseek-v4-pro（逻辑与策略定力最稳）
    const arkModels =
      cleanTier === "critic"
        ? [
            env.ARK_CRITIC_MODEL || env.ARK_MODEL || "deepseek-v4-pro-ga-260813",
            "doubao-seed-character-260628",
            "glm-5-4-261123",
            "deepseek-v4-flash-ga-260731",
          ]
        : [
            env.ARK_DRAFT_MODEL || env.ARK_MODEL || "doubao-seed-character-260628",
            "deepseek-v4-pro-ga-260813",
            "glm-5-4-261123",
            "deepseek-v4-flash-ga-260731",
          ];
    for (const model of [...new Set(arkModels.filter(Boolean))]) {
      targets.push({ url: arkUrl, model, key: env.ARK_API_KEY, tier: cleanTier });
    }
  }

  if (env.UPSTREAM_URL) {
    let url;
    try {
      url = new URL(env.UPSTREAM_URL);
      if (env.UPSTREAM_KEY) {
        const primary = env.UPSTREAM_MODEL || HOSTED_MODEL;
        const extra = url.hostname === "open.bigmodel.cn" ? HOSTED_FALLBACK_MODELS : [];
        const models = [...new Set([primary, ...extra].filter(Boolean))];
        for (const model of models) targets.push({ url, model, key: env.UPSTREAM_KEY });
        return targets;
      }
    } catch {
      /* UPSTREAM_URL 非法时继续走默认托管列表 */
    }
  }

  if (env.GROQ_API_KEY) {
    const groqUrl = new URL(GROQ_UPSTREAM_URL);
    // 实测对比：Qwen3.8-27b (none) 中文 Mikey 语感明显胜出，gpt-oss-120b 速度极快作为无缝备援
    targets.push({ url: groqUrl, model: "qwen/qwen3.8-27b", key: env.GROQ_API_KEY, reasoning: "none", tier: cleanTier });
    targets.push({ url: groqUrl, model: "openai/gpt-oss-120b", key: env.GROQ_API_KEY, reasoning: "low", tier: cleanTier });
  }
  if (env.UPSTREAM_KEY) {
    const zhipuUrl = new URL(HOSTED_UPSTREAM_URL);
    const models = [...new Set([env.UPSTREAM_MODEL || HOSTED_MODEL, ...HOSTED_FALLBACK_MODELS].filter(Boolean))];
    for (const model of models) {
      targets.push({ url: zhipuUrl, model, key: env.UPSTREAM_KEY, tier: cleanTier });
    }
  }
  return targets;
}

/** 按目标厂商与模型能力规范化托管请求体 */
function prepareHostedBody(basePayload, model, targetUrl, reasoning, tier = "draft") {
  const copy = { ...basePayload, model };
  const wantThinking = copy.enable_thinking === true;
  if (targetUrl.hostname === "api.groq.com") {
    delete copy.thinking;
    delete copy.enable_thinking;
    delete copy.thinking_budget;
    if (/qwen3/i.test(model)) {
      copy.reasoning_effort = reasoning || "none";
      // Groq 免费档 qwen3.8-27b：draft 限 520、critic/arbiter 限 650 保证 14 维 JSON 不被截断
      const cap = tier === "critic" ? 650 : 520;
      copy.max_tokens = Math.min(Number(copy.max_tokens) || cap, cap);
    } else if (/gpt-oss/i.test(model)) {
      copy.reasoning_effort = reasoning || "low";
      copy.max_tokens = Math.max(Number(copy.max_tokens) || 0, 1400);
    } else {
      delete copy.reasoning_effort;
    }
  } else if (targetUrl.hostname === "dashscope.aliyuncs.com") {
    delete copy.thinking;
    delete copy.reasoning_effort;
    if (copy.enable_thinking === undefined) copy.enable_thinking = false;
    if (!copy.enable_thinking) {
      delete copy.thinking_budget;
    } else if (copy.thinking_budget !== undefined) {
      copy.thinking_budget = Math.max(128, Math.min(1200, Number(copy.thinking_budget) || 300));
    }
  } else if (targetUrl.hostname === "api-inference.modelscope.cn") {
    // ModelScope 不支持 thinking_budget：短预算轻思考（<=400）在降级到 ModelScope 时自动关闭，避免无上限思考卡 40s
    const budget = Number(copy.thinking_budget || 0);
    delete copy.thinking;
    delete copy.reasoning_effort;
    delete copy.thinking_budget;
    if (copy.enable_thinking === undefined || (wantThinking && budget > 0 && budget <= 400)) {
      copy.enable_thinking = false;
    }
  } else if (targetUrl.hostname === "open.bigmodel.cn") {
    delete copy.reasoning_effort;
    delete copy.enable_thinking;
    delete copy.thinking_budget;
    if (/^glm-4\.[5-9]|^glm-5/i.test(model)) {
      if (copy.thinking === undefined) copy.thinking = { type: wantThinking ? "enabled" : "disabled" };
    } else {
      delete copy.thinking;
    }
  } else if (targetUrl.hostname === "ark.cn-beijing.volces.com") {
    delete copy.reasoning_effort;
    delete copy.enable_thinking;
    delete copy.thinking_budget;
    if (copy.thinking === undefined) copy.thinking = { type: wantThinking ? "enabled" : "disabled" };
  } else {
    delete copy.thinking;
    delete copy.enable_thinking;
    delete copy.thinking_budget;
    delete copy.reasoning_effort;
  }
  return JSON.stringify(copy);
}

/** 构造上游请求头（仅对 OpenCode 网关附加 Origin/Referer/session） */
function buildUpstreamHeaders(targetUrl, key, request) {
  const headers = {
    "Content-Type": "application/json",
    Accept: "application/json",
    "User-Agent": UPSTREAM_UA,
  };
  if (key) headers.Authorization = `Bearer ${key}`;
  if (targetUrl.hostname === "opencode.ai") {
    headers.Origin = "https://opencode.ai";
    headers.Referer = "https://opencode.ai/";
    headers["x-opencode-session"] = request.headers.get("x-relay-session") || crypto.randomUUID();
  }
  return headers;
}

/** 按目标列表依次请求上游；遇限流/欠费/鉴权/超载/模型不可用或网络异常时自动切换下一目标（专属节点离线自动 90s 短冷却并毫秒级切回公有云主力，账号级 401/402/403 熔断同主机 5 分钟） */
const HOST_COOLDOWN_UNTIL = new Map();
async function fetchUpstream(targets, request, basePayload, rawBody, tier = "draft", attempts) {
  let usedModel = targets[0]?.model || "";
  const nowMs = Date.now();
  const deadHosts = new Set();
  for (const [h, until] of HOST_COOLDOWN_UNTIL.entries()) {
    if (until > nowMs) deadHosts.add(h);
    else HOST_COOLDOWN_UNTIL.delete(h);
  }
  // 如果所有目标主机都在冷却中，清空冷却强制探测一次（方便充值或重启后立即恢复）
  const anyAlive = targets.some((x) => !deadHosts.has(x.url.hostname));
  if (!anyAlive) deadHosts.clear();

  for (let i = 0; i < targets.length; i++) {
    const t = targets[i];
    if (deadHosts.has(t.url.hostname)) continue;
    if (t.model) usedModel = t.model;
    const headers = buildUpstreamHeaders(t.url, t.key, request);
    const reqBody = basePayload && t.model
      ? prepareHostedBody(basePayload, t.model, t.url, t.reasoning, t.tier || tier)
      : rawBody;
    const providerTag = t.isCustom ? "custom" : undefined;
    const timeoutMs = t.timeoutMs || UPSTREAM_TIMEOUT_MS;
    let upstream;
    const started = Date.now();
    try {
      upstream = await fetch(t.url.toString(), {
        method: "POST",
        headers,
        body: reqBody,
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch {
      attempts?.push({ host: t.url.hostname, ...(providerTag ? { provider: providerTag } : {}), status: 0, ms: Date.now() - started });
      if (t.isCustom) {
        deadHosts.add(t.url.hostname);
        HOST_COOLDOWN_UNTIL.set(t.url.hostname, Date.now() + CUSTOM_LLM_COOLDOWN_MS);
      }
      const hasMore = targets.slice(i + 1).some((x) => !deadHosts.has(x.url.hostname));
      if (hasMore) continue;
      return { upstream: null, usedModel, usedFallback: i > 0, usedCustom: Boolean(t.isCustom) };
    }
    attempts?.push({ host: t.url.hostname, ...(providerTag ? { provider: providerTag } : {}), status: upstream.status, ms: Date.now() - started });
    if (upstream.ok) return { upstream, usedModel, usedFallback: i > 0, usedCustom: Boolean(t.isCustom) };

    let isBilling400 = false;
    if (upstream.status === 400) {
      try {
        const peek = (await upstream.clone().text()).slice(0, 320);
        isBilling400 = /overdue|arrearage|payment|insufficient|quota|good standing|balance/i.test(peek);
      } catch {
        /* 忽略正文读取异常 */
      }
    }
    const isAccountDead = upstream.status === 401 || upstream.status === 402 || upstream.status === 403 || isBilling400;
    const isCustomDown = Boolean(t.isCustom) && (isAccountDead || upstream.status === 404 || upstream.status >= 500);
    if (isCustomDown) {
      deadHosts.add(t.url.hostname);
      HOST_COOLDOWN_UNTIL.set(t.url.hostname, Date.now() + CUSTOM_LLM_COOLDOWN_MS);
    } else if (isAccountDead) {
      deadHosts.add(t.url.hostname);
      HOST_COOLDOWN_UNTIL.set(t.url.hostname, Date.now() + 5 * 60 * 1000);
    }
    const next = targets.slice(i + 1).find((x) => !deadHosts.has(x.url.hostname));
    const retryable =
      Boolean(next) &&
      (isAccountDead ||
        upstream.status === 429 ||
        upstream.status === 413 ||
        upstream.status === 404 ||
        (upstream.status === 400 && next.model !== t.model) ||
        upstream.status >= 500);
    if (retryable) {
      try {
        await upstream.body?.cancel();
      } catch {
        /* 忽略流关闭异常，继续切换备用目标 */
      }
      continue;
    }
    return { upstream, usedModel, usedFallback: i > 0, usedCustom: Boolean(t.isCustom) };
  }
  return { upstream: null, usedModel, usedFallback: false, usedCustom: false };
}

// 上游的 WAF 会把非浏览器 UA 当爬虫（实测 banju-web/1.0 直接 400 空 body，
// 换成浏览器 UA 就是 200）。Worker 出口也躲不掉，所以统一用浏览器 UA。
const UPSTREAM_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
  "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "content-type, authorization, x-relay-target, x-relay-key, x-relay-session, x-banju-device, x-banju-token, x-banju-round, x-banju-tier, x-admin-key",
  "Access-Control-Allow-Methods": "GET, POST, PATCH, DELETE, OPTIONS",
  "Access-Control-Expose-Headers": "x-banju-used, x-banju-limit, x-banju-plan, x-banju-model, x-banju-model-custom, x-banju-model-fallback",
  "Access-Control-Max-Age": "86400",
};

function json(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { ...CORS, "Content-Type": "application/json; charset=utf-8" },
  });
}

function todayUTC() {
  return new Date().toISOString().slice(0, 10);
}

/**
 * 续期：从「现在」和「原到期时间」里取更晚的那个，再加天数。
 *
 * 以前的 PATCH 是 expires_at = now + days，等于每次都从今天重新算 30 天，
 * 连点几次也还是 30 天——这就是后台「只能加 30 天」的根因。
 */
function nextExpiry(cur, addDays, now) {
  const base = Math.max(now, Number(cur) || 0);
  return base + Math.floor(Number(addDays) || 0) * 86400;
}

function randToken() {
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  const hex = [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
  return "bj_" + hex;
}

export default {
  async scheduled({ scheduledTime }, env) {
    if (!env.DB) return;
    // 图片缓存以秒计，扣额去重记录以毫秒计。保留最近 30 天的轮次供旧卡重试。
    for (const [table, column, cutoff] of [
      ["vision_cache", "created_at", Math.floor(scheduledTime / 1000) - VISION_TTL],
      ["rounds", "at", scheduledTime - 30 * 86400000],
    ]) {
      if (!await env.DB.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").bind(table).first()) continue;
      await env.DB.prepare(`CREATE INDEX IF NOT EXISTS ${table}_expiry ON ${table}(${column})`).run();
      await env.DB.prepare(`DELETE FROM ${table} WHERE rowid IN (SELECT rowid FROM ${table} WHERE ${column} < ? ORDER BY ${column} LIMIT 1000)`).bind(cutoff).run();
    }
  },

  async fetch(request, env, ctx) {
    try {
      return await route(request, env, ctx);
    } catch (e) {
      await logError(env, request, e, "unhandled");
      return json({ error: "服务器内部错误，已经记录" }, 500);
    }
  },
};

const ADMIN_ALLOWED_ORIGINS = new Set([
  "https://banju.example.com",
  "https://www.banju.example.com",
  "https://banju.pages.dev",
  "http://127.0.0.1:8799",
  "http://localhost:5173",
]);

function adminCorsFor(request) {
  const origin = request.headers.get("origin") || "";
  const allow = ADMIN_ALLOWED_ORIGINS.has(origin) ? origin : "https://banju.example.com";
  return {
    "Access-Control-Allow-Origin": allow,
    "Access-Control-Allow-Headers": "content-type, x-admin-key",
    "Access-Control-Allow-Methods": "GET, POST, PATCH, DELETE, OPTIONS",
    "Access-Control-Max-Age": "600",
    "Vary": "Origin",
  };
}

function wrapAdminResponse(request, res) {
  const headers = new Headers(res.headers);
  for (const [k, v] of Object.entries(adminCorsFor(request))) headers.set(k, v);
  headers.set("Cache-Control", "no-store, private");
  headers.set("X-Content-Type-Options", "nosniff");
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}

async function safeEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || !a || !b) return false;
  const enc = new TextEncoder();
  const [ha, hb] = await Promise.all([
    crypto.subtle.digest("SHA-256", enc.encode(a)),
    crypto.subtle.digest("SHA-256", enc.encode(b)),
  ]);
  const ba = new Uint8Array(ha);
  const bb = new Uint8Array(hb);
  let diff = 0;
  for (let i = 0; i < ba.length; i++) diff |= ba[i] ^ bb[i];
  return diff === 0;
}

let adminFailTableReady = false;
async function ensureAdminFailTable(env) {
  if (adminFailTableReady || !env.DB) return;
  await env.DB.prepare(
    "CREATE TABLE IF NOT EXISTS admin_auth_fail (" +
      "ip TEXT PRIMARY KEY, " +
      "fails INTEGER NOT NULL, " +
      "first_fail INTEGER NOT NULL, " +
      "locked_until INTEGER NOT NULL" +
      ")",
  ).run();
  adminFailTableReady = true;
}

function cleanAdminSlug(env) {
  return String(env.ADMIN_PATH || "").trim().replace(/^\/+|\/+$/g, "");
}

function adminHtmlResponse() {
  return new Response(ADMIN_HTML, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store, private",
      "X-Robots-Tag": "noindex, nofollow, noarchive",
      "X-Frame-Options": "DENY",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      "Content-Security-Policy":
        "default-src 'self'; script-src 'unsafe-inline' https://static.cloudflareinsights.com; style-src 'unsafe-inline'; connect-src 'self' https://cloudflareinsights.com; frame-ancestors 'none'",
    },
  });
}

async function route(request, env, ctx) {
    const url = new URL(request.url);
    const adminSlug = cleanAdminSlug(env);
    const isAdminApiPath =
      url.pathname.startsWith("/api/admin/") ||
      (adminSlug && url.pathname.startsWith("/" + adminSlug + "/api/"));

    if (request.method === "OPTIONS") {
      if (isAdminApiPath) {
        return new Response(null, { status: 204, headers: adminCorsFor(request) });
      }
      return new Response(null, { status: 204, headers: CORS });
    }

    // 隐藏管理后台入口：仅通过 ADMIN_PATH secret 暴露，公开 /admin 一律返回 404
    if (adminSlug && (url.pathname === "/" + adminSlug || url.pathname === "/" + adminSlug + "/")) {
      return adminHtmlResponse();
    }
    if (adminSlug && url.pathname.startsWith("/" + adminSlug + "/api/")) {
      const sub = url.pathname.slice(adminSlug.length + 6);
      return wrapAdminResponse(request, await admin(request, env, url, sub));
    }

    // ---- 账号：注册 / 验证 / 登录 / 忘记密码 ----
    // 账号页已经并进产品本体：老链接直接把人送过去（保留 ?reset= 这类参数）
    if (url.pathname === "/account" || url.pathname === "/account/") {
      const site = (env.SITE_URL || "https://banju.example.com").replace(/\/+$/, "");
      return Response.redirect(site + "/" + (url.search || ""), 302);
    }
    if (url.pathname === "/api/auth/code" && request.method === "POST") return requestCode(request, env);
    if (url.pathname === "/api/auth/code/verify" && request.method === "POST") return verifyCode(request, env);
    // 邀请码：填完先问一句「这码还能用吗」，不消耗
    if (url.pathname === "/api/auth/invite" && request.method === "POST") return inviteCheck(request, env);
    if (url.pathname === "/api/auth/register" && request.method === "POST") return register(request, env);
    if (url.pathname === "/api/auth/verify") return verifyEmail(request, env, url);
    if (url.pathname === "/api/auth/login" && request.method === "POST") return login(request, env);
    if (url.pathname === "/api/auth/forgot" && request.method === "POST") return forgot(request, env);
    if (url.pathname === "/api/auth/reset" && request.method === "POST") return reset(request, env);
    if (url.pathname === "/api/auth/me") return authMe(request, env);
    if (url.pathname === "/api/auth/logout" && request.method === "POST") return logout(request, env);

    // 健康检查：不需要鉴权，用来探活 / 监控
    if (url.pathname === "/api/health") return json(await health(env));

    // 前端拿公开配置（Turnstile site key 必须公开）
    if (url.pathname === "/api/config") {
      return json({
        turnstile_site_key: env.TURNSTILE_SITE_KEY || "",
        version: env.VERSION || "dev",
      });
    }

    if (url.pathname === "/api/relay") return relay(request, env, ctx);
    if (url.pathname === "/api/ask") return ask(request, env, ctx);
    if (url.pathname === "/api/vision") return handleVision(request, env);
    if (url.pathname === "/api/distill") {
      return handleDistill(request, env, ctx, { hostedTargetsFor, fetchUpstream, recordProviderAttempts, json });
    }
    if (url.pathname === "/api/report") {
      return handleReport(request, env, ctx, { hostedTargetsFor, fetchUpstream, recordProviderAttempts, json });
    }
    if (url.pathname === "/api/spar") {
      return handleSpar(request, env, ctx, { hostedTargetsFor, fetchUpstream, recordProviderAttempts, json });
    }
    if (url.pathname === "/api/internal/kb-scores" && request.method === "GET") return kbWinScores(request, env);
    if (url.pathname === "/api/me") return me(request, env);

    // 反馈：前端点「准 / 不准 / 复制 / 换一批 / 问教练」时上报一条
    // 默认不带原文（见 feedback.js 顶部口径），带 samples=true 才存原话
    if (url.pathname === "/api/feedback" && request.method === "POST") {
      return feedback(request, env);
    }

    // 用户自愿匿名贡献脱敏对话样本（严格 Opt-In + 双重 PII 脱敏）
    if (url.pathname === "/api/contribute" && request.method === "POST") {
      return submitSample(request, env);
    }

    // 用户意见反馈工单 & 公开客服配置
    if (url.pathname === "/api/ticket" && request.method === "POST") {
      return submitTicket(request, env);
    }
    if (url.pathname === "/api/support-config" && request.method === "GET") {
      return publicSupportConfig(env);
    }

    // ---- 会员 / 充值 ----
    if (url.pathname === "/api/plans") return billingPlans(request, env);
    if (url.pathname === "/api/order" && request.method === "POST") return createOrder(request, env);
    if (url.pathname === "/api/order") return orderStatus(request, env, url);
    if (url.pathname === "/api/redeem" && request.method === "POST") return redeem(request, env);
    if (url.pathname.startsWith("/api/admin/")) {
      return wrapAdminResponse(request, await admin(request, env, url, url.pathname.replace("/api/admin/", "")));
    }

    return json({ error: "not found" }, 404);
}

/* ------------------------------------------------------------------ 转发 */

// 单次请求体上限：模型请求一般几十 KB，200 KB 已经非常宽松
const MAX_BODY_BYTES = 384 * 1024;
// 上游响应上限：正常补全几百 KB 以内，超过直接拒（防被拿来当下载代理）
const MAX_UPSTREAM_BYTES = 512 * 1024;
const UPSTREAM_TIMEOUT_MS = 120 * 1000;

async function relay(request, env, ctx) {
  if (request.method !== "POST") return json({ error: "只支持 POST" }, 405);

  // 请求体大小：先看 Content-Length，读进来后再量一次
  const cl = Number(request.headers.get("content-length") || "0");
  if (cl > MAX_BODY_BYTES) return json({ error: "请求体太大" }, 413);
  const bodyText = await request.text();
  if (bodyText.length > MAX_BODY_BYTES) return json({ error: "请求体太大" }, 413);

  // ---- 身份与 Key ----
  const code = (request.headers.get("x-banju-token") || "").trim();
  const device = (request.headers.get("x-banju-device") || "anonymous").slice(0, 64);
  const day = todayUTC();

  let user = null;
  if (code) {
    user = await env.DB.prepare("SELECT * FROM users WHERE token = ?").bind(code).first();
    if (!user) return json({ error: "账号码无效" }, 401);
    if (user.disabled) return json({ error: "这个账号已停用" }, 403);
  }

  // 服务器兜底 Key 只给登录账号用：游客想转发热门厂商必须自带 x-relay-key，
  // 否则任何人拿一个伪造的 device 就能刷我们的 UPSTREAM_KEY 烧钱
  const headerKey = (request.headers.get("x-relay-key") || "").trim();
  const hosted = !headerKey;
  const demoKey = (request.headers.get("x-banju-demo-key") || "").trim();
  const isInternalDemo = Boolean(demoKey && env.SEARCH_KEY && demoKey === env.SEARCH_KEY);
  const tier = (request.headers.get("x-banju-tier") || "draft").trim();
  const hostedTargets = hosted && (user || isInternalDemo) ? hostedTargetsFor(env, tier, isInternalDemo) : [];
  if (hosted && !hostedTargets.length) {
    return json(
      { error: user ? "缺少 Key" : "游客需要自带 Key（x-relay-key）" },
      user ? 401 : 402,
    );
  }

  // ---- 目标地址与模型 ----
  //
  // 两条路：
  //   hosted  —— 用我们的兜底 Key（用户在用「我们服务端的 API」）：
  //              目标地址和模型都由服务端定，客户端不给选择，手改请求也换不掉。
  //   byok    —— 用户自带 Key：他自己挑厂商和模型，这里只做转发与白名单校验。
  let targets = [];
  let outBody = bodyText;
  let hostedPayload = null;
  if (hosted) {
    targets = hostedTargets;
    try {
      const payload = JSON.parse(bodyText);
      if (payload && typeof payload === "object") {
        hostedPayload = payload;
        outBody = prepareHostedBody(payload, targets[0].model, targets[0].url, targets[0].reasoning, targets[0].tier || tier);
      }
    } catch {
      // 不是 JSON 就原样转发，上游自己会报错
    }
  } else {
    const target = request.headers.get("x-relay-target") || "";
    let targetUrl;
    try {
      targetUrl = new URL(target);
    } catch {
      return json({ error: "x-relay-target 不是合法地址" }, 400);
    }
    if (!ALLOWED_HOSTS.has(targetUrl.hostname)) {
      return json({ error: "不支持的厂商：" + targetUrl.hostname }, 400);
    }
    // 只转发 https：http 目标可能是内网探测（SSRF），一律不允许
    if (targetUrl.protocol !== "https:") {
      return json({ error: "只支持 https 目标" }, 400);
    }
    targets = [{ url: targetUrl, model: "", key: headerKey }];
  }

  // ---- 额度（原子预留，先占后转发，失败退款）----
  // 内部通道分池：
  // 1) L2 语义仲裁（tier === "arbiter"）独立额度池（默认 5000 次/天），不与落地页试玩互抢；
  // 2) 落地页试玩通道（由 banju-api 严格按 IP+设备限 2 次/天），全局防刷上限 200 次/天。
  if (isInternalDemo) {
    const tl = tier.toLowerCase();
    // pin:* 是内部评测/对比专用定向通道，同样走独立 5000/天池，绝不挤占落地页试玩的 200/天
    if (tl === "arbiter" || tl === "arbiter_alt" || tl === "free_batch" || tl === "selector" || tl === "draft_alt" || tl.startsWith("pin:")) {
      const arbCap = await rateLimit(env, request, "arbiter_global", Number(env.ARBITER_GLOBAL_LIMIT || "5000"), 86400, "global");
      if (!arbCap.ok) return json({ error: "内部仲裁通道今日配额已达上限" }, 429);
    } else {
      const demoCap = await rateLimit(env, request, "demo_global", Number(env.DEMO_GLOBAL_LIMIT || "200"), 86400, "global");
      if (!demoCap.ok) return json({ error: "今日免费体验通道已满，登录后可继续使用" }, 429);
    }
  } else if (!user) {
    // 游客：IP 维度双层限——天上限 + 每分钟突发，伪造 device 绕不过这一层
    const ipDay = await rateLimit(env, request, "relay_ip", Number(env.RELAY_IP_LIMIT || "40"), 86400);
    if (!ipDay.ok) return json({ error: "这个网络的今日额度用完了，明天再来" }, 429);
    const ipBurst = await rateLimit(env, request, "relay_burst", Number(env.RELAY_IP_BURST || "10"), 60);
    if (!ipBurst.ok) return json({ error: "发得太快了，歇几秒再试" }, 429);
  }

  const limit = user ? effective(user).quota_daily : Number(env.MAX_PER_DAY || "20");

  // 一张判断卡可能连发 1-8 次（多角度 → 主回复 → 备选 → 补句）。
  // 客户端每张卡带一个 x-banju-round，这里按它幂等：同一张卡只在第一次扣额度。
  const round = (request.headers.get("x-banju-round") || "").slice(0, 64);

  let usedNow = 0;
  // 这一次到底有没有真的扣额度：额度按卡幂等，同一张卡第 2-8 次调用没扣，不能退
  let charged = true;
  if (isInternalDemo) {
    charged = false;
  } else if (user) {
    let firstOfRound = true;
    if (round) {
      try {
        await env.DB.prepare(
          "CREATE TABLE IF NOT EXISTS rounds(round_id TEXT PRIMARY KEY, user_id INTEGER, day TEXT, at INTEGER)",
        ).run();
        const ins = await env.DB.prepare(
          "INSERT OR IGNORE INTO rounds(round_id, user_id, day, at) VALUES(?,?,?,?)",
        ).bind(round, user.id, day, Date.now()).run();
        firstOfRound = !!ins.meta.changes;
      } catch {
        firstOfRound = true; // 建表/写入失败就退回按次扣，别把请求卡死
      }
    }
    charged = firstOfRound;
    await env.DB.prepare(
      "INSERT OR IGNORE INTO usage_user(day, user_id, n) VALUES(?,?,0)",
    ).bind(day, user.id).run();
    if (firstOfRound) {
      const upd = await env.DB.prepare(
        "UPDATE usage_user SET n = n + 1 WHERE day = ? AND user_id = ? AND n < ?",
      ).bind(day, user.id, limit).run();
      if (!upd.meta.changes) {
        // 这一轮第一次调用就没额度了：把刚占的 round 退掉，下次还能正常判
        if (round) {
          try {
            await env.DB.prepare("DELETE FROM rounds WHERE round_id = ?").bind(round).run();
          } catch {
            /* 退不掉就留着，明天按天清 */
          }
        }
        return json({ error: `今天的额度用完了（${limit} 次）`, limit }, 429);
      }
    }
    const row = await env.DB.prepare(
      "SELECT n FROM usage_user WHERE day = ? AND user_id = ?",
    ).bind(day, user.id).first();
    usedNow = row ? row.n : limit;
  } else {
    await env.DB.prepare(
      "INSERT OR IGNORE INTO usage(day, device, n) VALUES(?,?,0)",
    ).bind(day, device).run();
    const upd = await env.DB.prepare(
      "UPDATE usage SET n = n + 1 WHERE day = ? AND device = ? AND n < ?",
    ).bind(day, device, limit).run();
    if (!upd.meta.changes) return json({ error: `今天的额度用完了（${limit} 次）`, limit }, 429);
    const row = await env.DB.prepare(
      "SELECT n FROM usage WHERE day = ? AND device = ?",
    ).bind(day, device).first();
    usedNow = row ? row.n : limit;
  }

  // 退款：一次请求最多退一次；同一张卡后续调用 charged=false 不退。
  // 上游回了错误正文 / 空正文 / 超大正文，以前都算「已扣」，是审查指出的漏洞。
  let refunded = false;
  const refund = async () => {
    if (!charged || refunded) return;
    refunded = true;
    try {
      if (isInternalDemo) {
    charged = false;
  } else if (user) {
        await env.DB.prepare("UPDATE usage_user SET n = MAX(0, n - 1) WHERE day = ? AND user_id = ?")
          .bind(day, user.id).run();
        if (round) await env.DB.prepare("DELETE FROM rounds WHERE round_id = ?").bind(round).run();
      } else {
        await env.DB.prepare("UPDATE usage SET n = MAX(0, n - 1) WHERE day = ? AND device = ?")
          .bind(day, device).run();
      }
    } catch {
      /* 退款失败不挡主流程，额度次日按天清 */
    }
  };

  // 这次是不是流式：客户端要首句快，就把上游的 SSE 原样管道出去。
  // 注意流式不能再读 upstream.text()（会把整段吞掉），所以后面的尺寸检查要绕开。
  let wantsStream = false;
  if (hostedPayload) {
    wantsStream = hostedPayload.stream === true;
  } else {
    try {
      const probe = JSON.parse(outBody);
      wantsStream = !!(probe && probe.stream === true);
    } catch {
      wantsStream = false;
    }
  }

  // ---- 转发 ----
  const attempts = hosted && ctx ? [] : undefined;
  const { upstream, usedModel, usedFallback, usedCustom } = await fetchUpstream(targets, request, hosted ? hostedPayload : null, outBody, tier, attempts);
  if (attempts?.length) ctx.waitUntil(recordProviderAttempts(env, attempts));
  const modelHeaders = hosted ? {
    "x-banju-model": usedModel || targets[0]?.model || HOSTED_MODEL,
    "x-banju-model-fallback": usedFallback || HOSTED_FALLBACK_MODELS.includes(usedModel) ? "1" : "0",
    "x-banju-model-custom": usedCustom ? "1" : "0",
  } : {};
  if (!upstream) {
    // 连不上/超时：这次请求根本没到模型
    await refund();
    return json({ error: "连不上模型服务，稍后再试" }, 502);
  }

  // 流式成功：直接把上游 body 管道给客户端（不落库、不量大小）
  if (wantsStream && upstream.ok && upstream.body) {
    return new Response(upstream.body, {
      status: 200,
      headers: {
        ...CORS,
        "Content-Type": upstream.headers.get("content-type") || "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache",
        "x-banju-used": String(usedNow),
        "x-banju-limit": String(limit),
        "x-banju-plan": user ? effective(user).plan : "guest",
        ...modelHeaders,
      },
    });
  }

  // 上游响应大小：内容长度头先挡一道，读出来再量一道
  const ucl = Number(upstream.headers.get("content-length") || "0");
  if (ucl > MAX_UPSTREAM_BYTES) {
    await refund();
    return json({ error: "上游响应太大" }, 502);
  }
  const body = await upstream.text();
  if (body.length > MAX_UPSTREAM_BYTES) {
    await refund();
    return json({ error: "上游响应太大" }, 502);
  }

  // 上游 4xx 且一个字都没回：把上游的状态与关键响应头带回去，
  // 否则前台只能看到「400」，分不清是我们拒了还是厂商的 WAF 拒了。
  if (!upstream.ok && !body) {
    const pick = {};
    for (const k of ["server", "content-type", "cf-mitigated", "cf-ray", "x-request-id", "content-length"]) {
      const v = upstream.headers.get(k);
      if (v) pick[k] = v;
    }
    await refund();
    return json(
      {
        error: user && hosted ? "我们的模型服务暂时不可用，稍后再试" : "厂商拒绝了这次请求",
        upstream_status: upstream.status,
        upstream_headers: pick,
      },
      502,
    );
  }

  if (!upstream.ok) {
    // 上游回了实打实的错误（限流、欠费、内容审核、模型不存在…）：这次没有可用产出
    await refund();
    if (/overdue balance|insufficient|quota|billing|payment/i.test(body)) {
      return json({ error: "模型通道暂时繁忙，请稍后再试（这次没扣次数）" }, 503);
    }
  }

  return new Response(body, {
    status: upstream.status,
    headers: {
      ...CORS,
      "Content-Type": upstream.headers.get("content-type") || "application/json",
      "x-banju-used": String(usedNow),
      "x-banju-limit": String(limit),
      "x-banju-plan": user ? effective(user).plan : "guest",
      ...modelHeaders,
    },
  });
}

/* -------------------------------------------------------------- 问答教练 */

const COACH_CLICHES = /喝(?:点|杯|口|些)?(?:温水|热水)|早点(?:睡|休息)|身体在报警|胖瘦先不评价|我能理解你的感受|你的感受很重要|情绪价值|这波不亏|狠狠共情|值得被好好对待|先照顾好自己的感受|允许自己脆弱|听着像被.{0,6}拖住|胆子不小|嫌他无聊|第一个想起我|好东西.{0,6}人也是|替你受罪|深呼吸|当撒娇收了|挑人才是|先不急着高兴|高兴先存着|你是[ieIE]人吧|嗯得这么|我点评一下|改天你定|我配合|先聊着|真到那天再说|找个平价的|我(?:可|真|绝对)?(?:不会?|没(?:有)?).{0,12}(?:开玩笑|笑话你|笑你|嫌你|嫌弃你|觉得你胖)/u;

function coachReply(text) {
  const scripts = [];
  const sections = { 局势: [], 下一步: [], 避坑: [] };
  let section;
  let structured = false;
  const pushScript = (body) => {
    const split = /^([^|｜]+)[|｜](.+)$/u.exec(body);
    if (!split || scripts.length >= 3) return;
    const angle = split[1].trim().slice(0, 12);
    const candidate = split[2].trim().replace(/^[「『“"']+|[」』”"']+$/gu, "").trim().replace(/[。．.]+$/u, "").trimEnd();
    const length = [...candidate].length;
    if (!angle || length < 5 || length > 24 || COACH_CLICHES.test(candidate) || /[。．.]/u.test(candidate)) return;
    const questions = [...candidate.matchAll(/[?？]/gu)];
    if (questions.length > 1 || (questions.length === 1 && !/[?？]$/u.test(candidate))) return;
    if (scripts.some((script) => script.text === candidate || script.angle === angle)) return;
    scripts.push({ angle, text: candidate });
  };
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim().replace(/^(?:[-*•]\s+|\d+[.、]\s*)/, "");
    const label = /^【(局势|可发|下一步|避坑)】\s*[:：]?\s*(.*)$/u.exec(line);
    if (!label) {
      if (section === "可发" && line) pushScript(line);
      else if (section && line) sections[section].push(line);
      continue;
    }
    structured = true;
    section = label[1];
    if (section === "可发") {
      if (label[2]) pushScript(label[2]);
    } else if (label[2]) {
      sections[section].push(label[2]);
    }
  }
  if (!structured) return { answer: text };
  if (scripts.length === 1) scripts.length = 0;
  const advice = sections.局势.join("\n");
  const next_step = sections.下一步.join("\n");
  const avoid = sections.避坑.join("\n");
  const answer = [
    advice && "局势：" + advice,
    scripts.length && "可发\n" + scripts.map(({ angle, text }) => angle + "｜" + text).join("\n"),
    next_step && "下一步：" + next_step,
    avoid && "避坑：" + avoid,
  ].filter(Boolean).join("\n\n") || "这次没生成可直接发的短句，可以换个问法。";
  return { answer, advice, scripts, next_step, avoid };
}

/**
 * /api/ask —— 问答教练：把用户的疑问 + 最近聊天 + 知识库命中拼成教练提示词，
 * 走服务端 Key 生成答案。必须登录（判断不花钱，教练要花服务端的模型 Key），
 * 与话术共用「今天 N 次」的池子。知识库检索在引擎 Worker 的 /api/search。
 */
async function ask(request, env, ctx) {
  if (request.method !== "POST") return json({ error: "只支持 POST" }, 405);

  const cl = Number(request.headers.get("content-length") || "0");
  if (cl > MAX_BODY_BYTES) return json({ error: "请求体太大" }, 413);
  const bodyText = await request.text();
  if (bodyText.length > MAX_BODY_BYTES) return json({ error: "请求体太大" }, 413);

  const code = (request.headers.get("x-banju-token") || "").trim();
  if (!code) return json({ error: "问答需要登录账号（注册即试用 7 天，每天 15 次）" }, 402);
  const user = await env.DB.prepare("SELECT * FROM users WHERE token = ?").bind(code).first();
  if (!user) return json({ error: "账号码无效" }, 401);
  if (user.disabled) return json({ error: "这个账号已停用" }, 403);

  let payload = {};
  try {
    payload = JSON.parse(bodyText);
  } catch {
    return json({ error: "body 不是 JSON" }, 400);
  }
  const question = String(payload.question ?? "").trim();
  if (!question) return json({ error: "缺少 question" }, 400);
  if ([...question].length > 500) return json({ error: "问题太长（上限 500 字）" }, 400);
  // 半句 4.0：教练上下文由 24 句扩至 60 句（单条上限 500 字），支持整场长对话深度复盘
  const context = (Array.isArray(payload.context) ? payload.context : [])
    .slice(-60)
    .map((x) => String(x).slice(0, 500));
  const refs = String(payload.refs ?? "").slice(0, 4000);
  const clip = (value, max) => typeof value === "string" ? value.trim().slice(0, max) : "";
  const memoryFields = {
    name: "称呼", age: "年龄", profile: "备注", stage: "关系阶段", goal: "本阶段推进目标", met: "认识方式",
    mbti: "MBTI", likes: "偏好", taboo: "禁忌", zodiac: "星座",
    distill_summary: "动态画像", schedule: "工作作息", soft_spots: "情绪软肋与吃哪套",
    style_summary: "对她实测有效风格", promises: "未兑现约定", lessons: "过往踩坑复盘",
  };
  const profile = Object.entries(memoryFields).map(([key, label]) => {
    const value = clip(payload.memory?.[key], 300);
    return value ? `${label}：${value}` : "";
  }).filter(Boolean);
  const persona = (Array.isArray(payload.persona?.tags) ? payload.persona.tags : [])
    .slice(0, 6).map((tag) => clip(tag, 28)).filter(Boolean);
  if (persona.length) profile.push(`性格观察${payload.persona.provisional ? "（暂定）" : ""}：${persona.join("、")}`);
  const facts = (Array.isArray(payload.facts) ? payload.facts : [])
    .slice(-16).map((fact) => clip(fact, 160)).filter(Boolean);
  const history = (Array.isArray(payload.history) ? payload.history : [])
    .slice(-6)
    .map((entry) => ({ question: clip(entry?.question, 400), answer: clip(entry?.answer, 1200) }))
    .filter((entry) => entry.question && entry.answer);

  const hostedTargets = hostedTargetsFor(env);
  if (!hostedTargets.length) {
    return json({ error: "服务端没有配置可用的模型服务" }, 500);
  }

  // ---- 额度：原子占额，失败退款（与 relay() 同一张表同一套路）----
  const day = todayUTC();
  const limit = effective(user).quota_daily;
  await env.DB.prepare(
    "INSERT OR IGNORE INTO usage_user(day, user_id, n) VALUES(?,?,0)",
  ).bind(day, user.id).run();
  const upd = await env.DB.prepare(
    "UPDATE usage_user SET n = n + 1 WHERE day = ? AND user_id = ? AND n < ?",
  ).bind(day, user.id, limit).run();
  if (!upd.meta.changes) return json({ error: `今天的额度用完了（${limit} 次）`, limit }, 429);
  const row = await env.DB.prepare(
    "SELECT n FROM usage_user WHERE day = ? AND user_id = ?",
  ).bind(day, user.id).first();
  let refunded = false;
  const usedNow = row ? row.n : limit;
  const refund = async () => {
    if (refunded) return;
    refunded = true;
    await env.DB.prepare("UPDATE usage_user SET n = MAX(0, n - 1) WHERE day = ? AND user_id = ?")
      .bind(day, user.id).run();
  };
  const generate = (emit) => generateCoach({
    request, env, ctx, user, limit, usedNow, refund, hostedTargets, emit,
    question, context, refs, clip, profile, facts, history,
  });
  if (payload.stream === true || request.headers.get("Accept")?.includes("text/event-stream")) {
    return coachEvents(generate, CORS, refund);
  }
  try {
    return await generate();
  } catch {
    await refund();
    return json({ error: "问答中断，请重试" }, 502);
  }
}

async function generateCoach({
  request, env, ctx, user, limit, usedNow, refund, hostedTargets, emit,
  question, context, refs, clip, profile, facts, history,
}) {

  // ---- 检索：优先通过 Service Binding 直连 banju-api 云端四库（K原则 + Playbook + 对话对 + 多轮实战战役棋谱 + 条件决策树）----
  // 不可用或超时自动 fail-open 退回本地语料检索，绝不阻塞问答。
  let hits = [];
  let pbHits = [];
  let pairHits = [];
  let caseHits = [];
  let decisionCards = [];
  let coachStages = [];
  let searchDigest = null;
  let searchBackend = "local_sparse";
  if (env.API && env.SEARCH_KEY) {
    const searchStarted = Date.now();
    let fallbackReason = "";
    try {
      const sr = await env.API.fetch("https://banju-api/api/search", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-search-key": env.SEARCH_KEY,
        },
        body: JSON.stringify({
          q: question,
          context: [...context.slice(-40), ...history.slice(-2).map((entry) => `上一轮教练问题：${entry.question}`.slice(0, 240))],
          k: 8, mode: "coach",
        }),
        signal: AbortSignal.timeout(2800),
      });
      if (sr.ok) {
        const sj = await sr.json().catch(() => null);
        if (sj && sj.ok) {
          hits = Array.isArray(sj.hits) ? sj.hits.slice(0, 8) : [];
          pbHits = Array.isArray(sj.pb_hits) ? sj.pb_hits.slice(0, 5) : [];
          pairHits = Array.isArray(sj.pair_hits) ? sj.pair_hits.slice(0, 6) : [];
          caseHits = Array.isArray(sj.case_hits) ? sj.case_hits.slice(0, 3) : [];
          decisionCards = Array.isArray(sj.decision_cards) ? sj.decision_cards.slice(0, 3) : [];
          coachStages = Array.isArray(sj.stages) ? sj.stages : [];
          if (sj.digest && typeof sj.digest === "object") searchDigest = sj.digest;
          searchBackend = String(sj.backend || "dense+rerank");
          if (searchBackend === "sparse") fallbackReason = "cloud_sparse";
        } else {
          fallbackReason = "invalid_response";
        }
      } else {
        fallbackReason = "http_" + sr.status;
      }
    } catch (err) {
      fallbackReason = err?.name === "TimeoutError" || err?.name === "AbortError" ? "timeout" : "unavailable";
    }
    if (fallbackReason) {
      console.warn("coach_search_fallback", { reason: fallbackReason, ms: Date.now() - searchStarted });
    }
  }
  if (!hits.length) {
    try {
      const res = knowledgeSearch(question, { k: 6 });
      hits = Array.isArray(res.hits) ? res.hits.slice(0, 6) : [];
    } catch {
      // 检索失败不挡问答：最多没有佐证，答案照给
    }
  }

  const refParts = [];
  if (decisionCards.length) {
    refParts.push(
      "【权威条件决策树（优先遵守，消除规则冲突）】\n" +
        decisionCards.map((d, i) => `${i + 1}. [${d.name}] ${d.rule}`).join("\n"),
    );
  }
  if (hits.length) {
    refParts.push("【核心原则】\n" + hits.map((h, i) => `${i + 1}. ${h.text}`).join("\n"));
  }
  if (pbHits.length) {
    refParts.push(
      "【实战打法】\n" +
        pbHits
          .map((p, i) => `${i + 1}. 场景：${p.when} → 做法：${p.do}${p.avoid ? `（避坑：${p.avoid}）` : ""}`)
          .join("\n"),
    );
  }
  if (pairHits.length) {
    refParts.push(
      "【真实对话应对手法参考】\n" +
        pairHits
          .slice(0, 5)
          .map((p, i) => `${i + 1}. 应对手法：${clip(p.tactic || p.angle, 40) || "按具体来回调整"}${p.stage ? `（${clip(p.stage, 12)}）` : ""}`)
          .join("\n"),
    );
  }
  if (caseHits.length) {
    refParts.push(
      "【完整多轮实战战役转折与心法（仅借鉴节奏，绝不套用无关剧情）】\n" +
        caseHits
          .slice(0, 3)
          .map((c, i) => {
            const tp = clip(c.turning_point, 60);
            const tk = clip(c.takeaway, 72);
            return `${i + 1}. ${tp ? `关键转折：${tp}｜` : ""}应对思路：${tk || "按当轮反馈调整节奏"}`;
          })
          .join("\n"),
    );
  }
  const refsBlock = refParts.join("\n\n");

  const system = [
    "你是半句 Prompt OS v6.0 的微信聊天与情感实战教练（Mikey 活人高框架 + 法医级局势洞察 + 真诚共情分寸 + 长对话棋谱复盘）。先结合时间间隔、双边投入比、前文伏笔与推进目标一针见血点透局势和关键转折，再按步骤给出可直接复制发送的活人微信短句和下两步组合拳。总计 380 字以内，说人话，彻底告别医生/心理咨询师/客服说教口气。",
    "按行输出：第一行【局势】点透她的真实状态、回复速度/投入走势与本步核心动作（若缺我方发言，主动提醒单边视角）。适合回复时给 2–3 行【可发】角度｜短句（三档角度明确拉开：如温暖安抚/抓词推拉/高框架平视/顺势定局）。行动写在【下一步】，必要时再写【避坑】。仅在对方明确严肃拒联（拉黑/别联系/报警）时才只收尾。",
    "每条【可发】正文以 6–20 字为主（绝不超 24 字），结尾无句号，用自然微信逗号或顺口短句：先抓她原话里的核心词，绕开路人自证/查户口/养生说教的第一反应，再往轻松反差、熟人暖心陪伴或笃定推进上拐弯，绝不把分析讲道理塞进回复正文。",
    "三大实战分寸：1) 她真的难受/焦虑/生病/委屈时，先稳稳接住情绪给熟人感踏实温暖依靠（短句走心让人松一口气，零科普零养生指令）；2) 她提有男朋友/有对象、废测、撒娇拉黑玩笑、面子矜持犹豫时，别劝用户直接放弃，给出高框架松弛、幽默推拉或低压力继续推进的实操选项；3) 若档案有「本阶段推进目标」或「对她实测有效风格」，优先围绕目标埋钩子并采纳她吃的那一路，日常小插曲和闺蜜局别硬约，可适度使用自然生活化小细节，不与已知档案矛盾即可。",
    "【条件决策树／核心原则／实战打法／真人对答语感参考／实战战役心法】只用来借鉴思路与节奏，严禁复述 K/PB/MP/C 编号或照抄原文，也绝不把案例里的无关剧情（如刚分手、借钱等）硬套到当前当事人头上。",
  ].join("\n");
  const digestLines = [];
  if (searchDigest?.radarLine) digestLines.push(`长程与时间量化雷达：${searchDigest.radarLine}`);
  if (Array.isArray(searchDigest?.openLoops) && searchDigest.openLoops.length) {
    digestLines.push(`前文未闭合伏笔（可优先回调）：${searchDigest.openLoops.slice(0, 5).join("；")}`);
  }
  const userPrompt = [
    `问题：${question}`,
    coachStages.length ? `判定参考阶段：${coachStages.join(" / ")}` : "",
    digestLines.length ? `【长程局势雷达】\n${digestLines.join("\n")}` : "",
    `【最近聊天（共 ${context.length} 句，旧→新）】\n${context.join("\n") || "（无）"}`,
    profile.length || facts.length ? `【关系档案】\n${[...profile, ...facts.map((fact) => "生活锚点：" + fact)].join("\n")}` : "",
    refs ? `本轮全息判断（仅供参考）：${refs}` : "",
    `知识库检索参考：\n${refsBlock || "（无）"}`,
  ].filter(Boolean).join("\n\n");

  // ---- 转发：地址、模型、Key 全部服务端定（半句 4.0 教练开放 700 思考预算，支撑 60 句整场棋谱复盘）----
  emit?.("status", { text: "思考中…" });
  const askPayload = {
    stream: Boolean(emit),
    model: hostedTargets[0].model,
    temperature: 0.55,
    max_tokens: 1800,
    enable_thinking: true,
    thinking_budget: 700,
    messages: [
      { role: "system", content: system },
      ...history.flatMap((entry) => [
        { role: "user", content: entry.question },
        { role: "assistant", content: entry.answer },
      ]),
      { role: "user", content: userPrompt },
    ],
  };

  const attempts = ctx ? [] : undefined;
  const { upstream } = await fetchUpstream(hostedTargets, request, askPayload, "", "draft", attempts);
  if (attempts?.length) ctx.waitUntil(recordProviderAttempts(env, attempts));
  if (!upstream) {
    await refund();
    return json({ error: "连不上模型服务，稍后再试（这次没扣次数）" }, 502);
  }

  const ucl = Number(upstream.headers.get("content-length") || "0");
  if (ucl > MAX_UPSTREAM_BYTES) {
    await refund();
    return json({ error: "上游响应太大" }, 502);
  }
  const streaming = upstream.ok && upstream.headers.get("content-type")?.includes("text/event-stream");
  const body = streaming ? "" : await upstream.text();
  if (body.length > MAX_UPSTREAM_BYTES) {
    await refund();
    return json({ error: "上游响应太大" }, 502);
  }

  if (!upstream.ok && !body) {
    await refund();
    const pick = {};
    for (const k of ["server", "content-type", "cf-mitigated", "cf-ray", "x-request-id", "content-length"]) {
      const v = upstream.headers.get(k);
      if (v) pick[k] = v;
    }
    return json(
      { error: "我们的模型服务暂时不可用，稍后再试", upstream_status: upstream.status, upstream_headers: pick },
      502,
    );
  }

  let answer = "";
  if (streaming) {
    answer = await readCoachStream(upstream, emit ?? (() => {}), MAX_UPSTREAM_BYTES);
  } else {
    try {
      const j = JSON.parse(body);
      answer = visibleAnswer(String(j.choices?.[0]?.message?.content ?? ""));
    } catch {
      if (!/^\s*(?:[\[{]|data:)/.test(body)) answer = visibleAnswer(body.slice(0, 2000));
    }
  }
  if (!upstream.ok) {
    await refund();
    let msg = answer;
    if (!msg) {
      try {
        const j = JSON.parse(body);
        msg = j.error?.message || j.error?.code || "";
      } catch {
        /* 保留空 */
      }
    }
    return json({ error: String(msg || `模型拒绝了这次请求（${upstream.status}）`), upstream_status: upstream.status }, 502);
  }
  if (!answer) {
    await refund();
    return json({ error: "模型回了空内容（这次没扣次数）" }, 502);
  }

  const tags = [...decisionCards.map((d) => ["决策树", d.name]), ...caseHits.map((c) => ["案例", c.title])]
    .flatMap(([kind, value]) => {
      const label = clip(value, 40).replace(/\s+/gu, " ");
      return label ? [kind + "·" + label] : [];
    });
  // 保留旧客户端消费的 answer 和 refs，新界面只显示参考摘要。
  return new Response(
    JSON.stringify({
      ok: true,
      ...coachReply(answer),
      refs: [
        ...decisionCards.map((d) => ({ id: d.id })),
        ...hits.map((h) => ({ id: h.id })),
        ...pbHits.map((p) => ({ id: p.id })),
        ...pairHits.map((p) => ({ id: p.id })),
        ...caseHits.map((c) => ({ id: c.id })),
      ],
      reference_summary: {
        counts: { decision: decisionCards.length, k: hits.length, pb: pbHits.length, pair: pairHits.length, case: caseHits.length },
        tags: [...new Set(tags)].slice(0, 4),
        stages: coachStages,
      },
      search_backend: searchBackend,
      stages: coachStages,
      used: usedNow,
      limit,
    }),
    {
    status: 200,
    headers: {
      ...CORS,
      "Content-Type": "application/json; charset=utf-8",
      "x-banju-used": String(usedNow),
      "x-banju-limit": String(limit),
      "x-banju-plan": effective(user).plan,
      "x-banju-model": env.UPSTREAM_MODEL || HOSTED_MODEL,
    },
  });
}

/* -------------------------------------------------------------- 用户自查 */

async function me(request, env) {
  const code = (request.headers.get("x-banju-token") || "").trim();
  if (!code) return json({ error: "缺少账号码" }, 401);
  const user = await env.DB.prepare("SELECT * FROM users WHERE token = ?").bind(code).first();
  if (!user) return json({ error: "账号码无效" }, 401);

  const day = todayUTC();
  const row = await env.DB.prepare(
    "SELECT n FROM usage_user WHERE day = ? AND user_id = ?",
  ).bind(day, user.id).first();

  const eff = effective(user);
  return json({
    name: user.name,
    plan: eff.plan,
    quota_daily: eff.quota_daily,
    used: row ? row.n : 0,
    remaining: Math.max(0, eff.quota_daily - (row ? row.n : 0)),
    expires_at: user.expires_at,
    disabled: !!user.disabled,
  });
}

/* ---------------------------------------------------------------- 管理员 */

const ADMIN_MAX_FAILS = 5;
const ADMIN_FAIL_WINDOW_S = 600; // 10 分钟
const ADMIN_LOCK_SECONDS = 1800; // 锁定 30 分钟

async function admin(request, env, url, subPath) {
  const ip =
    request.headers.get("cf-connecting-ip") ||
    (request.headers.get("x-forwarded-for") || "").split(",")[0].trim() ||
    "unknown";
  const now = Math.floor(Date.now() / 1000);

  if (env.DB) {
    await ensureAdminFailTable(env);
    const row = await env.DB.prepare(
      "SELECT fails, first_fail, locked_until FROM admin_auth_fail WHERE ip = ?",
    ).bind(ip).first();
    if (row && row.locked_until > now) {
      const mins = Math.max(1, Math.ceil((row.locked_until - now) / 60));
      return json({ error: `尝试次数过多，请 ${mins} 分钟后再试` }, 429);
    }
  }

  const given = request.headers.get("x-admin-key") || "";
  const okKey = Boolean(env.ADMIN_KEY) && (await safeEqual(given, env.ADMIN_KEY));
  if (!okKey) {
    if (env.DB) {
      const row = await env.DB.prepare(
        "SELECT fails, first_fail FROM admin_auth_fail WHERE ip = ?",
      ).bind(ip).first();
      const inWindow = row && now - row.first_fail <= ADMIN_FAIL_WINDOW_S;
      const fails = inWindow ? row.fails + 1 : 1;
      const firstFail = inWindow ? row.first_fail : now;
      const lockedUntil = fails >= ADMIN_MAX_FAILS ? now + ADMIN_LOCK_SECONDS : 0;
      await env.DB.prepare(
        "INSERT INTO admin_auth_fail(ip, fails, first_fail, locked_until) VALUES(?,?,?,?) " +
          "ON CONFLICT(ip) DO UPDATE SET fails=excluded.fails, first_fail=excluded.first_fail, locked_until=excluded.locked_until",
      ).bind(ip, fails, firstFail, lockedUntil).run();
      if (lockedUntil > 0) {
        return json({ error: "连续输错 5 次，当前 IP 已锁定 30 分钟" }, 429);
      }
      return json({ error: `管理员口令不对（还可重试 ${ADMIN_MAX_FAILS - fails} 次）` }, 401);
    }
    return json({ error: "管理员口令不对" }, 401);
  }

  if (env.DB) {
    await env.DB.prepare("DELETE FROM admin_auth_fail WHERE ip = ?").bind(ip).run();
  }

  const path = typeof subPath === "string" ? subPath : url.pathname.replace("/api/admin/", "");
  const day = todayUTC();

  if (path === "errors" && request.method === "GET") {
    const limit = Number(url.searchParams.get("limit") || 50);
    return json({ errors: await listErrors(env, limit) });
  }

  if (path === "errors" && request.method === "DELETE") {
    await clearErrors(env);
    return json({ ok: true });
  }

  // 造一条错误，用来验证「记录 → 后台看得到」整条链路
  if (path === "errors/test" && request.method === "POST") {
    await logError(env, request, new Error("这是一条测试错误"), "来自 /admin 的测试按钮");
    return json({ ok: true });
  }

  if (path === "overview") {
    const [total, active, calls, guests, codesUnused, invitesActive, ordersPending, errorsRecent, turnsTotal, ticketsOpen, samplesPending] = await Promise.all([
      env.DB.prepare("SELECT COUNT(*) n FROM users").first(),
      env.DB.prepare("SELECT COUNT(*) n FROM users WHERE disabled = 0").first(),
      env.DB.prepare("SELECT COALESCE(SUM(n),0) n FROM usage_user WHERE day = ?").bind(day).first(),
      env.DB.prepare("SELECT COALESCE(SUM(n),0) n FROM usage WHERE day = ?").bind(day).first(),
      env.DB.prepare("SELECT COUNT(*) n FROM redeem_codes WHERE used_by IS NULL OR used_by = ''").first().catch(() => null),
      env.DB.prepare("SELECT COUNT(*) n FROM invites WHERE disabled = 0 AND (expires_at = 0 OR expires_at > ?) AND uses < max_uses").bind(now).first().catch(() => null),
      env.DB.prepare("SELECT COUNT(*) n FROM orders WHERE status != 'paid'").first().catch(() => null),
      countRecentErrors(env).catch(() => 0),
      env.DB.prepare("SELECT COUNT(*) n FROM turns").first().catch(() => null),
      countOpenTickets(env).catch(() => 0),
      countPendingSamples(env).catch(() => 0),
    ]);
    return json({
      users: total ? total.n : 0,
      active: active ? active.n : 0,
      calls_today: calls ? calls.n : 0,
      guest_calls_today: guests ? guests.n : 0,
      codes_unused: codesUnused ? codesUnused.n : 0,
      invites_active: invitesActive ? invitesActive.n : 0,
      orders_pending: ordersPending ? ordersPending.n : 0,
      errors_recent: errorsRecent,
      turns_total: turnsTotal ? turnsTotal.n : 0,
      tickets_open: ticketsOpen,
      samples_pending: samplesPending,
    });
  }

  if (path === "users" && request.method === "GET") {
    const rows = await env.DB.prepare(
      "SELECT u.*, COALESCE(x.n,0) AS used_today " +
        "FROM users u LEFT JOIN usage_user x ON x.user_id = u.id AND x.day = ? " +
        "ORDER BY u.id DESC",
    ).bind(day).all();
    return json({ items: rows.results || [] });
  }

  if (path === "users" && request.method === "POST") {
    const b = await request.json().catch(() => ({}));
    const name = String(b.name || "").trim().slice(0, 40);
    if (!name) return json({ error: "名字不能为空" }, 400);
    const quota = Math.max(1, Math.min(5000, Number(b.quota_daily) || 50));
    const days = b.days === 0 || b.days === "0" ? 0 : Math.max(0, Math.min(3650, Number(b.days) || 30));
    const plan = String(b.plan || "trial").slice(0, 12);
    const token = randToken();
    const now = Math.floor(Date.now() / 1000);
    const expires = days ? now + days * 86400 : 0;

    await env.DB.prepare(
      "INSERT INTO users(name, token, plan, quota_daily, expires_at, disabled, created_at) " +
        "VALUES(?,?,?,?,?,0,?)",
    ).bind(name, token, plan, quota, expires, now).run();

    return json({ ok: true, name, token, plan, quota_daily: quota, expires_at: expires });
  }

  if (path === "users" && request.method === "PATCH") {
    const b = await request.json().catch(() => ({}));
    const id = Number(b.id);
    if (!id) return json({ error: "缺少 id" }, 400);

    const sets = [];
    const vals = [];
    if (b.quota_daily != null) {
      sets.push("quota_daily = ?");
      vals.push(Math.max(1, Math.min(5000, Number(b.quota_daily) || 50)));
    }
    if (b.days != null) {
      const days = Number(b.days) || 0;
      const now = Math.floor(Date.now() / 1000);
      sets.push("expires_at = ?");
      vals.push(days ? now + days * 86400 : 0);
    }
    // 累加式续期：admin 后台的「加天数」走这里，多次点会往上叠，不会回到 30 天
    if (b.add_days != null) {
      const add = Math.floor(Number(b.add_days));
      if (!Number.isFinite(add) || add <= 0) return json({ error: "add_days 必须是正整数" }, 400);
      const cur = await env.DB.prepare("SELECT expires_at FROM users WHERE id = ?").bind(id).first();
      if (!cur) return json({ error: "没有这个客户" }, 404);
      sets.push("expires_at = ?");
      vals.push(nextExpiry(cur.expires_at, add, Math.floor(Date.now() / 1000)));
    }
    // 累加式加额度：上限仍是 5000，超了按 5000 算
    if (b.add_quota != null) {
      const add = Math.floor(Number(b.add_quota));
      if (!Number.isFinite(add) || add <= 0) return json({ error: "add_quota 必须是正整数" }, 400);
      sets.push("quota_daily = MIN(5000, quota_daily + ?)");
      vals.push(add);
    }
    if (b.plan != null) {
      sets.push("plan = ?");
      vals.push(String(b.plan).slice(0, 12));
    }
    if (b.disabled != null) {
      sets.push("disabled = ?");
      vals.push(b.disabled ? 1 : 0);
    }
    if (!sets.length) return json({ error: "没有要改的字段" }, 400);

    vals.push(id);
    await env.DB.prepare("UPDATE users SET " + sets.join(", ") + " WHERE id = ?")
      .bind(...vals)
      .run();
    return json({ ok: true });
  }

  if (path === "users" && request.method === "DELETE") {
    const b = await request.json().catch(() => ({}));
    const id = Number(b.id);
    if (!id) return json({ error: "缺少 id" }, 400);
    await env.DB.prepare("DELETE FROM users WHERE id = ?").bind(id).run();
    await env.DB.prepare("DELETE FROM usage_user WHERE user_id = ?").bind(id).run();
    return json({ ok: true });
  }

  // 卡密：GET 列表 / POST 批量生成
  if (path === "codes") return adminCodes(request, env, url);

  // 邀请码：GET 列表 / POST 批量生成 / PATCH 作废 / DELETE 删未用过的
  if (path === "invites") return adminInvites(request, env, url);

  // 订单：GET 列表 / PATCH 标记已收款并开通
  if (path === "orders") return adminOrders(request, env);

  // 反馈：GET 统计（准率 / 按天 / 按类型）+ 最近样本；full=1 才带原文
  if (path === "turns") return adminTurns(request, env, url);

  // 用户工单（意见反馈 / Bug / 客服留言）与客服配置
  if (path === "tickets") return adminTickets(request, env, url);
  if (path === "support") return adminSupport(request, env);

  // 用户自愿贡献的脱敏对话样本池与私有 GitHub 数据仓库同步
  if (path === "samples") return adminSamples(request, env, url);
  if (path === "samples/sync-github" && request.method === "POST") {
    return syncSamplesToGitHub(request, env);
  }

  // 多通道模型健康与熔断看板（GET 状态 / POST 一键测活并自动解除已充值主机的熔断）
  if (path === "channels" && request.method === "GET") {
    const nowMs = Date.now();
    const metrics = await readProviderMetrics(env);
    const customCfg = parseCustomLlm(env);
    const specs = [
      {
        id: "custom",
        name: customCfg ? `专属微调模型 (${customCfg.model})` : "专属微调模型（热插拔）",
        host: customCfg ? customCfg.url.hostname : "custom-llm",
        role: customCfg
          ? `接管档位 [${[...customCfg.tiers].join(",")}] · 超时 ${customCfg.timeoutMs}ms · 离线 90s 自动熔断降级`
          : "配置 CUSTOM_LLM_URL 后自动置顶接管，离线/超时无感回退阿里云主力",
        configured: Boolean(customCfg),
        free: true,
      },
      { id: "dashscope", name: "阿里云百炼千问", host: "dashscope.aliyuncs.com", role: "全能首发 (deepseek-v4.1-flash 1.0s / qwen3.7-plus 1.7s)", configured: Boolean(env.DASHSCOPE_API_KEY), free: true },
      { id: "modelscope", name: "魔搭社区 ModelScope", host: "api-inference.modelscope.cn", role: "写话术/问教练旗舰备援 (GLM-5.2 / Qwen3.5-397B，~500次/天)", configured: Boolean(env.MODELSCOPE_API_KEY), free: true },
      { id: "groq", name: "Groq Cloud", host: "api.groq.com", role: "L2 仲裁 + 二审备援 (Qwen3.8 / gpt-oss-120b)", configured: Boolean(env.GROQ_API_KEY), free: true },
      { id: "zhipu", name: "智谱 BigModel", host: "open.bigmodel.cn", role: "永久免费视觉主力 (GLM-4V-Flash) + 文本终极兜底", configured: Boolean(env.UPSTREAM_KEY), free: true },
      { id: "ark", name: "火山引擎 Ark", host: "ark.cn-beijing.volces.com", role: "付费旗舰备援 (豆包 / DeepSeek-V4)", configured: Boolean(env.ARK_API_KEY), free: false },
    ];
    const items = specs.map((s) => {
      const until = HOST_COOLDOWN_UNTIL.get(s.host) || 0;
      const cd = until > nowMs ? Math.ceil((until - nowMs) / 1000) : 0;
      return { ...s, status: !s.configured ? "unconfigured" : cd > 0 ? "cooldown" : "ready", cooldown_s: cd, metrics: metrics[s.id] ?? null };
    });
    const visionCached = env.DB
      ? await env.DB.prepare("SELECT COUNT(*) n FROM vision_cache WHERE created_at >= ?").bind(Math.floor(Date.now() / 1000) - VISION_TTL).first().then((r) => r?.n || 0).catch(() => 0)
      : 0;
    return json({ ok: true, items, vision_cached: visionCached });
  }

  if (path === "channels/probe" && request.method === "POST") {
    const customCfg = parseCustomLlm(env);
    const probes = [
      ...(customCfg
        ? [{
            id: "custom",
            name: `专属微调 ${customCfg.model}`,
            host: customCfg.url.hostname,
            url: customCfg.url.toString(),
            model: customCfg.model,
            key: customCfg.key,
            optionalKey: true,
            body: { model: customCfg.model, max_tokens: 4, messages: [{ role: "user", content: "hi" }] },
          }]
        : [{
            id: "custom",
            name: "专属微调模型（热插拔）",
            host: "custom-llm",
            url: "",
            model: "",
            key: "",
            optionalKey: false,
            body: {},
          }]),
      {
        id: "dashscope",
        name: "阿里云 deepseek-v4.1-flash",
        host: "dashscope.aliyuncs.com",
        url: DASHSCOPE_UPSTREAM_URL,
        model: "deepseek-v4.1-flash",
        key: env.DASHSCOPE_API_KEY,
        body: { model: "deepseek-v4.1-flash", max_tokens: 4, enable_thinking: false, messages: [{ role: "user", content: "hi" }] },
      },
      {
        id: "modelscope",
        name: "魔搭 GLM-5.2",
        host: "api-inference.modelscope.cn",
        url: MODELSCOPE_UPSTREAM_URL,
        model: "ZhipuAI/GLM-5.2",
        key: env.MODELSCOPE_API_KEY,
        body: { model: "ZhipuAI/GLM-5.2", max_tokens: 4, enable_thinking: false, messages: [{ role: "user", content: "hi" }] },
      },
      {
        id: "ark",
        name: "火山引擎 Ark",
        host: "ark.cn-beijing.volces.com",
        url: ARK_UPSTREAM_URL,
        model: "doubao-seed-character-260628",
        key: env.ARK_API_KEY,
        body: { model: "doubao-seed-character-260628", max_tokens: 4, thinking: { type: "disabled" }, messages: [{ role: "user", content: "hi" }] },
      },
      {
        id: "groq",
        name: "Groq Qwen3.8",
        host: "api.groq.com",
        url: GROQ_UPSTREAM_URL,
        model: "qwen/qwen3.8-27b",
        key: env.GROQ_API_KEY,
        body: { model: "qwen/qwen3.8-27b", max_tokens: 4, reasoning_effort: "none", messages: [{ role: "user", content: "hi" }] },
      },
      {
        id: "zhipu_text",
        name: "智谱 GLM-4.7-Flash",
        host: "open.bigmodel.cn",
        url: HOSTED_UPSTREAM_URL,
        model: env.UPSTREAM_MODEL || HOSTED_MODEL,
        key: env.UPSTREAM_KEY,
        body: { model: env.UPSTREAM_MODEL || HOSTED_MODEL, max_tokens: 4, thinking: { type: "disabled" }, messages: [{ role: "user", content: "hi" }] },
      },
    ];
    const results = await Promise.all(
      probes.map(async (p) => {
        if (!p.url || (!p.key && !p.optionalKey)) return { id: p.id, name: p.name, ok: false, status: 0, ms: 0, msg: "未配置 Secret" };
        const t0 = Date.now();
        try {
          const probeHeaders = { "Content-Type": "application/json" };
          if (p.key) probeHeaders.Authorization = `Bearer ${p.key}`;
          const r = await fetch(p.url, {
            method: "POST",
            headers: probeHeaders,
            body: JSON.stringify(p.body),
            signal: AbortSignal.timeout(8000),
          });
          const ms = Date.now() - t0;
          if (r.ok) {
            HOST_COOLDOWN_UNTIL.delete(p.host);
            return { id: p.id, name: p.name, ok: true, status: r.status, ms, msg: "健康可用" };
          }
          const txt = (await r.text().catch(() => "")).slice(0, 220);
          const isBillingErr = /overdue|arrearage|payment|balance|insufficient/i.test(txt);
          if (r.status === 401 || r.status === 402 || r.status === 403 || (r.status === 400 && isBillingErr)) {
            HOST_COOLDOWN_UNTIL.set(p.host, Date.now() + 5 * 60 * 1000);
          }
          const hint = isBillingErr
            ? "账号欠费/余额不足（已自动熔断并切备援）"
            : r.status === 429
              ? "触发限流 (429)"
              : `HTTP ${r.status}`;
          return { id: p.id, name: p.name, ok: false, status: r.status, ms, msg: hint };
        } catch (e) {
          return { id: p.id, name: p.name, ok: false, status: 0, ms: Date.now() - t0, msg: e?.name || "超时" };
        }
      }),
    );
    return json({ ok: true, results });
  }

  return json({ error: "未知的管理接口" }, 404);
}


