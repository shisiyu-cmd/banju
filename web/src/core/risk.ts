// 发前风险单（对齐 social-wingman v22.1 的 risk / S12–S16）。
// 纯本地规则：不联网、不调模型。

const COST = /我请|我买单|我付|我来安排|我安排|定时间|我订|我定|包在我身上|我来定/;
const HOT = /酒店|开房|房间|过夜|上床|来我这|来我这儿/;
const SOLICIT = /累死|好累|脑子木|人麻了|撑不住|烦死|救命|要死了/;
const AITONE = /作为一个|总之|其实我觉得|说白了|不得不说|希望这/;
const TAILPUNCT = /[。~～]$/;

const EARLY_STAGES = ["初识", "网聊"];
const REPEAT_MIN = 0.8;

function grams(text: string, n = 3): Set<string> {
  const s = String(text ?? "").replace(/[^\u4e00-\u9fff]/g, "");
  const out = new Set<string>();
  for (let i = 0; i + n <= s.length; i += 1) out.add(s.slice(i, i + n));
  return out;
}

function overlap(a: string, b: string): number {
  const ga = grams(a);
  const gb = grams(b);
  if (!ga.size || !gb.size) return 0;
  let hit = 0;
  ga.forEach((g) => {
    if (gb.has(g)) hit += 1;
  });
  return hit / ga.size;
}

function stageOf(a: unknown): string {
  const st = (a as { stage?: { stage?: string; name?: string } | string | null } | null)?.stage;
  if (typeof st === "string") return st;
  return st?.stage ?? st?.name ?? "";
}

function mine(ctx: string[] | null | undefined): string[] {
  return (ctx ?? [])
    .map((l) => String(l ?? ""))
    .filter((t) => t.startsWith("我：") || t.startsWith("我:"))
    .map((t) => t.slice(2).trim());
}

export interface RiskResult {
  level: "P0" | "P1" | "P2";
  text: string;
}

export function riskAssess(
  scripts: string[],
  a?: unknown,
  ctx?: string[] | null,
): RiskResult | null {
  const list = (scripts ?? []).filter(Boolean);
  if (!list.length) return null;

  const p0: string[] = [];
  const p1: string[] = [];
  const p2: string[] = [];
  const stage = stageOf(a);
  const mineList = mine(ctx ?? ((a as { context?: string[] | null })?.context ?? []));

  const firstMatch = (re: RegExp): string | null => {
    for (const s of list) {
      const m = re.exec(s);
      if (m) return m[0];
    }
    return null;
  };

  const cost = firstMatch(COST);
  if (cost) p0.push(`替我答应钱或时间（${cost}）`);
  const hot = firstMatch(HOT);
  if (hot && EARLY_STAGES.includes(stage)) p0.push(`${stage}阶段说「${hot}」`);
  const sol = firstMatch(SOLICIT);
  if (sol) p1.push(`情绪索取（${sol}）`);
  if (!list.some((s) => /我|我们/.test(s))) p1.push("全在说她，没有我");
  if (list.filter((s) => s.trim().startsWith("你")).length >= 2) p1.push("两条都在问她");
  for (const s of list) {
    if (mineList.some((prev) => overlap(s, prev) >= REPEAT_MIN)) {
      p1.push("跟上一条几乎一样");
      break;
    }
  }
  const ai = firstMatch(AITONE);
  if (ai) p2.push(`AI 腔（${ai}）`);
  if (list.some((s) => TAILPUNCT.test(s))) p2.push("句末带句号或波浪号");

  if (p0.length) return { level: "P0", text: "P0 别发：" + p0.slice(0, 2).join("；") };
  if (p1.length) return { level: "P1", text: "P1 改一版：" + p1.slice(0, 2).join("；") };
  if (p2.length) return { level: "P2", text: "P2 放行：" + p2.slice(0, 2).join("；") };
  return null;
}
