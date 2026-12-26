#!/usr/bin/env node
/**
 * 将 Gemini 4 Neon 编译并经终审精修的 `data/distill/compiled_prompt_engine_v6_neon.json`
 * 编译为零依赖、零延迟的 Cloudflare Worker TypeScript 模块 `worker/src/writingCompiler.ts`。
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SRC = path.join(ROOT, "data/distill/compiled_prompt_engine_v6_neon.json");
const OUT = path.join(ROOT, "worker/src/writingCompiler.ts");

const data = JSON.parse(fs.readFileSync(SRC, "utf8"));

// 为保证 Cloudflare Worker 包体极简（~32KB），保留全部 12 战局完整 teaching_guide + 每战局 6 条最高区分度推导链（含 top2）+ 全部 5 套公式摘要
const compactBgs = {};
for (const [id, b] of Object.entries(data.battlegrounds)) {
  const topSet = new Set((b.worked_derivations || []).map((d) => `${d.her}||${d.final_reply}`));
  const derivs = [...(b.worked_derivations || [])];
  for (const d of b.all_derivations || []) {
    if (derivs.length >= 6) break;
    const k = `${d.her}||${d.final_reply}`;
    if (topSet.has(k)) continue;
    topSet.add(k);
    derivs.push(d);
  }
  compactBgs[id] = {
    id: b.id,
    name: b.name,
    stage: b.stage,
    guide: b.teaching_guide,
    derivs: derivs.map((d) => ({
      t: d.track === "B" ? "B" : d.track === "C" ? "C" : "A",
      h: String(d.her || "").slice(0, 48),
      bad: String(d.bad_instinct || "").slice(0, 28),
      w: String(d.grab_word || "").slice(0, 14),
      tw: String(d.twist_logic || "").slice(0, 44),
      r: String(d.final_reply || "").slice(0, 32),
    })),
  };
}

const ts = `/**
 * 半句 Prompt OS v6.0 · Gemini 4 Neon 编译型可执行写作引擎（自动生成，勿手工改数据段）
 * 源资产：data/distill/compiled_prompt_engine_v6_neon.json
 * 规模：12 大核心战局 × 5 套原子造句公式（60 套）+ 精选 4 步思维推导链（每战局动态匹配最优 1–2 条）
 */
import type { PromptScenarioId } from "./promptOS";

export type WritingBattlegroundId =
  | "SHIT_TEST"
  | "PARTNER_DEFENSE"
  | "VALUE_FLEX"
  | "PRIVATE_ASD"
  | "LATE_NIGHT"
  | "PLAYFUL_BLAME"
  | "COLD_RECOVER"
  | "SOFT_EXCUSE"
  | "DATE_CLOSE"
  | "VULNERABLE"
  | "FIRST_OPEN"
  | "DAILY_FLIRT";

export interface CompiledDerivation {
  t: "A" | "B" | "C";
  h: string;
  bad: string;
  w: string;
  tw: string;
  r: string;
}

export interface CompiledBattleground {
  id: WritingBattlegroundId;
  name: string;
  stage: string;
  guide: string;
  derivs: CompiledDerivation[];
}

export const PROMPT_ENGINE_V6_META = {
  version: "6.0.0",
  compilerModel: ${JSON.stringify(data.compiler_model || "Gemini 4 Neon")},
  totalRecipes: ${Number(data.total_recipes || 60)},
  totalDerivations: ${Number(data.total_worked_derivations || 144)},
} as const;

export const COMPILED_BATTLEGROUNDS: Record<WritingBattlegroundId, CompiledBattleground> = ${JSON.stringify(compactBgs, null, 2)} as const;

/** 将 11 场景蓝图 + 细粒度关键词精准路由到 12 大编译战局 */
export function resolveWritingBattleground(
  text: string,
  ctx: string[],
  scId: PromptScenarioId,
): WritingBattlegroundId | null {
  if (scId === "BOUNDARY_STOP") return null;
  const t = String(text || "");
  if (/(有男朋友|有对象|有老公|非单身|相亲对象|刚分手|前任还没|性格很?慢热|太快了|观察期|防备)/.test(t) && scId !== "PRIVATE_ASD") {
    return "PARTNER_DEFENSE";
  }
  if (scId === "PRIVATE_ASD") return "PRIVATE_ASD";
  if (scId === "VULNERABLE") return "VULNERABLE";
  if (scId === "VALUE_FLEX") return "VALUE_FLEX";
  if (scId === "SHIT_TEST") return "SHIT_TEST";
  if (scId === "PLAYFUL_BLAME") return "PLAYFUL_BLAME";
  if (scId === "SOFT_EXCUSE") return "SOFT_EXCUSE";
  if (scId === "COLD_DRY") return "COLD_RECOVER";
  if (scId === "DATE_CLOSE") return "DATE_CLOSE";
  if (scId === "FIRST_OPEN") return "FIRST_OPEN";
  if (/(睡不着|失眠|微醺|喝了点|夜宵|凌晨|半夜|想你|耳机|爵士|黑胶|哄睡|酒)/.test(t)) {
    return "LATE_NIGHT";
  }
  const recent = (ctx ?? []).slice(-3).join(" ");
  if (/(深夜|凌晨|微醺|喝酒|失眠)/.test(recent) && /(睡|晚|陪|聊|酒|夜)/.test(t)) {
    return "LATE_NIGHT";
  }
  return "DAILY_FLIRT";
}

