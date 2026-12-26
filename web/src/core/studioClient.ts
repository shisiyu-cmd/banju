/**
 * 半句 4.3 · 智能工作室前端客户端：
 *   - #5 自动人物画像增量蒸馏（POST /api/distill + 动态人物卡合并 + 过期事实自动淘汰）
 *   - #6 整段关系体检报告（本地 3,000 条记录全量量化统计 + POST /api/report + 本地结果缓存）
 *   - #6 高难场景 6 轮 AI 对手沙盘陪练（POST /api/spar + 6 大高难人设定义）
 */
import { authBase, loadAccount } from "../account";
import { loadChat, chatContext } from "./chatlog";
import { kvRead, kvWrite } from "../localstore";
import { buildRelationTimeline } from "./relationTimeline";
import { sessions as sliceSessions } from "./timeline";
import type { Memory } from "../storage";
import type { FactItem, Turn } from "../types";

/* ---------------------------------------------------------------- #5 人物画像增量蒸馏 */

export interface DistillResult {
  summary: string;
  schedule: string;
  likes: string[];
  soft_spots: string;
  taboo: string[];
  promises: string[];
  lessons: string[];
  mbti: string;
  zodiac: string;
  stage: string;
  stale_facts: string[];
}

export interface DistillApplyOutcome {
  mem: Memory;
  expiredCount: number;
  addedFacts: FactItem[];
  distill: DistillResult;
}

const REPORT_CACHE_KEY = "mrw_rel_report_v1";

function joinDedup(existing: string | undefined, items: string[], sep: string, limit: number): string {
  const prev = String(existing || "")
    .split(/[、，,；;]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  const merged: string[] = [...prev];
  for (const x of items) {
    const clean = String(x || "").trim();
    if (!clean) continue;
    if (merged.some((p) => p.includes(clean) || clean.includes(p))) continue;
    merged.push(clean);
  }
  let out = merged.join(sep);
  if (out.length > limit) out = out.slice(0, limit).replace(/[、；]+$/, "");
  return out;
}

export function mergeDistillIntoMemory(
  mem: Memory,
  d: DistillResult,
  totalMsgCount: number,
): { mem: Memory; addedFacts: FactItem[] } {
  const next: Memory = { ...mem };
  if (d.summary) next.distill_summary = d.summary;
  if (d.schedule) next.schedule = d.schedule;
  if (d.soft_spots) next.soft_spots = d.soft_spots;
  if (d.likes.length) next.likes = joinDedup(next.likes, d.likes, "、", 80);
  if (d.taboo.length) next.taboo = joinDedup(next.taboo, d.taboo, "；", 100);
  if (d.promises.length) next.promises = joinDedup(next.promises, d.promises, "；", 120);
  if (d.lessons.length) next.lessons = joinDedup(next.lessons, d.lessons, "；", 140);
  if (d.mbti && !next.mbti) next.mbti = d.mbti;
  if (d.zodiac && !next.zodiac) next.zodiac = d.zodiac;
  if (d.stage && !next.stage) next.stage = d.stage;
  next.distilled_at = Date.now();
  next.distilled_count = totalMsgCount;

  const addedFacts: FactItem[] = [];
  for (const p of d.promises) {
    addedFacts.push({ id: 0, kind: "plan", text: `未兑现约定：${p}` });
  }
  for (const l of d.likes.slice(0, 4)) {
    addedFacts.push({ id: 0, kind: "preference", text: `她喜欢${l}` });
  }
  for (const tb of d.taboo.slice(0, 3)) {
    addedFacts.push({ id: 0, kind: "boundary", text: `雷区：${tb}` });
  }
  return { mem: next, addedFacts };
}

export function shouldAutoDistill(mem: Memory, totalMsgCount: number, now = Date.now()): boolean {
  if (totalMsgCount < 15) return false;
  const lastAt = Number(mem.distilled_at || 0);
  const lastCount = Number(mem.distilled_count || 0);
  // 10 分钟内不重复静默触发
  if (lastAt && now - lastAt < 10 * 60 * 1000) return false;
  if (!lastAt) return true;
  return totalMsgCount - lastCount >= 15;
}

export async function requestDistillProfile(args: {
  messages: string[];
  memory: Memory;
  facts: FactItem[];
  token?: string;
}): Promise<DistillResult> {
  const token = (args.token || loadAccount()?.code || "").trim();
  if (!token) throw new Error("请先登录账号后再使用 AI 人物画像蒸馏");
  const base = authBase().replace(/\/+$/, "");
  const res = await fetch(`${base}/api/distill`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-banju-token": token },
    body: JSON.stringify({
      existing_profile: {
        name: args.memory.name,
        age: args.memory.age,
        mbti: args.memory.mbti,
        zodiac: args.memory.zodiac,
        profile: args.memory.profile,
        stage: args.memory.stage,
        likes: args.memory.likes,
        taboo: args.memory.taboo,
        schedule: args.memory.schedule,
        soft_spots: args.memory.soft_spots,
        promises: args.memory.promises,
        lessons: args.memory.lessons,
      },
      existing_facts: args.facts.filter((f) => !f.valid_to).map((f) => f.text).slice(-30),
      messages: args.messages.slice(-140),
    }),
  });
  const j = (await res.json().catch(() => ({}))) as { ok?: boolean; distill?: DistillResult; error?: string };
  if (!res.ok || !j.ok || !j.distill) {
    throw new Error(j.error || `画像蒸馏失败（HTTP ${res.status}）`);
  }
  return j.distill;
}

