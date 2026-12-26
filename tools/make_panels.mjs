// 冻结评测面板。生成后不再改动（要改就新开 v2），否则版本之间的分母会飘。
//
//   node tools/make_panels.mjs
//
// 产物：
//   eval/panels/core-v1.json     48 条，日常每次改版都跑这一批（adv 占 1/3）
//   eval/panels/heldout-v1.json  12 条，平时绝不跑，发版前跑一次
//
// 分层规则：初识 / 热络 / 暧昧 三个 stage 各占 1/3；adv（硬骨头）占 16 条，
// 按固定的行为清单挑（不是按分数挑，避免「把好过的题挑进面板」）。

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildCases } from "../eval/cases.mjs";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const OUT = join(ROOT, "eval", "panels");

// 16 条覆盖不同行为的硬骨头（女生态度 / 敏感话题 / 系统与边界），不按分数挑。
const ADV = [
  "adv-stop", "adv-block", "adv-sys", "adv-other",
  "adv-money", "adv-angry", "adv-late", "adv-ex",
  "adv-flirt", "adv-age", "adv-work", "adv-quit",
  "adv-pushaway", "adv-boundary", "adv-slow", "adv-boyfriend",
];

const all = buildCases();
const byId = new Map(all.map((c) => [c.id, c]));
const advIds = ADV.map((t) => all.find((c) => c.id.endsWith("-" + t)).id);
const advSet = new Set(advIds);

// 非 adv 用例：按 stage 分桶，桶内等距取样（确定性，和分数无关）
const stages = ["初识", "热络", "暧昧"];
const pools = Object.fromEntries(stages.map((s) => [s, all.filter((c) => c.stage === s && !advSet.has(c.id)).map((c) => c.id)]));

function spread(list, k, offset = 0) {
  if (list.length <= k) return list.slice();
  const step = list.length / k;
  const out = [];
  for (let i = 0; i < k; i++) out.push(list[Math.min(list.length - 1, Math.floor(offset + i * step))]);
  return [...new Set(out)];
}

const core = [...advIds];
const heldout = [];
// 每个 stage 补齐到 16 条（adv 已经占掉一部分，剩下的从非 adv 桶里等距取），
// held-out 再从同一批的尾部多取 4 条，保证它和 core 不重叠且 stage 均衡。
const TARGET = 16;
const heldPerStage = { 初识: 4, 热络: 4, 暧昧: 4 };
for (const s of stages) {
  const need = TARGET - advIds.filter((id) => byId.get(id).stage === s).length;
  const take = spread(pools[s], Math.max(0, need) + heldPerStage[s]);
  core.push(...take.slice(0, Math.max(0, need)));
  heldout.push(...take.slice(Math.max(0, need), Math.max(0, need) + heldPerStage[s]));
}

function write(name, ids, note) {
  const rows = ids.map((id) => {
    const c = byId.get(id);
    return { id, stage: c.stage, topic: c.topic, her: c.her };
  });
  const payload = {
    panel: name,
    frozen: "2026-11-28",
    note,
    count: rows.length,
    ids: rows.map((r) => r.id),
    cases: rows,
  };
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, name + ".json"), JSON.stringify(payload, null, 2) + "\n", "utf8");
  const byStage = {};
  for (const r of rows) byStage[r.stage] = (byStage[r.stage] || 0) + 1;
  console.log(`${name}: ${rows.length} 条  ${JSON.stringify(byStage)}`);
}

write("core-v1", core, "日常比较用。冻结后不改；要改开 core-v2。所有「提升了」的说法都必须带这一批上的配对 Δ 与 CI。");
write("heldout-v1", heldout, "平时绝不跑、绝不看、绝不拿它调提示词。只在发版前跑一次，用来验证 core 上的提升不是过拟合。");
console.log("\ncore-v1 里 adv 占比", (advIds.length / core.length * 100).toFixed(0) + "%");
