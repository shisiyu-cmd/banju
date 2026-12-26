// 知识系统：加载 K 层原则并提供检索。
// 对应 `server/fusion_knowledge.py` 的 **sparse 路径**（字符 2-gram + IDF 余弦）。
//
// 一个重要发现：索引不需要随包分发。
// 实测 `data/k_index.json` 里 9,875 个词的 IDF 完全等于
//     ln((N + 1) / (df + 0.5))
// （9,875/9,875 精确吻合），文档向量也就是同一套 TF-IDF 再归一化。
// 所以只要原则正文在，索引可以**启动时算出来** —— 850 KB 的索引文件不再需要。
//
// ⚠️ 这里返回的是 K 层**原文**，属于不外发内容。
// 给模型用之前必须过白名单投影（只给结论，不给原文）。

import { KB_BUNDLE, KB_IDF } from "./corpus"; // 语料从这里来：远程模式下 vite 换成空表
// 只带 IDF（170 KB → gzip 36 KB）；文档向量在启动时算，逐项一致
const bundle = KB_BUNDLE;
const idfFile = KB_IDF;

export interface KEntry {
  id: string;
  text: string;
  stages?: string[];
  primary?: string;
  scene?: string;
}

export interface Hit {
  id: string;
  text: string;
  score: number;
  stages: string[];
  primary: string;
  scene: string;
}

