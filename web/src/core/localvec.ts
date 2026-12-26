/**
 * 方案 A：零云端本机向量记忆引擎（IndexedDB + Int8 量化内积检索）。
 *
 * 服务端 /api/embed 只做无状态 bge-m3 编码，不落任何用户文本；
 * 量化后的 1024 维向量（每条 ~1.4 KB）保存在浏览器 IndexedDB 的独立键下，
 * 检索时在本地耗时 2～3ms 完成 Top-K 语义召回，再随请求注入本次对话上下文。
 */

import { idbDel, idbGet, idbSet } from "../idb";
import type { UserMemItem, UserMemKind } from "../types";

const VEC_KEY = "mrw_user_vecs_v1";
const MAX_ENTRIES = 5000;
const MIN_SIM = 0.36;

export interface LocalVecEntry {
  id: string;
  conv: string;
  kind: UserMemKind;
  text: string;
  her?: string;
  ts: number;
  scale: number;
  b64: string;
}

let entries: LocalVecEntry[] = [];
let hydrated = false;
let writeChain: Promise<void> = Promise.resolve();
const decodedCache = new Map<string, Int8Array>();

function schedulePersist(): void {
  const snapshot = entries.slice();
  writeChain = writeChain
    .then(async () => {
      await idbSet(VEC_KEY, snapshot);
    })
    .catch(() => {
      /* 落盘失败不影响当前内存会话 */
    });
}

function decodeInt8(b64: string): Int8Array | null {
  const cached = decodedCache.get(b64);
  if (cached) return cached;
  try {
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const arr = new Int8Array(bytes.buffer);
    if (decodedCache.size > MAX_ENTRIES * 2) decodedCache.clear();
    decodedCache.set(b64, arr);
    return arr;
  } catch {
    return null;
  }
}

/** 根据类型、会话与文本生成稳定去重键。 */
export function makeVecId(kind: UserMemKind, conv: string, text: string): string {
  const scope = kind === "liked_reply" ? "__self__" : conv.trim() || "默认";
  return `${kind}|${scope}|${text.trim().slice(0, 120)}`;
}

/** 启动时从 IndexedDB 装入本机向量记忆；失败静默降级为空数组。 */
export async function hydrateLocalVec(): Promise<void> {
  if (hydrated) return;
  try {
    const raw = await idbGet<unknown>(VEC_KEY);
    if (Array.isArray(raw)) {
      entries = (raw as LocalVecEntry[]).filter(
        (e) =>
          e &&
          typeof e.id === "string" &&
          typeof e.text === "string" &&
          typeof e.b64 === "string" &&
          typeof e.scale === "number",
      );
    }
  } catch {
    entries = [];
  } finally {
    hydrated = true;
  }
}

/** 统计当前本机向量数（总数 / 当前对话细节与原话数 / 个人偏好话术数）。 */
export function localVecStats(conv?: string): { total: number; convCount: number; styleCount: number } {
  let convCount = 0;
  let styleCount = 0;
  const target = conv?.trim() ?? "";
  for (const e of entries) {
    if (e.kind === "liked_reply") {
      styleCount += 1;
    } else if (target && e.conv === target) {
      convCount += 1;
    }
  }
  return { total: entries.length, convCount, styleCount };
}

function evictIfNeeded(): void {
  if (entries.length <= MAX_ENTRIES) return;
  const priority: Record<UserMemKind, number> = { her_said: 0, fact: 1, liked_reply: 2 };
  entries.sort((a, b) => {
    const pa = priority[a.kind];
    const pb = priority[b.kind];
    if (pa !== pb) return pb - pa; // 高优先级放前面（liked_reply 保留）
    return b.ts - a.ts; // 同类型保留更新的
  });
  entries = entries.slice(0, MAX_ENTRIES);
}

