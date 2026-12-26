/**
 * Worker 侧云端三库语义向量检索（bge-m3 + Vectorize + D1 正文解耦 + 阶段硬过滤双路召回 + 线上反馈胜率加权）：
 *   1. 正文解耦：Vectorize 查出 Top-K ID → 批量从 D1（kb_entries / pb_rules / pair_items）取正文并做 isolate LRU 缓存，
 *      彻底解除 Worker 3MB 代码包限制，支持 5GB / 百万级知识库无限扩容（D1 不可用时自动 fail-open 本地基线）；
 *   2. 阶段硬过滤双路召回（Pre-Filter + Global）：针对稀缺高危阶段（td / recover / conflict / longterm / approach / close），
 *      并发跑「metadata 阶段硬过滤召回 + 全局语义召回」后合并重排，稀缺阶段不再被海量日常条目挤出 Top-K；
 *   3. 双模式分域路由：reply 模式隔离非聊天杂音并动态解锁自愿快通道 TD；coach 模式全链路 10 阶段开放。
 */
import { KB_BUNDLE, PLAYBOOK } from "../../web/src/core/corpus";
import type { Hit, KEntry } from "../../web/src/core/knowledge";
import { rerank, rerankItems, type AiLike } from "./rerank";
import { embedBatch, embedOne } from "./vectors";

export interface VectorizeMatch {
  id: string;
  score: number;
  metadata?: Record<string, unknown>;
}

export interface VectorizeLike {
  query(
    vector: number[] | Float32Array,
    options?: {
      topK?: number;
      returnMetadata?: "none" | "indexed" | "all";
      filter?: Record<string, unknown>;
    },
  ): Promise<{ matches?: VectorizeMatch[] }>;
}

export interface D1Like {
  prepare(sql: string): {
    bind(...values: unknown[]): {
      all<T = Record<string, unknown>>(): Promise<{ results?: T[] }>;
    };
  };
}

export interface DenseSearchOpts {
  stages?: string[];
  scenes?: string[];
  forReply?: boolean;
  mode?: "reply" | "coach";
  preferSrc?: string;
  inRoom?: boolean;
  fastTrack?: boolean;
  /** 线上真实用户反馈胜率加权表（id -> -0.08..+0.06），好用的自动排前面、常踩雷的自动沉底 */
  feedbackScores?: Record<string, number> | null;
  /** 绑定 D1 数据库，用于毫秒级读取全量正文（含迁入 D1 的恢复 K 原则与 1,167+ 对话对） */
  db?: D1Like | null;
}

export interface PlaybookHit {
  id: string;
  when: string;
  do: string;
  skeletons: string[];
  stage: string;
  avoid: string;
  src: string;
  score: number;
}

export interface PairHit {
  id: string;
  her: string;
  reply: string;
  tactic: string;
  angle: string;
  stage: string;
  src: string;
  score: number;
}

export interface CaseHit {
  id: string;
  title: string;
  stage: string;
  opening_state: string;
  turns: string[];
  turning_point: string;
  takeaway: string;
  src: string;
  score: number;
}

interface PlaybookEntry {
  id: string;
  when: string;
  do: string;
  skeletons: string[];
  stage: string;
  avoid: string;
  src?: string;
}

const K_DIM = 1024;
const HAN_RE = /[\u4e00-\u9fff]/g;
const SELF_PREP_RE =
  /(出门搭讪|街头搭讪|搭讪时|推迟出门社交|加三个.*妹子|增加分母|提高自身价值|健身房|日常锻炼|穿衣打扮|长期关系维护|朋友圈展示面|拍照构图|经济独立|提升外形|社交软件资料|平时就要保持|负荷较重|体力下滑|缩减.*社交排期|精力充沛.*赴约|自身性格本就|沉稳内敛|本来状态|更换穿搭|同行伙伴|复盘.*失误|短期关系尽量消耗|长期关系放弃|彩礼|见家长|婚后|自我建设|学习课程|搭讪开场|街头收号|夜店卡座|相亲市场|婚恋观)/;
const DIRTY_PB_RE =
  /(穿衣服走|前女友买假货|发整段|不适合就一句不回|加三个.*妹子|增加分母|入学准备|改发型穿搭|婚后相处|成长型大佬|搭讪话术|街头搭讪|验验货|大小姐)/;
