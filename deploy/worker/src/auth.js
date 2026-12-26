// 账号：注册 / 邮箱验证 / 登录 / 忘记密码 / 重置
//
// 规则（按需求）
//   · 用邮箱登录
//   · 注册后必须点邮件里的链接验证，未验证不能登录
//   · 密码连错 5 次，锁 15 分钟
//   · 忘记密码走邮件重置链接（30 分钟有效，一次性）
//
// 账号和额度是两张表：accounts 管登录，users 管额度（账号码 bj_xxx）。
// 注册成功时自动建一条 users，额度取环境变量 DEFAULT_QUOTA / DEFAULT_DAYS。

import { hashPassword, verifyPassword, randomToken, validEmail } from "./crypto.js";
import { sendMail, mailReady } from "./mail.js";
import { rateLimit, clientIp } from "./ratelimit.js";
import { logError } from "./observability.js";
import { consumeTicket } from "./signup.js";
import { consumeInvite } from "./invites.js";
import { effective } from "./billing.js";

const MAX_FAILS = 5;
const LOCK_MS = 15 * 60 * 1000;
const VERIFY_TTL = 24 * 60 * 60; // 24h
const RESET_TTL = 30 * 60; // 30min

/**
 * 注册即试用：默认 7 天、每天 15 次，可用环境变量覆盖。
 * 到期不封号——effective() 会把它降回免费版（每天 5 次）。
 */
export function trialDefaults(env) {
  const pick = (raw, fallback, lo, hi) => {
    const n = Number(raw);
    if (!Number.isFinite(n) || n <= 0) return fallback;
    return Math.max(lo, Math.min(hi, Math.floor(n)));
  };
  return {
    plan: "trial",
    quota: pick(env && env.DEFAULT_QUOTA, 15, 1, 5000),
    days: pick(env && env.DEFAULT_DAYS, 7, 1, 365),
  };
}

const SESSION_TTL = 30 * 24 * 60 * 60; // 30 天

function now() {
  return Math.floor(Date.now() / 1000);
}

function base(env, request) {
  return env.SITE_URL || new URL(request.url).origin;
}

function json(obj, status = 200, extra = {}) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Access-Control-Allow-Origin": "*",
      ...extra,
    },
  });
}

async function sendLink(env, request, kind, email, token) {
  const url =
    kind === "verify"
      ? `${base(env, request)}/api/auth/verify?token=${token}`
      : `${(env.SITE_URL || base(env, request)).replace(/\/+$/, "")}/?reset=${token}`;

  const title = kind === "verify" ? "验证你的邮箱" : "重置你的密码";
  const action = kind === "verify" ? "验证邮箱" : "设置新密码";
  const html = `
  <div style="font-family:system-ui,-apple-system,'Segoe UI',sans-serif;background:#0b0c10;color:#e9ecf3;padding:28px">
    <div style="max-width:520px;margin:0 auto;background:#12151d;border:1px solid #232838;border-radius:14px;padding:26px">
      <div style="font-size:17px;font-weight:600;margin-bottom:6px">半句</div>
      <div style="color:#98a0b0;font-size:13px;margin-bottom:20px">她说半句，你接下半句</div>
      <div style="font-size:15px;margin-bottom:18px">${title}</div>
      <a href="${url}" style="display:inline-block;background:#5b74ff;color:#fff;text-decoration:none;padding:11px 20px;border-radius:10px;font-size:14px">${action}</a>
      <div style="color:#6b7383;font-size:12px;margin-top:18px;word-break:break-all">${url}</div>
      <div style="color:#6b7383;font-size:12px;margin-top:14px">如果不是你操作，忽略这封邮件即可。</div>
      <div style="border-top:1px solid #232838;margin-top:24px;padding-top:14px;font-size:12px;color:#6b7383;line-height:1.9">
      半句 · 她说半句，你接下半句<br>
      这封邮件由系统自动发送，不用回复。
    </div>
    </div>
  </div>`;

  const sent = await sendMail(env, {
    to: email,
    subject: kind === "verify" ? "半句 · 验证邮箱" : "半句 · 重置密码",
    html,
  });
  return { sent: sent.ok, url, reason: sent.reason };
}

/* -------------------------------------------------------------- 注册 */