function bigramOverlap(a: string, b: string): number {
  const ha = (a.match(/[\\u4e00-\\u9fff]/g) || []).join("");
  const hb = (b.match(/[\\u4e00-\\u9fff]/g) || []).join("");
  if (ha.length < 2 || hb.length < 2) return 0;
  const setA = new Set<string>();
  for (let i = 0; i < ha.length - 1; i++) setA.add(ha.slice(i, i + 2));
  let hit = 0;
  for (let i = 0; i < hb.length - 1; i++) {
    if (setA.has(hb.slice(i, i + 2))) hit++;
  }
  return hit;
}

/**
 * 为当前战局编译「手把手可执行造句引擎」注入块：
 *   1) Gemini 4 Neon 精编的 4 行分步教学指令（读心拆词 + A/B/C 三轨造句路径）；
 *   2) 动态匹配 2 条不同轨道的 4 步思维推导链（原话 → 毙掉路人错答 → 抓词拐弯 → 成品），
 *      只教拐弯动作，严禁照抄例句台词。
 */
export function buildCompiledWritingBlock(args: {
  text: string;
  ctx: string[];
  scId: PromptScenarioId;
  maxDerivs?: number;
}): { battleground: WritingBattlegroundId; name: string; block: string } | null {
  const bgId = resolveWritingBattleground(args.text, args.ctx, args.scId);
  if (!bgId) return null;
  const bg = COMPILED_BATTLEGROUNDS[bgId];
  if (!bg) return null;

  const normIn = String(args.text || "").replace(/[\\s\\p{P}\\p{S}]/gu, "");
  const scored = bg.derivs
    .map((d, idx) => {
      const normH = d.h.replace(/[\\s\\p{P}\\p{S}]/gu, "");
      if (normH && normH === normIn) return { d, score: -1 }; // 避免与输入完全同句导致背答案
      const ov = bigramOverlap(args.text, d.h);
      // top2（前两位）自带先验加权，除非后续条目语境高度命中
      return { d, score: ov * 3 + (idx < 2 ? 2 : 0) };
    })
    .filter((x) => x.score >= 0)
    .sort((a, b) => b.score - a.score);

  const want = Math.max(1, Math.min(2, args.maxDerivs ?? 2));
  const picked: CompiledDerivation[] = [];
  for (const item of scored) {
    if (picked.length >= want) break;
    // 尽量挑选不同轨道的推导链，帮模型拉开三轨差异
    if (picked.length === 1 && item.d.t === picked[0].t && scored.some((s) => s.d.t !== picked[0].t)) {
      continue;
    }
    picked.push(item.d);
  }
  if (picked.length < want) {
    for (const item of scored) {
      if (picked.length >= want) break;
      if (!picked.includes(item.d)) picked.push(item.d);
    }
  }

  const derivLines = picked.map(
    (d) =>
      \`- [\${d.t}|] 别人「\${d.h}」｜✗毙掉直男反应:\${d.bad}｜→抓词「\${d.w}」拐弯:\${d.tw}｜✓成品:\${d.r}\`,
  );

  const block = [
    \`【Prompt OS v6.0 可执行造句引擎（\${bg.name}）——按步骤拐弯造句，绝不照抄例词】\`,
    bg.guide,
    derivLines.length ? \`【思维推导示范（仅学拐弯路径，内容紧扣当前她的话）】\\n\${derivLines.join("\\n")}\` : "",
  ]
    .filter(Boolean)
    .join("\\n");

  return { battleground: bgId, name: bg.name, block };
}
`;

fs.writeFileSync(OUT, ts, "utf8");
console.log(`✅ 生成 ${OUT} (${(fs.statSync(OUT).size / 1024).toFixed(1)} KB)`);
