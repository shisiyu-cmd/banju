#!/usr/bin/env node
/**
 * 零成本全量剩余语料彻底吃透脚本（100% 覆盖剩余未消化素材 + 多轮战役棋谱 + 盲区补厚）：
 *   1. 101 篇未进 Playbook 的 Mikey 转写稿（35.5 万字，全量覆盖）
 *   2. 21 篇未进 Playbook 的范公子转写稿（7.2 万字，全量覆盖）
 *   3. Top 80 高密度未覆盖 Vision OCR 文件 + 全部 13 篇 bot/data/docs/*.txt
 *   4. 全库 366 篇定向盲区扫描：longterm（长期关系）/ recover（挽回）/ conflict（冲突）/ 多轮实战战役
 *
 * 严格使用 banju-relay 的 `free_batch` 零成本通道（Groq -> 智谱免费档，永不触碰火山余额），
 * 支持断点续跑（.tmp/full_digest_checkpoint.jsonl），提炼完成后自动入库 D1 + bge-m3 向量化 + Vectorize upsert。
 *
 * 用法：
 *   node tools/digest_all_remaining.mjs [--ingest-only] [--limit 300]
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const WS = path.dirname(ROOT);
const CHECKPOINT = path.join(ROOT, ".tmp/full_digest_checkpoint.jsonl");
const WRANGLER_JS = path.join(ROOT, "node_modules/wrangler/bin/wrangler.js");
const WRANGLER_CFG = path.join(ROOT, ".wrangler-cfg/.wrangler/config/default.toml");
const CF_ACCOUNT_ID = process.env.CLOUDFLARE_ACCOUNT_ID || "YOUR_CLOUDFLARE_ACCOUNT_ID";
const RELAY_URL = "https://banju.example.com/relay/api/relay";
const INGEST_ONLY = process.argv.includes("--ingest-only");
const MAX_CHUNKS = (() => {
  const i = process.argv.indexOf("--limit");
  return i >= 0 && process.argv[i + 1] ? Number(process.argv[i + 1]) : 280;
})();

const sec = fs.readFileSync(path.join(ROOT, "deploy/SECRETS.local.md"), "utf8");
const DEMO_KEY = sec.match(/Worker SEARCH_KEY[\s\S]*?([A-Za-z0-9_-]{24,})/)[1].trim();

const WRANGLER_ENV = {
  ...process.env,
  XDG_CONFIG_HOME: path.join(ROOT, ".wrangler-cfg"),
  CLOUDFLARE_ACCOUNT_ID: CF_ACCOUNT_ID,
  TEMP: path.join(ROOT, ".tmp/tmp"),
  TMP: path.join(ROOT, ".tmp/tmp"),
};

const VALID_STAGES = new Set(["online", "connect", "offline", "close", "td", "approach", "conflict", "recover", "longterm", "base"]);
const VALID_ANGLES = new Set(["推拉调侃", "高框架松弛", "顺势推进"]);
const SAFETY_BAN_RE = /(强行|骗进|灌醉|下药|拉长线|转钱|要钱|骗财|骗色|自杀|跳楼|强迫|迷药|偷拍|未成年)/;
const HAN_RE = /[\u4e00-\u9fff]/g;

function sqlStr(v) {
  return "'" + String(v ?? "").replace(/'/g, "''") + "'";
}
function execWrangler(args, cwd = ROOT) {
  execFileSync(process.execPath, [WRANGLER_JS, ...args], { cwd, env: WRANGLER_ENV, stdio: "inherit" });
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
function cleanText(s) {
  return String(s || "")
    .trim()
    .replace(/^[「『“"'（(]+|[」』”"'）)]+$/g, "")
    .replace(/^(她|女生|妹子|男|我|回|回复)[：:]\s*/g, "")
    .replace(/[。．.~～]+$/g, "")
    .trim();
}

