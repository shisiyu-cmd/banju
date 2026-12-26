// 能力系统：把「判断结果」翻译成「这一轮该做什么」。
// 对应 `server/fusion_controls.py::route`。
//
// 两层路由：场景打分 → 能力（CP → FC）→ 可外发的提示。
// 导师做法检索（distilled）需要向量模型，客户端暂时不接：
// `USE_MENTOR = false` 时行为与 Python 侧 MRW_MENTOR=0 完全一致。

import { advanceGate } from "./decide";
import { detect as detectSubtext, DIRECTIVES as SUBTEXT_DIRECTIVES, MOVES as SUBTEXT_MOVES, summary as subtextSummary } from "./subtext";
import { detect as detectIntent, directive as intentDirective, SEARCH_TERMS } from "./intent";
import { pick as pickMove, type Move } from "./playbook";
import { search as mentorSearch } from "./mentor";
import { tensionHint } from "./tension";
import { profile, personaHint, asdHint, type Persona } from "./persona";
import { detectStage } from "./stage";
import { meetHint } from "./meet";
import { KB_BUNDLE as bundle } from "./corpus";
import capFile from "../../../plugin/skills/material-library/references/knowledge/_fc.json";
import type { Analysis } from "./judge";
import type { Hit } from "./knowledge";

export const USE_MENTOR = true;       // 字面路径，零依赖（对应 Python 的 LSA 关闭态）
export const USE_SUBTEXT = true;

const KNOWLEDGE_WEIGHT = 2.0;
const KNOWLEDGE_REORDER = 0.0;
const MIN_MARGIN = 0.012;
const STRONG_MARGIN = 0.03;
const FULL_MARGIN = 0.05;

const SCENE_BASE: Record<string, number> = {
  opening: 0, online: 0, attract: 0,
  date: 0, test: 0, emotion: 0, close: 0, boundary: 0,
};

const TYPE_VOTES: Record<string, Record<string, number>> = {
  A: { online: 3, attract: 1 },
  B: { online: 2, emotion: 1, attract: 1 },
  C: { attract: 2, emotion: 2 },
  D: { emotion: 3, boundary: 2 },
  E: { online: 2, close: 1 },
  Q: { online: 2, date: 2, opening: 1 },
  X: { boundary: 5 },
  N: {},
};

const SIGNAL_VOTES: [string, Record<string, number>][] = [
  ["stop_contact", { boundary: 5 }],
  ["correction", { boundary: 3, test: 1 }],
  ["shit_test", { test: 4 }],
  ["protest", { emotion: 3 }],
  ["advance", { date: 3, opening: 2 }],
  ["emotional_need", { emotion: 3 }],
  ["ctx_hold", { emotion: 4 }],
  ["cold", { online: 3, opening: 1 }],
  ["closing", { close: 2 }],
];

const kb = bundle as unknown as {
  map: {
    cp_of_scene?: Record<string, string[]>;
    fc_of_scene?: Record<string, string[]>;
    stage_to_scene?: Record<string, string>;
  };
};
const caps = capFile as unknown as {
  fc: Record<string, { hints?: string[]; avoid?: string[]; goal?: string }>;
  cp: Record<string, { fc?: string[]; name?: string; desc?: string }>;
};

export function scoreScenes(a: Analysis): [Record<string, number>, Record<string, string[]>] {
  const scores = { ...SCENE_BASE };
  const why: Record<string, string[]> = {};
  for (const k of Object.keys(scores)) why[k] = [];

  const votes = TYPE_VOTES[a.type] ?? {};
  for (const [s, w] of Object.entries(votes)) {
    scores[s] += w;
    why[s].push(`${a.type} 型 +${w}`);
  }

  const sig = a.signals as Record<string, boolean>;
  for (const [name, table] of SIGNAL_VOTES) {
    if (!sig[name]) continue;
    for (const [s, w] of Object.entries(table)) {
      scores[s] += w;
      why[s].push(`${name} +${w}`);
    }
  }

  const st = (a.shit_test ?? {}) as { kind?: string };
  if (st.kind === "jealousy" || st.kind === "nuclear") {
    scores.test += 2;
    why.test.push(`废测:${st.kind} +2`);
  } else if (st.kind === "emotional") {
    scores.emotion += 2;
    why.emotion.push("情绪型废测 +2");
  }

  if (a.tier === "冷" || a.tier === "凉了") {
    scores.online += 2;
    why.online.push(`间隔${a.tier} +2`);
  }
  return [scores, why];
}

