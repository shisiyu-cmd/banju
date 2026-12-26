// 浏览器本地存储：会话记录与事实。
//
// 为什么放在这里而不是服务端
// --------------------------
// 产品决定：服务器只保存**账号、密码哈希、剩余额度**。
// 她说过的话、你们的事实，一律留在你自己的设备上。
//
// 代价是：换浏览器、清缓存、换设备就没了。所以界面上要提供导出。

import { idbAvailable, idbGet, idbSet } from "./idb";
import type { FactItem, Turn } from "./types";

const TURNS_KEY = "mrw_turns_v1";
const FACTS_KEY = "mrw_facts_v1";
const NAMES_KEY = "mrw_convs_v1";
// 这两份由 storage.ts / core/me.ts 负责读写，导出时一起带上。
// 这里只按原始键名取值，避免和它们互相 import（storage.ts 已经 import 了本文件）。
const MEM_KEY = "mrw_memory_v1";
const ME_KEY = "mrw_me_v1";

type TurnMap = Record<string, Turn[]>;
type FactMap = Record<string, FactItem[]>;

const MAX_TURNS = 5000;         // 每个会话最多留多少轮（导入的聊天动辄几千条）
const MAX_HISTORICAL = 8000;    // 纯历史（没生成过话术）单独设上限
const MAX_FACTS = 60;           // 每个会话最多留多少条事实
const MAX_BYTES = 3_500_000;    // localStorage 一般 5MB，留点余量

// ---------------------------------------------------------------- 存储层
//
// 同步读 + 异步写：
//   界面里到处是同步读（渲染时就要数据），而 IndexedDB 天生是异步的。
//   所以启动时一次性 hydrate 到内存，读走内存，写同时更新内存并异步落盘。
//
// 这样 API 不用改，调用方也感觉不到换存储。

const memory = new Map<string, unknown>();
let hydrated = false;
let useIdb = false;

// 落盘健康：writeJson 对调用方是同步的（界面渲染时就要数据），
// 但 IndexedDB 落盘是异步的。失败会记在这里，界面（设置页）可以读出来提示
// 「上次保存没写进浏览器，先导出再清缓存」，而不是静悄悄丢数据。
let lastWriteError: string | null = null;
let pendingWrites: Promise<void> = Promise.resolve();

