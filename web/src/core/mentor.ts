// 做法手册的检索层：来一句话，找导师在类似处境下的做法。
// 对应 `server/fusion_distilled.py` 的**字面路径**（字符二元组 + IDF）。
//
// 为什么不走向量
// -------------
// 1,280 条做法（含 47 条导师实战规则 mentor-1112）在这个量级上，字面匹配已经够用；向量要端上跑 embedding 模型，
// 包体和首屏都要付出代价，换来的只是同义说法的小幅召回提升。
//
// 和 K 层的区别：K 层是**原则**（抽象、稳），这里是**做法**（具体、可执行）。

import { PLAYBOOK as data } from "./corpus"; // 远程模式下这里是空表

export interface MentorRule {
  id: string;
  when: string;
  do: string;
  skeletons: string[];
  stage: string;
  avoid: string;
}

export interface MentorHit {
  id: string;
  when: string;
  do: string;
  skeletons: string[];
  stage: string;
  avoid: string;
  score: number;
}

const raw = data as unknown as { rules: [string, string, string, string[], string, string][] };

interface Doc {
  rule: MentorRule;
  grams: string[];
}

let _state: { rules: MentorRule[]; docs: Doc[]; idf: Map<string, number> } | null = null;

function ensureMentor() {
  if (_state) return _state;
  const rules: MentorRule[] = (raw.rules ?? []).map(([id, when, do_, skeletons, stage, avoid]) => ({
    id, when, do: do_, skeletons: skeletons ?? [], stage, avoid: avoid ?? "",
  }));
  const docs: Doc[] = [];
  const df = new Map<string, number>();
  for (const r of rules) {
    // when 权重更高：判断「这条适不适用」，靠的是条件而不是做法描述
    const text = `${r.when} ${r.when} ${r.do}`;
    const grams = bigrams(text);
    for (const g of new Set(grams)) df.set(g, (df.get(g) ?? 0) + 1);
    docs.push({ rule: r, grams });
  }
  const n = Math.max(1, docs.length);
  const idf = new Map<string, number>();
  for (const [g, c] of df) idf.set(g, Math.log(1 + n / (1 + c)));
  _state = { rules, docs, idf };
  return _state;
}

const CJK = /[\u4e00-\u9fff]/g;

/** 只取汉字，然后切成相邻二字。与 Python 的 `_bigrams` 一致。 */
export function bigrams(s: string): string[] {
  const han = (s ?? "").match(CJK)?.join("") ?? "";
  const out: string[] = [];
  for (let i = 0; i + 1 < han.length; i++) out.push(han.slice(i, i + 2));
  return out;
}

export const MIN_SCORE = 0.3;
export const STAGE_BOOST = 1.35;

/**
 * 按字符二元组 IDF 打分，返回最相关的几条做法。
 *
 * stage 只是**加权**，不是硬过滤：她这句话常常横跨两个阶段，
 * 硬过滤会把「网聊里出现的情绪问题」这种常见情况漏掉。
 */
export function search(
  query: string,
  opts: { stage?: string | null; k?: number; minScore?: number } = {},
): MentorHit[] {
  const { docs, idf } = ensureMentor();
  const q = (query ?? "").trim();
  const k = opts.k ?? 3;
  const minScore = opts.minScore ?? MIN_SCORE;
  if (!q || !docs.length) return [];

  const qGrams = new Set(bigrams(q));
  if (!qGrams.size) return [];

  const scored: [number, MentorRule][] = [];
  for (const d of docs) {
    if (!d.grams.length) continue;
    // 取交集而不是逐项累加：文档里重复出现的二字组只算一次（Python 用 set 交集）
    let hit = 0;
    for (const g of new Set(d.grams)) {
      if (qGrams.has(g)) hit += idf.get(g) ?? 0;
    }
    if (hit === 0) continue;
    let score = hit / Math.sqrt(d.grams.length + 1);
    if (opts.stage && d.rule.stage === opts.stage) score *= STAGE_BOOST;
    if (score >= minScore) scored.push([score, d.rule]);
  }

  scored.sort((a, b) => b[0] - a[0]);
  return scored.slice(0, k).map(([score, rule]) => ({
    id: rule.id,
    when: rule.when,
    do: rule.do,
    skeletons: (rule.skeletons ?? []).slice(0, 2),
    stage: rule.stage,
    avoid: rule.avoid ?? "",
    score: Math.round(score * 1000) / 1000,
  }));
}

export function size(): number {
  return (raw.rules ?? []).length;
}
