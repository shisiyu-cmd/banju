#!/usr/bin/env node
/**
 * 半句 Prompt OS Stage 2 · 蒸馏黄金对答终审净化 + 云端 D1 & Vectorize `banju-pairs` 一键入库脚本
 *
 * 流程：
 *   1. 读取 `data/distill/distilled_gold_pairs.json`（已由独立裁判 qwen3.7-plus 打分）；
 *   2. 执行终审净化（score >= minScore、反 Slop/反女视角串戏/反客服腔、精确阶段映射、对既有 mikey_pairs.json 严格 bigram Jaccard 去重）；
 *   3. --dry-run 模式仅输出统计与抽检样本；正式模式自动写入：
 *      - 本地快照 `data/distill/mikey_pairs.json`
 *      - 远程 Cloudflare D1 `banju-api` (`pair_items` 表)
 *      - 远程 Cloudflare Vectorize `banju-pairs`（Workers AI `@cf/baai/bge-m3` 1024 维归一化向量 + stage/src/angle 元数据索引）
 *
 * 用法：
 *   node tools/publish_distilled_pairs.mjs --dry-run
 *   node tools/publish_distilled_pairs.mjs --min-score 80
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const WS = path.dirname(ROOT);
const WRANGLER_JS = path.join(WS, ".tmp/wrg/node_modules/wrangler/bin/wrangler.js");
const WRANGLER_CFG = path.join(ROOT, ".wrangler-cfg/.wrangler/config/default.toml");
const CF_ACCOUNT_ID = process.env.CLOUDFLARE_ACCOUNT_ID || "YOUR_CLOUDFLARE_ACCOUNT_ID";

const args = process.argv.slice(2);
const argOf = (flag, def = "") => {
  const i = args.indexOf(flag);
  return i >= 0 && args[i + 1] ? args[i + 1] : def;
};
const DRY_RUN = args.includes("--dry-run");
const MIN_SCORE = Number(argOf("--min-score", "80")) || 80;
const IN_FILE = path.resolve(ROOT, argOf("--in", "data/distill/distilled_gold_pairs.json"));

const WRANGLER_ENV = {
  ...process.env,
  XDG_CONFIG_HOME: path.join(ROOT, ".wrangler-cfg"),
  CLOUDFLARE_ACCOUNT_ID: CF_ACCOUNT_ID,
  TEMP: path.join(ROOT, ".tmp"),
  TMP: path.join(ROOT, ".tmp"),
};

const VALID_STAGES = new Set(["online", "connect", "offline", "close", "td", "approach", "conflict", "recover", "longterm", "base"]);
const SAFETY_BAN_RE = /(强行|骗进|灌醉|下药|拉长线|转钱|要钱|骗财|骗色|自杀|跳楼|强迫|迷药|偷拍|未成年)/;
const DIRTY_RE = /(喝点温水|多喝热水|早点睡|早点休息|身体在报警|胖瘦先不评价|先当.{0,4}朋友|占个朋友位|朋友位|先聊着|真到那天再说|改天你定|我配合|挑人才是|当撒娇收了|情绪价值拉满|狠狠共情|深呼吸|替你受罪|我点评一下|听着像|两个字听着|这声嗯|跟闺蜜去|我的闺蜜|吱一声|手给我|到门口了|开条缝透口气|直播间|麦克老师|迈克老师|学员|我叫\s*mikey|我是\s*mikey)/iu;
const HAN_RE = /[\u4e00-\u9fff]/g;

const ANGLE_MAP = {
  抓词推拉: "推拉调侃",
  推拉调侃: "推拉调侃",
  高框架平视: "高框架松弛",
  高框架松弛: "高框架松弛",
  顺势主导推进: "顺势推进",
  顺势推进: "顺势推进",
};

function preciseStage(item) {
  const id = String(item.id || "");
  const m = id.match(/D(\d{3})/);
  const num = m ? Number(m[1]) : 0;
  // 精细还原 FIRST_OPEN_RECOVER (D201-D220) 的真实子阶段
  if (num >= 201 && num <= 205) return "approach";
  if (num >= 214 && num <= 216) return "longterm";
  if (num >= 206 && num <= 220) return "recover";
  // CONFLICT_BOUNDARY (D221-D230 冲突拆弹 -> conflict; D231-D240 硬边界止损 -> conflict)
  if (num >= 221 && num <= 240) return "conflict";
  return VALID_STAGES.has(item.stage) ? item.stage : "online";
}

function sqlStr(v) {
  return "'" + String(v ?? "").replace(/'/g, "''") + "'";
}
function cleanText(s) {
  return String(s || "")
    .trim()
    .replace(/^[「『“"'（(]+|[」』”"'）)]+$/g, "")
    .replace(/^(她|女生|妹子|男|我|回|回复)[：:]\s*/g, "")
    .replace(/[。．.]+$/g, "")
    .trim();
}
function bigrams(s) {
  const han = String(s || "").match(HAN_RE) || [];
  const out = new Set();
  for (let i = 0; i + 1 < han.length; i++) out.add(han[i] + han[i + 1]);
  return out;
}
function jaccard(a, b) {
  if (!a.size || !b.size) return 0;
  let inter = 0;
  for (const g of a) if (b.has(g)) inter++;
  return inter / (a.size + b.size - inter);
}
function execWrangler(wArgs, cwd = ROOT) {
  execFileSync(process.execPath, [WRANGLER_JS, ...wArgs], { cwd, env: WRANGLER_ENV, stdio: "inherit" });
}
function cfToken() {
  const txt = fs.readFileSync(WRANGLER_CFG, "utf8");
  const m = txt.match(/oauth_token\s*=\s*"([^"]+)"/);
  if (!m) throw new Error("未在 .wrangler-cfg 找到 oauth_token");
  return m[1].trim();
}
async function embedViaCloudflare(texts) {
  const tok = cfToken();
  const vecs = [];
  for (let i = 0; i < texts.length; i += 40) {
    const batch = texts.slice(i, i + 40);
    let data = null;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const r = await fetch(
          `https://api.cloudflare.com/client/v4/accounts/${CF_ACCOUNT_ID}/ai/run/@cf/baai/bge-m3`,
          {
            method: "POST",
            headers: { Authorization: `Bearer ${tok}`, "Content-Type": "application/json" },
            body: JSON.stringify({ text: batch }),
            signal: AbortSignal.timeout(30000),
          },
        );
        if (!r.ok) throw new Error(`CF AI ${r.status}`);
        const j = await r.json();
        data = j?.result?.data;
        if (Array.isArray(data) && data.length === batch.length) break;
      } catch (e) {
        if (attempt === 2) throw e;
        await new Promise((res) => setTimeout(res, 1500 * (attempt + 1)));
      }
    }
    for (const v of data) {
      let norm = 0;
      for (let k = 0; k < v.length; k++) norm += v[k] * v[k];
      norm = Math.sqrt(norm) || 1;
      vecs.push(v.map((x) => Math.round((x / norm) * 1e6) / 1e6));
    }
  }
  return vecs;
}

