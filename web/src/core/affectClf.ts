// 温度 / 吸引分类器：文本 gram + 14 维行为信号 → softmax。
//
// 对应 Python：`server/runtime/affect_clf.py`
// 权重：`data/models/affect_clf.json`
//
// 关键约定：**没把握就不说话**。置信度低于 0.42 返回 null，
// 调用方退回手写规则 —— 一个没把握的模型结论不如原来的启发式。

import model from "../../../data/models/affect_clf.json";
import { argmax, grams, roundTo, softmax } from "./text";

export type AffectKind = "temp" | "attract";

export interface AffectSignals {
  her_count?: number | null;
  my_count?: number | null;
  double_text?: number | null;
  questions?: number | null;
  short_replies?: number | null;
  plans?: string[] | null;
  disclose?: string[] | null;
  withdraw?: string[] | null;
  horsemen?: string[] | null;
  latency_median_h?: number | null;
  latency_last_h?: number | null;
  responded?: number | boolean | null;
  answered?: number | boolean | null;
  quoted?: number | boolean | null;
  asked_back?: number | boolean | null;
  elaborated?: number | boolean | null;
  repair?: number | boolean | null;
  latency_ratio?: number | null;
  cur_core_len?: number | null;
  cur_emoji?: number | null;
  cur_exclaim?: number | null;
}

interface AffectSpec {
  classes: string[];
  text_coef: number[][];
  signal_coef: number[][];
  intercept: number[];
}

const raw = model as unknown as {
  models: Record<string, AffectSpec>;
  features: string[];
};

const featureIndex = new Map<string, number>();
(raw.features ?? []).forEach((f, i) => featureIndex.set(f, i));

export const MIN_PROB = 0.42;

/** 24 维行为信号，顺序必须与训练脚本 SIGNALS 一致。 */
export function signalVector(sig: AffectSignals | undefined, her: string): number[] {
  const s = sig ?? {};
  const num = (v: number | boolean | null | undefined, d = 0) => Number(v ?? d);
  return [
    num(s.her_count),
    num(s.my_count),
    num(s.double_text),
    num(s.questions),
    num(s.short_replies),
    (s.plans ?? []).length,
    (s.disclose ?? []).length,
    (s.withdraw ?? []).length,
    (s.horsemen ?? []).length,
    num(s.latency_median_h, 2.0),
    num(s.latency_last_h, 2.0),
    (her ?? "").length,
    num(s.questions) > 0 ? 1.0 : 0.0,
    num(s.cur_emoji) > 0 ? 1.0 : 0.0,
    num(s.responded),
    num(s.answered),
    num(s.quoted),
    num(s.asked_back),
    num(s.elaborated),
    num(s.repair),
    num(s.latency_ratio, 1.0),
    num(s.cur_core_len),
    num(s.cur_emoji),
    num(s.cur_exclaim),
  ];
}

export interface AffectPrediction {
  label: string | null;
  prob: number;
}

export function predictAffect(
  kind: AffectKind,
  her: string,
  sig?: AffectSignals,
): AffectPrediction {
  const spec = raw.models?.[kind];
  if (!spec) return { label: null, prob: 0 };

  const { counts } = grams(her);
  const logits = [...spec.intercept];

  for (const [feat, c] of Object.entries(counts)) {
    const i = featureIndex.get(feat);
    if (i === undefined) continue;
    for (let r = 0; r < logits.length; r++) {
      logits[r] += spec.text_coef[r][i] * c;
    }
  }

  const sv = signalVector(sig, her);
  for (let j = 0; j < sv.length; j++) {
    const v = sv[j];
    if (v === 0) continue;
    for (let r = 0; r < logits.length; r++) {
      logits[r] += spec.signal_coef[r][j] * v;
    }
  }

  const probs = softmax(logits);
  const best = argmax(probs);
  if (probs[best] < MIN_PROB) return { label: null, prob: roundTo(probs[best], 3) };
  return { label: spec.classes[best] ?? null, prob: roundTo(probs[best], 3) };
}