export async function register(request, env) {
  const b = await request.json().catch(() => ({}));
  const email = String(b.email || "").trim().toLowerCase();
  const password = String(b.password || "");
  const ticket = String(b.ticket || "");
  const invite = String(b.invite || "").trim();

  // 注册有两条路，任选其一：
  //   · 邮箱验证码：先发码、验证通过拿 ticket，再来设密码（证明邮箱是他的）
  //   · 邀请码：填码 + 邮箱 + 密码直接建号，不用人机验证、不用等邮件
  // 顺序上先卡邮箱/密码格式，再花掉凭证——别因为密码太短白烧一条码。
  if (!validEmail(email)) return json({ error: "邮箱格式不对" }, 400);
  if (password.length < 8) return json({ error: "密码至少 8 位" }, 400);

  const ts = now();
  const exists = await env.DB.prepare("SELECT id FROM accounts WHERE email = ?")
    .bind(email)
    .first();
  if (exists) return json({ error: "这个邮箱已经注册过了" }, 409);

  let grant = null;
  if (invite) {
    const rl = await rateLimit(env, request, "reg_invite", 10, 3600);
    if (!rl.ok) return json({ error: "注册太频繁，过一会儿再试" }, 429);
    const r = await consumeInvite(env, invite, email);
    if (!r.ok) return json({ error: r.error }, 400);
    grant = r.row;
  } else {
    if (!ticket) return json({ error: "先收邮箱验证码，或者填一条邀请码" }, 400);
    if (!(await consumeTicket(env, email, ticket))) {
      return json({ error: "邮箱验证已过期，请重新获取验证码" }, 400);
    }
  }

  // 两条路都直接 verified = 1：验证码那条已证明邮箱归属，邀请码那条靠「有码」当门槛
  const ins = await env.DB.prepare(
    "INSERT INTO accounts(email, pw, verified, created_at, last_login) VALUES(?,?,1,?,0)",
  )
    .bind(email, await hashPassword(password), ts)
    .run();
  const accId = ins.meta.last_row_id;

  // 顺手建额度记录：邀请码带了额度就按码给，没带就按默认试用
  try {
    const t = trialDefaults(env);
    const quota = grant && grant.quota_daily > 0 ? Math.min(5000, grant.quota_daily) : t.quota;
    const days = grant && grant.days > 0 ? Math.min(3650, grant.days) : t.days;
    const u = await env.DB.prepare(
      "INSERT INTO users(name, token, plan, quota_daily, expires_at, disabled, created_at) " +
        "VALUES(?,?,?,?,?,0,?)",
    )
      .bind(email.split("@")[0], randomToken(12), t.plan, quota, ts + days * 86400, ts)
      .run();
    await env.DB.prepare("UPDATE accounts SET user_id = ? WHERE id = ?")
      .bind(u.meta.last_row_id, accId)
      .run();
  } catch (e) {
    await logError(env, request, e, "建额度记录失败（账号已建）");
  }

  // 注册即登录
  const session = randomToken(24);
  await env.DB.prepare(
    "INSERT INTO sessions(token, account_id, created_at, expires_at) VALUES(?,?,?,?)",
  )
    .bind(session, accId, ts, ts + SESSION_TTL)
    .run();
  await env.DB.prepare("UPDATE accounts SET last_login = ? WHERE id = ?")
    .bind(ts, accId)
    .run();

  const acc = await env.DB.prepare("SELECT * FROM accounts WHERE id = ?").bind(accId).first();
  const user = acc && acc.user_id
    ? await env.DB.prepare("SELECT * FROM users WHERE id = ?").bind(acc.user_id).first()
    : null;

  return json({
    ok: true,
    session,
    email,
    name: user ? user.name : email,
    code: user ? user.token : "",
    plan: effective(user).plan,
    quota_daily: effective(user).quota_daily,
    expires_at: user ? user.expires_at : 0,
  });
}

export async function verifyEmail(request, env, url) {
  const token = url.searchParams.get("token") || "";
  const row = await env.DB.prepare(
    "SELECT * FROM email_tokens WHERE token = ? AND kind = 'verify' AND used = 0",
  )
    .bind(token)
    .first();

  if (!row || row.expires_at < now()) {
    return htmlPage("链接无效或已过期", "请回到登录页重新注册或联系管理员。", "/account");
  }

  await env.DB.prepare("UPDATE accounts SET verified = 1 WHERE email = ?").bind(row.email).run();
  await env.DB.prepare("UPDATE email_tokens SET used = 1 WHERE token = ?").bind(token).run();

  // 验证完直接把人送回产品本体，省得在另一个域名上再找路
  const site = (env.SITE_URL || base(env, request)).replace(/\/+$/, "");
  return Response.redirect(site + "/?verified=1", 302);
}

