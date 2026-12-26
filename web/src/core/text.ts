// 文本特征：两个分类器（类型 / 温度吸引）共用同一套向量化。
//
// 这段必须与 Python 的 `runtime/type_clf.py::_vectorize` 与
// `runtime/affect_clf.py::_grams` **逐字符一致**，否则训练时的分布
// 和推理时对不上，模型会安静地变笨 —— 而测试还是绿的。

/** 表情占位符：微信的 [流泪] 这类，长度 1–6 */
const EMOJI_RE = /\[[^\]]{1,6}\]/g;
const SEP_RE = /[\s，。！？、,.!?~～;；:："'“”‘’()（）]+/g;
const Q_RE = /？|\?|吗|呢/;
const LAUGH_RE = /^[哈h笑]+$/;

export interface Grams {
  counts: Record<string, number>;
  coreLen: number;
  normalized: string;
}

/**
 * 归一化 + 1–3 gram 计数 + 6 个长度/问句类特征。
 *
 * 注意顺序：先算 core（去掉空格的串）再换成下划线。
 * 反过来会把长度特征算错 —— 这是 Python 版注释里明确写过的坑。
 */
export function grams(text: string): Grams {
  let raw = (text ?? "").trim().toLowerCase();
  raw = raw.replace(EMOJI_RE, " [表情] ");
  raw = raw.replace(SEP_RE, " ").trim();

  const core = raw.replace(/[\s]/g, "");
  const s = raw.replace(/ /g, "_");

  const counts: Record<string, number> = {};
  for (const n of [1, 2, 3]) {
    for (let i = 0; i + n <= s.length; i++) {
      const g = s.slice(i, i + n);
      if (g.replace(/_/g, "") !== "") {
        const key = "g:" + g;
        counts[key] = (counts[key] ?? 0) + 1;
      }
    }
  }

  const flags: Record<string, boolean> = {
    "f:LEN<=2": core.length <= 2,
    "f:LEN<=6": core.length <= 6,
    "f:LEN>=15": core.length >= 15,
    "f:HAS_Q": Q_RE.test(s),
    "f:HAS_EMOJI": s.includes("[表情]"),
    "f:PURE_LAUGH": core ? LAUGH_RE.test(core) : false,
  };
  for (const [k, v] of Object.entries(flags)) {
    if (v) counts[k] = 1;
  }

  return { counts, coreLen: core.length, normalized: s };
}

/** 只取 1–3 gram + 特征的计数（类型分类器用） */
export function vectorize(text: string): Record<string, number> {
  return grams(text).counts;
}

/** softmax，返回概率数组 */
export function softmax(logits: number[]): number[] {
  const mx = Math.max(...logits);
  const exps = logits.map((v) => Math.exp(v - mx));
  const total = exps.reduce((a, b) => a + b, 0) || 1;
  return exps.map((e) => e / total);
}

/** argmax，并列时取第一个（和 Python 的 max(range(...)) 一致） */
export function argmax(xs: number[]): number {
  let best = 0;
  for (let i = 1; i < xs.length; i++) {
    if (xs[i] > xs[best]) best = i;
  }
  return best;
}

/** 四舍五入到 n 位（对齐 Python 的 round） */
export function roundTo(x: number, n: number): number {
  const f = 10 ** n;
  return Math.round(x * f) / f;
}
