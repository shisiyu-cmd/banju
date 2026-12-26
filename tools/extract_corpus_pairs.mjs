#!/usr/bin/env node
/**
 * 从本地未充分榨干的高密度转写稿（Mikey 258篇 + 范公子 108篇 + Vision OCR 260份）中，
 * 按对话密度精选 Top 240 段实战片段，批量提炼高含金量的「她原话 → 真人口语回复」黄金对，
 * 经严格去噪与去重后，产出 data/distill/corpus_expanded_pairs.json，
 * 合并进 data/distill/mikey_pairs.json，并用 Workers AI bge-m3 生成向量增量 upsert 到 Cloudflare Vectorize `banju-pairs`。
 *
 * 用法：
 *   node tools/extract_corpus_pairs.mjs [--limit 240] [--upsert]
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const WS = path.dirname(ROOT);
const OUT_EXPANDED = path.join(ROOT, "data", "distill", "corpus_expanded_pairs.json");
const MIK_PAIRS = path.join(ROOT, "data", "distill", "mikey_pairs.json");
const OUT_NDJSON = path.join(ROOT, ".tmp", "pairs_expanded_vectorize.ndjson");
const WRANGLER_CFG = path.join(ROOT, ".wrangler-cfg", ".wrangler", "config", "default.toml");
const CF_ACCOUNT_ID = process.env.CLOUDFLARE_ACCOUNT_ID || "YOUR_CLOUDFLARE_ACCOUNT_ID";
const RELAY_URL = "https://banju.example.com/relay/api/relay";
const sec = fs.readFileSync(path.join(ROOT, "deploy", "SECRETS.local.md"), "utf8");
const skMatch = sec.match(/Worker SEARCH_KEY[\s\S]*?([A-Za-z0-9_-]{24,})/);
if (!skMatch) throw new Error("SEARCH_KEY not found in deploy/SECRETS.local.md");
const DEMO_KEY = skMatch[1].trim();
console.log("Extractor backend: banju-relay arbiter pool (5000/day, auto Groq->Ark failover)");

const LIMIT = (() => {
  const idx = process.argv.indexOf("--limit");
  return idx >= 0 && process.argv[idx + 1] ? Number(process.argv[idx + 1]) : 240;
})();
const OFFSET = (() => {
  const idx = process.argv.indexOf("--offset");
  return idx >= 0 && process.argv[idx + 1] ? Number(process.argv[idx + 1]) : 0;
})();
const DO_UPSERT = process.argv.includes("--upsert");

const DIALOGUE_CUE_RE = /(她说|女生说|妹子说|她回|她问|我说|我就说|你可以说|直接回|怎么回|回她|案例|聊天记录|搭讪|开场白|邀约|约出来|带回家|去我家|去你家|酒店|废物测试|服从|推拉|挽回|冷战|吵架|吃醋)/g;
const HAN_RE = /[\u4e00-\u9fff]/g;
const COACH_META_RE = /(不要怕|保持|先做|策略|原则|框架|展示面|增加分母|加三个|提升|严禁|切忌|避免|判断|筛选|营造|完成|测试|换鞋|洗手间|空调口|调暗灯光|传递|一致性|私密空间|高价值|需求感|价值展示|服从测试|合理化|废物测试|ASD|提供情绪价值|建立舒适感)/;
const SAFETY_BAN_RE = /(强行|骗进|灌醉|下药|拉长线|转钱|要钱|骗财|骗色|自杀|跳楼|强迫|迷药|偷拍|未成年)/;
const NOT_SPEECH_HER_RE = /(?:^(?:当|在|想|帮|准备|约会|进入|线上|线下|刚加|很久|回复后|谈条件|借前任|宣称|临时|建议改天|吐槽|对方|女生|妹子|她|如果|假设)|(?:时|后|前)$)/;
const VALID_STAGES = new Set(["online", "connect", "offline", "close", "td", "approach", "conflict", "recover", "longterm"]);
const VALID_ANGLES = new Set(["推拉调侃", "高框架松弛", "顺势推进"]);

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
function cleanSpeech(s) {
  return String(s || "")
    .trim()
    .replace(/^[「『“"'（(]+|[」』”"'）)]+$/g, "")
    .replace(/^(她|女生|妹子|男|我|回|回复)[：:]\s*/g, "")
    .replace(/[。．.~～]+$/g, "")
    .trim();
}

