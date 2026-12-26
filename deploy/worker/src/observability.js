// 可观测性：健康检查 + 错误日志
//
// 出问题的时候，日志比「用户说不能用」有用得多。
// 这里只存「哪条路径、什么错、什么时候、哪个 IP（哈希后）」，
// 不存请求体 —— 客户的原文不应该进日志。

import { clientIp, ipKey } from "./ratelimit.js";

const KEEP_ROWS = 500;
const KEEP_DAYS = 7;

export async function health(env) {
  const out = {
    ok: true,
    service: "banju-relay",
    version: env.VERSION || "dev",
    time: new Date().toISOString(),
    checks: {
      db: "unknown",
      mail: env.MAIL_KEY && env.MAIL_FROM ? "configured" : "missing",
      turnstile: env.TURNSTILE_SECRET ? "enabled" : "off",
      custom_llm: env.CUSTOM_LLM_URL ? "configured" : "off",
    },
  };

  if (!env.DB) {
    out.ok = false;
    out.checks.db = "missing";
    return out;
  }

  try {
    const t0 = Date.now();
    await env.DB.prepare("SELECT 1").first();
    out.checks.db = "ok (" + (Date.now() - t0) + "ms)";
  } catch (e) {
    out.ok = false;
    out.checks.db = "error: " + String(e);
  }

  return out;
}

/** 记录一条错误。失败也不抛（日志不能把主流程带崩）。 */
export async function logError(env, request, err, extra = "") {
  if (!env.DB) return;
  try {
    const message = String((err && err.message) || err || "unknown").slice(0, 300);
    const stack = String((err && err.stack) || "").slice(0, 800);
    const url = request ? new URL(request.url) : null;
    await env.DB.prepare(
      "INSERT INTO errors(ts, path, message, detail, ip) VALUES(?,?,?,?,?)",
    )
      .bind(
        Math.floor(Date.now() / 1000),
        url ? url.pathname : "-",
        message,
        [stack, extra].filter(Boolean).join("\n---\n").slice(0, 1200),
        await ipKey(env, request),
      )
      .run();

    // 只留最近 N 条 + 7 天
    const cutoff = Math.floor(Date.now() / 1000) - KEEP_DAYS * 86400;
    await env.DB.prepare("DELETE FROM errors WHERE ts < ?").bind(cutoff).run();
    await env.DB.prepare(
      "DELETE FROM errors WHERE id NOT IN (SELECT id FROM errors ORDER BY id DESC LIMIT ?)",
    )
      .bind(KEEP_ROWS)
      .run();
  } catch {
    /* 日志失败就算了 */
  }
}

export async function listErrors(env, limit = 50) {
  if (!env.DB) return [];
  const cutoff = Math.floor(Date.now() / 1000) - KEEP_DAYS * 86400;
  try {
    await env.DB.prepare("DELETE FROM errors WHERE ts < ?").bind(cutoff).run();
  } catch {
    /* 清理失败不影响查询 */
  }
  const rows = await env.DB.prepare(
    "SELECT id, ts, path, message, detail, ip FROM errors WHERE ts >= ? ORDER BY id DESC LIMIT ?",
  )
    .bind(cutoff, Math.min(200, Math.max(1, limit)))
    .all();
  return rows.results || [];
}

export async function countRecentErrors(env) {
  if (!env.DB) return 0;
  const cutoff = Math.floor(Date.now() / 1000) - KEEP_DAYS * 86400;
  const row = await env.DB.prepare("SELECT COUNT(*) n FROM errors WHERE ts >= ?").bind(cutoff).first();
  return row ? Number(row.n || 0) : 0;
}

export async function clearErrors(env) {
  if (!env.DB) return;
  await env.DB.prepare("DELETE FROM errors").run();
}