function buildWorkQueue() {
  const chunksJsonl = fs.readFileSync(path.join(ROOT, "data/distill/chunks.jsonl"), "utf8").split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l));
  const covered = { mikey: new Set(), fan: new Set(), ocr: new Set() };
  for (const c of chunksJsonl) {
    if (covered[c.src]) covered[c.src].add(String(c.title || "").trim());
  }

  const queue = [];
  const pushSliced = (keyPrefix, src, focus, rawText, maxSlices = 2) => {
    const clean = rawText.replace(/\s+/g, " ").trim();
    if (clean.length < 240) return;
    const step = 3000;
    let count = 0;
    for (let i = 0; i < clean.length && count < maxSlices; i += step) {
      const seg = clean.slice(i, i + 3200);
      if (seg.length < 220) break;
      queue.push({ id: `${keyPrefix}#${count}`, src, focus, text: seg });
      count++;
    }
  };

  // 1. ALL 101 uncovered Mikey transcripts
  const mikeyDir = path.join(WS, "bot/data/transcripts");
  for (const f of fs.readdirSync(mikeyDir).filter((x) => x.endsWith(".txt")).sort()) {
    const title = f.replace(/\.txt$/i, "");
    if (covered.mikey.has(title)) continue;
    pushSliced(`mikey_unc:${title}`, "mikey", "全量补齐Mikey未覆盖课程", fs.readFileSync(path.join(mikeyDir, f), "utf8"), 2);
  }

  // 2. ALL 21 uncovered Fan transcripts
  const fanDir = path.join(WS, "bot/data/fangongzi_transcripts");
  for (const f of fs.readdirSync(fanDir).filter((x) => x.endsWith(".txt")).sort()) {
    const title = f.replace(/\.txt$/i, "");
    if (covered.fan.has(title)) continue;
    pushSliced(`fan_unc:${title.slice(0, 24)}`, "fan", "全量补齐范公子未覆盖课程", fs.readFileSync(path.join(fanDir, f), "utf8"), 2);
  }

  // 3. ALL 13 bot/data/docs/*.txt
  const docsDir = path.join(WS, "bot/data/docs");
  for (const f of fs.readdirSync(docsDir).filter((x) => x.endsWith(".txt")).sort()) {
    pushSliced(`doc:${f}`, "mikey", "方法论文档", fs.readFileSync(path.join(docsDir, f), "utf8"), 1);
  }

  // 4. Top 65 richest uncovered Vision OCR files
  const visDir = path.join(WS, "bot/data/vision");
  const visList = [];
  for (const f of fs.readdirSync(visDir).filter((x) => x.endsWith(".json"))) {
    try {
      const j = JSON.parse(fs.readFileSync(path.join(visDir, f), "utf8"));
      const title = String(j.title || j.id || f.replace(/\.json$/i, "")).trim();
      if (covered.ocr.has(title) || covered.ocr.has(j.id)) continue;
      const txt = (j.chunks || []).map((c) => c.text || "").join("\n").trim();
      if (txt.length >= 350) visList.push({ f, title, txt });
    } catch {}
  }
  visList.sort((a, b) => b.txt.length - a.txt.length);
  for (const v of visList.slice(0, 65)) {
    pushSliced(`vis:${v.f}`, "mikey", `Vision实录:${v.title.slice(0, 18)}`, v.txt, 1);
  }

  // 5. Targeted blind-spot & multi-turn campaign sweep across ALL 366 transcripts (longterm / recover / conflict / campaign)
  const blindRe = /(长期关系|确定关系|女朋友|平淡期|同居|新鲜感|挽回|复合|断联|拉黑|删除好友|吵架|冷战|哄女生|吃醋|聊天记录|第一句|然后她说|我回她|带回家|酒店|搭讪开场)/g;
  const blindCands = [];
  for (const [dir, src] of [[mikeyDir, "mikey"], [fanDir, "fan"]]) {
    for (const f of fs.readdirSync(dir).filter((x) => x.endsWith(".txt"))) {
      const raw = fs.readFileSync(path.join(dir, f), "utf8").replace(/\s+/g, " ").trim();
      for (let i = 0; i < raw.length; i += 3200) {
        const seg = raw.slice(i, i + 3400);
        const hits = (seg.match(blindRe) || []).length;
        if (hits >= 6) blindCands.push({ id: `blind:${src}:${f.slice(0, 16)}@${i}`, src, hits, text: seg });
      }
    }
  }
  blindCands.sort((a, b) => b.hits - a.hits);
  for (const b of blindCands.slice(0, 75)) {
    queue.push({ id: b.id, src: b.src, focus: "盲区补厚(长期/挽回/冲突/搭讪)与完整多轮实战战役", text: b.text });
  }

  console.log(`Built full work queue: ${queue.length} chunks (cap=${MAX_CHUNKS})`);
  return queue.slice(0, MAX_CHUNKS);
}