const PUNCT_RE = /[\s，。、；：！？“”‘’（）《》…—\-·,.!?;:"'()[\]{}<>/\\|~`@#$%^&*+=]+/g;
const WORD_RE = /^[a-z0-9]+$/;
const HAN_RE = /[\u4e00-\u9fff]/g;

const bundled = bundle as unknown as {
  entries: KEntry[];
  map: {
    scenes?: Record<string, string>;
    scene_to_stages?: Record<string, string[]>;
    stage_to_scene?: Record<string, string>;
  };
};

const map = bundled.map;
const entries: KEntry[] = [...bundled.entries].sort((a, b) =>
  a.id < b.id ? -1 : a.id > b.id ? 1 : 0,
);

// 同义归一：词袋检索最大的漏检来源是「同一件事的另一种说法」。
// 这里把常见变体折成知识库里真正在用的那个词，查询与文档两侧都走同一张表，
// 所以 IDF 也必须用归一后的语料重建（tools/build_k_index.py）。
const ALIAS: [string, string][] = [
  ["已读不回", "不回消息"],
  ["一直不回", "不回消息"],
  ["没回我", "不回消息"],
  ["不回我", "不回消息"],
  ["约她出来", "邀约"],
  ["叫她出来", "邀约"],
  ["约出来", "邀约"],
  ["约她", "邀约"],
  ["不知道聊什么", "冷场"],
  ["聊不下去", "冷场"],
  ["没话题", "冷场"],
  ["没话聊", "冷场"],
  ["闹脾气", "情绪"],
  ["她生气", "情绪"],
  ["生气了", "情绪"],
  ["挽回她", "挽回"],
  ["复合", "挽回"],
  ["告白", "表白"],
  ["异地恋", "异地"],
  ["跨城", "异地"],
  ["试探我", "试探"],
].sort((x, y) => y[0].length - x[0].length) as [string, string][];

export function normalize(text: string): string {
  let t = (text ?? "").toLowerCase().trim();
  for (const [a, b] of ALIAS) if (t.includes(a)) t = t.split(a).join(b);
  return t.replace(PUNCT_RE, " ");
}

/** 中文按字 + 相邻二字；英文数字按整词。与 Python 的 tokens() 逐字一致。 */
export function tokens(text: string): string[] {
  const t = normalize(text);
  const out: string[] = [];
  for (const chunk of t.split(/\s+/)) {
    if (!chunk) continue;
    if (WORD_RE.test(chunk)) {
      out.push(chunk);
      continue;
    }
    const han = chunk.match(HAN_RE) ?? [];
    if (han.length) {
      out.push(...han);
      for (let i = 0; i + 1 < han.length; i++) out.push(han[i] + han[i + 1]);
    }
  }
  return out;
}

// ---------------------------------------------------------------- 按需惰性建索引
// 原先模块加载时就把全部 K 条 2-gram + 3-gram 算一遍，K 扩到 4,450 条后会让
// Cloudflare Worker 冷启动超过 CPU 上限（error 10021）。改为首次调用时再建。

let _idfTable: Map<string, number> | null = null;
let _docVecs: Map<string, number>[] | null = null;

function getIdfTable(): Map<string, number> {
  if (_idfTable) return _idfTable;
  const src = idfFile as unknown as { terms: string[]; idf: number[] };
  const m = new Map<string, number>();
  src.terms.forEach((t, i) => m.set(t, src.idf[i]));
  _idfTable = m;
  return m;
}

/**
 * 查 IDF 表。
 *
 * 两件事必须和 Python 一致：
 * 1. 查不到的词返回 0（Python 那边是 dict.get(w, 0.0)）。
 *    套公式给未知词一个大权重，会把所有分数压小 —— 排序看着对，分数全错。
 * 2. 别用 ln((N+1)/(df+0.5)) 现算：公式没错，但落盘的 idf 有舍入，
 *    同分项的排序会翻转（实测 550 个字段因此对不上）。
 */
function idfOf(term: string): number {
  return getIdfTable().get(term) ?? 0;
}

function getDocVecs(): Map<string, number>[] {
  if (_docVecs) return _docVecs;
  // 建索引时正文后面拼了场景名（如 date / online），检索才能靠场景词命中。
  _docVecs = entries.map((e) => {
    const toks = tokens(e.text + " " + (e.scene ?? ""));
    const tf = new Map<string, number>();
    for (const t of toks) tf.set(t, (tf.get(t) ?? 0) + 1);

    const raw = new Map<string, number>();
    let norm2 = 0;
    for (const [t, c] of tf) {
      const w = (1 + Math.log(c)) * idfOf(t);
      if (w === 0) continue;
      raw.set(t, w);
      norm2 += w * w;
    }
    const norm = Math.sqrt(norm2) || 1;
    const out = new Map<string, number>();
    for (const [t, w] of raw) out.set(t, w / norm);
    return out;
  });
  return _docVecs;
}

function hitOf(e: KEntry, score: number): Hit {
  return {
    id: e.id,
    text: e.text,
    score,
    stages: [...(e.stages ?? [])],
    primary: e.primary ?? (e.stages ?? ["base"])[0],
    scene: e.scene ?? "online",
  };
}

/** sparse 检索：TF-IDF 余弦，分数归一到 0..1。 */
export function searchSparse(query: string, k: number): Hit[] {
  const toks = tokens(query);
  if (!toks.length) return [];

  const tf = new Map<string, number>();
  for (const t of toks) tf.set(t, (tf.get(t) ?? 0) + 1);

  const v = new Map<string, number>();
  let norm2 = 0;
  for (const [w, c] of tf) {
    const weight = (1 + Math.log(c)) * idfOf(w);
    if (weight === 0) continue;
    v.set(w, weight);
    norm2 += weight * weight;
  }
  const norm = Math.sqrt(norm2) || 1;
  for (const [w, x] of v) v.set(w, x / norm);

  const docVecs = getDocVecs();
  const scored: [number, number][] = [];
  for (let i = 0; i < docVecs.length; i++) {
    const dv = docVecs[i];
    if (!dv.size) continue;
    let s = 0;
    for (const [w, x] of v) {
      const y = dv.get(w);
      if (y) s += x * y;
    }
    if (s > 0) scored.push([s, i]);
  }
  // Python: scored.sort(reverse=True) —— 分数降序，同分时下标降序
  scored.sort((a, b) => b[0] - a[0] || b[1] - a[1]);

  return scored
    .slice(0, k)
    .map(([s, i]) => hitOf(entries[i], Math.round(Math.min(1, s) * 10000) / 10000));
}

// ---------------------------------------------------------------- 第二通道：字符 3-gram
// 为什么加这一路：单一 2-gram 通道遇到三字以上的短语会被摊薄 ——
// 「加班到九点」切成「加班」「班到」「到九」「九点」，每项权重都不高，
// 一篇正好讲「加班到很晚」的原则反而不如一篇泛泛讲「情绪」的排得前。
// 3-gram 把整段短语当成一个词，短语级命中就能顶上来。
//
// 两路的分数量纲完全不同（余弦值 vs 余弦值，但词表不同），不能相加；
// 按名次融合（RRF，Cormack 2009）才是对的：score = Σ 1/(60 + rank)。

const TRI = 3;
const RRF_K = 60;
/** 低于这个 IDF 的三字片段当虚词丢掉（688 篇语料上实测约等于「出现在 30 篇以上」）。 */
const TRI_MIN_IDF = 3;

/** 切 3-gram。分块方式与 tokens() 一致：英文数字整词，中文按字连切。 */
function grams(text: string, n: number): string[] {
  const t = normalize(text);
  const out: string[] = [];
  for (const chunk of t.split(/\s+/)) {
    if (!chunk) continue;
    if (WORD_RE.test(chunk)) {
      out.push(chunk);
      continue;
    }
    const han = chunk.match(HAN_RE) ?? [];
    if (han.length < n) {
      if (han.length) out.push(han.join(""));
      continue;
    }
    for (let i = 0; i + n <= han.length; i++) out.push(han.slice(i, i + n).join(""));
  }
  return out;
}

let _triIndex: { triIdf: Map<string, number>; docTriVecs: Map<string, number>[] } | null = null;

function getTriIndex() {
  if (_triIndex) return _triIndex;
  const docTriTokens: string[][] = entries.map((e) => grams(e.text + " " + (e.scene ?? ""), TRI));
  const df = new Map<string, number>();
  for (const toks of docTriTokens) {
    for (const g of new Set(toks)) df.set(g, (df.get(g) ?? 0) + 1);
  }
  const n = docTriTokens.length || 1;
  const triIdf = new Map<string, number>();
  for (const [g, c] of df) triIdf.set(g, Math.log((n + 1) / (c + 0.5)));
  const docTriVecs = docTriTokens.map((toks) => vecOf(toks, triIdf));
  _triIndex = { triIdf, docTriVecs };
  return _triIndex;
}

function vecOf(toks: string[], idf: Map<string, number>): Map<string, number> {
  const tf = new Map<string, number>();
  for (const t of toks) tf.set(t, (tf.get(t) ?? 0) + 1);
  const raw = new Map<string, number>();
  let norm2 = 0;
  for (const [t, c] of tf) {
    const w = (1 + Math.log(c)) * (idf.get(t) ?? 0);
    if (w === 0) continue;
    raw.set(t, w);
    norm2 += w * w;
  }
  const norm = Math.sqrt(norm2) || 1;
  const out = new Map<string, number>();
  for (const [t, w] of raw) out.set(t, w / norm);
  return out;
}

/** 第二通道：字符 3-gram TF-IDF 余弦。 */
export function searchTri(query: string, k: number): Hit[] {
  const { triIdf, docTriVecs } = getTriIndex();
  // 只留"够罕见"的三字片段：像「是不是」「我觉得」这种虚词片段在几百篇里都出现，
  // IDF 低、但不筛掉会把「她是不是不高兴」整句带到「是不是经常搭讪」那篇上去。
  const kept = grams(query, TRI).filter((g) => (triIdf.get(g) ?? 0) >= TRI_MIN_IDF);
  const v = vecOf(kept, triIdf);
  if (!v.size) return [];
  const scored: [number, number][] = [];
  for (let i = 0; i < docTriVecs.length; i++) {
    const dv = docTriVecs[i];
    if (!dv.size) continue;
    let s = 0;
    for (const [w, x] of v) {
      const y = dv.get(w);
      if (y) s += x * y;
    }
    if (s > 0) scored.push([s, i]);
  }
  scored.sort((a, b) => b[0] - a[0] || b[1] - a[1]);
  return scored
    .slice(0, k)
    .map(([s, i]) => hitOf(entries[i], Math.round(Math.min(1, s) * 10000) / 10000));
}

/**
 * 两路名次融合（RRF）。
 *
 * 只在 `fuse` 打开时用 —— 主通道（2-gram）的结果是和 Python 内核逐项对拍的，
 * 动了就破坏 530 个用例的等价性；融合只走服务端写话术那条路（`/api/turn`），
 * 那条路不外发、不进对拍。
 */
export function searchFused(query: string, k: number): Hit[] {
  const pool = Math.max(k * 3, k);
  const a = searchSparse(query, pool);
  const b = searchTri(query, pool);
  if (!b.length) return a.slice(0, k);
  if (!a.length) return b.slice(0, k);

  const fused = new Map<string, number>();
  const keep = new Map<string, Hit>();
  const add = (hits: Hit[], weight: number) => {
    hits.forEach((h, i) => {
      fused.set(h.id, (fused.get(h.id) ?? 0) + weight / (RRF_K + i + 1));
      if (!keep.has(h.id)) keep.set(h.id, h);
    });
  };
  add(a, 1);
  add(b, 1);

  // 名次分归一到 0..1：两路都排第一是 2/(K+1)，除以它就是 1。
  const top = 2 / (RRF_K + 1);
  return [...fused.entries()]
    .sort((x, y) => y[1] - x[1])
    .slice(0, k)
    .map(([id, s]) => {
      const h = keep.get(id)!;
      return { ...h, score: Math.round(Math.min(1, s / top) * 10000) / 10000 };
    });
}

export interface SearchOptions {
  k?: number;
  scenes?: string[] | null;
  exclude?: string | string[] | null;
  /** 两路名次融合（2-gram ⊕ 3-gram）。默认关：主通道要与 Python 内核逐项对拍。 */
  fuse?: boolean;
}

/** 检索 K 层。scenes 给定时要求命中与这些场景对应的阶段有交集。 */
export function search(
  query: string,
  opts: SearchOptions = {},
): { hits: Hit[]; backend: string } {
  const q = (query ?? "").trim();
  if (!q || !entries.length) return { hits: [], backend: "none" };

  const k = opts.k ?? 6;
  const skip = new Set(
    typeof opts.exclude === "string" ? [opts.exclude] : opts.exclude ?? [],
  );
  let pool = k + skip.size;

  let wantStages: Set<string> | null = null;
  if (opts.scenes?.length) {
    const s2s = map.scene_to_stages ?? {};
    wantStages = new Set<string>();
    for (const sc of opts.scenes) {
      for (const st of s2s[sc] ?? []) wantStages.add(st);
    }
    pool = Math.max(pool * 4, 16);
  }

  let hits = opts.fuse ? searchFused(q, pool) : searchSparse(q, pool);

  if (skip.size) hits = hits.filter((h) => !skip.has(h.id));
  if (wantStages && wantStages.size) {
    const keep = hits.filter((h) => h.stages.some((s) => wantStages!.has(s)));
    hits = keep.length ? keep : hits;
  }
  return { hits: hits.slice(0, k), backend: opts.fuse ? "sparse+rrf" : "sparse" };
}

export function scenes(): Record<string, string> {
  return map.scenes ?? {};
}

export function sceneToStages(): Record<string, string[]> {
  return map.scene_to_stages ?? {};
}

export function stats() {
  return { principles: entries.length, backend: "sparse", terms: getIdfTable().size };
}
