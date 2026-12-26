// 邀请码：拿一条码就能注册，不用过人机验证、不用等邮件验证码
//
// 为什么单独一张表：邀请码是「发出去的凭证」，要能批量生成、看用没用、
// 设次数和有效期；跟卡密（redeem_codes，换额度）不是一回事，别混。
//
// 表（第一次用到时自动建，省得为一张表单独跑迁移）：
//   invites(code, note, quota_daily, days, max_uses, uses,
//           expires_at, created_at, used_by, used_at)
//   expires_at = 0 表示永久有效；quota_daily / days = 0 表示按默认试用额度
//
// 码长 8 位（32 个字符表，去掉 I O 0 1），前缀 BJY- 与卡密 BANJU- 区分开。

import { rateLimit } from "./ratelimit.js";

const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const PREFIX = "BJY-";
const CODE_LEN = 13; // BJY-XXXX-XXXX
const MAX_USES_LIMIT = 1000;

let ready = null; // 一个 isolate 只建一次表

export function ensureInvites(env) {
  if (!ready) {
    ready = env.DB.prepare(
      "CREATE TABLE IF NOT EXISTS invites (" +
        "code TEXT PRIMARY KEY, note TEXT, quota_daily INTEGER, days INTEGER, " +
        "max_uses INTEGER, uses INTEGER, expires_at INTEGER, created_at INTEGER, " +
        "used_by TEXT, used_at INTEGER)",
    )
      .run()
      .catch((e) => {
        ready = null;
        throw e;
      });
  }
  return ready;
}

function now() {
  return Math.floor(Date.now() / 1000);
}

function clamp(raw, lo, hi, fallback) {
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(lo, Math.min(hi, Math.floor(n)));
}

/** 统一大小写、去掉空格和多余符号，允许用户只填后 8 位 */
export function normalizeInvite(raw) {
  let s = String(raw || "").trim().toUpperCase().replace(/[\s_]+/g, "");
  s = s.replace(/[^A-Z0-9-]/g, "");
  if (!s) return "";
  if (s.indexOf(PREFIX) !== 0) s = PREFIX + s.replace(/^-+/, "");
  return s;
}

function randomCode() {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  let s = "";
  for (let i = 0; i < 8; i++) s += ALPHABET[bytes[i] % ALPHABET.length];
  return PREFIX + s.slice(0, 4) + "-" + s.slice(4);
}

/** 查一条码能不能用（不消耗） */
export async function checkInvite(env, raw) {
  const code = normalizeInvite(raw);
  if (code.length !== CODE_LEN) {
    return { ok: false, error: "邀请码是 BJY-XXXX-XXXX 这种格式，检查一下有没有抄错" };
  }
  await ensureInvites(env);
  const row = await env.DB.prepare("SELECT * FROM invites WHERE code = ?").bind(code).first();
  if (!row) return { ok: false, error: "没有这条邀请码，检查一下有没有抄错" };

  const ts = now();
  if (row.expires_at && row.expires_at < ts) return { ok: false, error: "这条邀请码过期了" };
  if (row.uses >= row.max_uses) return { ok: false, error: "这条邀请码已经用完了" };
  return { ok: true, row };
}

/**
 * 消耗一次。用条件 UPDATE 抢占，并发下不会超发：
 * uses < max_uses 与有效期都写在 WHERE 里，谁先改到谁算。
 */
export async function consumeInvite(env, raw, who) {
  const c = await checkInvite(env, raw);
  if (!c.ok) return c;

  const ts = now();
  const r = await env.DB.prepare(
    "UPDATE invites SET uses = uses + 1, used_by = ?, used_at = ? " +
      "WHERE code = ? AND uses < max_uses AND (expires_at = 0 OR expires_at > ?)",
  )
    .bind(String(who || "").slice(0, 120), ts, c.row.code, ts)
    .run();

  if (!r.meta || !r.meta.changes) {
    return { ok: false, error: "这条邀请码刚好被别人用掉了，换一条或者稍后再试" };
  }
  const row = await env.DB.prepare("SELECT * FROM invites WHERE code = ?").bind(c.row.code).first();
  return { ok: true, row: row || c.row };
}

