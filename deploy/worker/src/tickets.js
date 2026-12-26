// 用户反馈工单 + 可配置客服信息（存 D1，直通管理后台）

import { rateLimit } from "./ratelimit.js";
import { sendMail, mailReady } from "./mail.js";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "content-type, x-banju-device, x-banju-token, x-admin-key",
  "Access-Control-Allow-Methods": "GET, POST, PATCH, DELETE, OPTIONS",
  "Access-Control-Max-Age": "86400",
};

function json(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { ...CORS, "Content-Type": "application/json; charset=utf-8" },
  });
}

function clip(v, n) {
  const s = typeof v === "string" ? v : v == null ? "" : String(v);
  return s.trim().slice(0, n);
}

function todayUTC() {
  return new Date().toISOString().slice(0, 10);
}

const DEFAULT_SUPPORT = {
  email: "support@banju.example.com",
  hours: "每天 10:00–22:00（邮件 24 小时内回复）",
  wechat: "",
  notice: "",
};

const VALID_CATEGORIES = new Set(["reply", "feature", "billing", "bug", "other"]);

let tablesReady = false;

async function ensureTables(env) {
  if (tablesReady || !env.DB) return;
  await env.DB.prepare(
    `CREATE TABLE IF NOT EXISTS tickets (
       id INTEGER PRIMARY KEY AUTOINCREMENT,
       ts INTEGER NOT NULL,
       day TEXT NOT NULL,
       category TEXT NOT NULL,
       message TEXT NOT NULL,
       contact TEXT,
       user_id INTEGER,
       user_email TEXT,
       device TEXT,
       page TEXT,
       app_ver TEXT,
       status TEXT NOT NULL DEFAULT 'open',
       admin_note TEXT DEFAULT '',
       updated_at INTEGER NOT NULL
     )`,
  ).run();
  await env.DB.prepare("CREATE INDEX IF NOT EXISTS tickets_status_ts ON tickets(status, ts DESC)").run();
  await env.DB.prepare(
    `CREATE TABLE IF NOT EXISTS site_settings (
       k TEXT PRIMARY KEY,
       v TEXT NOT NULL,
       updated_at INTEGER NOT NULL
     )`,
  ).run();
  tablesReady = true;
}

export async function readSupportConfig(env) {
  if (!env.DB) return { ...DEFAULT_SUPPORT };
  await ensureTables(env);
  const rows = await env.DB.prepare(
    "SELECT k, v FROM site_settings WHERE k IN ('support_email','support_hours','support_wechat','support_notice')",
  ).all();
  const out = { ...DEFAULT_SUPPORT };
  for (const r of rows.results || []) {
    if (r.k === "support_email" && r.v) out.email = r.v;
    if (r.k === "support_hours" && r.v) out.hours = r.v;
    if (r.k === "support_wechat") out.wechat = r.v || "";
    if (r.k === "support_notice") out.notice = r.v || "";
  }
  return out;
}

/** GET /api/support-config —— 前端读取最新客服邮箱/服务时间/可选微信号（后台随时可改） */
export async function publicSupportConfig(env) {
  const cfg = await readSupportConfig(env);
  return json(cfg, 200);
}

/** POST /api/ticket —— 用户提交意见反馈 / 报 Bug / 客服留言，直通管理后台 */
export async function submitTicket(request, env) {
  const len = Number(request.headers.get("content-length") || 0);
  if (len > 16 * 1024) return json({ error: "提交内容太长了" }, 413);

  let b;
  try {
    b = await request.json();
  } catch {
    return json({ error: "请求格式不对" }, 400);
  }
  if (!b || typeof b !== "object") return json({ error: "请求格式不对" }, 400);

  const category = VALID_CATEGORIES.has(String(b.category || "")) ? String(b.category) : "other";
  const message = clip(b.message, 1500);
  if (message.length < 2) return json({ error: "请至少写 2 个字再提交" }, 400);

  await ensureTables(env);

  const device = clip(request.headers.get("x-banju-device") || b.device || "", 64);
  const token = clip(request.headers.get("x-banju-token") || b.token || "", 64);
  const who = device || request.headers.get("cf-connecting-ip") || "anon";
  const gate = await rateLimit(env, request, "ticket", 10, 3600, who);
  if (gate && gate.ok === false) {
    return json({ error: "提交太频繁了，请稍后再试或直接发邮件至 support@banju.example.com" }, 429);
  }

  let userId = null;
  let userEmail = clip(b.email, 120) || null;
  if (token) {
    const u = await env.DB.prepare("SELECT id, name FROM users WHERE token = ?").bind(token).first();
    if (u) {
      userId = u.id;
      const acc = await env.DB.prepare("SELECT email FROM accounts WHERE user_id = ?").bind(u.id).first().catch(() => null);
      if (acc && acc.email) userEmail = acc.email;
    }
  }

  const contact = clip(b.contact, 120) || userEmail || "";
  const page = clip(b.page, 120);
  const appVer = clip(b.app_ver, 32);
  const now = Math.floor(Date.now() / 1000);

  const res = await env.DB.prepare(
    `INSERT INTO tickets
       (ts, day, category, message, contact, user_id, user_email, device, page, app_ver, status, admin_note, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,'open','',?)`,
  )
    .bind(now, todayUTC(), category, message, contact || null, userId, userEmail, device || null, page || null, appVer || null, now)
    .run();

  const ticketId = res.meta?.last_row_id || 0;

  // 充值/卡密问题顺手发一封提醒邮件到客服邮箱（失败不影响工单提交）
  if (category === "billing" && mailReady(env)) {
    try {
      const cfg = await readSupportConfig(env);
      if (cfg.email) {
        await sendMail(env, {
          to: cfg.email,
          subject: `[半句新工单 #${ticketId}] 充值与卡密问题`,
          html: `<p><b>工单 #${ticketId}</b>（充值与卡密）</p><p>${message.replace(/</g, "&lt;").replace(/\n/g, "<br>")}</p><p>联系方式：${(contact || "未填").replace(/</g, "&lt;")}</p>`,
        });
      }
    } catch {
      /* 提醒邮件失败不影响入库 */
    }
  }

  return json({ ok: true, id: ticketId });
}

