// 本地模拟「Cloudflare Worker 转发」——用来在没有部署前验证客户端协议。
//
// 它和 deploy/worker/src/index.js 的行为一致：
//   POST /api/relay  头：x-relay-target / x-relay-key / x-relay-session / x-banju-device
//   校验目标白名单 → 转发 → 回带 x-banju-used / x-banju-limit
//
// 用法：node tools/mock_relay.mjs [port]

import http from "node:http";

const PORT = Number(process.argv[2] || 8788);
const ALLOWED = new Set([
  "opencode.ai",
  "api.openai.com",
  "api.deepseek.com",
  "openrouter.ai",
]);
const LIMIT = Number(process.env.MOCK_LIMIT || "100");
const usage = new Map(); // device -> n

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "content-type, x-relay-target, x-relay-key, x-relay-session, x-banju-device, x-banju-token",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Expose-Headers": "x-banju-used, x-banju-limit",
};

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://127.0.0.1:${PORT}`);

  if (req.method === "OPTIONS") {
    res.writeHead(204, CORS);
    return res.end();
  }

  if (url.pathname === "/api/usage" && req.method === "GET") {
    const device = url.searchParams.get("device") || "anonymous";
    const used = usage.get(device) || 0;
    res.writeHead(200, { ...CORS, "Content-Type": "application/json" });
    return res.end(JSON.stringify({ used, limit: LIMIT, remaining: Math.max(0, LIMIT - used) }));
  }

  if (url.pathname !== "/api/relay" || req.method !== "POST") {
    res.writeHead(404, CORS);
    return res.end("not found");
  }

  const target = req.headers["x-relay-target"];
  const key = req.headers["x-relay-key"];
  const device = String(req.headers["x-banju-device"] || "anonymous").slice(0, 64);

  let host;
  try {
    host = new URL(target).hostname;
  } catch {
    res.writeHead(400, { ...CORS, "Content-Type": "application/json" });
    return res.end(JSON.stringify({ error: "bad target" }));
  }
  if (!ALLOWED.has(host)) {
    res.writeHead(400, { ...CORS, "Content-Type": "application/json" });
    return res.end(JSON.stringify({ error: "host not allowed: " + host }));
  }
  if (!key) {
    res.writeHead(401, { ...CORS, "Content-Type": "application/json" });
    return res.end(JSON.stringify({ error: "missing key" }));
  }

  const used = usage.get(device) || 0;
  if (used >= LIMIT) {
    res.writeHead(429, { ...CORS, "Content-Type": "application/json" });
    return res.end(JSON.stringify({ error: "quota exceeded", used, limit: LIMIT }));
  }

  const chunks = [];
  for await (const c of req) chunks.push(c);
  const body = Buffer.concat(chunks).toString("utf8");

  try {
    const headers = {
      "Content-Type": "application/json",
      Authorization: `Bearer ${key}`,
      "User-Agent": "banju-web/1.0",
    };
    if (req.headers["x-relay-session"]) headers["x-opencode-session"] = req.headers["x-relay-session"];

    const up = await fetch(target, { method: "POST", headers, body });
    const text = await up.text();
    usage.set(device, used + 1);
    res.writeHead(up.status, {
      ...CORS,
      "Content-Type": up.headers.get("content-type") || "application/json",
      "x-banju-used": String(used + 1),
      "x-banju-limit": String(LIMIT),
    });
    console.log(`[relay] ${host} -> ${up.status}  device=${device.slice(0, 8)} used=${used + 1}`);
    res.end(text);
  } catch (e) {
    res.writeHead(502, { ...CORS, "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "upstream failed: " + String(e) }));
  }
});

server.listen(PORT, "127.0.0.1", () => {
  console.log(`mock relay: http://127.0.0.1:${PORT}/api/relay  (limit ${LIMIT}/day)`);
});
