// 对已有 run 做规则合规审计（不重新请求，纯读报告）。
//
//   node tools/audit_runs.mjs eval/runs/A.json eval/runs/B.json
//   node tools/audit_runs.mjs eval/runs/run-xxx.json --panel core-v1
//
// 为什么单独有这个工具：得分器看不见规则要防什么（劝解 / 空夸 / 只说「有空吗」），
// 只看分会得出「删掉规则反而更好」的错误结论。见 docs/PRINCIPLES_AUDIT.md。

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildCases } from "../eval/cases.mjs";
import { auditRules } from "../eval/rules.mjs";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const argv = process.argv.slice(2);
const files = [];
let panel = "";
for (let i = 0; i < argv.length; i++) {
  if (argv[i] === "--panel") panel = argv[++i] || "";
  else files.push(argv[i]);
}
if (!files.length) {
  console.error("用法：node tools/audit_runs.mjs <run.json...> [--panel core-v1]");
  process.exit(2);
}

const cases = buildCases();
let keep = null;
if (panel) keep = new Set(JSON.parse(readFileSync(join(ROOT, "eval", "panels", panel + ".json"), "utf8")).ids);

for (const f of files) {
  const j = JSON.parse(readFileSync(f.endsWith(".json") ? f : join(ROOT, f), "utf8"));
  const rows = (j.samples || []).filter((s) => !s.error && (!keep || keep.has(s.id)));
  const tag = `${j.ablate ? "drop:" + j.ablate : "base"}${j.panel ? " · " + j.panel : ""} · ${rows.length} 条`;
  const res = auditRules(cases, rows);
  console.log(`\n${f}  (${tag})`);
  if (!res.length) {
    console.log("  这批用例没命中任何受检规则");
    continue;
  }
  for (const r of res) {
    const why = Object.entries(r.whys || {}).map(([k, v]) => `${k}×${v}`).join(" · ");
    console.log(`  ${r.key.padEnd(8)} 合规 ${r.ok}/${r.hit}  ${(r.rate * 100).toFixed(0)}%   ${why}`);
  }
}
