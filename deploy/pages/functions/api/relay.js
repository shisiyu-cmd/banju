// 半句 · 模型转发（Pages Functions 版）
//
// 为什么另有一份 Worker 版又做一份这个
// ------------------------------------
// Worker 部署在 `<名字>.<子域>.workers.dev`，是**另一个域名**：
//   1. 浏览器要跨域（多一次预检）
//   2. 新子域的证书签发要等，期间 TLS 直接失败
//
// 放在 Pages 的 `functions/api/relay.js` 里，它就是
// `https://<站点>/api/relay` —— **同源**，没有跨域，也不依赖新域名。
// 对「10 个人测试」这种场景，这份更省心。
//
// 协议与 Worker 版完全一致，客户端不用改。
// 不存内容、不存 Key；没有绑 D1 时不做计量（只转发）。

const ALLOWED_HOSTS = new Set([
  "opencode.ai",
  "api.openai.com",
  "api.deepseek.com",
  "openrouter.ai",
  "api.anthropic.com",
]);

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "content-type, x-relay-target, x-relay-key, x-relay-session, x-banju-device, x-banju-token",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Expose-Headers": "x-banju-used, x-banju-limit",
};

function json(obj, status) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { ...CORS, "Content-Type": "application/json; charset=utf-8" },
  });
}

export async function onRequest(context) {
  const { request, env } = context;
  const url = new URL(request.url);

  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: CORS });
  }
  if (request.method !== "POST") {
    return json({ error: "只支持 POST" }, 405);
  }

  if (env.RELAY_TOKEN) {
    if ((request.headers.get("x-banju-token") || "") !== env.RELAY_TOKEN) {
      return json({ error: "邀请码不对" }, 401);
    }
  }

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

  const key = request.headers.get("x-relay-key") || env.UPSTREAM_KEY || "";
  if (!key) {
    return json({ error: "缺少 Key" }, 401);
  }

  const body = await request.text();
  const headers = {
    "Content-Type": "application/json",
    Authorization: `Bearer ${key}`,
    "User-Agent": "banju-web/1.0",
  };
  const session = request.headers.get("x-relay-session");
  if (session) headers["x-opencode-session"] = session;

  let upstream;
  try {
    upstream = await fetch(targetUrl.toString(), { method: "POST", headers, body });
  } catch (e) {
    return json({ error: "连不上模型服务：" + String(e) }, 502);
  }

  const text = await upstream.text();
  return new Response(text, {
    status: upstream.status,
    headers: {
      ...CORS,
      "Content-Type": upstream.headers.get("content-type") || "application/json",
    },
  });
}