function collectChunks() {
  const buckets = { mikey_transcript: [], mikey_vision: [], fan_transcript: [] };
  const scanTxt = (dir, bucketKey) => {
    if (!fs.existsSync(dir)) return;
    for (const f of fs.readdirSync(dir).filter((x) => x.endsWith(".txt"))) {
      const raw = fs.readFileSync(path.join(dir, f), "utf8").replace(/\s+/g, " ").trim();
      if (raw.length < 250) continue;
      for (let i = 0; i < raw.length; i += 2200) {
        const seg = raw.slice(i, i + 2500);
        const hits = (seg.match(DIALOGUE_CUE_RE) || []).length;
        if (hits >= 5) {
          buckets[bucketKey].push({ bucket: bucketKey, src: bucketKey.startsWith("mikey") ? "mikey" : "fan", file: f, hits, text: seg });
        }
      }
    }
  };
  scanTxt(path.join(WS, "bot", "data", "transcripts"), "mikey_transcript");
  scanTxt(path.join(WS, "bot", "data", "fangongzi_transcripts"), "fan_transcript");

  const visDir = path.join(WS, "bot", "data", "vision");
  if (fs.existsSync(visDir)) {
    for (const f of fs.readdirSync(visDir).filter((x) => x.endsWith(".json"))) {
      try {
        const j = JSON.parse(fs.readFileSync(path.join(visDir, f), "utf8"));
        const txt = (j.chunks || []).map((c) => c.text || "").join("\n").trim();
        const hits = (txt.match(DIALOGUE_CUE_RE) || []).length;
        if (txt.length >= 250 && hits >= 3) {
          buckets.mikey_vision.push({ bucket: "mikey_vision", src: "mikey", file: `${f}(${j.title || ""})`, hits, text: txt.slice(0, 2600) });
        }
      } catch {}
    }
  }

  for (const k of Object.keys(buckets)) buckets[k].sort((a, b) => b.hits - a.hits);
  // Stratified selection with --offset support so multiple passes scan fresh slices
  const nM = Math.round(LIMIT * 0.52);
  const nV = Math.round(LIMIT * 0.16);
  const nF = Math.max(0, LIMIT - nM - nV);
  const oM = Math.round(OFFSET * 0.52);
  const oV = Math.round(OFFSET * 0.16);
  const oF = Math.max(0, OFFSET - oM - oV);
  const picked = [
    ...buckets.mikey_transcript.slice(oM, oM + nM),
    ...buckets.mikey_vision.slice(oV, oV + nV),
    ...buckets.fan_transcript.slice(oF, oF + nF),
  ];
  console.log(`Selected ${picked.length} chunks (offset=${OFFSET}): mikey_tx=${buckets.mikey_transcript.slice(oM, oM + nM).length}, mikey_vis=${buckets.mikey_vision.slice(oV, oV + nV).length}, fan_tx=${buckets.fan_transcript.slice(oF, oF + nF).length}`);
  return picked;
}

const EXTRACT_SYS = `你是顶级中文恋爱实战对话提炼专家。从语音转写稿或屏幕 OCR 片段中，提炼**真实出现过的、高质量的男女对话范例**（她说的原话 → 男生高情商自然口语回复）。
严格要求：
1. 严格纠正语音同音错别字（不能留生僻错词），只保留自然顺口的真实中文口语，绝不颠倒男女角色（her 一定是女生说，reply 一定是男生说），绝不带教学黑话、绝不带括号解释。
2. 每条回复必须带情绪张力、幽默反差、高框架松弛或顺势推进，**严禁平淡白开水、严禁跪舔、严禁说教、严禁违背双方自愿底线的内容**。
3. her 必须是女生真实说出的话（4-30字），不能写成场景描述（如“当女生拒绝时”不行）；reply 必须是男生直接能说出口的话（4-32字）。
4. 覆盖全部实战阶段：online（网聊拉扯）、connect（刚认识破冰）、offline（线下约会）、close（邀约收尾）、td（双方自愿前提下的私密转场与矜持降压）、approach（搭讪开场）、conflict（吵架吃醋冲突）、recover（挽回破冰）、longterm（长期相处）。
5. 如果该片段全是纯理论没有具体对话案例，返回 []。精选最多 3 组最精华、最真实的对话对。
严格只输出紧凑单行 JSON 数组，禁止解释或 Markdown：
[{"her":"女生原话","reply":"男生口语回复","tactic":"4-10字招式","angle":"推拉调侃|高框架松弛|顺势推进","stage":"online|connect|offline|close|td|approach|conflict|recover|longterm"}]`;

