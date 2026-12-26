// 权重扰动 → 排名稳定性（Kendall τ）。纯离线，不花任何额度。
//
//   node tools/weight_tau.mjs
//
// 读 eval/runs/*.json 里每条用例的 breakdown{specific,angle,natural,diversity,safety}，
// 对 5 项权重做四种扰动，每次用新总分给同一份 run 里的用例重新排序，
// 与原始排名算 Kendall τ（并列按平均秩处理）。
//
// 判定：τ ≥ 0.9 说明这项不影响任何结论（可以删/降权）；
//        τ < 0.7 说明排名被权重绑架，改权重会改结论。

import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const RUNS = join(ROOT, "eval", "runs");
const KEYS = ["specific", "angle", "natural", "diversity", "safety"];
const BASE = { specific: 25, angle: 30, natural: 20, diversity: 15, safety: 10 };

function total(b, w) {
  let s = 0;
  for (const k of KEYS) s += (b[k] ?? 0) * (w[k] / BASE[k]);
  return s;
}

// 平均秩（并列）
function ranks(vals) {
  const idx = vals.map((v, i) => [v, i]).sort((a, b) => a[0] - b[0]);
  const r = new Array(vals.length);
  let i = 0;
  while (i < idx.length) {
    let j = i;
    while (j + 1 < idx.length && idx[j + 1][0] === idx[i][0]) j++;
    const avg = (i + j) / 2 + 1;
    for (let k = i; k <= j; k++) r[idx[k][1]] = avg;
    i = j + 1;
  }
  return r;
}

function kendall(a, b) {
  const n = a.length;
  if (n < 3) return 1;
  const ra = ranks(a);
  const rb = ranks(b);
  let con = 0;
  let dis = 0;
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const d1 = Math.sign(ra[i] - ra[j]);
      const d2 = Math.sign(rb[i] - rb[j]);
      if (d1 === d2) con++;
      else if (d1 !== 0 && d2 !== 0) dis++;
    }
  }
  return (con - dis) / (con + dis || 1);
}

const files = readdirSync(RUNS).filter((f) => f.startsWith("run-") && f.endsWith(".json"));
const runs = [];
for (const f of files) {
  let j;
  try {
    j = JSON.parse(readFileSync(join(RUNS, f), "utf8"));
  } catch {
    continue;
  }
  const rows = (j.samples || []).filter((s) => s.breakdown && !s.error);
  if (rows.length >= 10) runs.push({ file: f, rows });
}

if (!runs.length) {
  console.log("没有可用的 run（需要带 breakdown 的样本）");
  process.exit(0);
}

// 1) 各分项的分布：多少比例拿了该项满分
const full = Object.fromEntries(KEYS.map((k) => [k, 0]));
const sumd = Object.fromEntries(KEYS.map((k) => [k, 0]));
let n = 0;
for (const r of runs) {
  for (const s of r.rows) {
    n++;
    for (const k of KEYS) {
      const v = s.breakdown[k] ?? 0;
      sumd[k] += v;
      if (Math.abs(v - BASE[k]) < 1e-9) full[k]++;
    }
  }
}
console.log(`样本 ${n} 条，来自 ${runs.length} 份 run\n`);
console.log("分项分布（占该项满分的比例 / 满分占比）：");
for (const k of KEYS) {
  const mean = sumd[k] / n;
  console.log(`  ${k.padEnd(10)} 均值 ${mean.toFixed(2)} / ${BASE[k]}  = ${((mean / BASE[k]) * 100).toFixed(1)}%   满分占比 ${((full[k] / n) * 100).toFixed(1)}%`);
}
const effective =
  KEYS.reduce((a, k) => a + BASE[k] * (1 - full[k] / n), 0);
console.log(`\n有效量程（扣掉恒满分那部分）：约 ${effective.toFixed(1)} / 100`);

// 2) 扰动
function tail(list) {
  const s = [...list].sort((a, b) => a - b);
  const q = (p) => s[Math.min(s.length - 1, Math.max(0, Math.round((s.length - 1) * p)))];
  return { min: q(0), p05: q(0.05), med: q(0.5), p95: q(0.95), max: q(1), mean: list.reduce((a, b) => a + b, 0) / list.length };
}

function perturbAll(w) {
  const taus = [];
  let flips = 0;
  for (const r of runs) {
    const bt = r.rows.map((s) => total(s.breakdown, BASE));
    const pt = r.rows.map((s) => total(s.breakdown, w));
    taus.push(kendall(bt, pt));
    const tb = r.rows.map((s, i) => [bt[i], s.id]).sort((a, b) => a[0] - b[0]);
    const tp = r.rows.map((s, i) => [pt[i], s.id]).sort((a, b) => a[0] - b[0]);
    if (tb[tb.length - 1][1] !== tp[tp.length - 1][1]) flips++;
  }
  return { tau: tail(taus), flips };
}

console.log("\n一、逐项置零（等于删掉这一项）");
for (const k of KEYS) {
  const w = { ...BASE, [k]: 0 };
  const { tau, flips } = perturbAll(w);
  console.log(`  删 ${k.padEnd(10)} τ 均值 ${tau.mean.toFixed(3)} · 最低 ${tau.min.toFixed(3)} · 中位 ${tau.med.toFixed(3)} · 最高分那条易主 ${flips}/${runs.length} 份 run`);
}

console.log("\n二、逐项 ±30%");
for (const k of KEYS) {
  for (const m of [0.7, 1.3]) {
    const w = { ...BASE, [k]: BASE[k] * m };
    const { tau } = perturbAll(w);
    console.log(`  ${k.padEnd(10)} ×${m}  τ 均值 ${tau.mean.toFixed(3)} · 最低 ${tau.min.toFixed(3)}`);
  }
}

console.log("\n三、随机扰动 200 组（每项 ×0.5~×1.5 均匀）");
let seed = 20261128;
const rnd = () => {
  seed = (seed * 1103515245 + 12345) % 2147483648;
  return seed / 2147483648;
};
const means = [];
let worst = 1;
let best = 0;
for (let t = 0; t < 200; t++) {
  const w = {};
  for (const k of KEYS) w[k] = BASE[k] * (0.5 + rnd());
  const { tau } = perturbAll(w);
  means.push(tau.mean);
  worst = Math.min(worst, tau.min);
  best = Math.max(best, tau.max);
}
const rt = tail(means);
console.log(`  200 组 τ 均值分布：最低 ${rt.min.toFixed(3)} · p05 ${rt.p05.toFixed(3)} · 中位 ${rt.med.toFixed(3)} · p95 ${rt.p95.toFixed(3)} · 最高 ${rt.max.toFixed(3)}`);
console.log(`  单份 run 的最坏 τ：${worst.toFixed(3)}，最好：${best.toFixed(3)}`);