export async function countOpenTickets(env) {
  if (!env.DB) return 0;
  await ensureTables(env);
  const row = await env.DB.prepare("SELECT COUNT(*) n FROM tickets WHERE status = 'open'").first();
  return row ? Number(row.n || 0) : 0;
}

/** 管理后台：GET / PATCH / DELETE /api/admin/tickets */
export async function adminTickets(request, env, url) {
  await ensureTables(env);

  if (request.method === "GET") {
    const status = url.searchParams.get("status") || "all";
    const limit = Math.min(200, Math.max(1, Number(url.searchParams.get("limit") || 80)));
    const where = status === "open" ? "WHERE status = 'open'" : status === "done" ? "WHERE status = 'done'" : "";
    const [rows, counts] = await Promise.all([
      env.DB.prepare(
        `SELECT id, ts, day, category, message, contact, user_id, user_email, device, page, app_ver, status, admin_note, updated_at
           FROM tickets ${where}
           ORDER BY CASE WHEN status = 'open' THEN 0 ELSE 1 END, id DESC
           LIMIT ?`,
      )
        .bind(limit)
        .all(),
      env.DB.prepare(
        "SELECT SUM(CASE WHEN status='open' THEN 1 ELSE 0 END) AS open_n, SUM(CASE WHEN status='done' THEN 1 ELSE 0 END) AS done_n, COUNT(*) AS total FROM tickets",
      ).first(),
    ]);
    return json({
      items: rows.results || [],
      counts: {
        open: Number(counts?.open_n || 0),
        done: Number(counts?.done_n || 0),
        total: Number(counts?.total || 0),
      },
    });
  }

  if (request.method === "PATCH") {
    const b = await request.json().catch(() => ({}));
    const id = Number(b.id);
    if (!id) return json({ error: "缺少工单 id" }, 400);
    const sets = ["updated_at = ?"];
    const vals = [Math.floor(Date.now() / 1000)];
    if (b.status === "open" || b.status === "done") {
      sets.push("status = ?");
      vals.push(b.status);
    }
    if (typeof b.admin_note === "string") {
      sets.push("admin_note = ?");
      vals.push(b.admin_note.trim().slice(0, 500));
    }
    vals.push(id);
    await env.DB.prepare("UPDATE tickets SET " + sets.join(", ") + " WHERE id = ?").bind(...vals).run();
    return json({ ok: true });
  }

  if (request.method === "DELETE") {
    const b = await request.json().catch(() => ({}));
    const id = Number(b.id);
    if (!id) return json({ error: "缺少工单 id" }, 400);
    await env.DB.prepare("DELETE FROM tickets WHERE id = ?").bind(id).run();
    return json({ ok: true });
  }

  return json({ error: "不支持的方法" }, 405);
}

/** 管理后台：GET / PATCH /api/admin/support */
export async function adminSupport(request, env) {
  await ensureTables(env);
  if (request.method === "GET") {
    return json(await readSupportConfig(env));
  }
  if (request.method === "PATCH") {
    const b = await request.json().catch(() => ({}));
    const now = Math.floor(Date.now() / 1000);
    const pairs = [
      ["support_email", clip(b.email, 120) || DEFAULT_SUPPORT.email],
      ["support_hours", clip(b.hours, 120) || DEFAULT_SUPPORT.hours],
      ["support_wechat", clip(b.wechat, 64)],
      ["support_notice", clip(b.notice, 240)],
    ];
    for (const [k, v] of pairs) {
      await env.DB.prepare(
        "INSERT INTO site_settings(k, v, updated_at) VALUES(?,?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v, updated_at=excluded.updated_at",
      )
        .bind(k, v, now)
        .run();
    }
    return json({ ok: true, ...(await readSupportConfig(env)) });
  }
  return json({ error: "不支持的方法" }, 405);
}
