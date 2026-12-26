/**
 * 共享向量检索工具：int8 矩阵解包、点积、L2 归一化，以及按 isolate 缓存的
 * Cloudflare Workers AI `@cf/baai/bge-m3` 批量嵌入。
 */
import type { AiLike } from "./rerank";

export const EMBED_MODEL = "@cf/baai/bge-m3";
export const EMBED_DIM = 1024;
const EMBED_TIMEOUT_MS = 1500;
const CACHE_MAX = 256;

export interface UnpackedMatrix {
  count: number;
  scales: Float32Array;
  quants: Int8Array;
}

const embedCache = new Map<string, Float32Array>();

export function b64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function unpackMatrix(b64: string, count: number, dim: number): UnpackedMatrix {
  const raw = b64ToBytes(b64);
  const dv = new DataView(raw.buffer, raw.byteOffset, count * 4);
  const scales = new Float32Array(count);
  for (let i = 0; i < count; i++) scales[i] = dv.getFloat32(i * 4, true);
  const quants = new Int8Array(raw.buffer, raw.byteOffset + count * 4, count * dim);
  return { count, scales, quants };
}

export function dotRow(mat: UnpackedMatrix, row: number, dim: number, qv: ArrayLike<number>): number {
  const base = row * dim;
  const q = mat.quants;
  let sum = 0;
  for (let j = 0; j < dim; j++) sum += q[base + j] * qv[j];
  return sum * mat.scales[row];
}

export function topK(scores: { idx: number; sim: number }[], k: number): { idx: number; sim: number }[] {
  scores.sort((a, b) => b.sim - a.sim);
  return scores.slice(0, k);
}

export function normalizeVec(raw: ArrayLike<number>, dim = EMBED_DIM): Float32Array | null {
  if (!raw || raw.length !== dim) return null;
  const out = new Float32Array(dim);
  let norm2 = 0;
  for (let i = 0; i < dim; i++) {
    const x = Number(raw[i]) || 0;
    out[i] = x;
    norm2 += x * x;
  }
  const norm = Math.sqrt(norm2) || 1;
  for (let i = 0; i < dim; i++) out[i] /= norm;
  return out;
}

function getCached(q: string): Float32Array | null {
  const hit = embedCache.get(q);
  if (!hit) return null;
  embedCache.delete(q);
  embedCache.set(q, hit);
  return hit;
}

function putCached(q: string, vec: Float32Array): void {
  if (embedCache.size >= CACHE_MAX) {
    const oldest = embedCache.keys().next().value;
    if (oldest !== undefined) embedCache.delete(oldest);
  }
  embedCache.set(q, vec);
}

/**
 * 批量计算 bge-m3 单位向量（去重、走 isolate LRU 缓存、超时 fail-open 返回已命中项）。
 * /api/turn 可以一次把「K 层查询串」和「例句改写串」合在同一次 Workers AI 请求里。
 */
export async function embedBatch(
  ai: AiLike | null | undefined,
  texts: readonly string[],
  timeoutMs = EMBED_TIMEOUT_MS,
  dim = EMBED_DIM,
): Promise<Map<string, Float32Array>> {
  const result = new Map<string, Float32Array>();
  if (!ai || !texts.length) return result;

  const todo: string[] = [];
  const seen = new Set<string>();
  for (const raw of texts) {
    const q = (raw ?? "").slice(0, 800);
    if (!q || seen.has(q)) continue;
    seen.add(q);
    const hit = getCached(q);
    if (hit) result.set(q, hit);
    else todo.push(q);
  }
  if (!todo.length) return result;

  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const out = await Promise.race([
      ai.run(EMBED_MODEL, { text: todo }),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("embed timeout")), timeoutMs);
      }),
    ]);
    const rows = (out as { data?: number[][] } | null)?.data;
    if (!Array.isArray(rows)) return result;
    for (let i = 0; i < todo.length; i++) {
      const vec = normalizeVec(rows[i], dim);
      if (!vec) continue;
      putCached(todo[i], vec);
      result.set(todo[i], vec);
    }
  } catch {
    /* fail-open：保留已缓存命中，缺失条目由调用方回退 */
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
  return result;
}

export async function embedOne(
  ai: AiLike | null | undefined,
  text: string,
  timeoutMs = EMBED_TIMEOUT_MS,
  dim = EMBED_DIM,
): Promise<Float32Array | null> {
  const q = (text ?? "").slice(0, 800);
  if (!q || !ai) return null;
  const hit = getCached(q);
  if (hit) return hit;
  const got = await embedBatch(ai, [q], timeoutMs, dim);
  return got.get(q) ?? null;
}
