// Turnstile 令牌：只在服务端说「需要人机验证」时才去取。
//
// 为什么不在页面加载时就渲染：绝大多数请求都在免费额度内，凭空插一个
// 验证框只会让人以为要登录。这里用 invisible 模式，按需 execute()。
//
// 站点密钥来自构建变量 `VITE_TURNSTILE_SITE_KEY`；没有就不要 widget，
// 直接返回 null —— 调用方按「没有令牌」继续，服务端自己决定拦不拦。
const SITE_KEY = String(__MRW_TURNSTILE_SITEKEY__ ?? "").trim();

/** 构建期注入（见 `web/vite.config.ts` 的 define）。 */
declare const __MRW_TURNSTILE_SITEKEY__: string;

const SCRIPT = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";

interface TsApi {
  render: (el: HTMLElement, opts: Record<string, unknown>) => string;
  execute: (id: string, opts?: Record<string, unknown>) => void;
  remove: (id: string) => void;
  reset: (id: string) => void;
}

let loading: Promise<TsApi | null> | null = null;
let widgetId: string | null = null;
let box: HTMLElement | null = null;

function api(): TsApi | null {
  return (window as unknown as { turnstile?: TsApi }).turnstile ?? null;
}

function load(): Promise<TsApi | null> {
  if (!SITE_KEY) return Promise.resolve(null);
  const ready = api();
  if (ready) return Promise.resolve(ready);
  if (loading) return loading;
  loading = new Promise<TsApi | null>((resolve) => {
    const done = () => resolve(api());
    const s = document.createElement("script");
    s.src = SCRIPT;
    s.async = true;
    s.defer = true;
    s.onload = done;
    s.onerror = () => resolve(null);
    document.head.appendChild(s);
    // 3 秒还没 ready 就当拿不到：宁可少一次验证，也别让界面卡死
    setTimeout(done, 3000);
  });
  return loading;
}

/** 取一个令牌。拿不到（没配密钥 / 被拦截 / 超时）就返回 null。 */
export async function turnstileToken(timeoutMs = 8000): Promise<string | null> {
  const ts = await load();
  if (!ts) return null;
  if (!box) {
    box = document.createElement("div");
    box.style.display = "none";
    document.body.appendChild(box);
  }
  if (!widgetId) {
    widgetId = ts.render(box, {
      sitekey: SITE_KEY,
      size: "invisible",
      callback: () => undefined,
    });
  }
  const id = widgetId;
  return new Promise<string | null>((resolve) => {
    let settled = false;
    const finish = (v: string | null) => {
      if (settled) return;
      settled = true;
      resolve(v);
    };
    const timer = setTimeout(() => finish(null), timeoutMs);
    try {
      ts.reset(id);
      ts.execute(id, {
        action: "analyze",
        callback: (token: string) => {
          clearTimeout(timer);
          finish(token || null);
        },
        "error-callback": () => {
          clearTimeout(timer);
          finish(null);
        },
      });
    } catch {
      clearTimeout(timer);
      finish(null);
    }
  });
}

/** 本轮构建到底有没有开验证（界面用它决定要不要显示「验证后可继续」）。 */
export function turnstileEnabled(): boolean {
  return Boolean(SITE_KEY);
}