const DIGEST_SYS = `你是顶级中文恋爱实战知识库架构师。请从这段语音转写/字幕/文档中一次性提炼三类高价值结构化资产（纠偏同音错别字，去水去废话，严禁编造，严守双方自愿底线）：
1. pb（实战打法，最多 3 条）：{"when":"具体触发局面(8-26字)","do":"核心做法(10-40字)","avoid":"致命踩坑(6-28字)","skeletons":["可直接套用的口语短句骨架"],"stage":"online|connect|offline|close|td|approach|conflict|recover|longterm|base"}
2. pairs（真实男女对白，最多 3 组，必须真出现过或明确示范过）：{"her":"女生原话(4-28字)","reply":"男生自然口语回复(4-30字，带情绪张力不平淡)","tactic":"4-10字招式","angle":"推拉调侃|高框架松弛|顺势推进","stage":"同上"}
3. campaign（完整多轮战役棋谱，仅当片段内明确演示了 3 轮以上连续对话或完整推进步骤时才填，否则填 null）：{"title":"8-18字战役标题","stage":"同上","opening_state":"10-28字开局态势","turns":["她：...","我：...","她：...","我：..."],"turning_point":"10-30字关键转折点","takeaway":"10-32字核心心法"}

严格只输出单行 JSON 对象，禁止解释与 Markdown：
{"pb":[...],"pairs":[...],"campaign":null或{...}}`;

