// 用户自愿匿名贡献的脱敏对话样本池（D1 审核暂存 → 一键/批量同步到私有 GitHub 数据仓库）
//
// 隐私与安全红线：
//   1. 严格 Opt-In：请求必须显式携带 consent === true，默认永不收集；
//   2. 双重脱敏：前端浏览器本机已先跑 8 类 PII 脱敏，服务端入库前和同步 GitHub 前再次兜底清洗；
//   3. 不存账号邮箱、不存 IP、不存真实联系人姓名；
//   4. 仅同步至管理员指定的「私有」GitHub 数据仓库（使用细粒度 PAT 存在 Worker Secret `GITHUB_DATASET_TOKEN`），
//      绝不写入业务代码仓库或公开仓库。

import { rateLimit, clientIp } from "./ratelimit.js";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "content-type, authorization, x-admin-key, x-banju-token, x-banju-device",
  "Access-Control-Allow-Methods": "GET, POST, PATCH, DELETE, OPTIONS",
};

function json(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { ...CORS, "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
  });
}

let ready = false;
async function ensureTables(db) {
  if (ready || !db) return;
  await db
    .prepare(
      `CREATE TABLE IF NOT EXISTS contributed_samples (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        ts INTEGER NOT NULL,
        sample_hash TEXT NOT NULL UNIQUE,
        her TEXT NOT NULL,
        ctx TEXT NOT NULL DEFAULT '[]',
        verdict TEXT NOT NULL DEFAULT '{}',
        scripts TEXT NOT NULL DEFAULT '[]',
        user_verdict TEXT NOT NULL DEFAULT '',
        reason TEXT NOT NULL DEFAULT '',
        chosen INTEGER NOT NULL DEFAULT -1,
        stage TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'pending',
        synced_at INTEGER NOT NULL DEFAULT 0,
        synced_path TEXT NOT NULL DEFAULT ''
      )`,
    )
    .run();
  await db
    .prepare(
      `CREATE TABLE IF NOT EXISTS site_settings (
        k TEXT PRIMARY KEY,
        v TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      )`,
    )
    .run();
  ready = true;
}