/** 运行时毒饵护栏：拦截旧库残存的低框架备胎退让、AI 养生客服腔与语音转写残片 */
const DIRTY_PAIR_RE =
  /(保持朋友吧|先当.{0,3}朋友|先做.{0,3}朋友|别的我不强求|我只想和你聊聊|祝你们幸福|打扰了抱歉|多喝热水|喝口温水|喝点温水|很高兴认识你|谢谢你的夸奖|身体在报警|胖瘦先不评价|你好\s+你好|因为我觉$|麦克老师|迈克老师|直播间|学员)/;
/** Qwen3.5-9B v2 离线蒸馏高纯度黄金对答（MP2300+），给予云端优先加权 */
const DISTILLED_GOLD_PAIR_RE = /^MP(?:2[3-9]\d\d|[3-9]\d{3})$/;
const IN_ROOM_ACTION_RE = /(洗手间|换鞋|调暗灯光|坐旁边|空调口|进门先|放音乐|递水|留宿后)/;
const REPLY_PRIORITY_STAGES = new Set(["online", "connect", "td", "close", "conflict", "recover"]);
/** 需要启用「阶段硬过滤 + 全局」双路召回的稀缺/高危阶段，避免被海量日常条目挤出 Top-K */
const RARE_PREFILTER_STAGES = new Set(["td", "recover", "conflict", "longterm", "approach", "close"]);

let cachedMap: Map<string, KEntry> | null = null;
let cachedPbMap: Map<string, PlaybookEntry> | null = null;

// Isolate 级 LRU 缓存：热门知识 ID 命中 D1 一次后 0ms 复用
const D1_CACHE_MAX = 1200;
const d1KCache = new Map<string, KEntry>();
const d1PbCache = new Map<string, PlaybookEntry>();
const d1PairCache = new Map<string, Omit<PairHit, "score">>();
const d1CaseCache = new Map<string, Omit<CaseHit, "score">>();

function lruPut<T>(map: Map<string, T>, key: string, val: T): void {
  if (map.size >= D1_CACHE_MAX) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
  map.set(key, val);
}

function getKMap(): Map<string, KEntry> {
  if (cachedMap) return cachedMap;
  const map = new Map<string, KEntry>();
  for (const e of KB_BUNDLE.entries ?? []) {
    map.set(e.id, e);
  }
  cachedMap = map;
  return map;
}

function getPlaybookMap(): Map<string, PlaybookEntry> {
  if (cachedPbMap) return cachedPbMap;
  const map = new Map<string, PlaybookEntry>();
  for (const [id, when, do_, skeletons, stage, avoid] of PLAYBOOK.rules ?? []) {
    map.set(id, {
      id,
      when,
      do: do_,
      skeletons: skeletons ?? [],
      stage: stage || "online",
      avoid: avoid ?? "",
    });
  }
  cachedPbMap = map;
  return map;
}

async function readCorpusRows<T>(db: D1Like, sql: string, ids: string[]): Promise<T[]> {
  const deadline = Date.now() + 450;
  for (let attempt = 0; attempt < 2; attempt++) {
    const ms = Math.min(250, deadline - Date.now());
    if (ms <= 0) break;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const result = await Promise.race([
        db.prepare(sql).bind(...ids).all<T>(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error("corpus read timeout")), ms);
        }),
      ]);
      return result.results ?? [];
    } catch {
      // 再读一次，仍失败时交给调用方使用本地核心子集。
    } finally {
      clearTimeout(timer);
    }
  }
  return [];
}

/** 从 D1 读取 K 正文，缺失时再查随包子集。 */
async function resolveKEntries(db: D1Like | null | undefined, ids: string[]): Promise<Map<string, KEntry>> {
  const out = new Map<string, KEntry>();
  const missing: string[] = [];
  for (const id of ids) {
    const c = d1KCache.get(id);
    if (c) out.set(id, c);
    else missing.push(id);
  }
  if (!missing.length) return out;
  if (db) {
    const placeholders = missing.map(() => "?").join(",");
    const rows = await readCorpusRows<{ id: string; text: string; primary_stage: string; stages: string; scene: string }>(
      db, `SELECT id, text, primary_stage, stages, scene FROM kb_entries WHERE id IN (${placeholders})`, missing,
    );
    for (const r of rows) {
      let stages: string[] = [r.primary_stage || "online"];
      try {
        const parsed = JSON.parse(r.stages || "[]");
        if (Array.isArray(parsed) && parsed.length) stages = parsed.map(String);
      } catch {
        /* 保持默认 */
      }
      const entry: KEntry = {
        id: r.id,
        text: r.text,
        primary: r.primary_stage || stages[0] || "online",
        stages,
        scene: r.scene || "online",
      };
      lruPut(d1KCache, entry.id, entry);
      out.set(entry.id, entry);
    }
  }
  if (missing.some((id) => !out.has(id))) {
    const local = getKMap();
    for (const id of missing) {
      const entry = local.get(id);
      if (entry && !out.has(id)) out.set(id, entry);
    }
  }
  return out;
}