/* -------------------------------------------------------------- 登录 */

export async function login(request, env) {
  const b = await request.json().catch(() => ({}));
  const email = String(b.email || "").trim().toLowerCase();
  const password = String(b.password || "");

  const acc = await env.DB.prepare("SELECT * FROM accounts WHERE email = ?").bind(email).first();
  if (!acc) {
    // 不透露邮箱是否存在，但为了不多跑一次哈希，直接回通用错误
    return json({ error: "邮箱或密码不对" }, 401);
  }

  if (acc.locked_until && acc.locked_until > now()) {
    const mins = Math.ceil((acc.locked_until - now()) / 60);
    return json({ error: `密码错太多次，锁定中，还有 ${mins} 分钟`, locked: true }, 423);
  }

  const good = await verifyPassword(password, acc.pw);
  if (!good) {
    const failed = (acc.failed || 0) + 1;
    if (failed >= MAX_FAILS) {
      await env.DB.prepare("UPDATE accounts SET failed = ?, locked_until = ? WHERE id = ?")
        .bind(0, now() + LOCK_MS / 1000, acc.id)
        .run();
      return json(
        { error: `密码连错 ${MAX_FAILS} 次，账号锁定 15 分钟`, locked: true },
        423,
      );
    }
    await env.DB.prepare("UPDATE accounts SET failed = ? WHERE id = ?").bind(failed, acc.id).run();
    return json({ error: `邮箱或密码不对（还剩 ${MAX_FAILS - failed} 次机会）` }, 401);
  }

  if (!acc.verified) {
    return json({ error: "邮箱还没验证，去收件箱点一下验证链接" }, 403);
  }

  if (acc.disabled) return json({ error: "这个账号已停用" }, 403);

  await env.DB.prepare("UPDATE accounts SET failed = 0, locked_until = 0, last_login = ? WHERE id = ?")
    .bind(now(), acc.id)
    .run();

  const session = randomToken(24);
  await env.DB.prepare(
    "INSERT INTO sessions(token, account_id, created_at, expires_at) VALUES(?,?,?,?)",
  )
    .bind(session, acc.id, now(), now() + SESSION_TTL)
    .run();

  const user = await env.DB.prepare("SELECT * FROM users WHERE id = ?").bind(acc.user_id).first();
  const day = new Date().toISOString().slice(0, 10);
  const used = user
    ? await env.DB.prepare("SELECT n FROM usage_user WHERE day = ? AND user_id = ?")
        .bind(day, user.id)
        .first()
    : null;

  return json({
    ok: true,
    session,
    email: acc.email,
    name: user ? user.name : acc.email,
    code: user ? user.token : "",
    plan: effective(user).plan,
    quota_daily: effective(user).quota_daily,
    used_today: used ? used.n : 0,
    expires_at: user ? user.expires_at : 0,
  });
}

/* -------------------------------------------------------- 忘记密码 */

export async function forgot(request, env) {
  const b = await request.json().catch(() => ({}));
  const email = String(b.email || "").trim().toLowerCase();

  // 找回密码会发信，同样要限速，否则会刷爆日发信额度
  const rl = await rateLimit(env, request, "forgot", 5, 3600);
  if (!rl.ok) return json({ error: "请求太频繁，过一会儿再试" }, 429);

  if (!validEmail(email)) return json({ error: "邮箱格式不对" }, 400);

  const acc = await env.DB.prepare("SELECT * FROM accounts WHERE email = ?").bind(email).first();

  // 无论存不存在都回同样的结果，避免被拿来探测邮箱
  if (acc) {
    const token = randomToken();
    await env.DB.prepare(
      "INSERT INTO email_tokens(token, email, kind, expires_at, used) VALUES(?,?,?,?,0)",
    )
      .bind(token, email, "reset", now() + RESET_TTL)
      .run();
    const r = await sendLink(env, request, "reset", email, token);
    // 安全：重置链接只发到邮箱。邮件没发出去时绝不下发给请求者——
    // 否则任何人都能给任意已注册邮箱伪造一次「密码重置」并拿走链接。
    if (!r.sent) {
      await logError(env, request, new Error(`reset mail failed: ${r.reason}`), "forgot");
      // MAIL_DEV=1 是本地联调开关：只有它打开时才把链接带回给前端点
      if (env.MAIL_DEV === "1") {
        return json({ ok: true, mail_sent: false, reset_url: r.url });
      }
      return json({ ok: true, mail_sent: false });
    }
    return json({ ok: true, mail_sent: true });
  }

  return json({ ok: true, mail_sent: false });
}

