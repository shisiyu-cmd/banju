// 半句 · 会员与充值
//
// 收钱这件事分三层：
//   1. 套餐（PLANS）        —— 写死在代码里，改价改这里
//   2. 订单（orders）       —— 用户下单 → 扫码付款 → 后台点「已收款」→ 自动开通
//   3. 卡密（redeem_codes） —— 后台批量生成，用户自己输入兑换
//
// 没有营业执照，所以不接微信/支付宝官方接口：
// 收款码是个人码，确认靠后台点一下；量起来再换爱发电或正规商户号。

import { rateLimit } from "./ratelimit.js";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "content-type, authorization, x-admin-key",
  "Access-Control-Allow-Methods": "GET, POST, PATCH, DELETE, OPTIONS",
};

function json(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { ...CORS, "Content-Type": "application/json; charset=utf-8" },
  });
}

function nowSec() {
  return Math.floor(Date.now() / 1000);
}

/** 免费版：每天 5 次，永不过期 */
export const FREE = { plan: "free", quota_daily: 5 };

/** 付费套餐。价格单位元，quota 是每天可用次数 */
export const PLANS = [
  { id: "month", name: "月卡", days: 30, price: 8.9, quota: 68, badge: "" },
  { id: "quarter", name: "季卡", days: 90, price: 18.9, quota: 98, badge: "省 29%" },
  { id: "year", name: "年卡", days: 365, price: 68.9, quota: 128, badge: "最划算" },
];

export function findPlan(id) {
  return PLANS.find((p) => p.id === id) || null;
}

/**
 * 算「当前实际生效的套餐」。
 * 到期不封号，自动降级成免费版——愿意留下的人才会付钱。
 */
export function effective(user) {
  if (!user) return { plan: FREE.plan, quota_daily: FREE.quota_daily, expired: false };
  const expired = !!user.expires_at && user.expires_at < nowSec();
  if (expired) {
    return { plan: FREE.plan, quota_daily: FREE.quota_daily, expired: true, was: user.plan };
  }
  return {
    plan: user.plan || FREE.plan,
    quota_daily: Number(user.quota_daily) || FREE.quota_daily,
    expired: false,
  };
}

/* ------------------------------------------------------------ 会话 */

async function sessionUser(request, env) {
  const auth = request.headers.get("authorization") || "";
  const token = auth.replace(/^Bearer\s+/i, "").trim();
  if (!token) return null;

  const s = await env.DB.prepare("SELECT * FROM sessions WHERE token = ?").bind(token).first();
  if (!s || s.expires_at < nowSec()) return null;

  const acc = await env.DB.prepare("SELECT * FROM accounts WHERE id = ?").bind(s.account_id).first();
  if (!acc || acc.disabled) return null;

  const user = acc.user_id
    ? await env.DB.prepare("SELECT * FROM users WHERE id = ?").bind(acc.user_id).first()
    : null;

  return { acc, user };
}

/* ------------------------------------------------------------ 套餐 */

export async function plans(request, env) {
  return json({
    free: FREE,
    plans: PLANS,
    pay: {
      qr: env.PAY_QR || "",
      text: env.PAY_TEXT || "付款后，把订单号发给客服，收到就开通。",
    },
  });
}

/* ------------------------------------------------------------ 订单 */

function orderNo() {
  const t = Date.now().toString(36).toUpperCase().slice(-5);
  const bytes = new Uint8Array(4);
  crypto.getRandomValues(bytes);
  const r = [...bytes].map((b) => b.toString(36).toUpperCase().padStart(2, "0")).join("");
  return "BJ" + t + r.slice(0, 4);
}

