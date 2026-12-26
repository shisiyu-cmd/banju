// 反馈落库：把「这一轮判断准不准 / 哪句被复制 / 哪句被换掉」记到 D1。
//
// 为什么要这张表
// --------------
// 前端原本把「准 / 不准」存在 IndexedDB 里（web/src/feedback.ts），只在设置页
// 导出一个 JSON —— 等于数据全在用户手机上睡觉，改不了任何东西。
// 这里把同一件事记到服务端，才谈得上「按类型看准率」「给候选学一个打分器」
// 「攒偏好对去微调」。
//
// 隐私口径（跟产品里写的保持一致）
// --------------------------------
// 默认只存**不带原文**的部分：她这句的哈希 + 长度、判断结论、候选话术、
// 点的是哪句、模型与耗时。原话 / 上下文 / 草稿只有在客户端明确带上
// `samples: true`（设置里那个开关，默认关）时才写进 her / ctx / draft 三列。
// 换句话说：不打开开关，服务端拿不到你说过什么。

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "content-type, x-relay-target, x-relay-key, x-relay-session, x-banju-device, x-banju-token, x-banju-round, x-admin-key",
  "Access-Control-Allow-Methods": "GET, POST, PATCH, DELETE, OPTIONS",
  "Access-Control-Max-Age": "86400",
};

function json(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { ...CORS, "Content-Type": "application/json; charset=utf-8" },
  });
}

let ready = null;

/** 建表一次就够；失败就把缓存清掉，下次重试。 */
async function ensureTurns(env) {
  if (ready === true) return;
  try {
    await env.DB.prepare(
      `CREATE TABLE IF NOT EXISTS turns (
         id INTEGER PRIMARY KEY AUTOINCREMENT,
         ts INTEGER NOT NULL,
         day TEXT NOT NULL,
         turn_key TEXT,
         user_id INTEGER,
         device TEXT,
         her_hash TEXT,
         her_len INTEGER,
         her TEXT,
         ctx TEXT,
         draft TEXT,
         analysis TEXT,
         scripts TEXT,
         chosen INTEGER,
         verdict TEXT,
         action TEXT,
         model TEXT,
         prompt_ver TEXT,
         latency_ms INTEGER
       )`,
    ).run();
    await env.DB.prepare("CREATE INDEX IF NOT EXISTS turns_day ON turns(day)").run();
    await env.DB.prepare(
      "CREATE INDEX IF NOT EXISTS turns_turn_key ON turns(turn_key)",
    ).run();
    ready = true;
  } catch (e) {
    ready = null;
    throw e;
  }
}

function clip(v, n) {
  const s = typeof v === "string" ? v : v == null ? "" : String(v);
  return s.length > n ? s.slice(0, n) : s;
}

function todayUTC() {
  return new Date().toISOString().slice(0, 10);
}