function pickScenes(
  scores: Record<string, number>,
  why: Record<string, string[]>,
  k = 2,
): [string[], Record<string, string[]>] {
  const ranked = Object.entries(scores).sort((x, y) => (y[1] - x[1]) || (x[0] < y[0] ? -1 : 1));
  let picked = ranked.filter(([, v]) => v > 0).slice(0, k);
  if (!picked.length) picked = [["online", 0]];
  return [picked.map(([s]) => s), why];
}

function dedupe(seq: (string | null | undefined)[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const x of seq) {
    if (x && !seen.has(x)) {
      seen.add(x);
      out.push(x);
    }
  }
  return out;
}

export interface KnowledgeInfo {
  per_scene?: Record<string, number>;
  hits?: Record<string, number>;
  top?: string;
  margin?: number;
  conclusive?: boolean;
  strength?: number;
  skipped_crosscutting?: number;
  base_share?: number;
}

/** 把检索结果折算成场景票。最多一个场景有票。 */
export function knowledgeVotes(
  hits: Hit[] | null | undefined,
  weight = KNOWLEDGE_WEIGHT,
): [Record<string, number>, KnowledgeInfo] {
  const info: KnowledgeInfo = { per_scene: {}, margin: 0, conclusive: false, strength: 0 };
  if (!hits?.length) return [{}, info];

  const s2c = kb.map.stage_to_scene ?? {};
  const per: Record<string, number> = {};
  const counts: Record<string, number> = {};
  let skipped = 0;

  for (const h of hits) {
    const stage = h.primary ?? h.stages?.[0];
    const scene = stage ? s2c[stage] : undefined;
    if (!scene) {
      skipped += 1;
      continue;
    }
    const sc = Number(h.score ?? 0);
    per[scene] = Math.max(per[scene] ?? 0, sc);
    counts[scene] = (counts[scene] ?? 0) + 1;
  }
  if (!Object.keys(per).length) {
    info.skipped_crosscutting = skipped;
    return [{}, info];
  }

  const ranked = Object.entries(per).sort((a, b) => b[1] - a[1]);
  const [topScene, topV] = ranked[0];
  const secondV = ranked.length > 1 ? ranked[1][1] : 0;
  const margin = topV - secondV;

  const round4 = (x: number) => Math.round(x * 10000) / 10000;
  info.per_scene = Object.fromEntries(ranked.map(([k, v]) => [k, round4(v)]));
  info.hits = counts;
  info.top = topScene;
  info.skipped_crosscutting = skipped;
  info.base_share = Math.round((skipped / hits.length) * 1000) / 1000;
  info.margin = round4(margin);
  info.conclusive = margin >= MIN_MARGIN;

  if (weight <= 0 || FULL_MARGIN <= 0 || margin < MIN_MARGIN) return [{}, info];

  const strength = Math.min(1, margin / FULL_MARGIN);
  info.strength = Math.round(strength * 1000) / 1000;
  return [
    { [topScene]: Math.round(weight * strength * 1000) / 1000 },
    info,
  ];
}

export interface Routed {
  intent: string | null;
  stage?: { stage: string; hint: string; confident: boolean };
  subtext: { kind?: string; label?: string; directive?: string } | null;
  action: string;
  move: Move | Record<string, unknown>;
  mentor: unknown[];
  scenes: string[];
  rules_scenes: string[];
  scene_scores: Record<string, number>;
  rule_scores: Record<string, number>;
  knowledge_votes: Record<string, number>;
  knowledge_info: KnowledgeInfo;
  kb_changed: boolean;
  kb_reordered: boolean;
  scene_why: Record<string, string[]>;
  cp: string[];
  fc: string[];
  hints: string[];
  avoid: string[];
  goals: string[];
  theory: string[];
  tension: string | null;
  persona: Persona;
  asd: string | null;
  systems: Record<string, { enabled: boolean; why: string }>;
  k_hits: Hit[];
}

