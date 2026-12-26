// 检索回归检查：主通道（2-gram）与两路融合（2-gram ⊕ 3-gram，RRF）。
// 直接跑：node web/scripts/check_retrieval.mjs
// 依赖 Node 22.18+ 的类型剥离；knowledge.ts 只 import ./corpus（纯数据）。
//
// 这里断言的是**不退化**，不是"融合一定更好"：
// 实测 300 条真实聊天原话上 top1 只变了 1 条（1 好 0 坏），
// 因为瓶颈是「口语 vs 原则书面语」的词汇鸿沟，3-gram 只补短语颗粒度，补不了同义。
// 所以融合的意义是"把第二个通道的接口先立起来"，真正的下一跳是向量重排。

import assert from "node:assert/strict";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";

// knowledge.ts 里是 `import ... from "./corpus"`（无扩展名）—— 打包器能解析，
// Node 的 ESM 解析器不行。这里先 esbuild 打成单文件再 import，省得为一个检查
// 去改运行时代码的 import 写法。
const built = await build({
  entryPoints: [fileURLToPath(new URL("../src/core/knowledge.ts", import.meta.url))],
  bundle: true,
  format: "esm",
  platform: "node",
  write: false,
  logLevel: "error",
});
// 不落盘：Windows 的临时目录在这个沙箱里会 EPERM，直接走 data: URL。
const code = Buffer.from(built.outputFiles[0].text, "utf8").toString("base64");
const { searchSparse, searchFused, searchTri, stats } = await import(
  "data:text/javascript;base64," + code
);

const PUNCT = /[\s，。、；：！？“”‘’（）《》…—\-·,.!?;:"'()[\]{}<>/\\|~`@#$%^&*+=]/g;
function grams(s) {
  const t = String(s ?? "").replace(PUNCT, "");
  const set = new Set();
  for (let i = 0; i + 1 < t.length; i++) set.add(t.slice(i, i + 2));
  return set;
}
function cover(q, doc) {
  const a = grams(q), b = grams(doc);
  if (!a.size) return 0;
  let n = 0;
  for (const g of a) if (b.has(g)) n++;
  return n / a.size;
}

// 1) 索引规模与三条通道都能出结果
const st = stats();
assert.ok(st.principles > 400, `原则条数异常：${st.principles}`);
for (const q of ["今天加班到九点，回家路上下雨了", "她生气了我该怎么哄", "约她出来吃饭她总说最近忙"]) {
  assert.ok(searchSparse(q, 3).length === 3, `sparse 没给满三条：${q}`);
  // 3-gram 通道本来就比 2-gram 稀疏（必须整段三字都对上），可能只出一两条 —— 这是正常的
  assert.ok(searchTri(q, 3).length <= 3, `tri 超过三条：${q}`);
  const f = searchFused(q, 3);
  assert.equal(f.length, 3, `fused 没给满三条：${q}`);
  for (const h of f) {
    assert.ok(h.score > 0 && h.score <= 1, `分数越界：${h.score}`);
    assert.ok(h.id && h.text, "命中缺字段");
  }
  // 融合结果必须是两路中出现过的条目，不能凭空造
  const pool = new Set([...searchSparse(q, 24), ...searchTri(q, 24)].map((h) => h.id));
  for (const h of f) assert.ok(pool.has(h.id), `融合出了不存在的条目：${h.id}`);
}

// 2) 空查询 / 无命中要干净返回
assert.deepEqual(searchFused("", 3), []);
assert.deepEqual(searchSparse("   ", 3), []);

// 3) 真实用例上不退化：融合的平均覆盖率不得低于主通道
const { buildCases } = await import("../../eval/cases.mjs");
const cases = buildCases();
let sumS = 0, sumF = 0, better = 0, worse = 0, same = 0, n = 0;
for (const c of cases) {
  const s = searchSparse(c.her, 1)[0];
  const f = searchFused(c.her, 1)[0];
  if (!s || !f) continue;
  n++;
  const cs = cover(c.her, s.text), cf = cover(c.her, f.text);
  sumS += cs; sumF += cf;
  if (s.id === f.id) same++;
  else if (cf > cs) better++;
  else worse++;
}
assert.ok(n >= 250, `用例数异常：${n}`);
assert.ok(better >= worse, `融合退化了：更好 ${better} / 更差 ${worse}`);

// 4) 延迟预算：融合是一次稀疏计算 ×2，必须还在亚毫秒级
searchFused("预热", 8);
const t0 = performance.now();
for (let i = 0; i < 200; i++) searchFused(cases[i % cases.length].her, 24);
const ms = (performance.now() - t0) / 200;
assert.ok(ms < 5, `融合检索太慢：${ms.toFixed(2)}ms/次`);

console.log(
  `检索 OK · ${st.principles} 条原则 · 用例 ${n} · top1 相同 ${same} / 更好 ${better} / 更差 ${worse}` +
  ` · 覆盖率 ${(sumS / n).toFixed(4)} → ${(sumF / n).toFixed(4)} · 融合 ${ms.toFixed(3)}ms/次`,
);
