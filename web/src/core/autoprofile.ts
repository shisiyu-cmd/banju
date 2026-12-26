// 关系档案的自动补全：只认「她自己说出来的事实」。
//
// 原则：宁可漏，不可错。这里的每条规则都要求句子里出现明确的第一人称陈述
// （我叫 / 我在…上班 / 我不吃…），不做推理、不猜关系、不从语气里推断性格。
// 猜错一条档案，后面几十轮的话术都会被带偏，代价远高于漏掉一条。

import type { Memory } from "../storage";
import type { ProfilePatch } from "../types";

export type MemField = "profile" | "stage" | "taboo" | "likes" | "mbti" | "zodiac" | "age" | "name";

export interface AutoFact {
  field: MemField;
  key: string;
  /** 写进档案的短句，例如「她叫小雨」 */
  value: string;
}

interface Rule {
  field: MemField;
  key: string;
  re: RegExp;
  fmt: (m: RegExpMatchArray) => string;
}

/** 明显的非人名/非事实，命中就丢 */
const JUNK = /^(?:你|他|她|它|我们|你们|他们|什么|哪个|这个|那个|谁|啥)$/;

const CITIES =
  "北京|上海|广州|深圳|杭州|成都|武汉|南京|西安|重庆|苏州|天津|长沙|青岛|郑州|厦门|福州|合肥|济南|昆明|宁波|无锡|佛山|东莞|沈阳|大连|南昌|贵阳|南宁|太原|石家庄|哈尔滨|长春|兰州|乌鲁木齐|呼和浩特|银川|西宁|拉萨|海口|三亚";

const RULES: Rule[] = [
  { field: "name", key: "name", re: /我叫([\u4e00-\u9fa5]{1,3})(?=[，。！？、\s]|$)/, fmt: (m) => m[1] },
  { field: "age", key: "age", re: /我(?:今年)?(\d{2})岁/, fmt: (m) => m[1] },
  { field: "mbti", key: "mbti", re: /我(?:是|测出来是|测过是)?\s*((?:IN|EN|IS|ES)(?:FP|FJ|TP|TJ))\b/i, fmt: (m) => m[1].toUpperCase() },
  { field: "zodiac", key: "zodiac", re: /我(?:是)?(白羊|金牛|双子|巨蟹|狮子|处女|天秤|天蝎|射手|摩羯|水瓶|双鱼)座/, fmt: (m) => m[1] },
  { field: "profile", key: "job", re: /我在(.{2,10}?)(?:上班|工作|实习)/, fmt: (m) => `在${m[1]}上班` },
  { field: "profile", key: "job2", re: /我是(?:做|干)(.{2,8}?)的/, fmt: (m) => `做${m[1]}的` },
  { field: "profile", key: "city", re: new RegExp(`我(?:住|住在|在)(${CITIES})`), fmt: (m) => `在${m[1]}` },
  { field: "profile", key: "school", re: /我在(.{2,8}?)(?:大学|学院)/, fmt: (m) => `${m[1]}大学` },
  { field: "profile", key: "pet", re: /我(?:家里)?(?:养了?|有(?:一只|只))(.{1,6}?)(猫|狗|仓鼠|兔子?)/, fmt: (m) => `养了${m[1]}${m[2]}` },
  { field: "profile", key: "family", re: /我有(?:一个|个)?(弟弟|妹妹|哥哥|姐姐)/, fmt: (m) => `有${m[1]}` },
  { field: "profile", key: "status", re: /我(?:现在)?(单身|有男朋友|有对象|已婚|离过婚)/, fmt: (m) => m[1] },
  { field: "likes", key: "likes", re: /我(?:平时|一般|最近|一直|比较)?(?:很|挺|超|特别|最)?(?:喜欢吃|爱吃|喜欢喝|爱喝|喜欢|迷上|种草)([\u4e00-\u9fa5A-Za-z0-9]{2,10}?)(?=[，。！？、\s]|$)/, fmt: (m) => m[1].replace(/[呀啊呢哦嘛吧啦哈]+$/g, "") },
  { field: "taboo", key: "food", re: /我(?:不|不能)吃(.{1,6}?)(?=[，。！？、\s]|$)/, fmt: (m) => `不吃${m[1]}` },
  { field: "taboo", key: "allergy", re: /我对(.{1,6}?)过敏/, fmt: (m) => `对${m[1]}过敏` },
  { field: "taboo", key: "avoid", re: /别(?:跟我)?提(.{1,6}?)(?=[，。！？、\s]|$)/, fmt: (m) => `别提${m[1]}` },
];