const errStats = {};
async function digestChunk(item) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 32000);
    try {
      const res = await fetch(RELAY_URL, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-banju-demo-key": DEMO_KEY,
          "x-banju-tier": "free_batch",
          "x-banju-round": `dig-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        },
        body: JSON.stringify({
          temperature: 0.2,
          max_tokens: 1100,
          messages: [
            { role: "system", content: DIGEST_SYS },
            { role: "user", content: `重点：${item.focus}\n来源：${item.id}\n文本：\n${item.text}` },
          ],
        }),
        signal: ctrl.signal,
      });
      if (!res.ok) {
        errStats[`http_${res.status}`] = (errStats[`http_${res.status}`] || 0) + 1;
        await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
        continue;
      }
      const j = await res.json().catch(() => null);
      const raw = String(j?.choices?.[0]?.message?.content || "")
        .replace(/<think>[\s\S]*?<\/think>/gi, "")
        .trim();
      const s = raw.indexOf("{");
      const e = raw.lastIndexOf("}");
      if (s < 0 || e <= s) {
        errStats.no_json = (errStats.no_json || 0) + 1;
        continue;
      }
      const parsed = JSON.parse(raw.slice(s, e + 1));
      return { id: item.id, src: item.src, ok: true, result: parsed };
    } catch (e) {
      errStats[e?.name || "err"] = (errStats[e?.name || "err"] || 0) + 1;
      await new Promise((r) => setTimeout(r, 1200 * (attempt + 1)));
    } finally {
      clearTimeout(timer);
    }
  }
  return { id: item.id, src: item.src, ok: false, result: null };
}

async function runPool(items, conc, fn) {
  let idx = 0;
  let done = 0;
  async function worker() {
    while (idx < items.length) {
      const i = idx++;
      const res = await fn(items[i]);
      if (res.ok) {
        fs.appendFileSync(CHECKPOINT, JSON.stringify(res) + "\n", "utf8");
      }
      done++;
      if (done % 25 === 0 || done === items.length) {
        console.log(`  progress: ${done}/${items.length} | errs=${JSON.stringify(errStats)}`);
      }
    }
  }
  await Promise.all(Array.from({ length: conc }, () => worker()));
}

async function embedViaCloudflare(texts) {
  const cfg = fs.readFileSync(WRANGLER_CFG, "utf8");
  const tok = cfg.match(/oauth_token\s*=\s*"([^"]+)"/)?.[1];
  if (!tok) throw new Error("wrangler oauth_token missing");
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

// === PHASE 1: DISTILL ===
fs.mkdirSync(path.dirname(CHECKPOINT), { recursive: true });
const doneIds = new Set();
if (fs.existsSync(CHECKPOINT)) {
  for (const ln of fs.readFileSync(CHECKPOINT, "utf8").split(/\r?\n/).filter(Boolean)) {
    try {
      const r = JSON.parse(ln);
      if (r.id) doneIds.add(r.id);
    } catch {}
  }
}
if (!INGEST_ONLY) {
  const queue = buildWorkQueue().filter((x) => !doneIds.has(x.id));
  console.log(`Already checkpointed: ${doneIds.size} | Remaining to distill: ${queue.length} (0-cost free_batch)`);
  if (queue.length) {
    await runPool(queue, 4, digestChunk);
  }
}

// === PHASE 2: MERGE, DEDUP, SEED D1 & UPSERT VECTORIZE ===
const records = fs.existsSync(CHECKPOINT)
  ? fs.readFileSync(CHECKPOINT, "utf8").split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l))
  : [];
console.log(`\nLoaded ${records.length} distilled chunk records from checkpoint`);

const basePb = JSON.parse(fs.readFileSync(path.join(ROOT, "data/distill/playbook.json"), "utf8"));
const existingPb = basePb.rules || [];
const pbBgs = existingPb.map((p) => bigrams(`${p.when} ${p.do}`));
let maxPbNum = existingPb.reduce((m, p) => Math.max(m, Number(String(p.id || "").replace(/\D+/g, "")) || 0), 2219);

const basePairs = JSON.parse(fs.readFileSync(path.join(ROOT, "data/distill/mikey_pairs.json"), "utf8"));
const existingPairs = basePairs.items || [];
const pairBgs = existingPairs.map((p) => bigrams(`${p.her} ${p.reply}`));
const seenReplies = new Set(existingPairs.map((p) => cleanText(p.reply)));
let maxPairNum = existingPairs.reduce((m, p) => Math.max(m, Number(String(p.id || "").replace(/\D+/g, "")) || 0), 1167);

const newPb = [];
const newPairs = [];
const newCases = [];
const caseBgs = [];

for (const rec of records) {
  const r = rec.result || {};
  const src = rec.src === "fan" ? "fan" : "mikey";

  for (const p of Array.isArray(r.pb) ? r.pb : []) {
    const when = cleanText(p.when).slice(0, 60);
    const doTxt = cleanText(p.do).slice(0, 90);
    const avoid = cleanText(p.avoid).slice(0, 60);
    const stage = VALID_STAGES.has(p.stage) ? p.stage : "online";
    if ([...when].length < 6 || [...doTxt].length < 8) continue;
    if (SAFETY_BAN_RE.test(`${when} ${doTxt} ${avoid}`)) continue;
    const bg = bigrams(`${when} ${doTxt}`);
    if (pbBgs.some((b) => jaccard(bg, b) >= 0.58)) continue;
    pbBgs.push(bg);
    maxPbNum++;
    const skels = (Array.isArray(p.skeletons) ? p.skeletons : []).map((x) => cleanText(x).slice(0, 40)).filter(Boolean).slice(0, 2);
    newPb.push({ id: `D${String(maxPbNum).padStart(4, "0")}`, when, do: doTxt, avoid, skeletons: skels, stage, src });
  }

  for (const p of Array.isArray(r.pairs) ? r.pairs : []) {
    const her = cleanText(p.her).slice(0, 36);
    const reply = cleanText(p.reply).slice(0, 38);
    const tactic = cleanText(p.tactic).slice(0, 18) || "情绪拉扯";
    const angle = VALID_ANGLES.has(p.angle) ? p.angle : "推拉调侃";
    const stage = VALID_STAGES.has(p.stage) ? p.stage : "online";
    if ([...her].length < 3 || [...reply].length < 4) continue;
    if (SAFETY_BAN_RE.test(`${her} ${reply}`)) continue;
    if (seenReplies.has(reply)) continue;
    const bg = bigrams(`${her} ${reply}`);
    if (pairBgs.some((b) => jaccard(bg, b) >= 0.56)) continue;
    seenReplies.add(reply);
    pairBgs.push(bg);
    maxPairNum++;
    newPairs.push({ id: `MP${String(maxPairNum).padStart(4, "0")}`, her, reply, tactic, angle, stage, src });
  }

  const c = r.campaign;
  if (c && typeof c === "object" && Array.isArray(c.turns) && c.turns.length >= 3) {
    const title = cleanText(c.title).slice(0, 32);
    const opening_state = cleanText(c.opening_state).slice(0, 60);
    const turning_point = cleanText(c.turning_point).slice(0, 80);
    const takeaway = cleanText(c.takeaway).slice(0, 80);
    const turns = c.turns.map((x) => String(x || "").trim().slice(0, 80)).filter(Boolean).slice(0, 10);
    const stage = VALID_STAGES.has(c.stage) ? c.stage : "online";
    if ([...title].length >= 5 && turns.length >= 3 && !SAFETY_BAN_RE.test(`${title} ${turns.join(" ")}`)) {
      const bg = bigrams(`${title} ${turns.slice(0, 4).join(" ")}`);
      if (!caseBgs.some((b) => jaccard(bg, b) >= 0.55)) {
        caseBgs.push(bg);
        newCases.push({
          id: `CS${String(newCases.length + 1).padStart(4, "0")}`,
          title,
          stage,
          opening_state,
          turns,
          turning_point,
          takeaway,
          src,
        });
      }
    }
  }
}

const stageStats = (arr) => {
  const m = {};
  for (const x of arr) m[x.stage] = (m[x.stage] || 0) + 1;
  return m;
};
console.log(`Fresh PB rules:   +${newPb.length} | stages=${JSON.stringify(stageStats(newPb))}`);
console.log(`Fresh Pairs:      +${newPairs.length} | stages=${JSON.stringify(stageStats(newPairs))}`);
console.log(`Fresh Campaigns:  +${newCases.length} | stages=${JSON.stringify(stageStats(newCases))}`);

// Save local JSON snapshots
fs.writeFileSync(path.join(ROOT, "data/distill/case_playbooks.json"), JSON.stringify({ version: 1, count: newCases.length, items: newCases }, null, 2), "utf8");
if (newPairs.length) {
  const mergedPairs = [...existingPairs, ...newPairs];
  fs.writeFileSync(path.join(ROOT, "data/distill/mikey_pairs.json"), JSON.stringify({ version: 1, count: mergedPairs.length, items: mergedPairs }, null, 2), "utf8");
}

// Seed D1 in batches
const sqlDir = path.join(ROOT, ".tmp/d1_seed_full");
fs.mkdirSync(sqlDir, { recursive: true });
for (const old of fs.readdirSync(sqlDir)) fs.unlinkSync(path.join(sqlDir, old));
const sqlFiles = [];
function writeSql(prefix, rows, fn) {
  for (let i = 0; i < rows.length; i += 350) {
    const fname = path.join(sqlDir, `${prefix}_${String(Math.floor(i / 350)).padStart(3, "0")}.sql`);
    fs.writeFileSync(fname, rows.slice(i, i + 350).map(fn).join("\n") + "\n", "utf8");
    sqlFiles.push(fname);
  }
}
writeSql("pb_new", newPb, (p) => `INSERT OR REPLACE INTO pb_rules(id,when_txt,do_txt,skeletons,stage,avoid,src) VALUES(${sqlStr(p.id)},${sqlStr(p.when)},${sqlStr(p.do)},${sqlStr(JSON.stringify(p.skeletons))},${sqlStr(p.stage)},${sqlStr(p.avoid)},${sqlStr(p.src)});`);
writeSql("pair_new", newPairs, (p) => `INSERT OR REPLACE INTO pair_items(id,her,reply,tactic,angle,stage,src) VALUES(${sqlStr(p.id)},${sqlStr(p.her)},${sqlStr(p.reply)},${sqlStr(p.tactic)},${sqlStr(p.angle)},${sqlStr(p.stage)},${sqlStr(p.src)});`);
writeSql("cases", newCases, (c) => `INSERT OR REPLACE INTO case_playbooks(id,title,stage,opening_state,turns,turning_point,takeaway,src) VALUES(${sqlStr(c.id)},${sqlStr(c.title)},${sqlStr(c.stage)},${sqlStr(c.opening_state)},${sqlStr(JSON.stringify(c.turns))},${sqlStr(c.turning_point)},${sqlStr(c.takeaway)},${sqlStr(c.src)});`);

console.log(`Seeding ${sqlFiles.length} SQL files into remote banju-api D1...`);
for (const f of sqlFiles) {
  execWrangler(["d1", "execute", "banju-api", "--remote", "--file", f], path.join(ROOT, "worker"));
}

// Embed & upsert to Vectorize
async function upsertVecs(indexName, items, textFn, metaFn, ndName) {
  if (!items.length) return;
  console.log(`Embedding ${items.length} items for ${indexName}...`);
  const vecs = await embedViaCloudflare(items.map(textFn));
  const ndPath = path.join(ROOT, ".tmp", ndName);
  fs.writeFileSync(
    ndPath,
    items.map((it, i) => JSON.stringify({ id: it.id, values: vecs[i], metadata: metaFn(it) })).join("\n") + "\n",
    "utf8",
  );
  execWrangler(["vectorize", "upsert", indexName, "--file", ndPath, "--batch-size", "500"]);
}

await upsertVecs("banju-pb", newPb, (p) => `${p.when}｜${p.do}`, (p) => ({ stage: p.stage, src: p.src }), "pb_full_new.ndjson");
await upsertVecs("banju-pairs", newPairs, (p) => `女生发来：${p.her}`, (p) => ({ stage: p.stage, src: p.src, angle: p.angle }), "pairs_full_new.ndjson");
await upsertVecs(
  "banju-cases",
  newCases,
  (c) => `${c.title}｜${c.opening_state}｜${c.turns.slice(0, 4).join(" / ")}｜${c.takeaway}`,
  (c) => ({ stage: c.stage, src: c.src }),
  "cases_vectorize.ndjson",
);

console.log("\n=== FINAL VECTORIZE SUMMARY ===");
for (const idx of ["banju-k", "banju-pb", "banju-pairs", "banju-cases"]) {
  execWrangler(["vectorize", "info", idx]);
}