const PROVIDERS = new Map([
  ["dashscope.aliyuncs.com", "dashscope"],
  ["api-inference.modelscope.cn", "modelscope"],
  ["api.groq.com", "groq"],
  ["open.bigmodel.cn", "zhipu"],
]);
const LATENCY_BUCKETS_MS = [250, 500, 1000, 1500, 2000, 3000, 5000, 8000, 12000, 20000, 30000, 60000, 120000];
let metricsTable;
let metricsPrunedHour = -Infinity;

/** 只记录托管请求的厂商、状态和首包耗时，不记录正文、IP 或 Key。 */
export async function recordProviderAttempts(env, attempts) {
  if (!env.DB || !attempts.length) return;
  try {
    metricsTable ??= env.DB.prepare(
      "CREATE TABLE IF NOT EXISTS provider_metrics(hour INTEGER, provider TEXT, status INTEGER, bucket_ms INTEGER, n INTEGER NOT NULL, PRIMARY KEY(hour, provider, status, bucket_ms))",
    ).run().catch((error) => { metricsTable = undefined; throw error; });
    await metricsTable;
    const hour = Math.floor(Date.now() / 3600000);
    const statements = [];
    for (const attempt of attempts) {
      const provider = attempt.provider || PROVIDERS.get(attempt.host);
      if (!provider) continue;
      const bucket = LATENCY_BUCKETS_MS.find((ms) => attempt.ms <= ms) ?? LATENCY_BUCKETS_MS.at(-1);
      statements.push(env.DB.prepare(
        "INSERT INTO provider_metrics(hour,provider,status,bucket_ms,n) VALUES(?,?,?,?,1) ON CONFLICT(hour,provider,status,bucket_ms) DO UPDATE SET n=n+1",
      ).bind(hour, provider, attempt.status, bucket));
    }
    if (!statements.length) return;
    const prune = hour - metricsPrunedHour >= 24;
    if (prune) statements.push(env.DB.prepare("DELETE FROM provider_metrics WHERE hour < ?").bind(hour - 7 * 24));
    await env.DB.batch(statements);
    if (prune) metricsPrunedHour = hour;
  } catch {
    /* 指标写入失败不影响模型结果 */
  }
}

export async function readProviderMetrics(env) {
  if (!env.DB) return {};
  try {
    const hour = Math.floor(Date.now() / 3600000);
    const { results = [] } = await env.DB.prepare(
      "SELECT provider,status,bucket_ms,SUM(n) AS n FROM provider_metrics WHERE hour >= ? GROUP BY provider,status,bucket_ms",
    ).bind(hour - 23).all();
    const groups = new Map();
    for (const row of results) {
      const group = groups.get(row.provider) ?? [];
      group.push(row);
      groups.set(row.provider, group);
    }
    const totalSuccess = results.filter((row) => row.status >= 200 && row.status < 300)
      .reduce((sum, row) => sum + Number(row.n), 0);
    return Object.fromEntries([...groups].map(([provider, rows]) => {
      rows.sort((a, b) => a.bucket_ms - b.bucket_ms);
      const attempts = rows.reduce((sum, row) => sum + Number(row.n), 0);
      const success = rows.filter((row) => row.status >= 200 && row.status < 300).reduce((sum, row) => sum + Number(row.n), 0);
      const rateLimited = rows.filter((row) => row.status === 429).reduce((sum, row) => sum + Number(row.n), 0);
      let remaining = Math.ceil(attempts * 0.95);
      const p95 = rows.find((row) => (remaining -= Number(row.n)) <= 0)?.bucket_ms ?? null;
      return [provider, { attempts, success, success_rate: success / attempts, hit_share: totalSuccess ? success / totalSuccess : 0,
        rate_limited: rateLimited, p95_headers_ms: p95 }];
    }));
  } catch {
    return {};
  }
}

/**
 * IP 不存明文：日志里只保留「同一个来源能不能对上」的能力。
 * 用 HMAC-SHA256(IP, IP_SALT) 前 12 字节做键，不可逆；盐不设时用内置常量。
 * clientIp 只在 Turnstile remoteip 参数等需要真 IP 的地方使用。
 */
