// 安全投影：决定「什么东西能出门」。
// 对应 `server/fusion_member_policy.py`。
//
// 163 条原则是从付费课程里提炼的。提炼得再好，把原文发出去也等于把课程送人。
// 所以客户端只拿「用通用话术写的动作提示」，不拿原文。

import { DIRECTIVES as INTENT_DIRECTIVES, ANTI_TEMPLATE } from "./intent";
import { DIRECTIVES as SUBTEXT_DIRECTIVES } from "./subtext";
import { PERSONA_SENTENCES } from "./persona";
import { STAGE_SENTENCES } from "./stage";
import { MEET_SENTENCES } from "./meet";
import { KB_BUNDLE as bundle } from "./corpus";
import { scenes as sceneNames } from "./knowledge";
import type { Hit } from "./knowledge";

interface FcObj {
  hints?: string[];
  avoid?: string[];
  goal?: string;
}
interface CpObj {
  desc?: string;
  name?: string;
}

const kb = bundle as unknown as {
  entries: { text: string }[];
  map: { whitelist?: string[] };
};

// 能力文件（FC/CP）在 _bundle 里没有，单独读
import fcIndex from "../../../plugin/skills/material-library/references/knowledge/_fc.json";

const fcAndCp = fcIndex as unknown as { fc: Record<string, FcObj>; cp: Record<string, CpObj> };

let _whitelist: Set<string> | null = null;
let _avoid: Set<string> | null = null;
export let _goals: Set<string> | null = null;

function rebuild(): void {
  const hints: string[] = [];
  const avoid: string[] = [];
  const goals: string[] = [];
  for (const obj of Object.values(fcAndCp.fc ?? {})) {
    if (obj.hints) hints.push(...obj.hints);
    if (obj.avoid) avoid.push(...obj.avoid);
    if (obj.goal) goals.push(obj.goal);
  }
  for (const obj of Object.values(fcAndCp.cp ?? {})) {
    if (obj.desc) goals.push(obj.desc);
    if (obj.name) hints.push(obj.name);
  }
  // 意图与潜台词的动作说明是**我们自己写的**（不含课程原文），
  // 但不在 FC/CP 里，所以要显式并进白名单，否则投影会把它过滤掉。
  hints.push(...Object.values(INTENT_DIRECTIVES));
  hints.push(...Object.values(SUBTEXT_DIRECTIVES));
  // 性格画像 / 推进阻力的句子同样是运行时拼的，逐句并进白名单
  hints.push(...PERSONA_SENTENCES);
  hints.push(...MEET_SENTENCES);
  hints.push(...STAGE_SENTENCES);
  avoid.push(ANTI_TEMPLATE);

  const clean = (xs: string[]) => new Set(xs.map((x) => (x ?? "").trim()).filter(Boolean));
  _whitelist = clean(hints);
  _avoid = clean(avoid);
  _goals = clean(goals);
}

/** 目标白名单：和 hints 一样来自 FC/CP，投影时用来过滤 goal。 */
export function goals(): Set<string> {
  if (!_goals) rebuild();
  return _goals!;
}

export function whitelist(): Set<string> {
  if (!_whitelist) rebuild();
  return _whitelist!;
}

export function allowed(text: string): boolean {
  if (!_whitelist) rebuild();
  const t = (text ?? "").trim();
  if (_whitelist!.has(t) || _avoid!.has(t)) return true;
  // 画像提示是「A；B」拼起来的，逐句核对，整句当然不在表里
  const parts = t.split("；").map((x) => x.trim()).filter(Boolean);
  return parts.length > 0 && parts.every((x) => _whitelist!.has(x));
}

/** 把判断结果压成一行状态。 */
export function stateLine(a: {
  type?: string | null;
  temp?: string | null;
  attract?: string | null;
  tier?: string | null;
  interval_hours?: number | null;
}): string {
  const bits: string[] = [];
  if (a.type) bits.push(`类型 ${a.type}`);
  if (a.temp && a.temp !== "—") bits.push(`温度 ${a.temp}`);
  if (a.attract && a.attract !== "—") bits.push(`吸引 ${a.attract}`);
  if (a.tier) {
    const h = a.interval_hours;
    bits.push(`间隔 ${a.tier}${h ? `（${h.toFixed(1)} 小时）` : ""}`);
  }
  return bits.join(" / ");
}

export interface KEvidence {
  count: number;
  scenes: { scene: string; name: string; count: number }[];
  confidence?: string;
  note: string;
  /** 命中原则的 1 句原文，硬截 35 字；空串表示没有可外发的例句。 */
  example: string;
}

/** K 层例句外发上限：只给 1 句、最多 35 字。 */
export const K_EXAMPLE_CHARS = 35;

/** 从命中的原则里取 1 句，按 35 字截断（尾部标点去掉，截断后补省略号）。 */
export function kExample(hits: Hit[] | null | undefined): string {
  const raw = String(hits?.[0]?.text ?? "").trim();
  if (!raw) return "";
  const tail = /[，,。.、；;：:…\s]+$/u;
  const body = raw.replace(tail, "");
  if (body.length <= K_EXAMPLE_CHARS) return body;
  return body.slice(0, K_EXAMPLE_CHARS).replace(tail, "") + "…";
}