/** 批量生成（后台用） */
export async function mintInvites(env, opts) {
  const o = opts || {};
  await ensureInvites(env);

  const n = clamp(o.n, 1, 100, 10);
  const quota = clamp(o.quota_daily, 0, 5000, 0);
  const days = clamp(o.days, 0, 3650, 0);
  const maxUses = clamp(o.max_uses, 1, MAX_USES_LIMIT, 1);
  const validDays = clamp(o.valid_days, 0, 3650, 0);
  const note = String(o.note || "").slice(0, 60);
  const ts = now();
  const expires = validDays ? ts + validDays * 86400 : 0;

  const codes = [];
  for (let i = 0; i < n; i++) {
    let code = randomCode();
    for (let k = 0; k < 3; k++) {
      const dup = await env.DB.prepare("SELECT 1 FROM invites WHERE code = ?").bind(code).first();
      if (!dup) break;
      code = randomCode();
    }
    await env.DB.prepare(
      "INSERT INTO invites(code, note, quota_daily, days, max_uses, uses, expires_at, created_at, used_by, used_at) " +
        "VALUES(?,?,?,?,?,0,?,?,'',0)",
    )
      .bind(code, note, quota, days, maxUses, expires, ts)
      .run();
    codes.push(code);
  }

  return { ok: true, count: codes.length, codes, quota_daily: quota, days, max_uses: maxUses, expires_at: expires };
}

/* ------------------------------------------------------- 对外接口 */

/**
 * POST /api/auth/invite  { code }
 * 注册页填完码先问一句「这码还能用吗」，不消耗。
 * 必须限速：不然可以拿它当字典爆破接口。
 */
export async function checkRequest(request, env) {
  const b = await request.json().catch(() => ({}));
  const rl = await rateLimit(env, request, "invite_check", 20, 600);
  if (!rl.ok) return json({ ok: false, error: "查得太频繁，过一会儿再试" }, 429);

  const r = await checkInvite(env, b.code);
  if (!r.ok) return json({ ok: false, error: r.error }, 400);

  return json({
    ok: true,
    valid: true,
    quota_daily: r.row.quota_daily || 0,
    days: r.row.days || 0,
    uses_left: Math.max(0, r.row.max_uses - r.row.uses),
  });
}

/** /api/admin/invites：GET 列表 / POST 批量生成 / PATCH 作废 */
export async function adminInvites(request, env, url) {
  if (request.method === "GET") {
    await ensureInvites(env);
    const rows = await env.DB.prepare(
      "SELECT * FROM invites ORDER BY created_at DESC, code ASC LIMIT 300",
    ).all();
    const ts = now();
    const items = (rows.results || []).map((r) => ({
      ...r,
      state:
        r.expires_at && r.expires_at < ts
          ? "过期"
          : r.uses >= r.max_uses
            ? "用完"
            : "可用",
    }));
    return json({ items });
  }

  if (request.method === "POST") {
    const b = await request.json().catch(() => ({}));
    return json(await mintInvites(env, b));
  }

  if (request.method === "PATCH") {
    const b = await request.json().catch(() => ({}));
    const code = normalizeInvite(b.code);
    if (!code) return json({ error: "缺少邀请码" }, 400);
    await ensureInvites(env);
    const r = await env.DB.prepare("UPDATE invites SET expires_at = ? WHERE code = ?")
      .bind(now() - 1, code)
      .run();
    if (!r.meta || !r.meta.changes) return json({ error: "没有这条邀请码" }, 404);
    return json({ ok: true, code, state: "已作废" });
  }

  if (request.method === "DELETE") {
    const b = await request.json().catch(() => ({}));
    const code = normalizeInvite(b.code);
    if (!code) return json({ error: "缺少邀请码" }, 400);
    await ensureInvites(env);
    const row = await env.DB.prepare("SELECT uses FROM invites WHERE code = ?").bind(code).first();
    if (!row) return json({ error: "没有这条邀请码" }, 404);
    if (row.uses > 0) {
      return json({ error: "这条码已经被用过，留着做记录吧（要停用就用 PATCH 作废）" }, 400);
    }
    await env.DB.prepare("DELETE FROM invites WHERE code = ?").bind(code).run();
    return json({ ok: true, code });
  }

  return json({ error: "不支持的方法" }, 405);
}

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