async function hash16(text) {
  const buf = new TextEncoder().encode(text);
  const dig = await crypto.subtle.digest("SHA-256", buf);
  return [...new Uint8Array(dig)]
    .slice(0, 8)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

/** 判断结果里的「结论」部分；带原文的字段（reason / evidence）默认不存。 */
function slimAnalysis(a) {
  if (!a || typeof a !== "object") return null;
  const pick = [
    "type",
    "confidence",
    "usable",
    "interval_hours",
    "tier",
    "temp",
    "temp_prior",
    "attract",
    "stop_contact",
    "message_function",
    "shit_test",
    "mentor_ids",
    "tension",
  ];
  const out = {};
  for (const k of pick) if (a[k] !== undefined) out[k] = a[k];
  if (a.features && typeof a.features === "object") {
    // 只留数值/布尔，别把文本特征整包带进来
    const f = {};
    for (const [k, v] of Object.entries(a.features)) {
      if (typeof v === "number" || typeof v === "boolean") f[k] = v;
    }
    out.features = f;
  }
  return out;
}

const ACTIONS = new Set([
  "verdict_up",
  "verdict_down",
  "verdict_clear",
  "copy",
  "retry",
  "ask",
]);

/**
 * POST /api/feedback
 * body: { turn, action, her, ctx, draft, analysis, scripts, chosen, model,
 *         prompt_ver, latency_ms, samples }
 */
export async function feedback(request, env) {
  const len = Number(request.headers.get("content-length") || 0);
  if (len > 24 * 1024) return json({ error: "这条反馈太大了" }, 413);

  let b;
  try {
    b = await request.json();
  } catch {
    return json({ error: "body 不是 JSON" }, 400);
  }
  if (!b || typeof b !== "object") return json({ error: "body 不是对象" }, 400);

  const action = clip(b.action, 24);
  if (!ACTIONS.has(action)) return json({ error: "未知的反馈类型" }, 400);

  await ensureTurns(env);

  const device = clip(request.headers.get("x-banju-device") || b.device || "", 64);
  const token = clip(request.headers.get("x-banju-token") || b.token || "", 64);

  // 限速按设备（没设备就按 IP），一个人一小时 120 条足够
  const who = device || request.headers.get("cf-connecting-ip") || "anon";
  const { rateLimit } = await import("./ratelimit.js");
  // 注意：rateLimit 返回的是 { ok, left }，不是 Response —— 别直接 return 它
  const gate = await rateLimit(env, request, "feedback", 120, 3600, who);
  if (gate && gate.ok === false) {
    return json({ error: "反馈发得太频繁了，等一会儿再试" }, 429);
  }

  let userId = null;
  if (token) {
    const row = await env.DB.prepare("SELECT id FROM users WHERE token = ?")
      .bind(token)
      .first();
    if (row) userId = row.id;
  }

  const samples = b.samples === true;
  const her = clip(b.her, 800);
  const scripts = Array.isArray(b.scripts)
    ? b.scripts.slice(0, 8).map((s) => clip(s, 200))
    : [];
  const ctx = Array.isArray(b.ctx)
    ? b.ctx.slice(-12).map((s) => clip(s, 300))
    : [];

  const now = Math.floor(Date.now() / 1000);
  const chosen = Number.isInteger(b.chosen) && b.chosen >= 0 ? b.chosen : null;

  const slim = slimAnalysis(b.analysis) ?? {};
  const chosenAngle = clip(b.chosen_angle, 24);
  const chosenFormula = clip(b.chosen_formula, 32);
  const stage = clip(b.stage || b.analysis?.stage?.stage, 24);
  const reason = clip(b.reason, 60);
  if (chosenAngle) slim.chosen_angle = chosenAngle;
  if (chosenFormula) slim.chosen_formula = chosenFormula;
  if (stage) slim.stage = stage;
  if (reason) slim.reason = reason;
  const herLen = her.length || (Number.isFinite(b.her_len) && b.her_len > 0 ? Math.min(2000, Math.round(b.her_len)) : null);

  await env.DB.prepare(
    `INSERT INTO turns
       (ts, day, turn_key, user_id, device, her_hash, her_len, her, ctx, draft,
        analysis, scripts, chosen, verdict, action, model, prompt_ver, latency_ms)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  )
    .bind(
      now,
      todayUTC(),
      clip(b.turn, 64) || null,
      userId,
      device || null,
      her ? await hash16(her) : null,
      herLen,
      samples ? her : null,
      samples && ctx.length ? JSON.stringify(ctx) : null,
      samples ? clip(b.draft, 400) || null : null,
      JSON.stringify(slim),
      JSON.stringify(scripts),
      chosen,
      action === "verdict_up"
        ? "up"
        : action === "verdict_down"
          ? "down"
          : action === "verdict_clear"
            ? "clear"
            : null,
      action,
      clip(b.model, 40) || null,
      clip(b.prompt_ver, 20) || null,
      Number.isFinite(b.latency_ms) ? Math.round(b.latency_ms) : null,
    )
    .run();

  return json({ ok: true });
}

function safeJsonParse(raw, fallback) {
  if (raw == null) return fallback;
  if (typeof raw !== "string") return raw;
  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

/** GET /api/admin/turns —— 后台看去重准率、采纳飞轮、不准原因与最近样本。 */
export async function adminTurns(request, env, url) {
  await ensureTurns(env);
  const full = url.searchParams.get("full") === "1";
  const filter = url.searchParams.get("filter") || "all";
  const limit = Math.min(200, Math.max(1, Number(url.searchParams.get("limit") || 50)));

  const byAction = await env.DB.prepare(
    "SELECT action, COUNT(*) n FROM turns GROUP BY action",
  ).all();
  const byDay = await env.DB.prepare(
    "SELECT day, COUNT(*) n FROM turns GROUP BY day ORDER BY day DESC LIMIT 14",
  ).all();

  // 按 turn_key 取每一轮的「最终」准/不准状态（避免点准又点不准/取消被重复计数）
  const latestVerdictCte = `
    WITH latest_v AS (
      SELECT t.turn_key, t.action, t.analysis
      FROM turns t
      INNER JOIN (
        SELECT COALESCE(turn_key, 'row_' || id) AS gk, MAX(id) AS max_id
        FROM turns
        WHERE action IN ('verdict_up','verdict_down','verdict_clear')
        GROUP BY gk
      ) m ON t.id = m.max_id
    )`;

  const upDown = await env.DB.prepare(
    `${latestVerdictCte}
     SELECT
       SUM(CASE WHEN action='verdict_up' THEN 1 ELSE 0 END) AS up,
       SUM(CASE WHEN action='verdict_down' THEN 1 ELSE 0 END) AS down
     FROM latest_v`,
  ).first();

  const distinctTurns = await env.DB.prepare(
    "SELECT COUNT(DISTINCT COALESCE(turn_key, 'row_' || id)) AS turns FROM turns",
  ).first();

  const byType = await env.DB.prepare(
    `${latestVerdictCte}
     SELECT
       COALESCE(json_extract(analysis, '$.type'), '未分类') AS type,
       SUM(CASE WHEN action='verdict_up' THEN 1 ELSE 0 END) AS up,
       SUM(CASE WHEN action='verdict_down' THEN 1 ELSE 0 END) AS down,
       COUNT(*) AS n
     FROM latest_v
     WHERE action IN ('verdict_up','verdict_down')
     GROUP BY type ORDER BY n DESC LIMIT 12`,
  ).all();

  const byReason = await env.DB.prepare(
    `${latestVerdictCte}
     SELECT json_extract(analysis, '$.reason') AS reason, COUNT(*) AS n
     FROM latest_v
     WHERE action = 'verdict_down' AND json_extract(analysis, '$.reason') IS NOT NULL
     GROUP BY reason ORDER BY n DESC LIMIT 10`,
  ).all();

  const adoptRow = await env.DB.prepare(
    `SELECT
       SUM(CASE WHEN action='copy' THEN 1 ELSE 0 END) copies,
       SUM(CASE WHEN action='retry' THEN 1 ELSE 0 END) retries
     FROM turns`,
  ).first();
  const byAngle = await env.DB.prepare(
    `SELECT json_extract(analysis, '$.chosen_angle') AS angle, COUNT(*) n
       FROM turns
      WHERE action = 'copy' AND json_extract(analysis, '$.chosen_angle') IS NOT NULL
      GROUP BY angle ORDER BY n DESC LIMIT 8`,
  ).all();
  const byFormula = await env.DB.prepare(
    `SELECT json_extract(analysis, '$.chosen_formula') AS formula, COUNT(*) n
       FROM turns
      WHERE action = 'copy' AND json_extract(analysis, '$.chosen_formula') IS NOT NULL
      GROUP BY formula ORDER BY n DESC LIMIT 12`,
  ).all();
  const weakTypes = await env.DB.prepare(
    `SELECT
       COALESCE(json_extract(analysis, '$.type'), 'unknown') AS type,
       COALESCE(json_extract(analysis, '$.stage'), '-') AS stage,
       SUM(CASE WHEN action='copy' THEN 1 ELSE 0 END) copies,
       SUM(CASE WHEN action='retry' THEN 1 ELSE 0 END) retries
     FROM turns
     WHERE action IN ('copy', 'retry')
     GROUP BY type, stage
     ORDER BY retries DESC, copies ASC
     LIMIT 10`,
  ).all();

  const whereClause =
    filter === "verdict"
      ? "WHERE action IN ('verdict_up','verdict_down','verdict_clear')"
      : filter === "down"
        ? "WHERE action = 'verdict_down'"
        : filter === "copy"
          ? "WHERE action = 'copy'"
          : filter === "retry"
            ? "WHERE action = 'retry'"
            : "";

  const recentRaw = await env.DB.prepare(
    `SELECT id, ts, day, turn_key, user_id, device, her_hash, her_len,
            ${full ? "her, ctx, draft," : ""} analysis, scripts, chosen, verdict,
            action, model, prompt_ver, latency_ms
       FROM turns ${whereClause} ORDER BY id DESC LIMIT ?`,
  )
    .bind(limit)
    .all();

  const recent = (recentRaw.results || []).map((r) => ({
    ...r,
    analysis: safeJsonParse(r.analysis, {}),
    scripts: safeJsonParse(r.scripts, []),
    ...(full && r.ctx ? { ctx: safeJsonParse(r.ctx, []) } : {}),
  }));

  const up = Number(upDown?.up || 0);
  const down = Number(upDown?.down || 0);
  const copies = Number(adoptRow?.copies || 0);
  const retries = Number(adoptRow?.retries || 0);
  return json({
    totals: {
      events: (byAction.results || []).reduce((s, r) => s + r.n, 0),
      turns: Number(distinctTurns?.turns || 0),
      up,
      down,
      up_rate: up + down > 0 ? Number((up / (up + down)).toFixed(3)) : null,
    },
    flywheel: {
      copies,
      retries,
      adopt_rate: copies + retries > 0 ? Number((copies / (copies + retries)).toFixed(3)) : null,
      by_angle: byAngle.results || [],
      by_formula: byFormula.results || [],
      weak_spots: weakTypes.results || [],
    },
    by_action: byAction.results || [],
    by_day: byDay.results || [],
    by_type: byType.results || [],
    by_reason: byReason.results || [],
    recent,
  });
}


let kbScoreCache = { ts: 0, payload: null };

/**
 * 内部接口：GET /api/internal/kb-scores（需 x-search-key）
 * 从最近 2000 条真实用户反馈中按贝叶斯平滑计算：
 *   1. 每条四库知识 ID（K / D / MP / PB / P / C / MC）的线上胜率加权分（-0.08 ~ +0.06），反哺四库检索重排；
 *   2. 各话术轨道（推拉调侃 / 高框架松弛 / 顺势推进）的全局与分阶段复制胜率加权（-0.8 ~ +0.8），反哺 Best-of-9 排序。
 * 10 分钟内存缓存，零额外模型消耗。
 */
export async function kbWinScores(request, env) {
  if (!env.SEARCH_KEY || (request.headers.get("x-search-key") || "") !== env.SEARCH_KEY) {
    return json({ error: "forbidden" }, 403);
  }
  const now = Date.now();
  if (kbScoreCache.payload && now - kbScoreCache.ts < 10 * 60 * 1000) {
    return json(kbScoreCache.payload);
  }
  if (!env.DB) return json({ ok: true, count: 0, scores: {}, angle_weights: {}, stage_angles: {} });
  try {
    await ensureTurns(env);
    const { results } = await env.DB.prepare(
      "SELECT analysis, verdict, action FROM turns ORDER BY id DESC LIMIT 2000",
    ).all();
    const stat = new Map();
    const angleStat = new Map();
    const stageAngleStat = new Map();
    const bump = (map, key, pos) => {
      const cur = map.get(key) || { pos: 0, neg: 0 };
      if (pos) cur.pos += 1;
      else cur.neg += 1;
      map.set(key, cur);
    };
    for (const row of results || []) {
      let a = null;
      try {
        a = row.analysis ? JSON.parse(row.analysis) : null;
      } catch {
        continue;
      }
      const isPos = row.verdict === "up" || row.action === "copy";
      const isNeg = row.verdict === "down" || row.action === "retry";
      if (!isPos && !isNeg) continue;

      const ids = Array.isArray(a?.mentor_ids) ? a.mentor_ids : [];
      for (const rawId of ids) {
        const id = String(rawId || "").trim();
        if (!/^(?:K|D|MP|PB|P|C|MC)\d{2,5}$/.test(id)) continue;
        bump(stat, id, isPos);
      }

      const angle = typeof a?.chosen_angle === "string" ? a.chosen_angle.trim() : "";
      const stage = typeof a?.stage === "string" ? a.stage.trim() : "";
      if (angle) {
        bump(angleStat, angle, isPos);
        if (stage) bump(stageAngleStat, `${stage}::${angle}`, isPos);
      } else if (isNeg && row.action === "retry") {
        // 未指定轨道的 retry 作为轻度负反馈，分摊校准各轨道先验
        for (const k of ["推拉调侃", "高框架松弛", "顺势推进"]) {
          const cur = angleStat.get(k) || { pos: 0, neg: 0 };
          cur.neg += 0.25;
          angleStat.set(k, cur);
        }
      }
    }
    const scores = {};
    for (const [id, { pos, neg }] of stat.entries()) {
      if (pos + neg < 2) continue;
      const rate = (pos + 1.5) / (pos + neg + 3);
      const delta = Math.max(-0.08, Math.min(0.06, Math.round((rate - 0.5) * 0.14 * 10000) / 10000));
      if (Math.abs(delta) >= 0.005) scores[id] = delta;
    }
    const smoothWeights = (map, minN) => {
      const out = {};
      for (const [key, { pos, neg }] of map.entries()) {
        if (pos + neg < minN) continue;
        const rate = (pos + 2) / (pos + neg + 4);
        const delta = Math.max(-0.8, Math.min(0.8, Math.round((rate - 0.5) * 1.6 * 1000) / 1000));
        if (Math.abs(delta) >= 0.04) out[key] = delta;
      }
      return out;
    };
    const angle_weights = smoothWeights(angleStat, 3);
    const stage_angles = smoothWeights(stageAngleStat, 4);
    const payload = {
      ok: true,
      updated_at: Math.floor(now / 1000),
      count: Object.keys(scores).length,
      scores,
      angle_weights,
      stage_angles,
    };
    kbScoreCache = { ts: now, payload };
    return json(payload);
  } catch {
    return json({ ok: true, count: 0, scores: {}, angle_weights: {}, stage_angles: {} });
  }
}