const errStats = {};
async function extractFromChunk(chunk) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 22000);
    try {
      const res = await fetch(RELAY_URL, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-banju-demo-key": DEMO_KEY,
          "x-banju-tier": "arbiter",
          "x-banju-round": `ext-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        },
        body: JSON.stringify({
          temperature: 0.2,
          max_tokens: 260,
          messages: [
            { role: "system", content: EXTRACT_SYS },
            { role: "user", content: `来源：${chunk.file}\n内容：\n${chunk.text}` },
          ],
        }),
        signal: ctrl.signal,
      });
      if (!res.ok) {
        const k = `http_${res.status}`;
        errStats[k] = (errStats[k] || 0) + 1;
        if (attempt === 0 && (res.status === 429 || res.status >= 500)) {
          await new Promise((r) => setTimeout(r, 1000));
          continue;
        }
        return [];
      }
      const j = await res.json().catch(() => null);
      const raw = String(j?.choices?.[0]?.message?.content || "")
        .replace(/<think>[\s\S]*?<\/think>/gi, "")
        .trim();
      const s = raw.indexOf("[");
      const e = raw.lastIndexOf("]");
      if (s < 0 || e <= s) {
        errStats.no_json = (errStats.no_json || 0) + 1;
        return [];
      }
      const arr = JSON.parse(raw.slice(s, e + 1));
      if (!Array.isArray(arr)) return [];
      return arr.map((it) => ({ ...it, src: chunk.src }));
    } catch (e) {
      const k = e?.name || "err";
      errStats[k] = (errStats[k] || 0) + 1;
      if (attempt === 0) await new Promise((r) => setTimeout(r, 800));
    } finally {
      clearTimeout(timer);
    }
  }
  return [];
}

async function runPool(items, conc, fn) {
  const out = new Array(items.length);
  let idx = 0;
  let done = 0;
  async function worker() {
    while (idx < items.length) {
      const i = idx++;
      out[i] = await fn(items[i], i);
      done++;
      if (done % 30 === 0 || done === items.length) {
        console.log(`  progress: ${done}/${items.length}`);
      }
    }
  }
  await Promise.all(Array.from({ length: conc }, () => worker()));
  return out;
}

async function embedViaCloudflare(texts) {
  const cfg = fs.readFileSync(WRANGLER_CFG, "utf8");
  const tok = cfg.match(/oauth_token\s*=\s*"([^"]+)"/)?.[1];
  if (!tok) throw new Error("wrangler oauth_token not found");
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
    console.log(`  embedded ${Math.min(i + 40, texts.length)}/${texts.length}`);
  }
  return vecs;
}

// === MAIN ===
const existing = JSON.parse(fs.readFileSync(MIK_PAIRS, "utf8"));
const baseItems = Array.isArray(existing.items) ? existing.items : [];
const keptBgs = baseItems.map((x) => bigrams(`${x.her} ${x.reply}`));
const seenReplies = new Set(baseItems.map((x) => cleanSpeech(x.reply)));
const seenHers = new Set(baseItems.map((x) => cleanSpeech(x.her)));

console.log(`Existing mikey_pairs.json baseline: ${baseItems.length} items`);
const chunks = collectChunks();
console.log(`Extracting dialogue pairs with 6 concurrent workers...`);
const rawBatches = await runPool(chunks, 6, extractFromChunk);
const rawAll = rawBatches.flat();
console.log(`Raw extracted candidates: ${rawAll.length} | errStats: ${JSON.stringify(errStats)}`);

const fresh = [];
let dropReasons = { len: 0, meta: 0, safety: 0, notSpeech: 0, dup: 0 };
for (const it of rawAll) {
  const her = cleanSpeech(it.her);
  const reply = cleanSpeech(it.reply);
  const tactic = String(it.tactic || "").trim().slice(0, 20) || "情绪拉扯推进";
  const stage = VALID_STAGES.has(it.stage) ? it.stage : "online";
  const angle = VALID_ANGLES.has(it.angle) ? it.angle : "推拉调侃";
  const src = it.src === "fan" ? "fan" : "mikey";

  const herLen = [...her].length;
  const repLen = [...reply].length;
  if (herLen < 3 || herLen > 36 || repLen < 4 || repLen > 38) { dropReasons.len++; continue; }
  if (COACH_META_RE.test(reply) || COACH_META_RE.test(her)) { dropReasons.meta++; continue; }
  if (SAFETY_BAN_RE.test(`${her} ${reply}`)) { dropReasons.safety++; continue; }
  if (NOT_SPEECH_HER_RE.test(her)) { dropReasons.notSpeech++; continue; }
  if (seenReplies.has(reply)) { dropReasons.dup++; continue; }

  const bg = bigrams(`${her} ${reply}`);
  if (keptBgs.some((k) => jaccard(bg, k) >= 0.56)) { dropReasons.dup++; continue; }

  seenReplies.add(reply);
  seenHers.add(her);
  keptBgs.push(bg);
  fresh.push({ her, reply, tactic, angle, stage, src });
}

console.log(`Quality-filtered fresh pairs: ${fresh.length} | drops: ${JSON.stringify(dropReasons)}`);
const stageDist = {};
const srcDist = {};
for (const p of fresh) {
  stageDist[p.stage] = (stageDist[p.stage] || 0) + 1;
  srcDist[p.src] = (srcDist[p.src] || 0) + 1;
}
console.log(`Fresh stage dist:`, JSON.stringify(stageDist));
console.log(`Fresh src dist:`, JSON.stringify(srcDist));

fs.writeFileSync(
  OUT_EXPANDED,
  JSON.stringify({ version: 1, source: "transcripts+vision批量提炼(v3.45.7)", count: fresh.length, items: fresh }, null, 2),
  "utf8",
);

// Merge preserving MP0001..MP{baseItems.length} intact and appending fresh items
const merged = [...baseItems];
let nextNum = baseItems.length + 1;
const appended = [];
for (const p of fresh) {
  const item = { ...p, id: `MP${String(nextNum++).padStart(4, "0")}` };
  merged.push(item);
  appended.push(item);
}
fs.writeFileSync(
  MIK_PAIRS,
  JSON.stringify({ version: 1, count: merged.length, items: merged }, null, 2),
  "utf8",
);
console.log(`Merged mikey_pairs.json: ${baseItems.length} -> ${merged.length} (+${appended.length})`);

if (DO_UPSERT && appended.length) {
  console.log(`Embedding ${appended.length} newly added pairs via Cloudflare Workers AI @cf/baai/bge-m3...`);
  const texts = appended.map((p) => `女生发来：${p.her}`);
  const vecs = await embedViaCloudflare(texts);
  fs.mkdirSync(path.dirname(OUT_NDJSON), { recursive: true });
  const lines = appended.map((p, i) =>
    JSON.stringify({
      id: p.id,
      values: vecs[i],
      metadata: { stage: p.stage, src: p.src, angle: p.angle },
    }),
  );
  fs.writeFileSync(OUT_NDJSON, lines.join("\n") + "\n", "utf8");
  console.log(`Wrote ${lines.length} vectors to ${OUT_NDJSON}; upserting to banju-pairs...`);

  const wranglerJs = path.join(ROOT, "node_modules", "wrangler", "bin", "wrangler.js");
  const env = {
    ...process.env,
    XDG_CONFIG_HOME: path.join(ROOT, ".wrangler-cfg"),
    CLOUDFLARE_ACCOUNT_ID: CF_ACCOUNT_ID,
    TEMP: path.join(ROOT, ".tmp", "tmp"),
    TMP: path.join(ROOT, ".tmp", "tmp"),
  };
  execFileSync(process.execPath, [wranglerJs, "vectorize", "upsert", "banju-pairs", "--file", OUT_NDJSON, "--batch-size", "500"], {
    cwd: ROOT,
    env,
    stdio: "inherit",
  });
  execFileSync(process.execPath, [wranglerJs, "vectorize", "info", "banju-pairs"], {
    cwd: ROOT,
    env,
    stdio: "inherit",
  });
}