/* ---------------------------------------------------------------- #6 整段关系体检报告 */

export interface CheckupMetrics {
  totalMsgs: number;
  herMsgs: number;
  meMsgs: number;
  herCharRatio: number; // 0..100%
  sessionCount: number;
  avgReplyMin: number | null;
  avgHeat: number;
  trendLabel: string;
  currentStage: string;
  milestoneCount: number;
  topAngles: string[];
}

export interface RelationshipReport {
  grade: "S" | "A" | "B" | "C" | "D";
  score: number;
  verdict: string;
  best_styles: { style: string; why: string; example: string }[];
  top_mistakes: { moment: string; her_said: string; my_mistake: string; better_reply: string }[];
  roadmap: { step: string; goal: string; action: string; red_line: string }[];
  window_advice: string;
}

export interface StoredCheckup {
  generatedAt: number;
  metrics: CheckupMetrics;
  report: RelationshipReport;
}

export function computeCheckupMetrics(conv: string, turns: readonly Turn[], memory: Memory): {
  metrics: CheckupMetrics;
  sampleTranscript: string[];
  lowTurns: { her: string; temp: string; intent: string; reason: string }[];
} {
  const chat = loadChat(conv);
  const tl = buildRelationTimeline(turns, memory);

  let herMsgs = 0;
  let meMsgs = 0;
  let herChars = 0;
  let meChars = 0;
  const timed: { who: "her" | "me"; at: number; n: number }[] = [];

  for (const m of chat) {
    const len = [...String(m.text || "").trim()].length;
    if (!len) continue;
    if (m.side === "她") {
      herMsgs++;
      herChars += len;
    } else {
      meMsgs++;
      meChars += len;
    }
    const at = Number(m.sentAt || m.at || 0);
    if (at) timed.push({ who: m.side === "她" ? "her" : "me", at, n: len });
  }
  if (!chat.length) {
    for (const t of turns) {
      if (t.her) {
        herMsgs++;
        herChars += [...t.her].length;
      }
      if (t.generation?.scripts?.[0]) {
        meMsgs++;
        meChars += [...t.generation.scripts[0]].length;
      }
    }
  }

  const sess = timed.length ? sliceSessions(timed) : [];
  const replyMins = sess
    .map((s) => s.first_reply_min)
    .filter((x): x is number => typeof x === "number" && x >= 0 && x <= 720);
  const avgReplyMin = replyMins.length
    ? Math.round((replyMins.reduce((a, b) => a + b, 0) / replyMins.length) * 10) / 10
    : null;

  const angleCounts = new Map<string, number>();
  for (const t of turns) {
    for (const sm of t.generation?.scriptMeta ?? []) {
      if (sm?.angle) angleCounts.set(sm.angle, (angleCounts.get(sm.angle) ?? 0) + 1);
    }
  }
  const topAngles = [...angleCounts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([k]) => k);

  const totalChars = herChars + meChars;
  const herCharRatio = totalChars > 0 ? Math.round((herChars / totalChars) * 100) : 50;

  const metrics: CheckupMetrics = {
    totalMsgs: herMsgs + meMsgs,
    herMsgs,
    meMsgs,
    herCharRatio,
    sessionCount: sess.length,
    avgReplyMin,
    avgHeat: tl.avgHeat,
    trendLabel: tl.trendLabel,
    currentStage: tl.currentStage,
    milestoneCount: tl.milestones.length,
    topAngles,
  };

  // 代表性抽样：最近 80 句 + 前期 20 句（共 <=100 句），兼顾早期和近期
  const allLines = chatContext(conv, 300);
  const sampleTranscript =
    allLines.length > 100
      ? [...allLines.slice(0, 20), "……（中间对话略）……", ...allLines.slice(-79)]
      : allLines.length
        ? allLines
        : turns.slice(-40).map((t) => `她：${t.her}`);

  // 挑出降温、低位或硬边界的回合供复盘
  const lowTurns = turns
    .filter(
      (t) =>
        !t.historical &&
        t.analysis &&
        (t.analysis.temp === "凉" ||
          t.analysis.tension === "真降温" ||
          t.analysis.tension === "偏平淡" ||
          /低位/.test(t.insight?.power || t.analysis.power || "") ||
          ["冷淡敷衍", "情绪抗议", "软推辞", "吃醋查岗"].includes(t.insight?.intent || t.analysis.intent || "")),
    )
    .slice(-6)
    .map((t) => ({
      her: t.her.slice(0, 48),
      temp: String(t.analysis?.temp || ""),
      intent: String(t.insight?.intent || t.analysis?.intent || ""),
      reason: String(t.insight?.subtext || t.analysis?.reply?.reason || "").slice(0, 56),
    }));

  return { metrics, sampleTranscript, lowTurns };
}

