// 注册第一步：邮箱 → 发验证码；第二步：验证码 → 换 ticket
//
// 为什么要这么绕：
//   1. 先证明「这个邮箱是他的」，再让他设密码 —— 顺序反过来就会出现
//      「用别人邮箱注册，密码先设好了」的脏数据
//   2. 验证码是一次性的，10 分钟过期，最多试 5 次
//   3. 验证通过发一张 15 分钟的 ticket，注册接口凭 ticket 建号
//
// 邮箱有效性做三层：
//   · 格式（严格正则，不用浏览器那个宽松的）
//   · 一次性邮箱域名（静态表）
//   · MX 记录（DNS over HTTPS；查不到就放行，不让网络问题挡住注册）

import { sendMail } from "./mail.js";
import { rateLimit, clientIp } from "./ratelimit.js";
import { logError } from "./observability.js";

const CODE_TTL = 600; // 验证码 10 分钟
const TICKET_TTL = 900; // ticket 15 分钟
const MAX_TRIES = 5;
const RESEND_COOLDOWN = 60; // 同一邮箱 60 秒内只能发一次

/* 常见一次性邮箱（够用即可，不求全） */
const DISPOSABLE = new Set([
  "mailinator.com", "guerrillamail.com", "10minutemail.com", "tempmail.com",
  "throwawaymail.com", "yopmail.com", "sharklasers.com", "getnada.com",
  "dispostable.com", "trashmail.com", "maildrop.cc", "temp-mail.org",
  "fakeinbox.com", "spamgourmet.com", "mytemp.email", "moakt.com",
]);

export async function requestCode(request, env) {
  const b = await request.json().catch(() => ({}));
  const email = String(b.email || "").trim().toLowerCase();

  // 发信是有成本的（免费额度 300 封/天），必须限速：IP 维度 + 邮箱维度
  const rl = await rateLimit(env, request, "code", 5, 3600);
  if (!rl.ok) return json({ error: "验证码发得太频繁，过一会儿再试" }, 429);
  const rlMail = await rateLimit(env, request, "code_mail", 3, 3600, "mail:" + (await sha256hex(email)));
  if (!rlMail.ok) return json({ error: "这个邮箱发得太频繁，过一会儿再试" }, 429);

  const check = await checkEmail(env, email);
  if (!check.ok) return json({ error: check.error }, 400);

  // 已经注册过的邮箱，直接告诉用户（这个产品不玩「假装发了」）
  const exists = await env.DB.prepare("SELECT id FROM accounts WHERE email = ?")
    .bind(email)
    .first();
  if (exists) return json({ error: "这个邮箱已经注册过了，直接登录吧" }, 409);

  // 同一邮箱 60 秒内不能重复发
  const row = await env.DB.prepare(
    "SELECT sent_at FROM signup_codes WHERE email = ?",
  )
    .bind(email)
    .first();
  const now = Math.floor(Date.now() / 1000);
  if (row && now - row.sent_at < RESEND_COOLDOWN) {
    return json({ error: `刚发过，${RESEND_COOLDOWN - (now - row.sent_at)} 秒后再试` }, 429);
  }

  // Turnstile：只要配了 secret，token 就是必填且必须验过。
  // 以前「没带就放行」等于把这道门拆了——绕过验证码只要不发这个字段。
  if (env.TURNSTILE_SECRET) {
    const t = String(b.turnstile || "").trim();
    if (!t) return json({ error: "人机验证没加载出来，刷新页面再试" }, 400);
    const ok = await verifyTurnstile(env, t, clientIp(request));
    if (!ok) return json({ error: "人机验证没通过，刷新页面再试" }, 400);
  }

  const buf = new Uint32Array(1);
  crypto.getRandomValues(buf);
  const code = String(100000 + (buf[0] % 900000));
  const hash = await hashCode(email, code);

  await env.DB.prepare(
    "INSERT INTO signup_codes(email, code_hash, expires, tries, sent_at, ticket, ticket_exp) " +
      "VALUES(?,?,?,0,?,NULL,0) " +
      "ON CONFLICT(email) DO UPDATE SET code_hash=excluded.code_hash, expires=excluded.expires, " +
      "tries=0, sent_at=excluded.sent_at, ticket=NULL, ticket_exp=0",
  )
    .bind(email, hash, now + CODE_TTL, now)
    .run();

  const sent = await sendMail(env, {
    to: email,
    subject: `半句 · 验证码 ${code}`,
    html: codeMail(code),
  });

  if (!sent.ok) {
    await logError(env, request, new Error("验证码邮件发送失败"), sent.reason || "");
    return json({ error: "验证码邮件没发出去，请稍后再试" }, 502);
  }

  return json({ ok: true, mail_sent: true, ttl: CODE_TTL });
}

export async function verifyCode(request, env) {
  const b = await request.json().catch(() => ({}));
  const email = String(b.email || "").trim().toLowerCase();
  const code = String(b.code || "").trim();

  const rl = await rateLimit(env, request, "code_verify", 10, 3600);
  if (!rl.ok) return json({ error: "试得太频繁了，过一会儿再试" }, 429);

  if (!/^\d{6}$/.test(code)) return json({ error: "验证码是 6 位数字" }, 400);

  const row = await env.DB.prepare(
    "SELECT code_hash, expires, tries FROM signup_codes WHERE email = ?",
  )
    .bind(email)
    .first();

  if (!row) return json({ error: "还没给这个邮箱发过验证码" }, 400);

  const now = Math.floor(Date.now() / 1000);
  if (row.expires < now) return json({ error: "验证码过期了，重新获取" }, 400);
  if (row.tries >= MAX_TRIES) return json({ error: "试错次数太多，重新获取验证码" }, 429);

  const hash = await hashCode(email, code);
  if (hash !== row.code_hash) {
    await env.DB.prepare("UPDATE signup_codes SET tries = tries + 1 WHERE email = ?")
      .bind(email)
      .run();
    const left = MAX_TRIES - row.tries - 1;
    return json({ error: `验证码不对，还能试 ${left > 0 ? left : 0} 次` }, 400);
  }

  // 通过：发一张短期 ticket，注册接口凭它建号
  const ticket = randHex(24);
  await env.DB.prepare(
    "UPDATE signup_codes SET ticket = ?, ticket_exp = ?, expires = 0 WHERE email = ?",
  )
    .bind(ticket, now + TICKET_TTL, email)
    .run();

  return json({ ok: true, ticket, expires_in: TICKET_TTL });
}