/** 从 D1 读取 Playbook 正文，缺失时再查随包子集。 */
async function resolvePbRules(db: D1Like | null | undefined, ids: string[]): Promise<Map<string, PlaybookEntry>> {
  const out = new Map<string, PlaybookEntry>();
  const missing: string[] = [];
  for (const id of ids) {
    const c = d1PbCache.get(id);
    if (c) out.set(id, c);
    else missing.push(id);
  }
  if (!missing.length) return out;
  if (db) {
    const placeholders = missing.map(() => "?").join(",");
    const rows = await readCorpusRows<{ id: string; when_txt: string; do_txt: string; skeletons: string; stage: string; avoid: string; src: string }>(
      db, `SELECT id, when_txt, do_txt, skeletons, stage, avoid, src FROM pb_rules WHERE id IN (${placeholders})`, missing,
    );
    for (const r of rows) {
      let skeletons: string[] = [];
      try {
        const parsed = JSON.parse(r.skeletons || "[]");
        if (Array.isArray(parsed)) skeletons = parsed.map(String);
      } catch {
        /* 忽略 */
      }
      const entry: PlaybookEntry = {
        id: r.id,
        when: r.when_txt,
        do: r.do_txt,
        skeletons,
        stage: r.stage || "online",
        avoid: r.avoid || "",
        src: r.src || "mikey",
      };
      lruPut(d1PbCache, entry.id, entry);
      out.set(entry.id, entry);
    }
  }
  if (missing.some((id) => !out.has(id))) {
    const local = getPlaybookMap();
    for (const id of missing) {
      const entry = local.get(id);
      if (entry && !out.has(id)) out.set(id, entry);
    }
  }
  return out;
}

/** 批量从 D1 读取实战对话对（已完全脱离 Worker 代码包，支持无限扩容至上万对）。 */
async function resolvePairItems(
  db: D1Like | null | undefined,
  ids: string[],
): Promise<Map<string, Omit<PairHit, "score">>> {
  const out = new Map<string, Omit<PairHit, "score">>();
  const missing: string[] = [];
  for (const id of ids) {
    const c = d1PairCache.get(id);
    if (c) out.set(id, c);
    else missing.push(id);
  }
  if (!missing.length || !db) return out;
  try {
    const placeholders = missing.map(() => "?").join(",");
    const res = await db
      .prepare(`SELECT id, her, reply, tactic, angle, stage, src FROM pair_items WHERE id IN (${placeholders})`)
      .bind(...missing)
      .all<{ id: string; her: string; reply: string; tactic: string; angle: string; stage: string; src: string }>();
    for (const r of res.results ?? []) {
      const item: Omit<PairHit, "score"> = {
        id: r.id,
        her: r.her,
        reply: r.reply,
        tactic: r.tactic || "",
        angle: r.angle || "推拉调侃",
        stage: r.stage || "online",
        src: r.src || "mikey",
      };
      lruPut(d1PairCache, item.id, item);
      out.set(item.id, item);
    }
  } catch {
    /* D1 波动 fail-open */
  }
  return out;
}

/** 批量从 D1 读取完整多轮实战战役棋谱（case_playbooks，0 Worker 体积占用） */
async function resolveCasePlaybooks(
  db: D1Like | null | undefined,
  ids: string[],
): Promise<Map<string, Omit<CaseHit, "score">>> {
  const out = new Map<string, Omit<CaseHit, "score">>();
  const missing: string[] = [];
  for (const id of ids) {
    const c = d1CaseCache.get(id);
    if (c) out.set(id, c);
    else missing.push(id);
  }
  if (!missing.length || !db) return out;
  try {
    const placeholders = missing.map(() => "?").join(",");
    const res = await db
      .prepare(`SELECT id, title, stage, opening_state, turns, turning_point, takeaway, src FROM case_playbooks WHERE id IN (${placeholders})`)
      .bind(...missing)
      .all<{
        id: string;
        title: string;
        stage: string;
        opening_state: string;
        turns: string;
        turning_point: string;
        takeaway: string;
        src: string;
      }>();
    for (const r of res.results ?? []) {
      let turns: string[] = [];
      try {
        const parsed = JSON.parse(r.turns || "[]");
        if (Array.isArray(parsed)) turns = parsed.map(String);
      } catch {
        /* 忽略 */
      }
      const item: Omit<CaseHit, "score"> = {
        id: r.id,
        title: r.title,
        stage: r.stage || "online",
        opening_state: r.opening_state || "",
        turns,
        turning_point: r.turning_point || "",
        takeaway: r.takeaway || "",
        src: r.src || "mikey",
      };
      lruPut(d1CaseCache, item.id, item);
      out.set(item.id, item);
    }
  } catch {
    /* D1 波动 fail-open */
  }
  return out;
}

