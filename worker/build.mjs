// 打包 API 或 Relay Worker，生产语料只随包保留短时故障的兜底子集。
//
// 为什么用 esbuild 而不是 wrangler：wrangler 自带打包，但它要联网装依赖、
// 还得先登录；构建这一步只想要一个可测的 dist/worker.js，esbuild 更直接。
// 部署仍然用 wrangler（见 README）。
import { build } from "esbuild";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..");
const relay = process.argv.includes("--relay");
const entry = relay ? "deploy/worker/src/index.js" : "worker/src/index.ts";
const outfile = relay ? "deploy/worker/dist/relay.js" : "worker/dist/worker.js";

// D1 保存完整正文。随包只为短时故障保留各阶段均匀取样的字面检索语料。
function subset(rows, stageOf, maxPerStage) {
  const groups = new Map();
  for (const row of rows) {
    const stage = stageOf(row);
    const group = groups.get(stage) ?? [];
    group.push(row);
    groups.set(stage, group);
  }
  return [...groups.values()].flatMap((group) => group.length <= maxPerStage ? group
    : Array.from({ length: maxPerStage }, (_, i) => group[Math.floor((i + 0.5) * group.length / maxPerStage)]));
}

const kbPath = resolve(root, "plugin/skills/material-library/references/knowledge/_bundle.json");
const pbPath = resolve(root, "data/distill/playbook.client.json");
const idfPath = resolve(root, "data/k_index.idf.json");
const load = (path) => JSON.parse(readFileSync(path, "utf8"));
const kb = load(kbPath);
const playbook = load(pbPath);
const idf = load(idfPath);
kb.entries = subset(kb.entries, (row) => row.primary, 64);
playbook.rules = subset(playbook.rules, (row) => row[4], 24);
const terms = new Set();
for (const row of kb.entries) {
  const han = row.text.match(/[\u4e00-\u9fff]/g) ?? [];
  for (let i = 0; i < han.length; i++) {
    terms.add(han[i]);
    if (i + 1 < han.length) terms.add(han[i] + han[i + 1]);
  }
  for (const term of (row.text + " " + (row.scene ?? "")).toLowerCase().match(/[a-z0-9]+/g) ?? []) terms.add(term);
}
const weights = { terms: [], idf: [] };
idf.terms.forEach((term, index) => {
  if (!terms.has(term)) return;
  weights.terms.push(term);
  weights.idf.push(idf.idf[index]);
});
const reduced = new Map([[kbPath, kb], [pbPath, playbook], [idfPath, weights]]);

const result = await build({
  entryPoints: [resolve(root, entry)],
  bundle: true,
  format: "esm",
  platform: "neutral",
  target: "es2022",
  outfile: resolve(root, outfile),
  loader: { ".json": "json" },
  legalComments: "none",
  minify: false, // 先不压：出问题要看栈
  metafile: true,
  plugins: [{
    name: "worker-corpus",
    setup(builder) {
      builder.onLoad({ filter: /(?:_bundle|playbook\.client|k_index\.idf)\.json$/ }, ({ path }) => {
        const corpus = reduced.get(path);
        return corpus ? { contents: JSON.stringify(corpus), loader: "json" } : undefined;
      });
    },
  }],
});

const out = Object.values(result.metafile.outputs)[0];
console.log(
  `${outfile}  ${(out.bytes / 1024).toFixed(0)} KB  ` +
    `(${Object.keys(result.metafile.inputs).length} 个输入模块)`,
);
