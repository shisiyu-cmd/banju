// 模型配置的存取：刻意**不引入内核**，这样主包不会被知识库撑大。
// 本地模式的内核走动态 import，只有真的启用时才下载。

export interface LocalCfg {
  enabled: boolean;
  baseUrl: string;
  apiKey: string;
  model: string;
  temperature?: number;
  /** 可选：模型转发地址（自己的 Worker）。留空则浏览器直连厂商 */
  relayUrl?: string;
  /** 可选：转发服务的邀请码 */
  relayToken?: string;
}

const KEY = "mrw_provider_v1";

/**
 * 用我们服务端的 API 时，由服务端中转按当前最佳可用模型路由。
 */
export const HOSTED_MODEL = "云端自动优选";

/**
 * 这个转发地址是不是我们自己的服务。
 * 认三种：Pages 部署里的 banju-relay / banju-api、本机同源的 /api/relay。
 */
export function isHostedRelay(url?: string): boolean {
  const raw = (url || "").trim();
  if (!raw) return false;
  if (/^\/relay\/api\/relay\/?$/i.test(raw) || /^\/api\/relay\/?$/i.test(raw)) return true;
  try {
    const u = new URL(raw, typeof location !== "undefined" ? location.href : "http://127.0.0.1/");
    if (/^\/(?:relay\/)?api\/relay\/?$/i.test(u.pathname)) {
      if (
        /^(localhost|127\.0\.0\.1|\[::1\])$/.test(u.hostname) ||
        /^(?:www\.)?banju-ai\.top$/i.test(u.hostname) ||
        u.hostname.endsWith(".pages.dev")
      ) {
        return true;
      }
    }
    if (/^banju-(relay|api)\./i.test(u.hostname)) return true;
    // 自己的 worker 子域：banju-xxx.<account>.workers.dev
    return /^banju-[\w-]+\./i.test(u.hostname) && /\.workers\.dev$/i.test(u.hostname);
  } catch {
    return false;
  }
}

/**
 * 是否正在用「我们的服务端 API」：走我们的转发，而且没填自己的 Key。
 * 填了 Key 就是用户自己付费的 BYOK，模型选择权还给用户。
 */
export function hostedServer(cfg?: Partial<LocalCfg> | null): boolean {
  if (!cfg) return false;
  const key = (cfg.apiKey || "").trim();
  if (key) return false;
  // relayUrl 可能是空串：老配置没存过、或某个入口把 cfg 重新构造了一遍。
  // 空的时候按「本站在 Pages 上就默认走自家转发」算，否则用户明明什么都没填，
  // 却被告知「还没配置模型」。
  return isHostedRelay(cfg.relayUrl || defaultRelay());
}

export const EMPTY_CFG: LocalCfg = {
  // 默认就开本地模式：判断在浏览器里跑，不依赖后端。
  // 网页版没有我们的服务端，服务端模式只会得到一堆 404；
  // 关掉这个开关才会去连后端（自建部署时用）。
  enabled: true,
  baseUrl: "",
  apiKey: "",
  model: "deepseek-chat",
  temperature: 0.85,
};

/**
 * 部署在 Cloudflare Pages 时，转发接口和页面同源（本项目的 _worker.js 提供）。
 * 这样用户不用手填转发地址——只填厂商地址和 Key 就行。
 */
export function defaultRelay(): string {
  try {
    const { hostname, origin } = location;
    // 官网与 Pages 均走同源 /relay/api/relay（国内直连免梯子）
    if (/^(?:www\.)?banju-ai\.top$/i.test(hostname) || hostname.endsWith(".pages.dev")) {
      return "/relay/api/relay";
    }
    if (hostname === "localhost" || hostname === "127.0.0.1") {
      return origin + "/api/relay";
    }
  } catch {
    /* 非浏览器环境 */
  }
  return "";
}

export function loadCfg(): LocalCfg {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) {
      return { ...EMPTY_CFG, relayUrl: defaultRelay() };
    }
    const saved = { ...EMPTY_CFG, ...(JSON.parse(raw) as Partial<LocalCfg>) };
    // 老配置没有转发地址、又跑在 Pages 上：补上同源的
    if (!saved.relayUrl) saved.relayUrl = defaultRelay();
    return saved;
  } catch {
    return { ...EMPTY_CFG };
  }
}

/**
 * 这台设备的标识：用于转发服务按设备计额度。
 * 只存本机，不含任何个人信息。
 */
export function deviceId(): string {
  const KEY = "mrw_device_id";
  try {
    const cur = localStorage.getItem(KEY);
    if (cur) return cur;
    const id =
      typeof crypto !== "undefined" && "randomUUID" in crypto
        ? crypto.randomUUID()
        : "dev-" + Math.random().toString(36).slice(2) + Date.now().toString(36);
    localStorage.setItem(KEY, id);
    return id;
  } catch {
    return "anonymous";
  }
}

export function saveCfg(cfg: LocalCfg): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(cfg));
  } catch {
    /* 隐私模式 / 配额满：忽略 */
  }
}

export function ready(cfg: LocalCfg): boolean {
  // 用我们的服务端模型：地址 / Key / 模型都由服务端定，用户什么都不用填
  if (hostedServer(cfg)) return true;
  return Boolean(cfg.baseUrl.trim() && cfg.apiKey.trim() && cfg.model.trim());
}