/** 返回路由结果。纯函数，不打网络（K 检索由调用方传进来）。 */
export function route(
  a: Analysis,
  query?: string | null,
  kHits: Hit[] | null = null,
): Routed {
  const [rules, why] = scoreScenes(a);
  const [rulesScenes] = pickScenes(rules, why, 2);

  const [votes, kInfo] = knowledgeVotes(kHits);
  const scores = { ...rules };
  for (const [s, v] of Object.entries(votes)) {
    scores[s] = Math.round(((scores[s] ?? 0) + v) * 1000) / 1000;
    (why[s] ??= []).push(`知识命中 ${kInfo.hits?.[s] ?? 0} 条 +${v.toFixed(2)}`);
  }

  let [scenes] = pickScenes(scores, why, 2);

  let reordered = false;
  if (kHits?.length && KNOWLEDGE_REORDER > 0) {
    const top = kInfo.top;
    const margin = Number(kInfo.margin ?? 0);
    if (top && scenes.includes(top) && scenes[0] !== top && margin >= MIN_MARGIN && kInfo.conclusive) {
      scenes = [top, ...scenes.filter((s) => s !== top)];
      (why[top] ??= []).push(`知识重排：检索更指向这个场景（差 ${margin.toFixed(3)}）`);
      reordered = true;
    }
  }

  // 检索置信度进判断：场景没判准时，结论不说到最满。
  // 依据错误管理理论：把「热 / 高」判错（越界推进）的代价，远高于判保守。
  if (kHits?.length) {
    const margin = Number(kInfo.margin ?? 0);
    const sure = Boolean(kInfo.conclusive) && margin >= MIN_MARGIN;
    if (!sure) {
      if (a.attract === "高") {
        a.attract = "中";
        a.attract_reason.push(`场景没判准（检索差距 ${margin.toFixed(3)}），先按「中」看`);
      }
      if (a.temp === "热") {
        a.temp = "温";
        a.temp_reason.push(`场景没判准（检索差距 ${margin.toFixed(3)}），先按「温」看`);
      }
    } else {
      // 反方向也要用起来：检索**强指向**某个场景时，它是证据而不是噪音。
      // 门槛比「判准」更高（0.03 对 0.012），且必须她确实回应了 ——
      // 单方面热情配上一个「亲密」场景，不能当成她热。
      const top = String(kInfo.top ?? "");
      const topVotes = Number(kInfo.hits?.[top] ?? 0);
      const warm = top === "close" || top === "date" || top === "attract";
      const cold = top === "boundary";
      const sg = (a.sig ?? {}) as unknown as Record<string, unknown>;
      // 「她接话了」：回应了，或者这条本身有内容（四个字以上）。
      // 只看 responded 会把「没有上文」的对话全挡掉。
      const engaged = Boolean(sg.responded) || Number(sg.cur_core_len ?? 0) >= 4;
      // 她已经要求停止联系 / 明显在收尾时，检索再「像亲密」也不上提。
      const stopped = Boolean(a.stop_contact) || a.type === "X";
      // 与 Python fusion_controls 对齐：只有 dense（向量）后端才允许上提。
      // sparse 是字符 2-gram，margin 0.03 的差距可能只是字面撞词。
      const denseOk = false;
      if (denseOk && warm && engaged && !stopped && topVotes >= 2 && margin >= STRONG_MARGIN) {
        if (a.temp === "温") {
          a.temp = "热";
          a.temp_reason.push(`场景强指向 ${top}（差距 ${margin.toFixed(3)}），温度上提一档`);
        }
        if (a.attract === "中") {
          a.attract = "高";
          a.attract_reason.push(`场景强指向 ${top}（差距 ${margin.toFixed(3)}），吸引力上提一档`);
        }
      } else if (cold && a.temp === "热") {
        a.temp = "温";
        a.temp_reason.push(`场景强指向 ${top}（差距 ${margin.toFixed(3)}），温度降一档`);
      }
    }
  }

  const cpMap = kb.map.cp_of_scene ?? {};
  const fcMap = kb.map.fc_of_scene ?? {};

  const cps: string[] = [];
  for (const s of scenes) {
    const got = cpMap[s] ?? [];
    if (got.length && !cps.length) cps.push(...got);
    else if (got.length && cps.length < 3) {
      for (const c of got) if (!cps.includes(c)) cps.push(c);
    }
  }
  if (!cps.length) cps.push("CP02");

  const perSceneFc: string[][] = [];
  const fcs: string[] = [];
  for (const s of scenes) {
    let row: string[] = [];
    for (const c of cpMap[s] ?? []) {
      for (const f of caps.cp?.[c]?.fc ?? []) {
        if (!row.includes(f)) row.push(f);
      }
    }
    if (!row.length) row = [...(fcMap[s] ?? [])];
    perSceneFc.push(row);
    for (const f of row) if (!fcs.includes(f)) fcs.push(f);
  }
  if (!fcs.length) fcs.push("FC03");

  // ---- 提示：按相关度排序取前 4 条 ----
  // 旧版按场景顺序「取满就停」，FC07（邀约安排）排在行内后面时永远进不了 prompt，
  // 于是出现了「move 说别给两个选项、hint 说要给两个选项」这种自相矛盾。
  // 现在每条提示算一个整数分：行内名次 > 场景分 > 条目顺序，排序后再截断。
  const MAX_HINTS = 4;
  const cand: { h: string; key: number; at: number }[] = [];
  let at = 0;
  scenes.forEach((s, i) => {
    const row = perSceneFc[i] ?? [];
    const sceneW = Math.round(scores[s] ?? 0);
    row.forEach((f, fi) => {
      const obj = caps.fc?.[f] ?? {};
      for (const h of obj.hints ?? []) {
        cand.push({ h, key: (10 - fi) * 100000 + (sceneW + 100) * 1000 - at, at });
        at += 1;
      }
    });
  });
  cand.sort((x, y) => y.key - x.key || x.at - y.at);
  let hints: string[] = [];
  for (const c of cand) {
    if (hints.includes(c.h)) continue;
    hints.push(c.h);
    if (hints.length >= MAX_HINTS) break;
  }

  const avoids: string[] = [];
  const goals: string[] = [];
  scenes.forEach((_s, i) => {
    const row = perSceneFc[i] ?? [];
    for (const f of row) {
      const obj = caps.fc?.[f] ?? {};
      for (const x of obj.avoid ?? []) {
        if (!avoids.includes(x) && avoids.length < 3) avoids.push(x);
      }
      if (obj.goal && !goals.includes(obj.goal)) goals.push(obj.goal);
    }
  });

  const theory: string[] = [];
  for (const [code, obj] of Object.entries(kb.map as unknown as Record<string, { scenes?: string[] }>)) {
    if (obj && typeof obj === "object" && Array.isArray(obj.scenes)) {
      if (obj.scenes.some((s) => scenes.includes(s))) theory.push(code);
    }
  }

  let reply = { ...(a.reply ?? {}) };
  let sub: { kind?: string; label?: string; directive?: string } | null = null;
  if (USE_SUBTEXT) {
    sub = detectSubtext(a.text, (a as unknown as { context?: string[] }).context ?? null, {
      temp: a.temp,
    }) as unknown as { kind?: string; label?: string; directive?: string } | null;
    if (sub && !reply.should) {
      reply = {
        should: true,
        label: "回。她说的是反话",
        reason: subtextSummary(sub as never),
      };
      a.reply = reply as Analysis["reply"];
    }
  }

  const needReply = Boolean(reply.should);
  const needKnowledge = needReply && Boolean((query ?? "").trim());
  const sig = a.signals as Record<string, boolean>;

  const systems = {
    judge: { enabled: true, why: "每轮都要判类型、间隔、温度" },
    capability: {
      enabled: true,
      why: `场景 ${scenes.join(",")} → CP ${cps.join(",")} → FC ${fcs.join(",")}`,
    },
    memory: {
      enabled: Boolean(sig.has_context),
      why: sig.has_context ? "有上文" : "无上文，不读记忆",
    },
    knowledge: {
      enabled: needKnowledge,
      why: needKnowledge ? "检索 K 层确认场景与提示" : "不需要落地话术，不做检索",
    },
    expression: {
      enabled: needReply,
      why: needReply
        ? "要回，调用模型生成话术"
        : `判断为不回，按契约不生成话术：${reply.reason ?? ""}`,
    },
  };

  let [actionValue, intentName] = intentDirective(a.text, (a as unknown as { context?: string[] }).context ?? null);
  let intent = intentName;
  if (actionValue) {
    hints = [actionValue, ...hints.filter((h) => h !== actionValue)].slice(0, MAX_HINTS);
  }

  if (sub) {
    const directive = String(sub.directive ?? "");
    hints = [directive, ...hints.filter((h) => h !== directive)].slice(0, MAX_HINTS);
    hints = hints.filter((h) => !(h.includes("收尾") || h.includes("停干净") || h.includes("不回")));
    if (intent === "closing") {
      // 字面收尾的意图和潜台词是矛盾的：一个是「停干净」，一个是「把话接回来」。
      // 有潜台词时以潜台词为准。
      intent = null;
      actionValue = "";
    }
  }

  let move: Move | Record<string, unknown> = pickMove(intent, a.type, scenes[0] ?? null);
  if (sub) {
    const kind = String(sub.kind ?? "");
    move = { ...(SUBTEXT_MOVES[kind] ?? {}), name: `潜台词：${String(sub.label ?? "")}` };
  }

  // 导师做法：她这句话太短，光靠字面对不上标题 —— 补同义检索词
  let mentor: unknown[] = [];
  if (USE_MENTOR && !sub) {
    const stage = scenes[0] ?? null;
    const q = `${a.text} ${query ?? ""} ${SEARCH_TERMS[intent ?? ""] ?? ""}`;
    mentor = mentorSearch(q, { stage, k: 2 });
  }

  // 性张力：只在要回的时候给一条「收/放」的指令，不改判断、不上界面。
  const tension = needReply
    ? tensionHint({ temp: a.temp, attract: a.attract, type: a.type, text: a.text, intent })
    : null;

  // 性格画像与推进阻力：这两条决定「怎么说」，排在提示最前面。
  // 同一个意思对不同的人说法不同；她挡推进时先降成本，不加压。
  const persona = profile((a.personaSig ?? a.sig ?? a.signals ?? {}) as never);
  const asd = needReply ? asdHint(a.text, intent, a.temp) : null;
  const ph = needReply ? personaHint(persona) : null;
  // 阶段：同一句话在不同阶段该做的事不一样；证据不够就不说话。
  // 阶段：分析层已经算过就直接用（对拍与线上都一致），没有才现算。
  const stageView =
    (a as { stage?: { stage?: string; name?: string; hint?: string; confident?: boolean } }).stage &&
    (a as { stage?: { stage?: string; name?: string } }).stage !== undefined
      ? {
          stage:
            (a as { stage?: { stage?: string; name?: string } }).stage?.stage ??
            (a as { stage?: { name?: string } }).stage?.name ??
            "",
          hint: (a as { stage?: { hint?: string } }).stage?.hint ?? "",
          confident: Boolean((a as { stage?: { confident?: boolean } }).stage?.confident),
        }
      : detectStage(
          (a.personaSig ?? a.sig ?? {}) as unknown as Record<string, unknown>,
          ((a as { context?: string[] | null }).context ?? []).length,
        );
  const sh = needReply && stageView.confident ? stageView.hint : null;
  const mh = needReply
    ? meetHint({
        text: a.text,
        sig: (a.personaSig ?? a.sig ?? {}) as unknown as Record<string, unknown>,
        temp: a.temp,
        attract: a.attract,
        context: (a as { context?: string[] | null }).context ?? [],
        stage: stageView.stage,
      })
    : null;
  const front = [asd, ph, mh, sh].filter((x): x is string => Boolean(x));
  if (front.length) {
    // 意图/潜台词指令说的是「这一句具体做什么」，比画像更硬，必须留在第一位；
    // 画像与降成本打法插在它后面。
    const pinned = [actionValue, sub?.directive].filter(Boolean).map(String);
    const head = hints.length && pinned.includes(hints[0]) ? [hints[0]] : [];
    const rest = hints.filter((h) => !front.includes(h) && !head.includes(h));
    hints = [...head, ...front, ...rest].slice(0, MAX_HINTS);
  }

  // 判断门槛要用降档/提档之后的温度与吸引力重算：Python 那边是在 route 之后
  // 重新跑一次 advance_gate，TS 之前在 judge 里就算好了，理由会停在旧档位上。
  if (a.gate) {
    a.gate = advanceGate({ ...a, reply: a.reply, attract_evidence: a.attract_evidence });
  }
  return {
    intent,
    stage: stageView,
    subtext: sub,
    action: actionValue,
    move,
    mentor,
    scenes,
    rules_scenes: rulesScenes,
    scene_scores: scores,
    rule_scores: rules,
    knowledge_votes: votes,
    knowledge_info: kInfo,
    kb_changed: JSON.stringify([...scenes].sort()) !== JSON.stringify([...rulesScenes].sort()),
    kb_reordered: reordered,
    scene_why: Object.fromEntries(scenes.map((s) => [s, why[s] ?? []])),
    cp: cps,
    fc: fcs,
    hints: dedupe(hints).filter((h) => h && h.trim()),
    avoid: dedupe(avoids),
    goals: dedupe(goals),
    theory,
    tension,
    persona,
    asd,
    systems,
    k_hits: kHits ?? [],
  };
}

export { SEARCH_TERMS, SUBTEXT_DIRECTIVES, detectIntent };
