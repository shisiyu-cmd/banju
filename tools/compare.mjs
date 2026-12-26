// 两个 run 的配对比较：Δ、95% CI（bootstrap）、符号检验。
//
//   node tools/compare.mjs eval/runs/A.json eval/runs/B.json
//   node tools/compare.mjs A.json B.json --panel core-v1     # 只比面板里的用例
//   node tools/compare.mjs A.json B.json --key core          # 用 core 分而不是总分
//
// 只有 CI 不跨 0 且符号检验同向，才能说「这一版更好」；跨 0 一律写「没变」。

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const argv = process.argv.slice(2);
const files = [];
const opt = { panel: "", key: "score" };
for (let i = 0; i < argv.length; i++) {
  if (argv[i] === "--panel") opt.panel = argv[++i] || "";
  else if (argv[i] === "--key") opt.key = argv[++i] || "score";
  else files.push(argv[i]);
}
if (files.length !== 2) {
  console.error("用法：node tools/compare.mjs A.json B.json [--panel core-v1] [--key score|core]");
  process.exit(2);
}

function load(path) {
  const j = JSON.parse(readFileSync(path.endsWith(".json") ? path : join(ROOT, path), "utf8"));
  const m = new Map();
  for (const s of j.samples || []) {
    if (s.error) continue;
    const v = opt.key === "core" ? (typeof s.core === "number" ? s.core : (s.breakdown ? Math.round((s.breakdown.specific / 25) * 50 + (s.breakdown.angle / 30) * 50) : undefined)) : s.score;
    if (typeof v !== "number") continue;
    m.set(s.id, v);
  }
  return m;
}

let keep = null;
if (opt.panel) {
  const p = JSON.parse(readFileSync(join(ROOT, "eval", "panels", opt.panel + ".json"), "utf8"));
  keep = new Set(p.ids);
}

const A = load(files[0]);
const B = load(files[1]);
const ids = [...A.keys()].filter((id) => B.has(id) && (!keep || keep.has(id)));
if (ids.length < 3) {
  console.error(`共同用例只有 ${ids.length} 条，比不了`);
  process.exit(2);
}

const d = ids.map((id) => B.get(id) - A.get(id));
const mean = d.reduce((a, b) => a + b, 0) / d.length;

// bootstrap 95% CI（固定种子，可复现）
let seed = 20261128;
const rnd = () => {
  seed = (seed * 1103515245 + 12345) % 2147483648;
  return seed / 2147483648;
};
const boots = [];
for (let t = 0; t < 2000; t++) {
  let s = 0;
  for (let i = 0; i < d.length; i++) s += d[Math.floor(rnd() * d.length)];
  boots.push(s / d.length);
}
boots.sort((a, b) => a - b);
const lo = boots[Math.floor(boots.length * 0.025)];
const hi = boots[Math.floor(boots.length * 0.975)];

const pos = d.filter((x) => x > 0).length;
const neg = d.filter((x) => x < 0).length;
const zero = d.length - pos - neg;
// 双项符号检验（两侧精确 p），n ≤ 60 直接算二项分布
function signP(k, n) {
  const C = (a, b) => {
    let r = 1;
    for (let i = 0; i < b; i++) r = (r * (a - i)) / (i + 1);
    return r;
  };
  let p = 0;
  for (let i = 0; i <= Math.min(k, n); i++) p += C(n, i);
  return Math.min(1, (2 * p) / 2 ** n);
}
const p = signP(Math.min(pos, neg), pos + neg);
const avgA = ids.reduce((a, id) => a + A.get(id), 0) / ids.length;
const avgB = ids.reduce((a, id) => a + B.get(id), 0) / ids.length;

console.log(`A  ${files[0]}`);
console.log(`B  ${files[1]}`);
console.log(`指标 ${opt.key}${opt.panel ? ` · 面板 ${opt.panel}` : ""} · 共同用例 ${ids.length} 条`);
console.log(`\nA 均值 ${avgA.toFixed(1)} → B 均值 ${avgB.toFixed(1)}`);
console.log(`配对 Δ = ${mean >= 0 ? "+" : ""}${mean.toFixed(2)}   95% CI [${lo.toFixed(2)}, ${hi.toFixed(2)}]`);
console.log(`符号：B 更好 ${pos} · 更差 ${neg} · 持平 ${zero} · 符号检验 p = ${p.toFixed(4)}`);
const verdict =
  lo > 0 && pos > neg ? "更好（CI 不跨 0）" : hi < 0 && neg > pos ? "更差（CI 不跨 0）" : "没变（CI 跨 0）";
console.log(`\n结论：${verdict}`);

