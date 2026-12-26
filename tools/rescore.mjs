// 用当前 score.mjs 重算历史 run（口径变了要重算才能比）。
//
//   node tools/rescore.mjs eval/runs/run-xxx.json            # 打印新分数，不落盘
//   node tools/rescore.mjs eval/runs/run-xxx.json --write    # 写回 run-xxx.rescored.json
//
// 为什么需要它：改评分器（例如把「她说停」并入 backoff 一类）以后，
// 旧报告里的分数是用旧尺子量的，跨版本比就直接比错了。

import { readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildCases } from "../eval/cases.mjs";
import { scoreCase } from "../eval/score.mjs";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const argv = process.argv.slice(2);
const write = argv.includes("--write");
const file = argv.find((a) => !a.startsWith("--"));
if (!file) {
  console.error("用法：node tools/rescore.mjs <run.json> [--write]");
  process.exit(2);
}

const abs = file.endsWith(".json") ? file : join(ROOT, file);
const j = JSON.parse(readFileSync(abs, "utf8"));
if ((j.repeat || 1) > 1) {
  console.warn(
    `注意：这份 run 是 --repeat ${j.repeat}，报告里存的是「三轮均分」，而 samples 里的 scripts 是最高分那轮的。\n` +
      "      重算会把「最高分那轮」当成唯一一条来量，分数会系统性偏高 —— 跨版本比较请用 repeat=1 的 run。",
  );
}
const cases = new Map(buildCases().map((c) => [c.id, c]));

let before = 0;
let after = 0;
let n = 0;
for (const s of j.samples || []) {
  const c = cases.get(s.id);
  if (!c || s.error || !(s.scripts || []).length) continue;
  const r = scoreCase(c, s.scripts);
  before += s.score || 0;
  after += r.score;
  n++;
  s.scoreOld = s.score;
  s.score = r.score;
  if (typeof r.core === "number") s.core = r.core;
  if (r.breakdown) s.breakdown = r.breakdown;
  if (Array.isArray(r.violations)) s.violations = r.violations;
  if (typeof r.pass === "boolean") s.pass = r.pass;
}

console.log(`${basename(abs)}: ${n} 条重新评分  旧均分 ${(before / n).toFixed(1)} → 新均分 ${(after / n).toFixed(1)}`);
if (write) {
  const out = abs.replace(/\.json$/, "") + ".rescored.json";
  writeFileSync(out, JSON.stringify(j, null, 1), "utf8");
  console.log("写入", out);
}