export async function createOrder(request, env) {
  const who = await sessionUser(request, env);
  if (!who || !who.user) return json({ error: "先登录再充值" }, 401);

  const rlIp = await rateLimit(env, request, "order_ip", 10, 3600);
  if (!rlIp.ok) return json({ error: "下单太频繁，请稍后再试" }, 429);
  const rlAcc = await rateLimit(env, request, "order_acc", 10, 3600, `acc_${who.acc.id}`);
  if (!rlAcc.ok) return json({ error: "本小时下单次数过多，请稍后再试" }, 429);

  const b = await request.json().catch(() => ({}));
  const def = findPlan(String(b.plan || ""));
  if (!def) return json({ error: "没有这个套餐" }, 400);

  const no = orderNo();
  const ts = nowSec();
  await env.DB.prepare(
    "INSERT INTO orders(order_no, account_id, user_id, plan, amount, status, channel, note, created_at, paid_at) " +
      "VALUES(?,?,?,?,?,?,?,?,?,0)",
  )
    .bind(no, who.acc.id, who.user.id, def.id, def.price, "pending", "manual", "", ts)
    .run();

  return json({
    ok: true,
    order_no: no,
    plan: def.id,
    plan_name: def.name,
    amount: def.price,
    days: def.days,
    quota_daily: def.quota,
    pay: {
      qr: env.PAY_QR || "",
      text: env.PAY_TEXT || "付款后，把订单号发给客服，收到就开通。",
    },
  });
}

export async function orderStatus(request, env, url) {
  const who = await sessionUser(request, env);
  if (!who || !who.acc) return json({ error: "请先登录" }, 401);

  const rl = await rateLimit(env, request, "order_status", 60, 3600);
  if (!rl.ok) return json({ error: "查询太频繁，请稍后再试" }, 429);

  const no = String(url.searchParams.get("no") || "").trim();
  if (!no) return json({ error: "缺少订单号" }, 400);

  const row = await env.DB.prepare("SELECT * FROM orders WHERE order_no = ? AND account_id = ?")
    .bind(no, who.acc.id)
    .first();
  if (!row) return json({ error: "查不到这个订单" }, 404);

  return json({
    order_no: row.order_no,
    plan: row.plan,
    amount: row.amount,
    status: row.status,
    created_at: row.created_at,
    paid_at: row.paid_at,
  });
}

/* ------------------------------------------------------------ 卡密 */

const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

function randomCode() {
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  const chars = [...bytes].map((b) => CODE_ALPHABET[b % CODE_ALPHABET.length]);
  return "BANJU-" + chars.slice(0, 4).join("") + "-" + chars.slice(4, 8).join("") + "-" + chars.slice(8, 12).join("");
}

/** 把某个用户升到某个套餐（从「现在」或「原到期日」往后顺延） */
export async function grant(env, userId, planId, days, quota) {
  const user = await env.DB.prepare("SELECT * FROM users WHERE id = ?").bind(userId).first();
  if (!user) throw new Error("用户不存在");

  const ts = nowSec();
  const from = user.expires_at && user.expires_at > ts ? user.expires_at : ts;
  const expires = days ? from + days * 86400 : 0;

  await env.DB.prepare("UPDATE users SET plan = ?, quota_daily = ?, expires_at = ? WHERE id = ?")
    .bind(planId, quota, expires, userId)
    .run();

  return { plan: planId, quota_daily: quota, expires_at: expires };
}

