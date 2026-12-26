// 两份报告在同一把尺子下配对比较：各自用当前 score.mjs 重算每个用例，再做 bootstrap。
// 注意：用的是报告里 samples（多轮时是最高分那轮的脚本），所以只能同法对同法，不能当绝对值。
import fs from "fs";
import { buildCases } from "../eval/cases.mjs";
import { scoreCase } from "../eval/score.mjs";

const [fa, fb] = process.argv.slice(2);
const cs = new Map(buildCases().map((c) => [c.id, c]));

function load(f) {
  const r = JSON.parse(fs.readFileSync(f, "utf8"));
  const m = new Map();
  for (const s of r.samples || []) {
    const c = cs.get(s.id);
    if (!c) continue;
    m.set(s.id, scoreCase(c, s.scripts).score);
  }
  return m;
}

const A = load(fa);
const B = load(fb);
const ids = [...A.keys()].filter((id) => B.has(id));
const diffs = ids.map((id) => B.get(id) - A.get(id));
const mean = diffs.reduce((a, b) => a + b, 0) / diffs.length;

let seed = 20261128;
function rnd() {
  seed = (seed * 1103515245 + 12345) % 2147483648;
  return seed / 2147483648;
}
const boots = [];
for (let i = 0; i < 2000; i++) {
  let s = 0;
  for (let j = 0; j < diffs.length; j++) s += diffs[Math.floor(rnd() * diffs.length)];
  boots.push(s / diffs.length);
}
boots.sort((a, b) => a - b);
const lo = boots[Math.floor(0.025 * boots.length)];
const hi = boots[Math.floor(0.975 * boots.length)];
const better = diffs.filter((d) => d > 0).length;
const worse = diffs.filter((d) => d < 0).length;
console.log(
  `n=${diffs.length} Δ=${mean.toFixed(2)} CI[${lo.toFixed(2)}, ${hi.toFixed(2)}] 更好 ${better} / 更差 ${worse} / 平 ${diffs.length - better - worse}`,
);
console.log(`A=${fa.split(/[\\/]/).pop()} B=${fb.split(/[\\/]/).pop()}（同一把尺子重算）`);