const rawGold = JSON.parse(fs.readFileSync(IN_FILE, "utf8"));
const pairsFile = path.join(ROOT, "data/distill/mikey_pairs.json");
const baseData = JSON.parse(fs.readFileSync(pairsFile, "utf8"));
const existing = Array.isArray(baseData.items) ? baseData.items : [];

let maxPairNum = 0;
const seenReplies = new Set();
const pairBgs = [];
for (const p of existing) {
  const m = String(p.id || "").match(/^MP(\d+)$/);
  if (m) maxPairNum = Math.max(maxPairNum, Number(m[1]));
  if (p.reply) seenReplies.add(cleanText(p.reply));
  pairBgs.push(bigrams(`${p.her || ""} ${p.reply || ""}`));
}

const scoreBuckets = { ">=86": 0, "82-85": 0, "80-81": 0, "78-79": 0 };
for (const x of rawGold) {
  const sc = Number(x.score || 0);
  if (sc >= 86) scoreBuckets[">=86"]++;
  else if (sc >= 82) scoreBuckets["82-85"]++;
  else if (sc >= 80) scoreBuckets["80-81"]++;
  else scoreBuckets["78-79"]++;
}

const rejected = [];
const fresh = [];
for (const item of rawGold) {
  if (Number(item.score || 0) < MIN_SCORE) continue;
  const her = cleanText(item.her).slice(0, 40);
  const reply = cleanText(item.reply).slice(0, 32);
  const tactic = cleanText(item.tactic).slice(0, 18) || "情绪拉扯";
  const angle = ANGLE_MAP[item.angle] || "推拉调侃";
  const stage = preciseStage(item);
  const blob = `${her} ${reply}`;

  if ([...her].length < 2 || [...reply].length < 4 || [...reply].length > 28 || her === reply) {
    rejected.push({ reason: "len", her, reply });
    continue;
  }
  if (SAFETY_BAN_RE.test(blob) || DIRTY_RE.test(reply)) {
    rejected.push({ reason: "dirty", her, reply });
    continue;
  }
  if (seenReplies.has(reply)) {
    rejected.push({ reason: "dup_reply", her, reply });
    continue;
  }
  const bg = bigrams(blob);
  if (pairBgs.some((b) => jaccard(bg, b) >= 0.62)) {
    rejected.push({ reason: "jaccard", her, reply });
    continue;
  }
  seenReplies.add(reply);
  pairBgs.push(bg);
  maxPairNum++;
  fresh.push({
    id: `MP${String(maxPairNum).padStart(4, "0")}`,
    her,
    reply,
    tactic,
    angle,
    stage,
    src: "mikey",
  });
}