export async function redeem(request, env) {
  const who = await sessionUser(request, env);
  if (!who || !who.user) return json({ error: "先登录再兑换" }, 401);

  const rlIp = await rateLimit(env, request, "redeem_ip", 10, 3600);
  if (!rlIp.ok) return json({ error: "兑换尝试太频繁，请 1 小时后再试" }, 429);
  const rlAcc = await rateLimit(env, request, "redeem_acc", 10, 3600, `acc_${who.acc.id}`);
  if (!rlAcc.ok) return json({ error: "本小时兑换次数已达上限，请稍后再试" }, 429);

  const b = await request.json().catch(() => ({}));
  const code = String(b.code || "").trim().toUpperCase();
  if (!code) return json({ error: "请输入兑换码" }, 400);

  const ts = nowSec();
  // 先原子占码：并发下只有一个人能占到
  const taken = await env.DB.prepare(
    "UPDATE redeem_codes SET used_by = ?, used_at = ? WHERE code = ? AND used_by = 0",
  )
    .bind(who.user.id, ts, code)
    .run();

  if (!taken.meta || taken.meta.changes === 0) {
    const row = await env.DB.prepare("SELECT * FROM redeem_codes WHERE code = ?").bind(code).first();
    if (!row) return json({ error: "兑换码不存在" }, 404);
    return json({ error: "这个兑换码已经被用过了" }, 409);
  }

  const row = await env.DB.prepare("SELECT * FROM redeem_codes WHERE code = ?").bind(code).first();
  const got = await grant(env, who.user.id, row.plan, row.days, row.quota_daily);

  return json({ ok: true, plan: got.plan, quota_daily: got.quota_daily, expires_at: got.expires_at });
}

/* ------------------------------------------------------------ 后台 */

export async function adminCodes(request, env, url) {
  if (request.method === "GET") {
    const rows = await env.DB.prepare(
      "SELECT c.*, u.name AS user_name FROM redeem_codes c LEFT JOIN users u ON u.id = c.used_by " +
        "ORDER BY c.created_at DESC LIMIT 200",
    ).all();
    return json({ items: rows.results || [] });
  }

  const b = await request.json().catch(() => ({}));
  const def = findPlan(String(b.plan || ""));
  if (!def) return json({ error: "没有这个套餐" }, 400);

  const n = Math.max(1, Math.min(50, Number(b.n) || 10));
  const note = String(b.note || "").slice(0, 60);
  const ts = nowSec();
  const codes = [];

  for (let i = 0; i < n; i++) {
    let code = randomCode();
    // 极小概率撞码，重试两次
    for (let k = 0; k < 3; k++) {
      const dup = await env.DB.prepare("SELECT 1 FROM redeem_codes WHERE code = ?").bind(code).first();
      if (!dup) break;
      code = randomCode();
    }
    await env.DB.prepare(
      "INSERT INTO redeem_codes(code, plan, days, quota_daily, note, used_by, used_at, created_at) " +
        "VALUES(?,?,?,?,?,0,0,?)",
    )
      .bind(code, def.id, def.days, def.quota, note, ts)
      .run();
    codes.push(code);
  }

  return json({ ok: true, plan: def.id, count: codes.length, codes });
}

export async function adminOrders(request, env) {
  if (request.method === "GET") {
    const rows = await env.DB.prepare(
      "SELECT o.*, a.email FROM orders o LEFT JOIN accounts a ON a.id = o.account_id " +
        "ORDER BY o.id DESC LIMIT 200",
    ).all();
    return json({ items: rows.results || [] });
  }

  const b = await request.json().catch(() => ({}));
  const id = Number(b.id);
  if (!id) return json({ error: "缺少订单 id" }, 400);

  const row = await env.DB.prepare("SELECT * FROM orders WHERE id = ?").bind(id).first();
  if (!row) return json({ error: "订单不存在" }, 404);
  if (row.status === "paid") return json({ ok: true, already: true });

  const def = findPlan(row.plan);
  if (!def) return json({ error: "订单套餐无效" }, 400);

  const got = await grant(env, row.user_id, def.id, def.days, def.quota);
  await env.DB.prepare("UPDATE orders SET status = 'paid', paid_at = ? WHERE id = ?")
    .bind(nowSec(), id)
    .run();

  return json({ ok: true, plan: got.plan, expires_at: got.expires_at });
}

/** 给 /api/auth/me 用：把「到期降级」也算出来 */
export async function accountBilling(env, userId) {
  const user = userId
    ? await env.DB.prepare("SELECT * FROM users WHERE id = ?").bind(userId).first()
    : null;
  const eff = effective(user);
  return {
    plan: eff.plan,
    quota_daily: eff.quota_daily,
    expires_at: user ? user.expires_at : 0,
    expired: eff.expired,
  };
}