/** 注册时校验 ticket（供 auth.js 调用） */
export async function consumeTicket(env, email, ticket) {
  if (!email || !ticket) return false;
  const row = await env.DB.prepare(
    "SELECT ticket, ticket_exp FROM signup_codes WHERE email = ?",
  )
    .bind(email)
    .first();
  if (!row || !row.ticket) return false;
  if (row.ticket !== ticket) return false;
  if (row.ticket_exp < Math.floor(Date.now() / 1000)) return false;

  // 一次性：用掉就作废
  await env.DB.prepare(
    "UPDATE signup_codes SET ticket = NULL, ticket_exp = 0 WHERE email = ?",
  )
    .bind(email)
    .run();
  return true;
}

/* ------------------------------------------------------------ 邮箱校验 */

async function checkEmail(env, email) {
  if (!/^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/i.test(email)) {
    return { ok: false, error: "邮箱格式不对" };
  }
  if (email.length > 254) return { ok: false, error: "邮箱太长" };

  const domain = email.split("@")[1];
  if (DISPOSABLE.has(domain)) {
    return { ok: false, error: "不支持一次性邮箱，换个常用邮箱吧" };
  }

  const mx = await hasMailRecord(domain);
  if (mx === false) return { ok: false, error: "这个邮箱域名收不到邮件，检查一下" };

  return { ok: true };
}

/**
 * 查 MX（DNS over HTTPS）。
 * 只在「域名明确不存在」时返回 false；网络出错返回 null（放行）。
 */
async function hasMailRecord(domain) {
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 2500);
    const res = await fetch(
      `https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(domain)}&type=MX`,
      { headers: { accept: "application/dns-json" }, signal: ctrl.signal },
    );
    clearTimeout(t);
    const data = await res.json();
    if (data.Status === 3) return false; // NXDOMAIN
    return true;
  } catch {
    return null; // 查不了就别拦人
  }
}

/* ------------------------------------------------------------- 小工具 */

async function hashCode(email, code) {
  const data = new TextEncoder().encode(`${email}|${code}|banju-signup`);
  const buf = await crypto.subtle.digest("SHA-256", data);
  return [...new Uint8Array(buf)].map((x) => x.toString(16).padStart(2, "0")).join("");
}

function randHex(n) {
  const bytes = new Uint8Array(n);
  crypto.getRandomValues(bytes);
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function sha256hex(s) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function verifyTurnstile(env, token, ip) {
  try {
    const form = new URLSearchParams();
    form.set("secret", env.TURNSTILE_SECRET);
    form.set("response", token);
    if (ip && ip !== "unknown") form.set("remoteip", ip);
    const res = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
      method: "POST",
      body: form,
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) return false;
    const data = await res.json();
    if (!data || data.success !== true) return false;
    // 防重放：同一个 token 只能出自我们自己的域（banju.example.com / pages.dev / workers.dev / 本地调试）
    const host = String(data.hostname || "").toLowerCase();
    if (host && !/^(localhost|127\.0\.0\.1|(www\.)?banju-ai\.top|[a-z0-9-]+\.(pages|workers)\.dev)$/.test(host)) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

function codeMail(code) {
  return `<div style="font-family:-apple-system,Segoe UI,Roboto,sans-serif;background:#0b0c10;padding:32px;color:#eef0f6">
  <div style="max-width:420px;margin:0 auto;background:#14161d;border-radius:20px;padding:28px">
    <div style="font-size:15px;color:#9aa3b2">半句</div>
    <div style="font-size:19px;font-weight:600;margin:6px 0 18px">你的验证码</div>
    <div style="font-size:34px;letter-spacing:8px;font-weight:700;color:#0a84ff">${code}</div>
    <div style="font-size:13px;color:#9aa3b2;margin-top:18px;line-height:1.7">
      10 分钟内有效，只能用来注册一次。<br>
      不是你本人操作？忽略这封邮件即可，什么都不会发生。
    </div>
    <div style="border-top:1px solid #232838;margin-top:24px;padding-top:14px;font-size:12px;color:#6b7383;line-height:1.9">
      半句 · 她说半句，你接下半句<br>
      这封邮件由系统自动发送，不用回复。
    </div>
  </div>
</div>`;
}

// 注意：这个 json 必须带 CORS 头。
// 前端在 banju.pages.dev，接口在 *.workers.dev，是两个源；
// 少了 Access-Control-Allow-Origin，浏览器会直接报 Failed to fetch。
function json(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Headers":
        "content-type, x-relay-target, x-relay-key, x-relay-session, x-banju-device, x-banju-token, x-admin-key",
      "Access-Control-Allow-Methods": "GET, POST, PATCH, DELETE, OPTIONS",
      "Access-Control-Max-Age": "86400",
    },
  });
}