/** 服务端二次 PII 兜底脱敏：与前端 8 类规则对齐，防止绕过客户端直传敏感信息 */
export function scrubPII(raw) {
  let s = String(raw || "").replace(/[\u200b\u200e\u200f\ufeff]/g, "").trim();
  if (!s) return "";
  s = s.replace(/https?:\/\/[^\s"'<>）)》】]+/gi, "[链接]");
  s = s.replace(/(?<!\d)[1-9]\d{5}(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}[\dXx](?!\d)/g, "[证件号]");
  s = s.replace(/(?<!\d)(?:\d{4}[\s-]?){3}\d{4,7}(?!\d)/g, "[卡号]");
  s = s.replace(/(?<!\d)1[3-9]\d[\s-]?\d{4}[\s-]?\d{4}(?!\d)/g, "[手机号]");
  s = s.replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, "[邮箱]");
  s = s.replace(/((?:微信号|微信|vx|wx|QQ号|qq号|扣扣|支付宝账号?)\s*[:：是叫为]?\s*)[A-Za-z0-9_-]{5,24}/gi, "$1[账号]");
  s = s.replace(
    /(?:[\u4e00-\u9fa5A-Za-z0-9]{1,12}(?:小区|花园|公寓|大厦|广场|苑|府|里|村|路|街|巷))?\s*(?:\d{1,4}[号栋幢座]\s*(?:楼)?\s*(?:\d{1,3}单元\s*)?\d{2,5}[室房号]?|\d{1,3}单元\s*\d{2,5}[室房]?)/gu,
    "[详细地址]",
  );
  s = s.replace(/(?:转账|红包|发了|收款|付了|微信转账)\s*[¥￥]?\s*\d+(?:\.\d{1,2})?\s*元?/gu, "[金额]");
  s = s.replace(/[¥￥]\s*\d+(?:\.\d{1,2})?/g, "[金额]");
  return s.replace(/\s{2,}/g, " ").trim();
}

async function sha256Hex(str) {
  const bytes = new TextEncoder().encode(str);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function utf8ToBase64(str) {
  const bytes = new TextEncoder().encode(str);
  let bin = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

function base64ToUtf8(b64) {
  const bin = atob(String(b64 || "").replace(/\s+/g, ""));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder("utf-8").decode(bytes);
}

async function getSetting(db, k, fallback = "") {
  const row = await db.prepare("SELECT v FROM site_settings WHERE k = ?").bind(k).first().catch(() => null);
  return row && typeof row.v === "string" ? row.v : fallback;
}

async function setSetting(db, k, v) {
  const now = Math.floor(Date.now() / 1000);
  await db
    .prepare("INSERT INTO site_settings(k, v, updated_at) VALUES(?,?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v, updated_at=excluded.updated_at")
    .bind(k, String(v ?? ""), now)
    .run();
}

/** 公开接口：用户显式自愿贡献一条脱敏对话样本 */
export async function submitSample(request, env) {
  if (!env.DB) return json({ error: "服务未配置存储" }, 503);
  const ip = clientIp(request);
  const rl = await rateLimit(env, request, `contribute:${ip}`, 30, 60);
  if (!rl.ok) return json({ error: "提交太频繁，请稍后再试" }, 429);

  const b = await request.json().catch(() => null);
  if (!b || b.consent !== true) {
    return json({ error: "需要用户明确授权（consent: true）才允许接收脱敏样本" }, 400);
  }

  const her = scrubPII(b.her).slice(0, 400);
  if (!her) return json({ error: "缺少有效对话内容" }, 400);

  const ctx = Array.isArray(b.ctx)
    ? b.ctx.slice(-8).map((x) => scrubPII(x).slice(0, 200)).filter(Boolean)
    : [];
  const scripts = Array.isArray(b.scripts)
    ? b.scripts.slice(0, 6).map((x) => scrubPII(x).slice(0, 120)).filter(Boolean)
    : [];
  const verdict = b.verdict && typeof b.verdict === "object"
    ? {
        type: String(b.verdict.type || "").slice(0, 8),
        temp: String(b.verdict.temp || "").slice(0, 16),
        attract: String(b.verdict.attract || "").slice(0, 16),
        should: b.verdict.should === false ? false : true,
        label: String(b.verdict.label || "").slice(0, 60),
      }
    : {};
  const userVerdict = ["up", "down", "copy", "manual"].includes(String(b.user_verdict || ""))
    ? String(b.user_verdict)
    : "manual";
  const reason = scrubPII(b.reason).slice(0, 60);
  const chosen = Number.isInteger(b.chosen) && b.chosen >= 0 && b.chosen < 8 ? b.chosen : -1;
  const stage = String(b.stage || "").slice(0, 24);

  await ensureTables(env.DB);
  const hash = await sha256Hex(JSON.stringify({ her, ctx, scripts, userVerdict, reason }));
  const now = Math.floor(Date.now() / 1000);

  await env.DB.prepare(
    `INSERT INTO contributed_samples(ts, sample_hash, her, ctx, verdict, scripts, user_verdict, reason, chosen, stage, status)
     VALUES(?,?,?,?,?,?,?,?,?,?,'pending')
     ON CONFLICT(sample_hash) DO UPDATE SET
       user_verdict = CASE WHEN excluded.user_verdict != 'manual' THEN excluded.user_verdict ELSE contributed_samples.user_verdict END,
       reason = CASE WHEN excluded.reason != '' THEN excluded.reason ELSE contributed_samples.reason END,
       chosen = CASE WHEN excluded.chosen >= 0 THEN excluded.chosen ELSE contributed_samples.chosen END`,
  )
    .bind(
      now,
      hash,
      her,
      JSON.stringify(ctx),
      JSON.stringify(verdict),
      JSON.stringify(scripts),
      userVerdict,
      reason,
      chosen,
      stage,
    )
    .run();

  return json({ ok: true, id: hash.slice(0, 12) });
}

export async function countPendingSamples(env) {
  if (!env.DB) return 0;
  await ensureTables(env.DB);
  const row = await env.DB.prepare("SELECT COUNT(*) n FROM contributed_samples WHERE status IN ('pending','approved')").first().catch(() => null);
  return row ? Number(row.n) || 0 : 0;
}

/** 管理后台：样本池列表 / 审核 / 配置 GitHub 仓库 / 导出 JSONL */
export async function adminSamples(request, env, url) {
  if (!env.DB) return json({ error: "缺少 DB" }, 503);
  await ensureTables(env.DB);

  if (request.method === "GET") {
    const status = String(url.searchParams.get("status") || "all");
    const exportFmt = url.searchParams.get("export") || "";

    const [tot, pend, appr, sync, rej] = await Promise.all([
      env.DB.prepare("SELECT COUNT(*) n FROM contributed_samples").first(),
      env.DB.prepare("SELECT COUNT(*) n FROM contributed_samples WHERE status = 'pending'").first(),
      env.DB.prepare("SELECT COUNT(*) n FROM contributed_samples WHERE status = 'approved'").first(),
      env.DB.prepare("SELECT COUNT(*) n FROM contributed_samples WHERE status = 'synced'").first(),
      env.DB.prepare("SELECT COUNT(*) n FROM contributed_samples WHERE status = 'rejected'").first(),
    ]);

    const where =
      status === "pending" || status === "approved" || status === "synced" || status === "rejected"
        ? "WHERE status = ?"
        : "";
    const stmt = env.DB.prepare(
      `SELECT id, ts, sample_hash, her, ctx, verdict, scripts, user_verdict, reason, chosen, stage, status, synced_at, synced_path
       FROM contributed_samples ${where} ORDER BY id DESC LIMIT 120`,
    );
    const { results } = where ? await stmt.bind(status).all() : await stmt.all();

    const items = (results || []).map((r) => ({
      id: r.id,
      ts: r.ts,
      hash: String(r.sample_hash || "").slice(0, 12),
      her: r.her,
      ctx: safeJson(r.ctx, []),
      verdict: safeJson(r.verdict, {}),
      scripts: safeJson(r.scripts, []),
      user_verdict: r.user_verdict,
      reason: r.reason,
      chosen: r.chosen,
      stage: r.stage,
      status: r.status,
      synced_at: r.synced_at,
      synced_path: r.synced_path,
    }));

    if (exportFmt === "jsonl") {
      const lines = items
        .filter((x) => x.status !== "rejected")
        .map((x) =>
          JSON.stringify({
            ts: x.ts,
            her: x.her,
            ctx: x.ctx,
            verdict: x.verdict,
            scripts: x.scripts,
            user_verdict: x.user_verdict,
            reason: x.reason,
            chosen: x.chosen,
            stage: x.stage,
          }),
        );
      return new Response(lines.join("\n") + (lines.length ? "\n" : ""), {
        status: 200,
        headers: {
          ...CORS,
          "Content-Type": "application/x-ndjson; charset=utf-8",
          "Content-Disposition": `attachment; filename="banju-samples-${new Date().toISOString().slice(0, 10)}.jsonl"`,
        },
      });
    }

    const repo = (await getSetting(env.DB, "github_dataset_repo", env.GITHUB_DATASET_REPO || "")).trim();
    const branch = (await getSetting(env.DB, "github_dataset_branch", env.GITHUB_DATASET_BRANCH || "main")).trim() || "main";

    return json({
      ok: true,
      summary: {
        total: tot?.n || 0,
        pending: pend?.n || 0,
        approved: appr?.n || 0,
        synced: sync?.n || 0,
        rejected: rej?.n || 0,
      },
      github: {
        repo,
        branch,
        token_configured: Boolean(env.GITHUB_DATASET_TOKEN && String(env.GITHUB_DATASET_TOKEN).trim()),
      },
      items,
    });
  }

  if (request.method === "PATCH") {
    const b = await request.json().catch(() => ({}));
    if (b.action === "config") {
      const repo = String(b.repo || "").trim();
      const branch = String(b.branch || "main").trim() || "main";
      if (repo && !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)) {
        return json({ error: "仓库格式应为 owner/repo（例如 shisiyu-cmd/banju-dataset）" }, 400);
      }
      await setSetting(env.DB, "github_dataset_repo", repo);
      await setSetting(env.DB, "github_dataset_branch", branch);
      return json({ ok: true, repo, branch });
    }
    const id = Number(b.id);
    if (!id) return json({ error: "缺少 id" }, 400);
    if (b.action === "delete") {
      await env.DB.prepare("DELETE FROM contributed_samples WHERE id = ?").bind(id).run();
      return json({ ok: true });
    }
    const nextStatus = String(b.status || "");
    if (!["pending", "approved", "rejected"].includes(nextStatus)) {
      return json({ error: "非法状态" }, 400);
    }
    await env.DB.prepare("UPDATE contributed_samples SET status = ? WHERE id = ?").bind(nextStatus, id).run();
    return json({ ok: true, status: nextStatus });
  }

  return json({ error: "不支持的方法" }, 405);
}

/** 管理后台：把已审核（或待审核）的脱敏样本一键归档同步到私有 GitHub 数据仓库 */
export async function syncSamplesToGitHub(request, env) {
  if (!env.DB) return json({ error: "缺少 DB" }, 503);
  await ensureTables(env.DB);

  const token = String(env.GITHUB_DATASET_TOKEN || "").trim();
  if (!token) {
    return json(
      {
        error:
          "尚未配置 GITHUB_DATASET_TOKEN（请在 deploy/worker 运行 wrangler secret put GITHUB_DATASET_TOKEN 写入仅限私有数据仓库的 Fine-Grained PAT）",
      },
      400,
    );
  }

  const b = await request.json().catch(() => ({}));
  const repo = (
    String(b.repo || "").trim() ||
    (await getSetting(env.DB, "github_dataset_repo", env.GITHUB_DATASET_REPO || ""))
  ).trim();
  const branch = (
    String(b.branch || "").trim() ||
    (await getSetting(env.DB, "github_dataset_branch", env.GITHUB_DATASET_BRANCH || "main"))
  ).trim() || "main";

  if (!repo || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)) {
    return json({ error: "请先在上方填写私有 GitHub 数据仓库（格式：owner/repo）" }, 400);
  }

  // 安全校验：确认目标仓库存在且为私有仓库（防止误写进公开仓库泄露数据！）
  const repoInfoRes = await fetch(`https://api.github.com/repos/${repo}`, {
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/vnd.github+json",
      "User-Agent": "banju-dataset-sync/1.0",
    },
  });
  if (!repoInfoRes.ok) {
    return json({ error: `无法访问仓库 ${repo}（HTTP ${repoInfoRes.status}），请检查仓库名与 PAT 权限` }, 400);
  }
  const repoInfo = await repoInfoRes.json().catch(() => ({}));
  if (repoInfo.private !== true) {
    return json(
      { error: `安全拦截：目标仓库 ${repo} 是公开仓库！请先在 GitHub 将其设为 Private 私有仓库再同步用户样本。` },
      403,
    );
  }

  const approvedOnly = b.approved_only === true;
  const where = approvedOnly ? "WHERE status = 'approved'" : "WHERE status IN ('approved','pending')";
  const { results } = await env.DB.prepare(
    `SELECT id, ts, sample_hash, her, ctx, verdict, scripts, user_verdict, reason, chosen, stage
     FROM contributed_samples ${where} ORDER BY id ASC LIMIT 200`,
  ).all();

  if (!results || !results.length) {
    return json({ ok: true, synced: 0, message: "没有待同步的脱敏样本" });
  }

  const today = new Date().toISOString().slice(0, 10);
  const ym = today.slice(0, 7);
  const filePath = `datasets/${ym}/samples-${today}.jsonl`;
  const apiUrl = `https://api.github.com/repos/${repo}/contents/${filePath}`;

  // 读取当日已存在的 JSONL 文件以便追加（不覆盖）
  let existingContent = "";
  let existingSha = "";
  const getRes = await fetch(`${apiUrl}?ref=${encodeURIComponent(branch)}`, {
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/vnd.github+json",
      "User-Agent": "banju-dataset-sync/1.0",
    },
  });
  if (getRes.ok) {
    const existing = await getRes.json().catch(() => ({}));
    existingSha = String(existing.sha || "");
    if (existing.content) {
      existingContent = base64ToUtf8(existing.content);
    }
  }

  const newLines = results.map((r) =>
    JSON.stringify({
      id: r.id,
      hash: String(r.sample_hash || "").slice(0, 12),
      ts: r.ts,
      her: scrubPII(r.her),
      ctx: safeJson(r.ctx, []).map((x) => scrubPII(x)),
      verdict: safeJson(r.verdict, {}),
      scripts: safeJson(r.scripts, []).map((x) => scrubPII(x)),
      user_verdict: r.user_verdict,
      reason: scrubPII(r.reason),
      chosen: r.chosen,
      stage: r.stage,
    }),
  );

  const merged =
    (existingContent ? existingContent.replace(/\s*$/, "\n") : "") + newLines.join("\n") + "\n";

  const putRes = await fetch(apiUrl, {
    method: "PUT",
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/vnd.github+json",
      "Content-Type": "application/json",
      "User-Agent": "banju-dataset-sync/1.0",
    },
    body: JSON.stringify({
      message: `data: sync ${results.length} desensitized samples (${today})`,
      content: utf8ToBase64(merged),
      branch,
      ...(existingSha ? { sha: existingSha } : {}),
    }),
  });

  if (!putRes.ok) {
    const errBody = await putRes.text().catch(() => "");
    return json({ error: `GitHub 写入失败（HTTP ${putRes.status}）：${errBody.slice(0, 180)}` }, 502);
  }

  const now = Math.floor(Date.now() / 1000);
  const ids = results.map((r) => r.id);
  const placeholders = ids.map(() => "?").join(",");
  await env.DB.prepare(
    `UPDATE contributed_samples SET status = 'synced', synced_at = ?, synced_path = ? WHERE id IN (${placeholders})`,
  )
    .bind(now, filePath, ...ids)
    .run();

  return json({ ok: true, synced: results.length, repo, branch, path: filePath });
}

function safeJson(raw, fallback) {
  try {
    const v = JSON.parse(String(raw || ""));
    return v ?? fallback;
  } catch {
    return fallback;
  }
}