/** 按 id 去重写入并触发异步持久化。 */
export function upsertLocalVecs(nextItems: LocalVecEntry[]): void {
  if (!nextItems.length) return;
  const map = new Map<string, LocalVecEntry>();
  for (const e of entries) map.set(e.id, e);
  for (const item of nextItems) {
    if (!item.id || !item.text || !item.b64) continue;
    map.set(item.id, item);
  }
  entries = Array.from(map.values());
  evictIfNeeded();
  schedulePersist();
}

/** 删除指定会话的她方原话与事实向量（保留用户个人话术风格 liked_reply）。 */
export function deleteConvLocalVecs(conv: string): void {
  const target = conv.trim();
  if (!target) return;
  const before = entries.length;
  entries = entries.filter((e) => !(e.conv === target && e.kind !== "liked_reply"));
  if (entries.length !== before) schedulePersist();
}

/** 重命名会话时同步迁移向量归属。 */
export function renameConvLocalVecs(from: string, to: string): void {
  const src = from.trim();
  const dst = to.trim();
  if (!src || !dst || src === dst) return;
  let changed = false;
  entries = entries.map((e) => {
    if (e.conv !== src) return e;
    changed = true;
    return {
      ...e,
      conv: dst,
      id: e.kind === "liked_reply" ? e.id : makeVecId(e.kind, dst, e.text),
    };
  });
  if (changed) schedulePersist();
}

/** 物理清空所有本机向量记忆（包含跨对话风格偏好）。 */
export async function clearAllLocalVecs(): Promise<void> {
  entries = [];
  decodedCache.clear();
  try {
    await idbDel(VEC_KEY);
  } catch {
    /* 忽略 */
  }
}

/** Int8 量化余弦近似内积。 */
export function quantizedDot(aB64: string, aScale: number, bB64: string, bScale: number): number {
  const a = decodeInt8(aB64);
  const b = decodeInt8(bB64);
  if (!a || !b || a.length !== b.length) return -1;
  let dot = 0;
  for (let i = 0; i < a.length; i++) dot += a[i] * b[i];
  return dot * aScale * bScale;
}

/**
 * 检索本轮最相关的用户本机记忆：
 * - 当前对话的 `her_said` / `fact`（严格隔离 conv）：最多 3 条
 * - 用户的 `liked_reply`（跨对话个人表达风格）：最多 2 条
 */
export function searchLocalVec(
  query: { scale: number; b64: string },
  conv: string,
  currentHer: string,
): UserMemItem[] {
  if (!query?.b64 || !entries.length) return [];
  const normHer = currentHer.trim();
  const normConv = conv.trim();

  const factHits: { item: UserMemItem; sim: number }[] = [];
  const styleHits: { item: UserMemItem; sim: number }[] = [];

  for (const e of entries) {
    if (e.kind === "liked_reply") {
      if (e.her && e.her.trim() === normHer) continue;
      if (e.text.trim() === normHer) continue;
      const sim = quantizedDot(query.b64, query.scale, e.b64, e.scale);
      if (sim >= MIN_SIM) {
        styleHits.push({
          sim,
          item: { kind: "liked_reply", text: e.text, ...(e.conv === normConv && e.her ? { her: e.her } : {}) },
        });
      }
      continue;
    }

    if (e.conv !== normConv) continue;
    if (e.text.trim() === normHer) continue;
    const sim = quantizedDot(query.b64, query.scale, e.b64, e.scale);
    if (sim >= MIN_SIM) {
      factHits.push({
        sim,
        item: { kind: e.kind, text: e.text },
      });
    }
  }

  factHits.sort((a, b) => b.sim - a.sim);
  styleHits.sort((a, b) => b.sim - a.sim);

  const out: UserMemItem[] = [];
  const seenText = new Set<string>();
  for (const h of factHits) {
    if (out.length >= 10) break;
    if (seenText.has(h.item.text)) continue;
    seenText.add(h.item.text);
    out.push(h.item);
  }
  let styleAdded = 0;
  for (const h of styleHits) {
    if (styleAdded >= 2 || out.length >= 12) break;
    if (seenText.has(h.item.text)) continue;
    seenText.add(h.item.text);
    out.push(h.item);
    styleAdded += 1;
  }
  return out;
}
