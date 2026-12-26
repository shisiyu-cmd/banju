import { EXAMPLES as raw } from "./corpus"; // 远程模式下这里是空表

/**
 * 前端例句检索（不依赖 Ollama / 服务器）。
 *
 * 构建期已经把「1,149 条例句」用 bge-m3 映射到 1,600 条真实问法上
 * （tools/build_example_lookup.py），这里只做字面最近邻：
 * 她的原话 → bigram+IDF → 最像的标准问法 → 取它对应的例句。
 *
 * 取不到就返回 null（宁可不给，也不给错的）。
 */

export interface ExampleHit {
  text: string;
  score: number;
  /** 她这句有多少被这条问法覆盖（0–1）。短句靠它挡掉「谢谢 → 谢谢您的质疑」这类 */
  cover: number;
}

const DEFAULT_IDF = 0.2;
/**
 * 字面最近邻的及格线。
 * 0.55 太松：随便一句「是啊！你是其他人啊」都能配到「你不是一个人」——宁可不给。
 * 0.70 是一次实测定下的：真实聊天里 20 句能配上 12–15 句，乱配基本消失。
 */
export const EXAMPLE_MIN = 0.7;

/**
 * 覆盖率及格线：她这句的字面有多少被这条问法覆盖。
 * 只有余弦相似不够——「谢谢」和「谢谢您的质疑与嘲讽」余弦能过 0.7，
 * 但一个词覆盖了整条长句，给出来就是错的。0.75 是照着「嗯/谢谢/你呢」
 * 这类两三个字的短句定的：短句要么几乎整句被对上，要么不给。
 */
export const EXAMPLE_COVER = 0.75;

/** 这些话不该再给例句（给了就是把关系往下推） */
const NEG =
  /不想跟你|不想谈|别烦|滚|骂|分手|别找我|神经病|拉黑|讨厌|不理我|有病/;

/** 她说 / 他说 这类转述前缀不参与匹配 */
const LEAD = /^(?:她说她|他说他|她说|他说|她|他)\s*/;

const idf: Record<string, number> = (raw as { idf?: Record<string, number> }).idf ?? {};

interface Row {
  grams: string[];
  text: string;
}

const rows: Row[] = ((raw as unknown as { items?: [string, string][] }).items ?? []).map(([q, ex]) => ({
  grams: grams(q),
  text: ex,
}));

function grams(s: string): string[] {
  const t = s.replace(/\s+/g, "");
  if (t.length < 2) return t ? [t] : [];
  const out: string[] = [];
  for (let i = 0; i < t.length - 1; i++) out.push(t.slice(i, i + 2));
  return out;
}

const cache = new Map<string, ExampleHit | null>();

export function pickExample(text: string): ExampleHit | null {
  const rawText = (text ?? "").trim();
  if (!rawText || NEG.test(rawText)) return null;
  const hit = cache.get(rawText);
  if (hit !== undefined) return hit;

  const core = rawText.replace(LEAD, "") || rawText;
  // 太短的句子不给例句：字面最近邻在两三个字上没有判别力，
  // 「谢谢」会被配到「谢谢您的质疑与嘲讽。」——这种错配比不给更伤。
  // 她自己会按做法手册写；例句只在有内容可对的时候才帮得上忙。
  if (core.replace(/\s+/g, "").length < 4) {
    cache.set(rawText, null);
    return null;
  }
  const gq = grams(core);
  // 六个字以内算短句：要求「几乎整句对上」才给例句
  const shortQuery = core.replace(/\s+/g, "").length < 8;
  let best: ExampleHit | null = null;
  if (gq.length) {
    const wq = gq.reduce((a, g) => a + (idf[g] ?? DEFAULT_IDF), 0) || 1;
    let bestScore = 0;
    for (const row of rows) {
      let shared = 0;
      for (const g of row.grams) if (gq.includes(g)) shared += idf[g] ?? DEFAULT_IDF;
      if (!shared) continue;
      const cover = shared / wq;
      // 覆盖率只对短句把关：一句话越短，一个 bigram 占比越大，
      // 「没有啦」能整条被对进「没，就感觉没机会见到你」。
      // 长句不限——真实问法本来就不会和例句一字不差。
      if (shortQuery && cover < EXAMPLE_COVER) continue;
      const wc = row.grams.reduce((a, g) => a + (idf[g] ?? DEFAULT_IDF), 0) || 1;
      const score = shared / Math.sqrt(wq * wc);
      if (score > bestScore) {
        bestScore = score;
        best = { text: row.text, score, cover };
      }
    }
    // 一条线走到底：0.70。试过给长句放宽到 0.55，结果「我想买一只来着…」
    // 配上「那是呀还好没回家」——长句的字面重合同样不可靠，退回去只会多错。
    if (best && bestScore < EXAMPLE_MIN) best = null;
  }
  cache.set(rawText, best);
  return best;
}
