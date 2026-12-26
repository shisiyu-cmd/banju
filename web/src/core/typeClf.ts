// 类型分类器：字符 1–3 gram 的线性模型 → softmax → 类型。
//
// 对应 Python：`server/runtime/type_clf.py`
// 权重：`data/models/type_clf.json`（离线训练，见 experiments/train/train_type.py）
//
// 为什么要用 TS 重写：App 里没有 Python。这个模型只有一次稀疏累加，
// 在手机上跑 &lt;1ms，比调一次网络接口快几个数量级。

import model from "../../../data/models/type_clf.json";
import { argmax, roundTo, softmax, vectorize } from "./text";

export interface TypeModel {
  classes: string[];
  features: string[];
  coef: number[][];
  intercept: number[];
}

const raw = model as unknown as {
  classes: string[];
  features: string[];
  coef: number[][];
  intercept: number[];
};

const index = new Map<string, number>();
raw.features.forEach((f, i) => index.set(f, i));

export const typeModel: TypeModel = {
  classes: raw.classes,
  features: raw.features,
  coef: raw.coef,
  intercept: raw.intercept,
};

export interface TypePrediction {
  label: string | null;
  prob: number;
}

/** 与 Python 同构：稀疏累加 → softmax → 取最大。 */
export function predictType(text: string): TypePrediction {
  const counts = vectorize(text);
  const logits = [...typeModel.intercept];

  for (const [feat, c] of Object.entries(counts)) {
    const i = index.get(feat);
    if (i === undefined) continue;
    const row = typeModel.coef[i];
    for (let k = 0; k < logits.length; k++) logits[k] += row[k] * c;
  }

  const probs = softmax(logits);
  const best = argmax(probs);
  return { label: typeModel.classes[best] ?? null, prob: roundTo(probs[best], 4) };
}

export function typeClassifierAvailable(): boolean {
  return typeModel.classes.length > 0;
}