export function loadCachedCheckup(conv: string): StoredCheckup | null {
  const map = kvRead<Record<string, StoredCheckup>>(REPORT_CACHE_KEY, {});
  return map[conv] ?? null;
}

export function saveCachedCheckup(conv: string, data: StoredCheckup): void {
  const map = kvRead<Record<string, StoredCheckup>>(REPORT_CACHE_KEY, {});
  map[conv] = data;
  kvWrite(REPORT_CACHE_KEY, map);
}

export async function requestRelationshipReport(args: {
  conv: string;
  turns: readonly Turn[];
  memory: Memory;
  token?: string;
}): Promise<StoredCheckup> {
  const token = (args.token || loadAccount()?.code || "").trim();
  if (!token) throw new Error("请先登录账号后再生成关系体检报告");
  const { metrics, sampleTranscript, lowTurns } = computeCheckupMetrics(args.conv, args.turns, args.memory);
  if (metrics.totalMsgs < 3 && sampleTranscript.length < 3) {
    throw new Error("对话记录太少（至少需要 3 句才能做关系体检）");
  }
  const base = authBase().replace(/\/+$/, "");
  const res = await fetch(`${base}/api/report`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-banju-token": token },
    body: JSON.stringify({
      name: args.memory.name || args.conv,
      profile: args.memory,
      metrics,
      sample_transcript: sampleTranscript,
      low_turns: lowTurns,
    }),
  });
  const j = (await res.json().catch(() => ({}))) as { ok?: boolean; report?: RelationshipReport; error?: string };
  if (!res.ok || !j.ok || !j.report) {
    throw new Error(j.error || `生成体检报告失败（HTTP ${res.status}）`);
  }
  const stored: StoredCheckup = { generatedAt: Date.now(), metrics, report: j.report };
  saveCachedCheckup(args.conv, stored);
  return stored;
}

/* ---------------------------------------------------------------- #6 高难场景 AI 对手沙盘陪练 */

export interface SparPersona {
  id: string;
  name: string;
  difficulty: string;
  tag: string;
  opening: string;
  initialHeat: number;
}

export const SPAR_PERSONA_LIST: SparPersona[] = [
  {
    id: "cool_alpha",
    name: "高冷职场御姐",
    difficulty: "高难",
    tag: "反感查户口 · 吃平视反差",
    opening: "刚开完会，有事直接说",
    initialHeat: 42,
  },
  {
    id: "shit_tester",
    name: "高频废测女王",
    difficulty: "高难",
    tag: "专测框架 · 辩解就掉分",
    opening: "你是不是对每个女生都这么会聊啊",
    initialHeat: 54,
  },
  {
    id: "jealous_irony",
    name: "吃醋反话精",
    difficulty: "高难",
    tag: "嘴硬心软 · 顺着退就炸",
    opening: "行吧，你忙你的吧，不用管我",
    initialHeat: 58,
  },
  {
    id: "private_asd",
    name: "面子矜持叠甲",
    difficulty: "极难",
    tag: "假性矜持 · 需低压力台阶",
    opening: "去你那儿不太好吧，咱们进展是不是太快了哈哈",
    initialHeat: 68,
  },
  {
    id: "cold_icebreak",
    name: "冷战破冰试探",
    difficulty: "高难",
    tag: "傲娇递台阶 · 别翻旧账",
    opening: "对了，我上次落你那儿的充电器还在吗",
    initialHeat: 46,
  },
  {
    id: "gold_tester",
    name: "抬价框架考验",
    difficulty: "极难",
    tag: "防舔狗买单 · 守住价值框架",
    opening: "闺蜜说新开那家 800 一位的日料超好吃，好想去呀",
    initialHeat: 50,
  },
];

export interface SparFinalSummary {
  rank: "S" | "A" | "B" | "C" | "D";
  verdict: string;
  strengths: string[];
  weaknesses: string[];
  next_drill: string;
}

export interface SparTurnResponse {
  ok: true;
  persona_id: string;
  turn_no: number;
  score: number;
  heat_delta: number;
  new_heat: number;
  critique: string;
  better_reply: string;
  her_next: string;
  final_summary?: SparFinalSummary;
}

export async function requestSparTurn(args: {
  personaId: string;
  turnNo: number;
  heat: number;
  history: { role: "her" | "me"; text: string }[];
  userReply: string;
  token?: string;
}): Promise<SparTurnResponse> {
  const token = (args.token || loadAccount()?.code || "").trim();
  if (!token) throw new Error("请先登录账号后再开启 AI 对手沙盘陪练");
  const base = authBase().replace(/\/+$/, "");
  const res = await fetch(`${base}/api/spar`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-banju-token": token },
    body: JSON.stringify({
      persona_id: args.personaId,
      turn_no: args.turnNo,
      heat: args.heat,
      history: args.history,
      user_reply: args.userReply,
    }),
  });
  const j = (await res.json().catch(() => ({}))) as Partial<SparTurnResponse> & { error?: string };
  if (!res.ok || !j.ok || !j.her_next) {
    throw new Error(j.error || `陪练请求失败（HTTP ${res.status}）`);
  }
  return j as SparTurnResponse;
}
