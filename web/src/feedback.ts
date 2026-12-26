// 判断反馈：把「这个判断准不准」留在本地，给以后重训/调阈值当标注用。
//
// 为什么只存本地
// --------------
// 本地模式：判断全程不出浏览器。远程模式：这句 + 最近 24 条上下文 + 档案会发给
// 引擎服务端（服务端只做判断，不落盘对话内容）。反馈跟着内容走，一起留在
// IndexedDB 里。导出是一个 JSON 文件，用户自己决定给不给。

import { idbGet, idbSet } from "./idb";

export type Verdict = "up" | "down";

export interface FeedbackRecord {
  key: string;
  conv: string;
  her: string;
  verdict: Verdict;
  /** 记录时间（秒） */
  ts: number;
  temp?: string;
  attract?: string;
  type?: string;
  /** 当时给的第一句，方便回看 */
  script?: string;
}

const STORE_KEY = "mrw_feedback_v1";
const MAX_RECORDS = 5000;

let cache: Record<string, FeedbackRecord> | null = null;

function keyOf(conv: string, her: string, ts?: number): string {
  return `${conv}|${ts ?? 0}|${her.slice(0, 40)}`;
}

async function all(): Promise<Record<string, FeedbackRecord>> {
  if (cache) return cache;
  const raw = await idbGet<Record<string, FeedbackRecord>>(STORE_KEY);
  cache = raw && typeof raw === "object" ? (raw as Record<string, FeedbackRecord>) : {};
  return cache;
}

export async function verdictOf(conv: string, her: string, ts?: number): Promise<Verdict | null> {
  const m = await all();
  return m[keyOf(conv, her, ts)]?.verdict ?? null;
}

/** 记一条；同一个回合再点同一个按钮 = 取消。返回当前状态。 */
export async function setVerdict(rec: {
  conv: string;
  her: string;
  ts?: number;
  verdict: Verdict;
  temp?: string;
  attract?: string;
  type?: string;
  script?: string;
}): Promise<Verdict | null> {
  const m = await all();
  const k = keyOf(rec.conv, rec.her, rec.ts);
  const cur = m[k];
  if (cur && cur.verdict === rec.verdict) {
    delete m[k];
    await idbSet(STORE_KEY, m);
    return null;
  }
  m[k] = {
    key: k,
    conv: rec.conv,
    her: rec.her,
    verdict: rec.verdict,
    ts: Math.floor(Date.now() / 1000),
    temp: rec.temp,
    attract: rec.attract,
    type: rec.type,
    script: rec.script,
  };
  const keys = Object.keys(m);
  if (keys.length > MAX_RECORDS) {
    for (const old of keys.slice(0, keys.length - MAX_RECORDS)) delete m[old];
  }
  await idbSet(STORE_KEY, m);
  return rec.verdict;
}

export async function feedbackStats(): Promise<{ total: number; up: number; down: number }> {
  const m = await all();
  let up = 0;
  let down = 0;
  for (const r of Object.values(m)) {
    if (r.verdict === "up") up++;
    else down++;
  }
  return { total: up + down, up, down };
}

export async function exportFeedback(): Promise<FeedbackRecord[]> {
  const m = await all();
  return Object.values(m).sort((a, b) => b.ts - a.ts);
}

/** 会话删除时清掉它的全部反馈（feedback 里存着 her 原文，必须跟着删）。 */
export async function dropFeedback(conv: string): Promise<void> {
  const m = await all();
  let changed = false;
  for (const k of Object.keys(m)) {
    if (m[k].conv === conv) {
      delete m[k];
      changed = true;
    }
  }
  if (changed) await idbSet(STORE_KEY, m);
}

/** 会话重命名时把反馈的 conv 字段一起改掉。 */
export async function renameFeedback(from: string, to: string): Promise<void> {
  const m = await all();
  let changed = false;
  for (const k of Object.keys(m)) {
    const r = m[k];
    if (r.conv === from) {
      const nk = keyOf(to, r.her, r.ts);
      m[k] = { ...r, conv: to, key: nk };
      changed = true;
    }
  }
  if (changed) await idbSet(STORE_KEY, m);
}
