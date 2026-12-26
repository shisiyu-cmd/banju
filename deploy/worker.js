// 最小转发 Worker：浏览器 → 这里 → 模型厂商。
//
// 为什么需要它
// ------------
// OpenCode Go 和 OpenAI 的 /chat/completions **不允许浏览器跨域**
// （预检分别是 404 和 403）。网页版要用它们，就必须有一个服务端代为转发。
//
// 设计原则
// --------
// 1. **不存任何东西**：不落库、不写日志、不缓存。请求进来 → 转出去 → 返回。
// 2. **Key 由浏览器每次带**：Worker 不保存 Key，用完即弃（放内存变量都算多）。
// 3. **白名单上游**：只允许转发到下面列出的域名，防止被当成开放代理。
//
// 部署：wrangler deploy deploy/worker.js --name banju-relay

const ALLOWED = new Set([
  "https://opencode.ai",
  "https://api.openai.com",
  "https://api.deepseek.com",
  "https://openrouter.ai",
]);

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "content-type, authorization, x-opencode-session",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Max-Age": "86400",
};

export default {
  async fetch(request) {
    const url = new URL(request.url);

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: CORS });
    }
    if (url.pathname !== "/api/model/relay") {
      return new Response("not found", { status: 404, headers: CORS });
    }
    if (request.method !== "POST") {
      return new Response("method not allowed", { status: 405, headers: CORS });
    }

    const target = request.headers.get("x-relay-target");
    if (!target) {
      return json({ error: "缺少 x-relay-target（要转发到哪个厂商地址）" }, 400);
    }
    const base = ALLOWED.has(new URL(target).origin) ? target : null;
    if (!base) {
      return json({ error: "不支持的厂商地址" }, 400);
    }

    const key = request.headers.get("x-relay-key");
    if (!key) {
      return json({ error: "缺少 x-relay-key（用户的 Key）" }, 401);
    }

    const body = await request.text();
    const upstream = await fetch(base, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${key}`,
        "User-Agent": "banju-web/1.0",
        ...(request.headers.get("x-opencode-session")
          ? { "x-opencode-session": request.headers.get("x-opencode-session") }
          : {}),
      },
      body,
    });

    const text = await upstream.text();
    return new Response(text, {
      status: upstream.status,
      headers: {
        ...CORS,
        "Content-Type": upstream.headers.get("content-type") || "application/json",
      },
    });
  },
};

function json(obj, status) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { ...CORS, "Content-Type": "application/json" },
  });
}