/** 中文常省略主语：一句里出现过「我」，后面的分句默认还是她自己在说 */
function firstPerson(t: string): string {
  const body = t.replace(/^(?:她|我|对方|女生)\s*[:：]\s*/, "");
  const parts = body.split(/([，。！？、；\n]+)/);
  let on = false;
  const out: string[] = [];
  for (const p of parts) {
    if (/^[，。！？、；\n]+$/.test(p)) {
      out.push(p);
      continue;
    }
    const seg = p.trim();
    if (!seg) continue;
    if (/^(?:我|咱)/.test(seg)) on = true;
    else if (/^(?:你|他|她|它|你们|他们)/.test(seg)) on = false;
    out.push(on && !/^(?:我|咱)/.test(seg) ? `我${seg}` : seg);
  }
  return out.join("");
}

/** 从她的一条消息里抽确定的事实 */
export function detectFacts(text: string): AutoFact[] {
  const raw = String(text ?? "").trim();
  if (!raw || raw.length > 400) return [];
  const t = firstPerson(raw);
  const out: AutoFact[] = [];
  const seen = new Set<string>();
  for (const r of RULES) {
    const m = t.match(r.re);
    if (!m) continue;
    const val = (m[1] ?? "").trim();
    if (!val || JUNK.test(val)) continue;
    if (seen.has(r.key)) continue;
    seen.add(r.key);
    const value = r.fmt(m);
    // 「在杭州上班」已经把城市带出来了，就别再单写一条「在杭州」
    if (out.some((f) => f.value.includes(value) || value.includes(f.value))) continue;
    out.push({ field: r.field, key: r.key, value });
  }
  return out;
}

const SINGLE_FIELDS = new Set<MemField>(["name", "age", "mbti", "zodiac"]);
const FIELD_LIMIT: Partial<Record<MemField, number>> = {
  profile: 80,
  stage: 80,
  taboo: 80,
  likes: 60,
};
const CANONICAL_STAGES = new Set(["初识", "网聊", "暧昧", "约会", "关系", "摩擦"]);

/** 把事实并进档案；返回新档案与真正新增的条目 */
export function mergeFacts(
  mem: Memory,
  facts: AutoFact[],
  seen: readonly string[] = [],
): { mem: Memory; added: AutoFact[] } {
  const next: Memory = { ...mem };
  const added: AutoFact[] = [];
  const skip = new Set(seen);
  for (const f of facts) {
    // 用户删掉过的条目不再自动加回来
    const seenTag = `${f.field}:${f.value}`;
    if (skip.has(f.value) || skip.has(seenTag)) continue;
    const cur = (next[f.field] ?? "").trim();
    if (SINGLE_FIELDS.has(f.field)) {
      if (cur) continue; // 单值字段用户已填过就不覆盖
      next[f.field] = f.value;
      added.push(f);
      continue;
    }
    // 已经写过同一条（含同义片段）就不再重复
    if (cur.includes(f.value)) continue;
    const sep = f.field === "likes" ? "、" : "；";
    const merged = cur ? `${cur}${sep}${f.value}` : f.value;
    const limit = FIELD_LIMIT[f.field] ?? 80;
    if (merged.length > limit) continue;
    next[f.field] = merged;
    added.push(f);
  }
  return { mem: next, added };
}

export interface L2WriteBackResult {
  mem: Memory;
  addedLabels: string[];
  seenKeys: string[];
  factEntries: { id: number; kind: string; text: string }[];
}

/**
 * 把 L2 14 维研判顺路提炼的 `profile_patch` + 关系阶段跃迁自动回写进本地档案。
 * - 不覆盖用户手填的单值字段（MBTI / 星座）与自定义长阶段描述；
 * - 阶段仅在「空值」或「近 2 轮连续确认新标准阶段」且原值为标准短阶段时自动跃迁；
 * - 所有写入受 `seen` 保护，用户手动删除后不会反复写回。
 */