export async function reset(request, env) {
  const b = await request.json().catch(() => ({}));
  const token = String(b.token || "");
  const password = String(b.password || "");
  if (password.length < 8) return json({ error: "密码至少 8 位" }, 400);

  // 过期判断放进 SELECT 的 WHERE；消费用条件 UPDATE 原子完成——
  // 两个并发请求里只有一个能把 used 翻成 1，另一个拿不到 changes
  const row = await env.DB.prepare(
    "SELECT email FROM email_tokens WHERE token = ? AND kind = 'reset' AND used = 0 AND expires_at >= ?",
  )
    .bind(token, now())
    .first();
  if (!row) return json({ error: "链接无效或已过期" }, 400);

  const consumed = await env.DB.prepare(
    "UPDATE email_tokens SET used = 1 WHERE token = ? AND used = 0",
  )
    .bind(token)
    .run();
  if (!consumed.meta.changes) return json({ error: "链接无效或已过期" }, 400);

  const pw = await hashPassword(password);
  await env.DB.prepare(
    "UPDATE accounts SET pw = ?, failed = 0, locked_until = 0, verified = 1 WHERE email = ?",
  )
    .bind(pw, row.email)
    .run();
  await env.DB.prepare("DELETE FROM sessions WHERE account_id = (SELECT id FROM accounts WHERE email = ?)")
    .bind(row.email)
    .run();

  return json({ ok: true });
}

/* ------------------------------------------------------------ 会话 */

export async function me(request, env) {
  const auth = request.headers.get("authorization") || "";
  const token = auth.replace(/^Bearer\s+/i, "").trim();
  if (!token) return json({ error: "没登录" }, 401);

  const s = await env.DB.prepare("SELECT * FROM sessions WHERE token = ?").bind(token).first();
  if (!s || s.expires_at < now()) return json({ error: "登录已过期" }, 401);

  const acc = await env.DB.prepare("SELECT * FROM accounts WHERE id = ?").bind(s.account_id).first();
  const user = await env.DB.prepare("SELECT * FROM users WHERE id = ?").bind(acc.user_id).first();
  const day = new Date().toISOString().slice(0, 10);
  const used = await env.DB.prepare(
    "SELECT n FROM usage_user WHERE day = ? AND user_id = ?",
  )
    .bind(day, acc.user_id)
    .first();

  return json({
    email: acc.email,
    verified: !!acc.verified,
    code: user ? user.token : "",
    plan: effective(user).plan,
    quota_daily: effective(user).quota_daily,
    used_today: used ? used.n : 0,
    expires_at: user ? user.expires_at : 0,
  });
}

export async function logout(request, env) {
  const auth = request.headers.get("authorization") || "";
  const token = auth.replace(/^Bearer\s+/i, "").trim();
  if (token) await env.DB.prepare("DELETE FROM sessions WHERE token = ?").bind(token).run();
  return json({ ok: true });
}

function htmlPage(title, text, next) {
  return new Response(
    `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
     <title>${title}</title>
     <body style="margin:0;background:#0b0c10;color:#e9ecf3;font:15px/1.7 system-ui,sans-serif;display:grid;place-items:center;height:100vh">
       <div style="text-align:center">
         <h1 style="font-size:20px">${title}</h1>
         <p style="color:#98a0b0">${text}</p>
         <a href="${next}" style="color:#8fa2ff">继续</a>
       </div>
     </body>`,
    { headers: { "Content-Type": "text/html; charset=utf-8" } },
  );
}


/* ------------------------------------------------------- Turnstile */

async function verifyTurnstile(env, token, ip) {
  try {
    const form = new URLSearchParams();
    form.set("secret", env.TURNSTILE_SECRET);
    form.set("response", token);
    if (ip && ip !== "unknown") form.set("remoteip", ip);

    const res = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
      method: "POST",
      body: form,
    });
    const data = await res.json();
    if (!data.success) {
      await logError(env, null, new Error("turnstile 失败"), JSON.stringify(data["error-codes"] || []));
    }
    return !!data.success;
  } catch (e) {
    await logError(env, null, e, "turnstile 请求异常");
    return false;
  }
}
