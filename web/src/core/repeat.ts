/** 自我重复（与 `server/fusion_repeat.py` / skill `selfrepeat.py` 逐字对齐）。
 *
 * 候选话术跟她之前听过的话撞没撞、撞了多少 —— 只做本地判定，不联网。
 */
const PUNCT = /[\s，。,.!！?？~～、：:；;"'“”‘’()（）[\]【】…—-]+/g;

export function clean(text: unknown): string {
  return String(text ?? "").replace(PUNCT, "");
}

export function grams(text: unknown, n = 3): Set<string> {
  const s = [...clean(text)];
  if (s.length < n) return new Set();
  const out = new Set<string>();
  for (let i = 0; i + n <= s.length; i += 1) out.add(s.slice(i, i + n).join(""));
  return out;
}

/** 我发过的原话（从 ctx 里取，表情包/撤回不算）。 */
export function mine(ctx: string[] | null | undefined): string[] {
  const out: string[] = [];
  for (const line of ctx ?? []) {
    const s = String(line);
    if (!s.startsWith("我")) continue;
    const body = s.replace(/^我[：:]\s*/, "");
    if (body && !body.startsWith("[")) out.push(body);
  }
  return out;
}

export interface RepeatCheck {
  ratio: number;
  hits: string[];
  verdict: string;
}

export function check(text: unknown, ctx: string[] | null | undefined, thresh = 0.5): RepeatCheck {
  const g = grams(text);
  if (!g.size) return { ratio: 0, hits: [], verdict: "无内容可查" };
  const hist = new Set<string>();
  for (const line of mine(ctx)) for (const x of grams(line)) hist.add(x);
  const hits = [...g].filter((x) => hist.has(x)).sort();
  const ratio = Math.round((hits.length / g.size) * 100) / 100;
  const verdict =
    ratio >= 0.8
      ? "几乎说过一遍了：换个说法或换个事"
      : ratio >= thresh
        ? "有半句重复：换成你自己的新细节"
        : "没撞";
  return { ratio, hits, verdict };
}

export interface RepeatWorst {
  text: string;
  ratio: number;
  hits: string[];
  verdict: string;
  line: string;
}

/** 一批候选里最该改的那条：重合度最高且 >= 0.5；都不撞返回 null。 */
export function worst(scripts: string[] | null | undefined, ctx: string[] | null | undefined): RepeatWorst | null {
  const rows: Array<RepeatWorst> = [];
  for (const s of scripts ?? []) {
    const r = check(s, ctx);
    if (r.ratio >= 0.5) {
      rows.push({
        text: s,
        ratio: r.ratio,
        hits: r.hits,
        verdict: r.verdict,
        line: `跟你之前说的太重了（${Math.round(r.ratio * 100)}%）：「${s}」`,
      });
    }
  }
  if (!rows.length) return null;
  rows.sort((a, b) => b.ratio - a.ratio);
  return rows[0];
}
