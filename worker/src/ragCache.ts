/**
 * 跨接口四库 RAG 检索缓存（/api/analyze → /api/turn 零重复召回与重排）。
 *
 * 隐私边界：
 * - D1 与内存只存 SHA-256 哈希键 + 公共知识库命中结果（K 原则 / Playbook / 实战对话对 / 战役棋谱）；
 * - 绝不落盘用户原文、聊天上下文或昵称。
 * - 命中时 /api/turn 直接跳过 bge-m3 向量化、4 路 Vectorize 查询和 3 路 bge-reranker-base，
 *   省去约 1.5–2.2 秒耗时并砍掉约 50% 的 Workers AI Neurons 消耗。
 */

import type { Hit } from "./engine";
import type { CaseHit, D1Like, KnowledgeQueryCtx, PairHit, PlaybookHit } from "./knowledgeCloud";

export interface RagBundle {
  kHits: Hit[];
  pbHits: PlaybookHit[];
  pairHits: PairHit[];
  caseHits: CaseHit[];
  qCtx?: KnowledgeQueryCtx;
  synthQuery?: string;
  backend?: string;
  cachedAt: number;
}

const RAG_TTL_MS = 10 * 60 * 1000; // 10 分钟足够覆盖看判断 → 点生成话术 → 切语气/重试
const RAG_LRU_MAX = 64;
const RAG_SCHEMA =
  "CREATE TABLE IF NOT EXISTS rag_bundle_cache (k TEXT PRIMARY KEY, v TEXT NOT NULL, ts INTEGER NOT NULL)";

const memLru = new Map<string, RagBundle>();
const ensuredDbs = new WeakSet<object>();

function lruSet(key: string, bundle: RagBundle): void {
  if (memLru.has(key)) memLru.delete(key);
  memLru.set(key, bundle);
  if (memLru.size > RAG_LRU_MAX) {
    const first = memLru.keys().next().value;
    if (first !== undefined) memLru.delete(first);
  }
}

async function ensureSchema(db: D1Like): Promise<boolean> {
  if (ensuredDbs.has(db as unknown as object)) return true;
  try {
    await db.prepare(RAG_SCHEMA).run();
    ensuredDbs.add(db as unknown as object);
    return true;
  } catch {
    return false;
  }
}

/** 根据本轮输入生成不含明文的 24 字符 SHA-256 哈希键。 */
export async function ragBundleKey(args: {
  text: string;
  ctx: string[];
  stage?: string | null;
  rerank: boolean;
}): Promise<string> {
  const tail = (args.ctx ?? [])
    .map((s) => String(s || "").trim())
    .filter(Boolean)
    .slice(-6)
    .join("\n");
  const raw = `rag4v1\x1f${args.rerank ? "r1" : "r0"}\x1f${String(args.stage || "").trim()}\x1f${args.text.trim()}\x1f${tail}`;
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(raw));
  return [...new Uint8Array(digest)]
    .slice(0, 12)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

/** 读取跨接口四库 RAG 缓存（先查同 isolate 内存 LRU，再查 D1 短 TTL 表，任一异常 fail-open）。 */
export async function getRagBundle(
  db: D1Like | null | undefined,
  key: string,
): Promise<RagBundle | null> {
  const now = Date.now();
  const hit = memLru.get(key);
  if (hit) {
    if (now - hit.cachedAt < RAG_TTL_MS) {
      lruSet(key, hit);
      return hit;
    }
    memLru.delete(key);
  }
  if (!db) return null;
  try {
    if (!(await ensureSchema(db))) return null;
    const row = await db
      .prepare("SELECT v, ts FROM rag_bundle_cache WHERE k = ?1")
      .bind(key)
      .first<{ v: string; ts: number }>();
    if (!row || !row.v || now - Number(row.ts || 0) >= RAG_TTL_MS) return null;
    const parsed = JSON.parse(row.v) as Partial<RagBundle>;
    if (!parsed || !Array.isArray(parsed.kHits)) return null;
    const bundle: RagBundle = {
      kHits: parsed.kHits,
      pbHits: Array.isArray(parsed.pbHits) ? parsed.pbHits : [],
      pairHits: Array.isArray(parsed.pairHits) ? parsed.pairHits : [],
      caseHits: Array.isArray(parsed.caseHits) ? parsed.caseHits : [],
      qCtx: parsed.qCtx,
      synthQuery: parsed.synthQuery,
      backend: parsed.backend,
      cachedAt: Number(row.ts) || now,
    };
    lruSet(key, bundle);
    return bundle;
  } catch {
    return null;
  }
}

/** 写入跨接口四库 RAG 缓存（仅保留公共语料命中结果，裁剪每库条数防体积膨胀）。 */
export async function putRagBundle(
  db: D1Like | null | undefined,
  key: string,
  bundle: Omit<RagBundle, "cachedAt">,
): Promise<void> {
  const now = Date.now();
  const slim: RagBundle = {
    kHits: (bundle.kHits ?? []).slice(0, 8),
    pbHits: (bundle.pbHits ?? []).slice(0, 5),
    pairHits: (bundle.pairHits ?? []).slice(0, 6),
    caseHits: (bundle.caseHits ?? []).slice(0, 3),
    qCtx: bundle.qCtx,
    synthQuery: bundle.synthQuery ? bundle.synthQuery.slice(0, 400) : undefined,
    backend: bundle.backend,
    cachedAt: now,
  };
  if (!slim.kHits.length && !slim.pbHits.length && !slim.pairHits.length && !slim.caseHits.length) {
    return;
  }
  lruSet(key, slim);
  if (!db) return;
  try {
    if (!(await ensureSchema(db))) return;
    await db
      .prepare("INSERT OR REPLACE INTO rag_bundle_cache (k, v, ts) VALUES (?1, ?2, ?3)")
      .bind(key, JSON.stringify(slim), now)
      .run();
    // 轻量概率清理过期项，避免表长期增长
    if (Math.random() < 0.08) {
      await db
        .prepare("DELETE FROM rag_bundle_cache WHERE ts < ?1")
        .bind(now - RAG_TTL_MS)
        .run();
    }
  } catch {
    /* fail-open */
  }
}