function readJson<T>(key: string, fallback: T): T {
  if (hydrated) {
    const v = memory.get(key);
    return (v as T) ?? fallback;
  }
  // 还没 hydrate（极早期调用）：退回 localStorage，保证不崩
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function writeJson(key: string, value: unknown): boolean {
  memory.set(key, value);
  if (useIdb) {
    // 落盘失败不影响本次会话（界面上「导出」还能拿到内存里的完整数据），
    // 但要留痕：串成一条 promise 链，flush() 能等到全部写完，
    // writeHealth() 能看到最近一次失败原因。
    pendingWrites = pendingWrites.then(async () => {
      const ok = await idbSet(key, value);
      if (!ok) {
        lastWriteError = key;
        console.warn("[banju] 写 IndexedDB 失败:", key);
      } else if (lastWriteError === key) {
        lastWriteError = null;
      }
    }).catch(() => {
      lastWriteError = key;
    });
    return true;
  }
  try {
    const text = JSON.stringify(value);
    if (text.length > MAX_BYTES) return false;
    localStorage.setItem(key, text);
    return true;
  } catch {
    return false;              // 配额满了：调用方决定怎么提示
  }
}

/** 等全部排队中的落盘写完（导出前、关页前调用，失败会记进 writeHealth）。 */
export async function flush(): Promise<void> {
  await pendingWrites;
}

/** 最近一次落盘失败（null = 都写进去了）。设置页用来提示「先导出再清缓存」。 */
export function writeHealth(): { lastError: string | null } {
  return { lastError: lastWriteError };
}

/**
 * 启动时调用一次：把数据装进内存。
 *
 * 顺序：先看 IndexedDB，再迁移 localStorage 里的老数据（迁移完清掉，
 * 避免两份数据长期并存导致「改了这边那边没变」）。
 */
export async function hydrate(): Promise<{ backend: "idb" | "localStorage" }> {
  if (hydrated) return { backend: useIdb ? "idb" : "localStorage" };

  useIdb = await idbAvailable();
  if (useIdb) {
    // 一次性把这些键都装进内存（kvRead 只认内存）
    for (const key of [TURNS_KEY, FACTS_KEY, NAMES_KEY,
                       "mrw_convs_v1", "mrw_memory_v1"]) {
      const v = await idbGet<unknown>(key);
      if (v !== null) memory.set(key, v);
    }
    // 一次性迁移：老版本的数据在 localStorage 里
    for (const key of [TURNS_KEY, FACTS_KEY, NAMES_KEY,
                       "mrw_convs_v1_names", "mrw_memory_v1"]) {
      if (memory.has(key)) {
        // 内存里已经有 IDB 版本（上一轮加载过），localStorage 里的同名副本
        // 就是僵尸数据：不删的话以后清 IDB 数据会「复活」。
        try { localStorage.removeItem(key); } catch { /* 忽略 */ }
        continue;
      }
      try {
        const raw = localStorage.getItem(key);
        if (!raw) continue;
        const parsed = JSON.parse(raw);
        memory.set(key, parsed);
        await idbSet(key, parsed);
        localStorage.removeItem(key);
      } catch {
        /* 老数据坏了就算了，不阻塞启动 */
      }
    }
  }
  hydrated = true;
  return { backend: useIdb ? "idb" : "localStorage" };
}

/**
 * 通用键值读写：给 storage.ts 里那些「小但重要」的数据用。
 *
 * 为什么不让它们各存各的
 * ----------------------
 * 之前会话名列表存在 localStorage（storage.ts），聊天记录存在 IndexedDB
 * （localstore.ts）—— 结果是清了缓存之后，记录还在、会话名全没了，
 * 界面上就变成「还没有对话」。同一类数据必须走同一个后端。
 */
export function kvRead<T>(key: string, fallback: T): T {
  return readJson<T>(key, fallback);
}

export function kvWrite(key: string, value: unknown): void {
  writeJson(key, value);
}

/** 当前存储后端（设置页里显示用）。 */
export function storageBackend(): "idb" | "localStorage" {
  return useIdb ? "idb" : "localStorage";
}

// ---------------------------------------------------------------- 回合

export function loadTurns(conv: string): Turn[] {
  return readJson<TurnMap>(TURNS_KEY, {})[conv] ?? [];
}

/**
 * 历史回合瘦身：导入的微信记录有几千条，把 analysis / blocks 一起存会撑爆
 * localStorage（5MB 上限）。没生成过话术的回合本来也没有这些东西。
 */
function compact(t: Turn): Turn {
  if (!t.historical) return t;
  const slim: Turn = { id: t.id, ts: t.ts, her: t.her, historical: true, blocks: [] };
  return slim;
}

export function saveTurns(conv: string, turns: Turn[]): void {
  const all = readJson<TurnMap>(TURNS_KEY, {});
  const slim = turns.map(compact);
  all[conv] = slim.slice(-MAX_HISTORICAL);
  if (!writeJson(TURNS_KEY, all)) {
    // 写不下就砍掉最老的一半，别让界面卡死
    all[conv] = slim.slice(-Math.floor(slim.length / 2));
    writeJson(TURNS_KEY, all);
  }
}

export function appendTurn(conv: string, turn: Turn): Turn[] {
  const cur = loadTurns(conv);
  const next = [...cur, turn];
  saveTurns(conv, next);
  return next.slice(-MAX_TURNS);
}

export function removeTurn(conv: string, ts?: number, her?: string): Turn[] {
  const cur = loadTurns(conv);
  const next = cur.filter((t) => !(t.ts === ts && t.her === her));
  saveTurns(conv, next);
  return next;
}

export function dropConv(conv: string): void {
  const turns = readJson<TurnMap>(TURNS_KEY, {});
  delete turns[conv];
  writeJson(TURNS_KEY, turns);
  const facts = readJson<FactMap>(FACTS_KEY, {});
  delete facts[conv];
  writeJson(FACTS_KEY, facts);
}

export function renameConvStore(from: string, to: string): void {
  const turns = readJson<TurnMap>(TURNS_KEY, {});
  if (turns[from]) {
    turns[to] = turns[from];
    delete turns[from];
    writeJson(TURNS_KEY, turns);
  }
  const facts = readJson<FactMap>(FACTS_KEY, {});
  if (facts[from]) {
    facts[to] = facts[from];
    delete facts[from];
    writeJson(FACTS_KEY, facts);
  }
}

/** 最近几轮她说的话，作为请求的上下文。 */
export function recentContext(conv: string, limit = 6): string[] {
  return loadTurns(conv)
    .map((t) => t.her)
    .filter(Boolean)
    .slice(-limit);
}

// ---------------------------------------------------------------- 事实

export function loadFacts(conv: string): FactItem[] {
  return readJson<FactMap>(FACTS_KEY, {})[conv] ?? [];
}

export function mergeFacts(conv: string, incoming: FactItem[]): FactItem[] {
  const all = readJson<FactMap>(FACTS_KEY, {});
  const cur = all[conv] ?? [];
  const seen = new Set(cur.map((f) => f.text));
  const next = [...cur];
  for (const f of incoming) {
    const text = (f.text || "").trim();
    if (!text || seen.has(text)) continue;
    seen.add(text);
    next.push({ ...f, id: Date.now() + next.length, text });
  }
  all[conv] = next.slice(-MAX_FACTS);
  writeJson(FACTS_KEY, all);
  return all[conv];
}

/** 淘汰已过期/翻篇的旧事实（标上 valid_to，仍可在「显示已失效」里查看） */
export function expireFacts(conv: string, staleTexts: readonly string[]): number {
  const targets = staleTexts.map((s) => String(s || "").trim()).filter((s) => s.length >= 2);
  if (!targets.length) return 0;
  const all = readJson<FactMap>(FACTS_KEY, {});
  const cur = all[conv] ?? [];
  if (!cur.length) return 0;
  const nowSec = Math.floor(Date.now() / 1000);
  let changed = 0;
  const next = cur.map((f) => {
    if (f.valid_to) return f;
    const hit = targets.some((t) => f.text === t || f.text.includes(t) || t.includes(f.text));
    if (!hit) return f;
    changed++;
    return { ...f, valid_to: nowSec };
  });
  if (changed > 0) {
    all[conv] = next;
    writeJson(FACTS_KEY, all);
  }
  return changed;
}

export function clearFacts(conv: string): void {
  const all = readJson<FactMap>(FACTS_KEY, {});
  delete all[conv];
  writeJson(FACTS_KEY, all);
}

// ---------------------------------------------------------------- 会话名

export function loadNames(): string[] {
  return readJson<string[]>(NAMES_KEY, []);
}

export function rememberName(name: string): string[] {
  const cur = loadNames();
  if (cur.includes(name)) return cur;
  const next = [...cur, name].slice(-100);
  writeJson(NAMES_KEY, next);
  return next;
}

export function forgetName(name: string): void {
  writeJson(NAMES_KEY, loadNames().filter((n) => n !== name));
}


// ---------------------------------------------------------------- 导出 / 导入
//
// 只存本地的代价是「换设备就没了」。导出成一个文件，换设备再导入，
// 是这个问题最省事、也最经得起时间的解法 —— 不需要服务器、不需要账号。

export interface Bundle {
  format: "banju.bundle";
  version: number;
  exported_at: string;
  app: string;
  /** 「我是谁」档案（城市/学校/目标/微信…）。v2 起才带，老文件没有。 */
  me?: Record<string, unknown> | null;
  conversations: {
    name: string;
    turns: Turn[];
    facts: FactItem[];
    /** 每个会话的关系档案（她是谁/到哪一步/禁区/资料卡）。v2 起才带。 */
    memory?: Record<string, unknown> | null;
  }[];
}

/** 1=只有会话与事实；2=加上「我是谁」和每个会话的关系档案 */
export const BUNDLE_VERSION = 2;

export function exportBundle(): Bundle {
  const turns = readJson<TurnMap>(TURNS_KEY, {});
  const facts = readJson<FactMap>(FACTS_KEY, {});
  const mems = readJson<Record<string, Record<string, unknown>>>(MEM_KEY, {});
  const me = readJson<Record<string, unknown> | null>(ME_KEY, null);
  const names = Array.from(
    new Set([...loadNames(), ...Object.keys(turns), ...Object.keys(mems)]),
  );
  const filled = (m?: Record<string, unknown> | null) =>
    !!m && Object.values(m).some((v) => String(v ?? "").trim() !== "");
  return {
    format: "banju.bundle",
    version: BUNDLE_VERSION,
    exported_at: new Date().toISOString(),
    app: "banju",
    // 档案是用户手填的资料，不是记录：换设备最需要搬的就是它
    me: filled(me) ? me : null,
    conversations: names
      .filter(
        (n) =>
          (turns[n]?.length ?? 0) > 0 ||
          (facts[n]?.length ?? 0) > 0 ||
          filled(mems[n]),
      )
      .map((n) => ({
        name: n,
        turns: turns[n] ?? [],
        facts: facts[n] ?? [],
        memory: filled(mems[n]) ? mems[n] : null,
      })),
  };
}

export async function downloadBundle(): Promise<number> {
  await flush();               // 等排队中的落盘写完再导，别导出半截数据
  const b = exportBundle();
  const text = JSON.stringify(b, null, 1);
  const blob = new Blob([text], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  const stamp = new Date().toISOString().slice(0, 10);
  a.href = url;
  a.download = `半句-记录-${stamp}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
  return b.conversations.length;
}

export interface ImportResult {
  conversations: number;
  added: number;
  skipped: number;
}

/** 合并导入：同一句话（her + ts）视为同一条，不会重复。 */
export function importBundle(raw: string): ImportResult {
  let data: Bundle;
  try {
    data = JSON.parse(raw) as Bundle;
  } catch {
    throw new Error("这个文件不是 JSON");
  }
  if (!data || data.format !== "banju.bundle") {
    throw new Error("不是半句导出的文件");
  }
  if ((data.version ?? 0) > BUNDLE_VERSION) {
    throw new Error("文件来自更新的版本，先升级应用");
  }

  const turns = readJson<TurnMap>(TURNS_KEY, {});
  const facts = readJson<FactMap>(FACTS_KEY, {});
  const mems = readJson<Record<string, Record<string, unknown>>>(MEM_KEY, {});
  const names = loadNames();
  let added = 0;
  let skipped = 0;

  // 「我是谁」只在本地为空时才写，不覆盖已经填好的资料
  const curMe = readJson<Record<string, unknown> | null>(ME_KEY, null);
  const meEmpty = !curMe || !Object.values(curMe).some((v) => String(v ?? "").trim() !== "");
  if (meEmpty && data.me) writeJson(ME_KEY, data.me);

  for (const c of data.conversations ?? []) {
    const name = (c.name || "").trim();
    if (!name) continue;
    const cur = turns[name] ?? [];
    const seen = new Set(cur.map((t) => `${t.ts}|${t.her}`));
    const merged = [...cur];
    for (const t of c.turns ?? []) {
      const key = `${t.ts}|${t.her}`;
      if (seen.has(key)) {
        skipped += 1;
        continue;
      }
      seen.add(key);
      merged.push(t);
      added += 1;
    }
    merged.sort((a, b) => (a.ts ?? 0) - (b.ts ?? 0));
    turns[name] = merged.slice(-MAX_TURNS);

    const fcur = facts[name] ?? [];
    const fseen = new Set(fcur.map((f) => f.text));
    for (const f of c.facts ?? []) {
      if (f.text && !fseen.has(f.text)) {
        fseen.add(f.text);
        fcur.push(f);
      }
    }
    facts[name] = fcur.slice(-MAX_FACTS);

    // 关系档案同理：本地没有才填，别用备份把现在的手填内容盖掉
    const curMem = mems[name];
    const memEmpty =
      !curMem || !Object.values(curMem).some((v) => String(v ?? "").trim() !== "");
    if (memEmpty && c.memory) mems[name] = c.memory;

    if (!names.includes(name)) names.push(name);
  }

  writeJson(MEM_KEY, mems);
  writeJson(TURNS_KEY, turns);
  writeJson(FACTS_KEY, facts);
  writeJson(NAMES_KEY, names.slice(-100));
  return { conversations: (data.conversations ?? []).length, added, skipped };
}
