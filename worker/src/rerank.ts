// 检索重排：字面召回（2-gram / 3-gram / RRF）先粗筛一大把，再用
// `@cf/baai/bge-reranker-base` 按「跟她这句话相关的程度」重排。
//
// 为什么放在这一层：内核 `judge / prepare / search` 全是同步的（530 个用例 +
// 51,260 字段双端对拍锁着），改成异步会波及整条判断链。所以只把「检索结果」
// 当参数塞进 `prepare({ hits })`，内核一行都不用动。
//
// 按调用方预算重排，慢或报错就保留原召回顺序。
import type { Hit } from "../../web/src/core/knowledge";

export const RERANK_MODEL = "@cf/baai/bge-reranker-base";
const TIMEOUT_MS = 1200;

export interface AiLike {
  run(model: string, input: unknown): Promise<unknown>;
}

async function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      p,
      new Promise<T>((_, reject) => { timer = setTimeout(() => reject(new Error("rerank timeout")), ms); }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 把 hits 按重排分数重排，取前 k 条。
 * - 没有 AI binding / 候选不足 / 查询为空 / 超时 / 报错 → 原顺序前 k 条
 * - 模型返回 `{ response: [{ id, score }] }`，id 是 contexts 的下标
 */
export async function rerankItems<T>(
  ai: AiLike | null | undefined,
  query: string,
  items: T[],
  textOf: (item: T) => string,
  k = 8,
  timeoutMs = TIMEOUT_MS,
  onRanked?: () => void,
): Promise<T[]> {
  const fallback = items.slice(0, k);
  const q = (query ?? "").trim();
  if (!ai || items.length < 2 || !q) return fallback;
  try {
    const out = await withTimeout(
      ai.run(RERANK_MODEL, {
        query: q,
        contexts: items.map((item) => ({ text: textOf(item).slice(0, 320) })),
        top_k: items.length,
      }),
      timeoutMs,
    );
    const list = (out as { response?: { id?: number; score?: number }[] } | null)?.response;
    if (!Array.isArray(list) || !list.length) return fallback;
    const ranked = list
      .map((r) => ({ item: items[Number(r.id)], score: Number(r.score) || 0 }))
      .filter((x) => x.item !== undefined)
      .sort((a, b) => b.score - a.score)
      .map((x) => x.item);
    if (ranked.length) onRanked?.();
    const seen = new Set<T>();
    const merged: T[] = [];
    for (const it of [...ranked, ...items]) {
      if (seen.has(it)) continue;
      seen.add(it);
      merged.push(it);
      if (merged.length >= k) break;
    }
    return merged.length ? merged : fallback;
  } catch {
    return fallback;
  }
}

export async function rerank(
  ai: AiLike | null | undefined,
  query: string,
  hits: Hit[],
  k = 8,
): Promise<Hit[]> {
  return rerankItems(ai, query, hits, (h) => h.text, k, TIMEOUT_MS);
}