export function applyL2ProfilePatch(args: {
  mem: Memory;
  patch?: ProfilePatch | null;
  stage?: string | null;
  recentStages?: string[];
  seen?: readonly string[];
}): L2WriteBackResult {
  const factsToMerge: AutoFact[] = [];
  const factEntries: { id: number; kind: string; text: string }[] = [];
  const patch = args.patch;

  if (patch?.mbti) {
    factsToMerge.push({ field: "mbti", key: "l2_mbti", value: patch.mbti });
  }
  if (patch?.zodiac) {
    factsToMerge.push({ field: "zodiac", key: "l2_zodiac", value: patch.zodiac });
  }
  for (const item of patch?.likes ?? []) {
    const v = String(item || "").trim();
    if (v.length >= 2) {
      factsToMerge.push({ field: "likes", key: `l2_like_${v}`, value: v });
      factEntries.push({ id: 0, kind: "preference", text: `她喜欢${v}` });
    }
  }
  for (const item of patch?.taboo ?? []) {
    const v = String(item || "").trim();
    if (v.length >= 2) {
      factsToMerge.push({ field: "taboo", key: `l2_taboo_${v}`, value: v });
      factEntries.push({ id: 0, kind: "boundary", text: v });
    }
  }
  for (const item of patch?.facts ?? []) {
    const v = String(item || "").trim();
    if (v.length >= 2) {
      factsToMerge.push({ field: "profile", key: `l2_fact_${v}`, value: v });
      factEntries.push({ id: 0, kind: "person", text: v });
    }
  }

  const { mem: afterPatch, added } = mergeFacts(args.mem, factsToMerge, args.seen ?? []);
  const next: Memory = { ...afterPatch };
  const addedLabels = added.map((a) =>
    a.field === "likes" ? `喜欢 ${a.value}` : a.field === "taboo" ? `雷区 ${a.value}` : a.value,
  );
  const seenKeys = added.map((a) => `${a.field}:${a.value}`);

  // 自动阶段跃迁：空值直接补；已有标准阶段时连续 2 轮确认才跃迁（不破坏用户手写长说明）
  const nextStage = String(args.stage || "").trim();
  if (nextStage && CANONICAL_STAGES.has(nextStage)) {
    const curStage = (next.stage ?? "").trim();
    const stageSeenKey = `stage:${nextStage}`;
    const skip = new Set(args.seen ?? []);
    if (!curStage && !skip.has(stageSeenKey)) {
      next.stage = nextStage;
      addedLabels.push(`阶段→${nextStage}`);
      seenKeys.push(stageSeenKey);
    } else if (curStage && CANONICAL_STAGES.has(curStage) && curStage !== nextStage && !skip.has(stageSeenKey)) {
      const confirms = (args.recentStages ?? []).filter((s) => s === nextStage).length;
      if (confirms >= 1) {
        next.stage = nextStage;
        addedLabels.push(`阶段 ${curStage}→${nextStage}`);
        seenKeys.push(stageSeenKey);
      }
    }
  }

  return { mem: next, addedLabels, seenKeys, factEntries };
}

const SEEN_KEY = "mrw_auto_seen_v1";

type SeenMap = Record<string, string[]>;

function readSeen(): SeenMap {
  try {
    const raw = localStorage.getItem(SEEN_KEY);
    const obj = raw ? (JSON.parse(raw) as unknown) : null;
    return obj && typeof obj === "object" ? (obj as SeenMap) : {};
  } catch {
    return {};
  }
}

export function loadSeen(conv: string): string[] {
  return readSeen()[conv] ?? [];
}

/** 会话删除时清掉它的已识别事实（防止换个人还拿旧事实当证据）。 */
export function dropSeen(conv: string): void {
  try {
    const all = readSeen();
    if (all[conv]) {
      delete all[conv];
      localStorage.setItem(SEEN_KEY, JSON.stringify(all));
    }
  } catch {
    /* 存不下就算了 */
  }
}

/** 会话重命名时把已识别事实搬到新名下。 */
export function renameSeen(from: string, to: string): void {
  try {
    const all = readSeen();
    if (all[from]) {
      all[to] = all[from];
      delete all[from];
      localStorage.setItem(SEEN_KEY, JSON.stringify(all));
    }
  } catch {
    /* 存不下就算了 */
  }
}

export function markSeen(conv: string, values: string[]): void {
  if (!values.length) return;
  try {
    const all = readSeen();
    const cur = new Set(all[conv] ?? []);
    values.forEach((v) => cur.add(v));
    all[conv] = [...cur].slice(-60);
    localStorage.setItem(SEEN_KEY, JSON.stringify(all));
  } catch {
    /* 存不下就算了，不影响这一轮 */
  }
}
