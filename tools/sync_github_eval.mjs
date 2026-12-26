#!/usr/bin/env node
/**
 * 私有 GitHub 错题本自动回归同步工具（#3 自进化飞轮）：
 * 从私有数据集仓库（shisiyu-cmd/shisiyu-cmd-banju-dataset）的 datasets/ 目录拉取用户自愿贡献的脱敏样本，
 * 自动筛选被标「不准 (down)」的高价值错题，去重后导出至 data/judgment_eval_from_github.jsonl，
 * 供迭代提示词、规则与模型前做真实错题回归测试。
 *
 * 用法：
 *   $env:GITHUB_DATASET_TOKEN = "github_pat_..."
 *   node tools/sync_github_eval.mjs [--repo shisiyu-cmd/shisiyu-cmd-banju-dataset]
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT_FILE = path.join(ROOT, "data", "judgment_eval_from_github.jsonl");
const REPO = (() => {
  const i = process.argv.indexOf("--repo");
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : "shisiyu-cmd/shisiyu-cmd-banju-dataset";
})();
const TOKEN = (process.env.GITHUB_DATASET_TOKEN || process.env.GITHUB_TOKEN || "").trim();

if (!TOKEN) {
  console.error("缺少环境变量 GITHUB_DATASET_TOKEN（只读私有仓库 contents 权限即可）");
  process.exit(1);
}

const ghHeaders = {
  Authorization: `Bearer ${TOKEN}`,
  Accept: "application/vnd.github+json",
  "User-Agent": "banju-eval-sync/1.0",
};

async function listJsonlFiles(dirPath) {
  const r = await fetch(`https://api.github.com/repos/${REPO}/contents/${dirPath}`, { headers: ghHeaders });
  if (!r.ok) return [];
  const items = await r.json();
  if (!Array.isArray(items)) return [];
  const out = [];
  for (const it of items) {
    if (it.type === "dir") out.push(...(await listJsonlFiles(it.path)));
    else if (it.type === "file" && it.name.endsWith(".jsonl") && it.download_url) out.push(it);
  }
  return out;
}

console.log(`Scanning private repo ${REPO}/datasets ...`);
const files = await listJsonlFiles("datasets");
console.log(`Found ${files.length} dataset jsonl file(s)`);

const existing = new Map();
if (fs.existsSync(OUT_FILE)) {
  for (const ln of fs.readFileSync(OUT_FILE, "utf8").split(/\r?\n/).filter(Boolean)) {
    try {
      const obj = JSON.parse(ln);
      if (obj.key) existing.set(obj.key, obj);
    } catch {}
  }
}

let scanned = 0;
let added = 0;
for (const f of files) {
  const r = await fetch(f.download_url, { headers: ghHeaders });
  if (!r.ok) continue;
  const text = await r.text();
  for (const ln of text.split(/\r?\n/).filter(Boolean)) {
    scanned++;
    try {
      const rec = JSON.parse(ln);
      if (rec.user_verdict !== "down") continue;
      const her = String(rec.her || "").trim();
      if (!her) continue;
      const key = `${her}::${(rec.ctx || []).slice(-2).join("|")}`;
      if (existing.has(key)) continue;
      existing.set(key, {
        key,
        source_file: f.path,
        ts: rec.ts || 0,
        her,
        ctx: Array.isArray(rec.ctx) ? rec.ctx.slice(-6) : [],
        old_verdict: rec.verdict || "",
        reason: rec.reason || "",
        stage: rec.stage || "",
      });
      added++;
    } catch {}
  }
}

const lines = [...existing.values()].map((x) => JSON.stringify(x));
fs.writeFileSync(OUT_FILE, lines.join("\n") + (lines.length ? "\n" : ""), "utf8");
console.log(`Scanned ${scanned} records -> added ${added} new error cases -> total ${lines.length} in ${path.relative(ROOT, OUT_FILE)}`);