function hanBigrams(text: string): Set<string> {
  const han = text.match(HAN_RE) ?? [];
  const out = new Set<string>();
  for (let i = 0; i + 1 < han.length; i++) {
    out.add(han[i] + han[i + 1]);
  }
  return out;
}

function bigramJaccard(a: Set<string>, b: Set<string>): number {
  if (!a.size || !b.size) return 0;
  let inter = 0;
  for (const g of a) if (b.has(g)) inter++;
  const union = a.size + b.size - inter;
  return union ? inter / union : 0;
}

async function queryVectorizeWithTimeout(
  vec: VectorizeLike | null | undefined,
  qv: ArrayLike<number>,
  topK: number,
  returnMetadata: "none" | "indexed" | "all",
  timeoutMs: number,
  filter?: Record<string, unknown>,
): Promise<VectorizeMatch[] | null> {
  if (!vec || !qv || qv.length !== K_DIM) return null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const queryOpts: {
      topK: number;
      returnMetadata: "none" | "indexed" | "all";
      filter?: Record<string, unknown>;
    } = { topK, returnMetadata };
    if (filter) queryOpts.filter = filter;
    const res = await Promise.race([
      vec.query(Array.from(qv), queryOpts),
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), timeoutMs);
      }),
    ]);
    return res?.matches?.length ? res.matches : null;
  } catch {
    return null;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/**
 * 双路召回：当目标阶段包含稀缺高危阶段（td / recover / conflict / longterm / approach / close）时，
 * 并发跑「metadata 阶段硬过滤 + 全局语义召回」并按 ID 去重合并，防止稀缺阶段被海量日常条目淹没。
 */
async function queryDualStage(
  vec: VectorizeLike | null | undefined,
  qv: ArrayLike<number>,
  topN: number,
  returnMetadata: "none" | "indexed" | "all",
  timeoutMs: number,
  metaKey: "primary" | "stage",
  wantStages?: string[],
): Promise<VectorizeMatch[] | null> {
  const rare = (wantStages ?? []).filter((s) => RARE_PREFILTER_STAGES.has(s)).slice(0, 3);
  if (!rare.length) {
    return queryVectorizeWithTimeout(vec, qv, topN, returnMetadata, timeoutMs);
  }
  const filter = rare.length === 1 ? { [metaKey]: rare[0] } : { [metaKey]: { $in: rare } };
  const [globalHits, stageHits] = await Promise.all([
    queryVectorizeWithTimeout(vec, qv, topN, returnMetadata, timeoutMs),
    queryVectorizeWithTimeout(vec, qv, Math.min(12, Math.max(8, Math.ceil(topN / 2))), returnMetadata, timeoutMs, filter),
  ]);
  if (!globalHits?.length && !stageHits?.length) return null;
  const merged = new Map<string, VectorizeMatch>();
  for (const m of [...(stageHits ?? []), ...(globalHits ?? [])]) {
    const prev = merged.get(m.id);
    if (!prev || Number(m.score || 0) > Number(prev.score || 0)) {
      merged.set(m.id, m);
    }
  }
  return [...merged.values()];
}

function dedupByBigram<T extends { _bg: Set<string> }>(
  candidates: T[],
  k: number,
  threshold: number,
): Omit<T, "_bg">[] {
  const picked: Omit<T, "_bg">[] = [];
  const pickedBg: Set<string>[] = [];
  const skipped: Omit<T, "_bg">[] = [];
  for (const c of candidates) {
    const { _bg, ...hit } = c;
    if (pickedBg.some((bg) => bigramJaccard(_bg, bg) >= threshold)) {
      skipped.push(hit);
      continue;
    }
    picked.push(hit);
    pickedBg.push(_bg);
    if (picked.length >= k) break;
  }
  for (const hit of skipped) {
    if (picked.length >= k) break;
    picked.push(hit);
  }
  return picked;
}

/** 从 Vectorize 查询匹配的 K 层原则（支持阶段硬过滤 + D1 正文回查 + 线上胜率加权 + 句法去重） */
export async function searchKnowledgeFromVector(
  vec: VectorizeLike | null | undefined,
  qv: ArrayLike<number>,
  k = 8,
  timeoutMs = 1500,
  opts?: DenseSearchOpts,
): Promise<Hit[] | null> {
  const topN = Math.min(28, Math.max(k * 2, 18));
  const matches = await queryDualStage(vec, qv, topN, "none", timeoutMs, "primary", opts?.stages);
  if (!matches) return null;
  const byId = await resolveKEntries(opts?.db, matches.map((m) => m.id));
  const wantStages = new Set(opts?.stages ?? []);
  const wantScenes = new Set(opts?.scenes ?? []);
  const isCoach = opts?.mode === "coach" || opts?.forReply === false;
  const isReply = opts?.mode === "reply" || opts?.forReply === true;
  const candidates: (Hit & { _bg: Set<string> })[] = [];
  for (const m of matches) {
    const e = byId.get(m.id);
    if (!e) continue;
    const stages = [...(e.stages ?? [])];
    const primary = e.primary ?? stages[0] ?? "base";
    const scene = e.scene ?? "online";
    let score = Number(m.score || 0);
    if (wantStages.size) {
      if (wantStages.has(primary)) score += isCoach && primary !== "base" ? 0.07 : 0.05;
      else if (stages.some((s) => wantStages.has(s))) score += isCoach ? 0.035 : 0.025;
      else if (isCoach && primary === "base") score += 0.015;
    }
    if (wantScenes.size && wantScenes.has(scene)) {
      score += 0.015;
    }
    if (isReply) {
      if (SELF_PREP_RE.test(e.text)) score -= 0.14;
      if (!opts?.inRoom && IN_ROOM_ACTION_RE.test(e.text)) score -= 0.16;
      if (primary === "base") score -= 0.08;
      if (primary === "approach" && !wantStages.has("approach")) score -= 0.09;
      if (primary === "offline" && !wantStages.has("offline") && !wantStages.has("td") && !wantStages.has("close")) {
        score -= 0.05;
      }
      if (REPLY_PRIORITY_STAGES.has(primary)) score += 0.025;
      if ((opts?.fastTrack || wantStages.has("td")) && (primary === "td" || primary === "close")) {
        score += 0.075;
      }
    }
    if (opts?.feedbackScores && typeof opts.feedbackScores[e.id] === "number") {
      score += opts.feedbackScores[e.id];
    }
    score = Math.max(0, Math.min(1.0, Math.round(score * 10000) / 10000));
    candidates.push({
      id: e.id,
      text: e.text,
      score,
      stages,
      primary,
      scene,
      _bg: hanBigrams(e.text),
    });
  }
  if (!candidates.length) return null;
  candidates.sort((a, b) => b.score - a.score);
  const picked = dedupByBigram(candidates, k, 0.62);
  return picked.length ? picked : null;
}

/** 从 Vectorize 查询匹配的 Playbook 实战做法与避坑（支持阶段硬过滤 + D1 正文回查 + 线上胜率加权） */
export async function searchPlaybookFromVector(
  vec: VectorizeLike | null | undefined,
  qv: ArrayLike<number>,
  k = 3,
  timeoutMs = 1500,
  opts?: DenseSearchOpts,
): Promise<PlaybookHit[] | null> {
  const matches = await queryDualStage(vec, qv, 24, "all", timeoutMs, "stage", opts?.stages);
  if (!matches) return null;
  const byId = await resolvePbRules(opts?.db, matches.map((m) => m.id));
  const wantStages = new Set(opts?.stages ?? []);
  const isCoach = opts?.mode === "coach" || opts?.forReply === false;
  const isReply = opts?.mode === "reply" || opts?.forReply === true;
  const candidates: (PlaybookHit & { _bg: Set<string> })[] = [];
  for (const m of matches) {
    const rule = byId.get(m.id);
    if (!rule) continue;
    const src = typeof m.metadata?.src === "string" ? m.metadata.src : rule.src || "method";
    if (isReply && opts?.preferSrc === "mikey" && src === "fan") continue;
    if (isReply && DIRTY_PB_RE.test(`${rule.when} ${rule.do} ${(rule.skeletons ?? []).join(" ")}`)) continue;
    let score = Number(m.score || 0);
    if (wantStages.size && wantStages.has(rule.stage)) {
      score += isCoach && rule.stage !== "base" ? 0.07 : 0.05;
    }
    if (opts?.preferSrc && src === opts.preferSrc) score += 0.04;
    if (isReply) {
      if (SELF_PREP_RE.test(`${rule.when} ${rule.do}`)) score -= 0.14;
      if (!opts?.inRoom && IN_ROOM_ACTION_RE.test(`${rule.when} ${rule.do} ${(rule.skeletons ?? []).join(" ")}`)) {
        score -= 0.16;
      }
      if (rule.stage === "base") score -= 0.08;
      if (rule.stage === "approach" && !wantStages.has("approach")) score -= 0.09;
      if (rule.stage === "offline" && !wantStages.has("offline") && !wantStages.has("td") && !wantStages.has("close")) {
        score -= 0.05;
      }
      if ((opts?.fastTrack || wantStages.has("td")) && (rule.stage === "td" || rule.stage === "close")) {
        score += 0.075;
      }
    }
    if (opts?.feedbackScores && typeof opts.feedbackScores[rule.id] === "number") {
      score += opts.feedbackScores[rule.id];
    }
    score = Math.max(0, Math.min(1.0, Math.round(score * 10000) / 10000));
    candidates.push({
      ...rule,
      src,
      score,
      _bg: hanBigrams(`${rule.when} ${rule.do}`),
    });
  }
  if (!candidates.length) return null;
  candidates.sort((a, b) => b.score - a.score);
  const picked = dedupByBigram(candidates, k, 0.55);
  return picked.length ? picked : null;
}

/** 按「女生原话」从 Cloudflare Vectorize `banju-pairs` + D1 `pair_items` 召回最相似的实战对话对（0 Worker 体积占用） */
export async function searchPairsFromVector(
  vec: VectorizeLike | null | undefined,
  qv: ArrayLike<number>,
  k = 3,
  timeoutMs = 1500,
  opts?: DenseSearchOpts,
): Promise<PairHit[] | null> {
  const matches = await queryDualStage(vec, qv, 16, "all", timeoutMs, "stage", opts?.stages);
  if (!matches) return null;
  const byId = await resolvePairItems(opts?.db, matches.map((m) => m.id));
  const wantStages = new Set(opts?.stages ?? []);
  const candidates: (PairHit & { _bg: Set<string> })[] = [];
  for (const m of matches) {
    const p = byId.get(m.id);
    if (!p) continue;
    if (DIRTY_PAIR_RE.test(`${p.her} ${p.reply}`)) continue;
    const src = typeof m.metadata?.src === "string" ? m.metadata.src : p.src || "mikey";
    let score = Number(m.score || 0);
    if (wantStages.size && wantStages.has(p.stage)) score += 0.05;
    if (src === "mikey") score += 0.035;
    if (DISTILLED_GOLD_PAIR_RE.test(p.id)) score += 0.05;
    if ((opts?.fastTrack || wantStages.has("td")) && (p.stage === "td" || p.stage === "close")) {
      score += 0.075;
    }
    if (opts?.forReply && !opts?.inRoom && IN_ROOM_ACTION_RE.test(`${p.her} ${p.reply}`)) {
      score -= 0.16;
    }
    if (opts?.feedbackScores && typeof opts.feedbackScores[p.id] === "number") {
      score += opts.feedbackScores[p.id];
    }
    score = Math.max(0, Math.min(1.0, Math.round(score * 10000) / 10000));
    candidates.push({
      ...p,
      src,
      score,
      _bg: hanBigrams(`${p.her} ${p.reply}`),
    });
  }
  if (!candidates.length) return null;
  candidates.sort((a, b) => b.score - a.score);
  const picked = dedupByBigram(candidates, k, 0.5);
  return picked.length ? picked : null;
}

/** 从第 4 向量索引 `banju-cases` + D1 `case_playbooks` 召回完整多轮实战战役棋谱（支持阶段硬过滤双路召回） */
export async function searchCasesFromVector(
  vec: VectorizeLike | null | undefined,
  qv: ArrayLike<number>,
  k = 2,
  timeoutMs = 1500,
  opts?: DenseSearchOpts,
): Promise<CaseHit[] | null> {
  const matches = await queryDualStage(vec, qv, 10, "all", timeoutMs, "stage", opts?.stages);
  if (!matches) return null;
  const byId = await resolveCasePlaybooks(opts?.db, matches.map((m) => m.id));
  const wantStages = new Set(opts?.stages ?? []);
  const candidates: (CaseHit & { _bg: Set<string> })[] = [];
  for (const m of matches) {
    const c = byId.get(m.id);
    if (!c) continue;
    const src = typeof m.metadata?.src === "string" ? m.metadata.src : c.src || "mikey";
    let score = Number(m.score || 0);
    if (wantStages.size && wantStages.has(c.stage)) score += 0.06;
    if (src === "mikey") score += 0.025;
    if (opts?.feedbackScores && typeof opts.feedbackScores[c.id] === "number") {
      score += opts.feedbackScores[c.id];
    }
    score = Math.max(0, Math.min(1.0, Math.round(score * 10000) / 10000));
    candidates.push({
      ...c,
      src,
      score,
      _bg: hanBigrams(`${c.title} ${c.opening_state} ${c.takeaway}`),
    });
  }
  if (!candidates.length) return null;
  candidates.sort((a, b) => b.score - a.score);
  const picked = dedupByBigram(candidates, k, 0.5);
  return picked.length ? picked : null;
}

/** 语境合成查询（Retrieval Query Synthesis：扩至最近 8 句 + 长程态势雷达） */
export function synthesizeRetrievalQuery(args: {
  text: string;
  ctx: string[];
  baseQuery: string;
  scenarioName?: string;
  subtextHint?: string;
  radarLine?: string;
}): string {
  const cleanText = String(args.text || "").trim();
  const base = String(args.baseQuery || cleanText).trim();
  const tail = (args.ctx ?? [])
    .map((x) => String(x || "").trim())
    .filter((x) => x && x !== cleanText && x !== `她：${cleanText}`)
    .slice(-8);
  const parts: string[] = [];
  if (args.scenarioName) {
    parts.push(`${args.scenarioName}${args.subtextHint ? `（${args.subtextHint}）` : ""}`);
  }
  if (args.radarLine) {
    parts.push(args.radarLine.slice(0, 120));
  }
  if (tail.length) {
    parts.push(`上文：${tail.join(" / ").slice(0, 320)}`);
  }
  parts.push(base.slice(0, 260));
  return parts.join("｜").slice(0, 760);
}

/** 用 Workers AI bge-m3 + Vectorize 跑 K 层稠密召回；任一环节不可用或超时一律返回 null。 */
export async function searchKnowledgeDense(
  ai: AiLike | null | undefined,
  query: string,
  k = 8,
  vec?: VectorizeLike | null,
  opts?: DenseSearchOpts,
): Promise<Hit[] | null> {
  const q = (query ?? "").trim();
  if (!ai || !vec || !q) return null;
  const qv = await embedOne(ai, q, 1500, K_DIM);
  if (!qv) return null;
  return searchKnowledgeFromVector(vec, qv, k, 1500, opts);
}

/** 复用同一次 bge-m3 向量，并发查出四库（K 原则 + Playbook 避坑 + 实战对话对 + 多轮实战战役棋谱），并顺手预热例句改写向量，供 /api/analyze 注入避坑与下两步预案，并让后续 /api/turn 真正 0 次 Workers AI 调用！ */
export async function searchAnalyzeBundle(
  ai: AiLike | null | undefined,
  query: string,
  kvec: VectorizeLike | null | undefined,
  pbvec: VectorizeLike | null | undefined,
  k = 14,
  opts?: DenseSearchOpts,
  casevec?: VectorizeLike | null,
  pairvec?: VectorizeLike | null,
  warmQuery?: string | null,
): Promise<{
  kHits: Hit[] | null;
  pbHits: PlaybookHit[] | null;
  pairHits: PairHit[] | null;
  caseHits: CaseHit[] | null;
}> {
  const q = (query ?? "").trim();
  if (!ai || !kvec || !q) return { kHits: null, pbHits: null, pairHits: null, caseHits: null };
  const batch = warmQuery && warmQuery.trim() ? [q, warmQuery.trim()] : [q];
  const vecMap = await embedBatch(ai, batch, 1500, K_DIM);
  const qv = vecMap.get(q.slice(0, 800));
  if (!qv) return { kHits: null, pbHits: null, pairHits: null, caseHits: null };
  const [kHits, pbHits, pairHits, caseHits] = await Promise.all([
    searchKnowledgeFromVector(kvec, qv, k, 1800, opts),
    pbvec ? searchPlaybookFromVector(pbvec, qv, 10, 1500, { ...opts, preferSrc: "mikey" }) : Promise.resolve(null),
    pairvec ? searchPairsFromVector(pairvec, qv, 10, 1500, { ...opts, preferSrc: "mikey" }) : Promise.resolve(null),
    casevec ? searchCasesFromVector(casevec, qv, 3, 1400, opts) : Promise.resolve(null),
  ]);
  return { kHits, pbHits, pairHits, caseHits };
}

export interface CoachCloudResult {
  backend: "dense+rerank" | "dense";
  stages: string[];
  hits: Hit[];
  pbHits: PlaybookHit[];
  pairHits: PairHit[];
  caseHits: CaseHit[];
}

/**
 * 问教练全链路四库并发云端检索（K 原则 + Playbook 战术 + 实战对话对 + 多轮实战战役棋谱）+ bge-reranker-base 重排。
 * 完整开放全部 10 个推进阶段 + 阶段硬过滤双路召回 + D1 正文回查。
 */
export async function searchCoachCloud(args: {
  ai?: AiLike | null;
  db?: D1Like | null;
  kvec?: VectorizeLike | null;
  pbvec?: VectorizeLike | null;
  pairvec?: VectorizeLike | null;
  casevec?: VectorizeLike | null;
  question: string;
  context?: string[];
  stages: string[];
  k?: number;
  useRerank?: boolean;
  feedbackScores?: Record<string, number> | null;
}): Promise<CoachCloudResult | null> {
  const { ai, db, kvec, pbvec, pairvec, casevec, question, stages } = args;
  const q = String(question || "").trim();
  if (!ai || !kvec || !q) return null;

  const ctxTail = (args.context ?? [])
    .map((x) => String(x || "").trim())
    .filter(Boolean)
    .slice(-12);
  const synthQ = ctxTail.length
    ? `${q}｜聊天上下文：${ctxTail.join(" / ").slice(0, 420)}｜阶段：${stages.join(",")}`
    : `${q}｜阶段：${stages.join(",")}`;

  const deadline = Date.now() + 2200;
  const qv = await embedOne(ai, synthQ.slice(0, 820), 1000, K_DIM);
  if (!qv) return null;

  const kWant = Math.max(1, Math.min(10, args.k ?? 8));
  const useRerank = args.useRerank !== false;
  const opts: DenseSearchOpts = {
    stages,
    mode: "coach",
    forReply: false,
    fastTrack: stages.includes("td"),
    db,
    feedbackScores: args.feedbackScores,
  };

  const recallMs = deadline - Date.now();
  if (recallMs <= 0) return null;
  const collected: CoachCloudResult = { backend: "dense", stages, hits: [], pbHits: [], pairHits: [], caseHits: [] };
  const tasks = [
    searchKnowledgeFromVector(kvec, qv, useRerank ? Math.max(16, kWant * 2) : kWant, recallMs, opts)
      .then((hits) => { collected.hits = hits ?? []; }),
    searchPlaybookFromVector(pbvec, qv, useRerank ? 12 : 5, recallMs, opts)
      .then((hits) => { collected.pbHits = hits ?? []; }),
    searchPairsFromVector(pairvec, qv, useRerank ? 12 : 6, recallMs, opts)
      .then((hits) => { collected.pairHits = hits ?? []; }),
    searchCasesFromVector(casevec, qv, useRerank ? 8 : 3, recallMs, opts)
      .then((hits) => { collected.caseHits = hits ?? []; }),
  ];
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      Promise.allSettled(tasks),
      new Promise<void>((resolve) => { timer = setTimeout(resolve, recallMs); }),
    ]);
  } finally {
    clearTimeout(timer);
  }
  const { hits, pbHits, pairHits, caseHits } = collected;
  if (!hits.length && !pbHits.length && !pairHits.length && !caseHits.length) return null;

  const rerankMs = Math.min(950, deadline - Date.now());
  if (!useRerank || rerankMs <= 0) {
    return { backend: "dense", stages, hits: hits.slice(0, kWant), pbHits: pbHits.slice(0, 5),
      pairHits: pairHits.slice(0, 6), caseHits: caseHits.slice(0, 3) };
  }
  let ranked = false;
  const noteRanked = () => { ranked = true; };
  const [kKept, pbKept, pairKept, caseKept] = await Promise.all([
    rerankItems(ai, synthQ, hits, (h) => h.text, kWant, rerankMs, noteRanked),
    rerankItems(ai, synthQ, pbHits, (p) => `${p.when}｜${p.do}${p.avoid ? `｜避坑：${p.avoid}` : ""}`, 5, rerankMs, noteRanked),
    rerankItems(ai, synthQ, pairHits, (p) => `她：${p.her} → 回：${p.reply}（${p.tactic}）`, 6, rerankMs, noteRanked),
    rerankItems(ai, synthQ, caseHits, (c) => `${c.title}｜${c.opening_state}｜${c.turns.slice(0, 6).join(" / ")}｜${c.takeaway}`, 3, rerankMs, noteRanked),
  ]);
  return { backend: ranked ? "dense+rerank" : "dense", stages, hits: kKept, pbHits: pbKept, pairHits: pairKept, caseHits: caseKept };
}