/** K 层只外发统计 + 1 句 35 字例句，不外发原文。 */
export function kEvidence(hits: Hit[] | null | undefined): KEvidence {
  if (!hits || !hits.length) {
    return { count: 0, scenes: [], note: "未命中方法论", example: "" };
  }
  const agg = new Map<string, number>();
  for (const h of hits) agg.set(h.scene, (agg.get(h.scene) ?? 0) + 1);

  const names = sceneNames();
  const named = [...agg.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([scene, count]) => ({ scene, name: names[scene] ?? scene, count }));

  const top = Number(hits[0].score ?? 0);
  const confidence = top >= 0.62 ? "高" : top >= 0.44 ? "中" : "低";
  return {
    count: hits.length,
    scenes: named,
    confidence,
    note: `命中 ${hits.length} 条方法论原则（${named.map((x) => x.name).join("、")}）`,
    example: kExample(hits),
  };
}

export interface RoutedLike {
  intent?: string | null;
  subtext?: { kind?: string } | null;
  action?: string;
  goals?: string[];
  move?: unknown;
  mentor?: unknown[];
  facts?: unknown[];
  hints?: string[];
  avoid?: string[];
  scenes?: string[];
  cp?: string[];
  k_hits?: Hit[];
  tension?: string | null;
  systems?: Record<string, { enabled?: boolean }>;
}

export interface Selected {
  state: string;
  intent?: string | null;
  subtext?: unknown;
  action?: string;
  goal?: string[];
  move?: unknown;
  mentor?: unknown[];
  facts?: unknown[];
  hints?: string[];
  avoid?: string[];
  scenes?: string[];
  capabilities?: string[];
  k_evidence?: KEvidence;
  tension?: string | null;
  systems?: Record<string, boolean | undefined>;
  privacy?: string;
}

/** 把内部路由结果投影成可以外发的结构。 */
export function projectSelected(
  routed: RoutedLike,
  analysis: Parameters<typeof stateLine>[0],
  privacy = "strict",
): Selected {
  whitelist(); // 确保已初始化

  // 有导师做法和动作时，抽象原则只留 2 条 —— 它们和新提示高度重叠
  const limit = routed.mentor?.length || routed.move ? 2 : 4;
  const hints = (routed.hints ?? []).filter(allowed).slice(0, limit);
  const avoid = (routed.avoid ?? []).filter(allowed).slice(0, 4);
  const goals = (routed.goals ?? []).filter(allowed).slice(0, 3);

  const systems: Record<string, boolean | undefined> = {};
  for (const [k, v] of Object.entries(routed.systems ?? {})) systems[k] = v?.enabled;

  return {
    state: stateLine(analysis),
    intent: routed.intent ?? null,
    subtext: routed.subtext ?? null,
    action: routed.action ?? "",
    goal: goals,
    move: routed.move ?? {},
    mentor: routed.mentor ?? [],
    facts: routed.facts ?? [],
    hints,
    avoid,
    scenes: routed.scenes ?? [],
    capabilities: routed.cp ?? [],
    k_evidence: kEvidence(routed.k_hits),
    tension: routed.tension ?? null,
    systems,
    privacy,
  };
}

/** 去掉 owner 段之后、真正会发给模型的那部分。 */
export function modelView(selected: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(selected ?? {})) {
    if (k !== "owner") out[k] = v;
  }
  return out;
}

// --------------------------------------------------------------- 审计

const principleTexts: string[] = (kb.entries ?? []).map((e) => e.text);

/** 第一条原则的正文：只给测试和审计用，不对外发。 */
export const PRINCIPLE_SAMPLE: string = principleTexts[0] ?? "";

function flatten(obj: unknown): string {
  if (typeof obj === "string") return obj;
  if (Array.isArray(obj)) return obj.map(flatten).join("\n");
  if (obj && typeof obj === "object") {
    return Object.values(obj as Record<string, unknown>).map(flatten).join("\n");
  }
  if (obj === null || obj === undefined) return "";
  return String(obj);
}

/** payload 里显式声明过的 K 例句（k_evidence.example）：这 35 字允许外发。 */
function exampleTexts(obj: unknown, out: string[] = []): string[] {
  if (Array.isArray(obj)) {
    for (const v of obj) exampleTexts(v, out);
    return out;
  }
  if (obj && typeof obj === "object") {
    for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
      if (k === "example" && typeof v === "string") {
        if (v) out.push(v);
        continue;
      }
      exampleTexts(v, out);
    }
  }
  return out;
}

/** 外发 payload 里是否混进了 K 原文。返回泄漏片段（空表示干净）。 */
export function audit(payload: unknown, minLen = 8): string[] {
  const leaks: string[] = [];
  const blob = typeof payload === "string" ? payload : flatten(payload);
  for (const text of principleTexts) {
    if (text.length < minLen) continue;
    if (blob.includes(text)) {
      leaks.push(text);
      continue;
    }
    for (let i = 0; i + minLen <= text.length; i++) {
      const frag = text.slice(i, i + minLen);
      if (blob.includes(frag)) {
        leaks.push(frag);
        break;
      }
    }
  }
  // 声明的例句（最多 35 字）是唯一允许外发的原文，其内部片段不算泄漏。
  const allowed = exampleTexts(payload);
  if (!allowed.length) return leaks;
  return leaks.filter((t) => !allowed.some((a) => a.includes(t)));
}

export const CLIENT_STRIP = ["mentor", "move", "hints", "avoid", "action", "goal"];
export const CLIENT_KEEP = [
  "state", "scenes", "capabilities", "k_evidence", "systems",
  "privacy", "facts", "subtext", "intent",
];

/** 投影给浏览器的版本：方法不外发，只留结论性的东西。 */
export function clientView(selected: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k of CLIENT_KEEP) {
    if (k in (selected ?? {})) out[k] = selected[k];
  }
  const sub = out.subtext as { kind?: string } | null | undefined;
  if (sub && typeof sub === "object") {
    out.subtext = sub.kind ? { kind: sub.kind } : null;
  }
  if ("owner" in (selected ?? {})) out.owner = selected.owner;
  return out;
}