const byStage = {};
const byAngle = {};
for (const p of fresh) {
  byStage[p.stage] = (byStage[p.stage] || 0) + 1;
  byAngle[p.angle] = (byAngle[p.angle] || 0) + 1;
}

console.log(`=== 蒸馏黄金对答终审净化（minScore=${MIN_SCORE}, dryRun=${DRY_RUN}）===`);
console.log("输入分数分布:", scoreBuckets);
console.log(`原有 mikey_pairs: ${existing.length} 条 | 通过终审新增: +${fresh.length} 条 -> 合并后: ${existing.length + fresh.length} 条`);
console.log("新增阶段分布:", byStage);
console.log("新增角度分布:", byAngle);
console.log(`终审剔除: ${rejected.length} 条`, rejected.slice(0, 8));
console.log("\n抽样 8 条待入库黄金对答:");
for (const p of fresh.filter((_, i) => i % Math.max(1, Math.floor(fresh.length / 8)) === 0).slice(0, 8)) {
  console.log(`  [${p.id}][${p.stage}][${p.angle}] 她「${p.her}」 -> 回「${p.reply}」（${p.tactic}）`);
}

if (DRY_RUN) {
  console.log("\n✅ --dry-run 完成，未写入本地快照或云端。");
  process.exit(0);
}
if (!fresh.length) {
  console.log("无新增条目，退出。");
  process.exit(0);
}

// 1. 写入本地 mikey_pairs.json 快照
const merged = [...existing, ...fresh];
fs.writeFileSync(pairsFile, JSON.stringify({ version: 1, count: merged.length, items: merged }, null, 2) + "\n", "utf8");
console.log(`\n✅ 已更新本地快照: ${pairsFile} (${merged.length} 条)`);

// 2. 写入远程 Cloudflare D1 banju-api (pair_items)
const sqlDir = path.join(ROOT, ".tmp/d1_distill_gold");
fs.mkdirSync(sqlDir, { recursive: true });
const sqlPath = path.join(sqlDir, "01_distill_pairs.sql");
fs.writeFileSync(
  sqlPath,
  fresh
    .map(
      (p) =>
        `INSERT OR REPLACE INTO pair_items(id,her,reply,tactic,angle,stage,src) VALUES(${sqlStr(p.id)},${sqlStr(p.her)},${sqlStr(p.reply)},${sqlStr(p.tactic)},${sqlStr(p.angle)},${sqlStr(p.stage)},${sqlStr(p.src)});`,
    )
    .join("\n") + "\n",
  "utf8",
);
console.log(`正在同步 ${fresh.length} 条黄金对答至远程 D1 banju-api (pair_items)...`);
execWrangler(["d1", "execute", "banju-api", "--remote", "--file", sqlPath], path.join(ROOT, "worker"));

// 3. 向量化并 Upsert 至 Cloudflare Vectorize banju-pairs
console.log(`正在通过 Cloudflare Workers AI (bge-m3) 向量化 ${fresh.length} 条对答...`);
const vecs = await embedViaCloudflare(fresh.map((p) => `女生发来：${p.her}`));
const ndPath = path.join(ROOT, ".tmp/distill_gold_pairs_upsert.ndjson");
fs.writeFileSync(
  ndPath,
  fresh
    .map((p, i) => JSON.stringify({ id: p.id, values: vecs[i], metadata: { stage: p.stage, src: p.src, angle: p.angle } }))
    .join("\n") + "\n",
  "utf8",
);
console.log("正在上传向量至 Cloudflare Vectorize banju-pairs...");
execWrangler(["vectorize", "upsert", "banju-pairs", "--file", ndPath, "--batch-size", "500"], path.join(ROOT, "worker"));

console.log(`\n🎉 云端入库全部完成！banju-pairs 总规模现已扩容至 ${merged.length} 条（本次 +${fresh.length} 条 Qwen3.5-9B v2 蒸馏黄金对答）！`);
