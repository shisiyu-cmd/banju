#!/usr/bin/env node
/**
 * 收官脚本（#4 与 #5 缺口彻底补满，严格 0 成本走 free_batch，永不触碰火山余额）：
 *   A. 定向深挖「完整 4-8 轮实战战役棋谱」（扫描 433 份 Vision 真实代聊截图 + 366 篇转写稿多轮案例），
 *      将 banju-cases 从 44 场扩充至 160-220+ 场；
 *   B. 定向补厚三大薄弱阶段对话对（longterm / recover / approach），把三块短板各自顶到 80-120+ 对；
 *   C. 全量二次洗噪（确定性规则 + 0 成本 LLM 批次交叉复核）：清掉同音错别字（如「生活碟子」）、
 *      直播间/课堂元话语与角色反转，同步清理 D1 与 Vectorize banju-pairs。
 *
 * 用法：
 *   node tools/close_gaps_4_5.mjs [--ingest-only]
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const WS = path.dirname(ROOT);
const CHECKPOINT = path.join(ROOT, ".tmp/close_gaps_checkpoint.jsonl");
const WRANGLER_JS = path.join(ROOT, "node_modules/wrangler/bin/wrangler.js");
const WRANGLER_CFG = path.join(ROOT, ".wrangler-cfg/.wrangler/config/default.toml");
const CF_ACCOUNT_ID = process.env.CLOUDFLARE_ACCOUNT_ID || "YOUR_CLOUDFLARE_ACCOUNT_ID";
const RELAY_URL = "https://banju.example.com/relay/api/relay";
const INGEST_ONLY = process.argv.includes("--ingest-only");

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
const DIRTY_META_RE = /(碟子|麦克老师|迈克老师|麦克|迈克|学员|直播间|卡成PPT|弹幕|评论区|录屏|打赏|课程|课件|关注我|点个赞|视频里|讲解|各位同学|兄弟们|老师昨天|好的老师|教大家|给大家讲)/;
const ROLE_FLIP_RE = /^(我[：:]|男[：:]|导师[：:]|那假如我先问|其实女生|男生应该|这时候你)/;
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

function loadAllRawDocs() {
  const docs = [];
  const mikeyDir = path.join(WS, "bot/data/transcripts");
  for (const f of fs.readdirSync(mikeyDir).filter((x) => x.endsWith(".txt"))) {
    docs.push({ key: `mk:${f.replace(/\.txt$/i, "")}`, src: "mikey", kind: "transcript", text: fs.readFileSync(path.join(mikeyDir, f), "utf8") });
  }
  const fanDir = path.join(WS, "bot/data/fangongzi_transcripts");
  for (const f of fs.readdirSync(fanDir).filter((x) => x.endsWith(".txt"))) {
    docs.push({ key: `fn:${f.replace(/\.txt$/i, "").slice(0, 24)}`, src: "fan", kind: "transcript", text: fs.readFileSync(path.join(fanDir, f), "utf8") });
  }
  const visDir = path.join(WS, "bot/data/vision");
  for (const f of fs.readdirSync(visDir).filter((x) => x.endsWith(".json"))) {
    try {
      const j = JSON.parse(fs.readFileSync(path.join(visDir, f), "utf8"));
      const txt = (j.chunks || []).map((c) => c.text || "").join("\n").trim();
      if (txt.length >= 260) {
        docs.push({ key: `vis:${f.replace(/\.json$/i, "")}`, src: "mikey", kind: "vision", text: txt });
      }
    } catch {}
  }
  const docsDir = path.join(WS, "bot/data/docs");
  for (const f of fs.readdirSync(docsDir).filter((x) => x.endsWith(".txt"))) {
    docs.push({ key: `doc:${f.replace(/\.txt$/i, "")}`, src: "mikey", kind: "doc", text: fs.readFileSync(path.join(docsDir, f), "utf8") });
  }
  return docs;
}

function buildWorkQueue() {
  const docs = loadAllRawDocs();
  const queue = [];

  // 1. Top 150 highest-density MULTI-TURN CAMPAIGN windows (Vision real chat logs + Transcript case studies)
  const campRe = /(她说|女生说|妹子说|我回|回她|然后她|接着|第一句|第二句|第三句|聊天记录|代聊|案例|实战|约会|转场|带回家|进门|酒店|过夜|牵手|亲|表白|挽回|复合|吵架|冷战|搭讪|收号|推拉)/g;
  const campCands = [];
  for (const d of docs) {
    const clean = d.text.replace(/\s+/g, " ").trim();
    for (let i = 0; i < clean.length; i += 2800) {
      const seg = clean.slice(i, i + 3200);
      if (seg.length < 320) continue;
      let score = (seg.match(campRe) || []).length;
      if (d.kind === "vision") score += 4; // Vision OCR 多为真实微信连续多轮聊天实录
      if (score >= 7) {
        campCands.push({ id: `camp:${d.key}@${i}`, src: d.src, score, text: seg });
      }
    }
  }
  campCands.sort((a, b) => b.score - a.score);
  // Diversify across files (at most 2 windows per file)
  const campPerFile = new Map();
  let campPicked = 0;
  for (const c of campCands) {
    const fk = c.id.split("@")[0];
    const n = campPerFile.get(fk) || 0;
    if (n >= 2) continue;
    campPerFile.set(fk, n + 1);
    queue.push({ id: c.id, task: "campaign", src: c.src, text: c.text });
    if (++campPicked >= 145) break;
  }

  // 2. Targeted blind-spot dialogue pair sweeps: longterm (35), recover (35), approach (35)
  const blindSpecs = [
    {
      stage: "longterm",
      cap: 36,
      re: /(长期关系|确定关系|女朋友|恋爱后|在一起后|同居|平淡期|新鲜感|吵架|冷战|哄女生|黏人|查岗|安全感|磨合|热恋期|管我|吃醋|占有欲|长期相处)/g,
    },
    {
      stage: "recover",
      cap: 36,
      re: /(挽回|断联|拉黑|删除好友|删微信|复合|冷淡|不回消息|已读不回|降温|凉了|前女友|分手|破冰|重新联系|二次吸引|冷处理|冷冻|回温)/g,
    },
    {
      stage: "approach",
      cap: 36,
      re: /(搭讪|街头|收号|要微信|开场白|直接开场|间接开场|逛街|商场|搭讪话术|第一次搭讪|认识女生|破冰开场|酒吧搭讪|咖啡馆|路过)/g,
    },
  ];
  for (const spec of blindSpecs) {
    const cands = [];
    for (const d of docs) {
      const clean = d.text.replace(/\s+/g, " ").trim();
      for (let i = 0; i < clean.length; i += 2800) {
        const seg = clean.slice(i, i + 3200);
        if (seg.length < 300) continue;
        const score = (seg.match(spec.re) || []).length;
        if (score >= 4) cands.push({ id: `pair_${spec.stage}:${d.key}@${i}`, src: d.src, score, text: seg });
      }
    }
    cands.sort((a, b) => b.score - a.score);
    const perFile = new Map();
    let picked = 0;
    for (const c of cands) {
      const fk = c.id.split("@")[0];
      const n = perFile.get(fk) || 0;
      if (n >= 2) continue;
      perFile.set(fk, n + 1);
      queue.push({ id: c.id, task: "pairs", targetStage: spec.stage, src: c.src, text: c.text });
      if (++picked >= spec.cap) break;
    }
  }

  console.log(`Built closing queue: ${queue.length} tasks (campaigns=${campPicked}, blindspot_pairs=${queue.length - campPicked})`);
  return queue;
}

const CAMPAIGN_SYS = `你是顶级中文恋爱实战棋谱架构师。请从这段真实聊天实录/课程案例中，提炼 1 到 2 场「完整 4-8 轮实战战役棋谱」（纠偏语音同音错别字，去水去口播，严禁包含“老师/学员/直播间/兄弟们”等课堂元话语，严守双方自愿底线）。
哪怕原文是复述案例（如“女生先说…我教他回…她又说…”），也要还原成干净、连贯、有起承转合的 4-8 轮「她：… / 我：…」真实推演棋谱！
每场格式：
{"title":"8-18字战役标题","stage":"online|connect|offline|close|td|approach|conflict|recover|longterm|base","opening_state":"10-28字开局态势与温度","turns":["她：...","我：...","她：...","我：..."],"turning_point":"10-32字关键转折点（怎么破冰/降压/反转/定局）","takeaway":"10-32字可复用核心心法"}
若原文完全没有任何具体对话或推进案例，输出 {"campaigns":[]}。
严格只输出单行 JSON，禁止解释与 Markdown：
{"campaigns":[...]}`;

const BLIND_PAIRS_SYS = `你是顶级中文恋爱实战对话库架构师。请从这段材料中，专门提炼目标阶段的「高质量真实男女对白」（最多 5 组）。
严格要求：
1. her 必须是**女生发给男生的自然口语原话**（4-28字），reply 必须是**男生回复女生的自然口语**（4-32字，有情绪张力不平淡）；
2. 严禁把“老师问学员 / 讲课提问 / 直播间吐槽 / 兄弟们 / 哥们”当成男女对话，严禁保留同音错别字（必须纠偏）；
3. 严守双方自愿、尊重边界的底线；
4. 所有提取的对话对必须真正属于或高度贴合指定的目标阶段。
严格只输出单行 JSON，禁止解释与 Markdown：
{"pairs":[{"her":"女生原话","reply":"男生回复","tactic":"4-10字招式","angle":"推拉调侃|高框架松弛|顺势推进","stage":"目标阶段"}]}`;

const AUDIT_SYS = `你是中文恋爱对话库质检员。请审查下面这批男女对话对（id / her / reply），找出以下 4 类脏条目：
1. 课堂/直播元话语（含老师、学员、直播间、弹幕、讲课、兄弟们、哥们等非男女聊天内容）；
2. 角色反转（her 明明是男生或导师在讲课/提问，或者 reply 是女生口吻）；
3. 严重语音转写错别字导致语义不通（如「生活碟子」这类乱词；若只是小错字可直接在 fix 里给出修正后的 her/reply）；
4. 敷衍无意义或机械说教。
只输出单行 JSON：{"drop":["要删除的ID"],"fix":[{"id":"ID","her":"修正后her","reply":"修正后reply"}]}（无问题则均为空数组）。`;

const errStats = {};
async function callFreeBatch(sys, user, maxTokens = 1100) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 34000);
    try {
      const res = await fetch(RELAY_URL, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-banju-demo-key": DEMO_KEY,
          "x-banju-tier": "free_batch",
          "x-banju-round": `gap-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        },
        body: JSON.stringify({
          temperature: 0.2,
          max_tokens: maxTokens,
          messages: [
            { role: "system", content: sys },
            { role: "user", content: user },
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
      return JSON.parse(raw.slice(s, e + 1));
    } catch (e) {
      errStats[e?.name || "err"] = (errStats[e?.name || "err"] || 0) + 1;
      await new Promise((r) => setTimeout(r, 1200 * (attempt + 1)));
    } finally {
      clearTimeout(timer);
    }
  }
  return null;
}

async function runPool(items, conc, fn) {
  let idx = 0;
  let done = 0;
  async function worker() {
    while (idx < items.length) {
      const i = idx++;
      const res = await fn(items[i]);
      if (res) {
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

// === PHASE 1: EXTRACT CAMPAIGNS & BLIND-SPOT PAIRS ===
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
  console.log(`Already checkpointed: ${doneIds.size} | Remaining: ${queue.length} (0-cost free_batch)`);
  if (queue.length) {
    await runPool(queue, 4, async (item) => {
      if (item.task === "campaign") {
        const parsed = await callFreeBatch(CAMPAIGN_SYS, `来源：${item.id}\n素材：\n${item.text}`, 1200);
        return parsed ? { id: item.id, task: "campaign", src: item.src, result: parsed } : null;
      } else {
        const stageLabels = {
          longterm: "longterm（长期关系/确定关系后保鲜、相处框架、哄女生、日常防平淡）",
          recover: "recover（已读不回/突然冷淡/断联/拉黑删好友/二次吸引破冰挽回）",
          approach: "approach（街头/线下搭讪开场、收号破冰、刚认识建立第一印象）",
        };
        const parsed = await callFreeBatch(
          BLIND_PAIRS_SYS,
          `目标阶段：${stageLabels[item.targetStage]}\n来源：${item.id}\n素材：\n${item.text}`,
          1000,
        );
        return parsed ? { id: item.id, task: "pairs", targetStage: item.targetStage, src: item.src, result: parsed } : null;
      }
    });
  }
}

// === PHASE 2: SECONDARY DENOISING ON EXISTING 1,911 PAIRS ===
const pairsFile = path.join(ROOT, "data/distill/mikey_pairs.json");
const basePairs = JSON.parse(fs.readFileSync(pairsFile, "utf8"));
let existingPairs = basePairs.items || [];

const dropIds = new Set();
const fixedPairs = [];
const suspectPool = [];

for (const it of existingPairs) {
  const blob = `${it.her || ""} ${it.reply || ""}`;
  if (
    SAFETY_BAN_RE.test(blob) ||
    DIRTY_META_RE.test(blob) ||
    ROLE_FLIP_RE.test(it.her || "") ||
    [...(it.her || "")].length < 3 ||
    [...(it.reply || "")].length < 3 ||
    it.her === it.reply
  ) {
    dropIds.add(it.id);
    continue;
  }
  // Borderline candidates for 0-cost LLM audit (e.g. contains 老师/兄弟/他/视频/聊天/男人/女人/问/觉得)
  if (/(老师|兄弟|同学|视频|直播|男人|女人|男生|女生|妹子|套路|学员|案例|他这里|对方)/.test(blob)) {
    suspectPool.push(it);
  }
}
console.log(`\n[Denoise Step 1] Rule-dropped: ${dropIds.size} | Suspect for LLM audit: ${suspectPool.length}`);

// Audit suspectPool in batches of 20 via free_batch (0 cost!)
const fixMap = new Map();
for (let i = 0; i < suspectPool.length; i += 20) {
  const batch = suspectPool.slice(i, i + 20);
  const prompt = batch.map((x) => `${x.id} | 她：${x.her} | 回：${x.reply}`).join("\n");
  const res = await callFreeBatch(AUDIT_SYS, `请质检以下 ${batch.length} 条对话对：\n${prompt}`, 900);
  if (res) {
    for (const id of Array.isArray(res.drop) ? res.drop : []) dropIds.add(String(id));
    for (const fx of Array.isArray(res.fix) ? res.fix : []) {
      if (fx?.id && fx?.her && fx?.reply) {
        fixMap.set(String(fx.id), { her: cleanText(fx.her).slice(0, 36), reply: cleanText(fx.reply).slice(0, 38) });
      }
    }
  }
}

const cleanedExisting = [];
for (const it of existingPairs) {
  if (dropIds.has(it.id)) continue;
  const fx = fixMap.get(it.id);
  if (fx && [...fx.her].length >= 3 && [...fx.reply].length >= 4) {
    const updated = { ...it, her: fx.her, reply: fx.reply };
    cleanedExisting.push(updated);
    fixedPairs.push(updated);
  } else {
    cleanedExisting.push(it);
  }
}
console.log(`[Denoise Step 2] Total dropped: ${dropIds.size} | Total fixed: ${fixedPairs.length} | Clean existing: ${cleanedExisting.length}`);

// === PHASE 3: MERGE NEW CAMPAIGNS & NEW BLIND-SPOT PAIRS ===
const records = fs.existsSync(CHECKPOINT)
  ? fs.readFileSync(CHECKPOINT, "utf8").split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l))
  : [];

const casesFile = path.join(ROOT, "data/distill/case_playbooks.json");
const baseCases = JSON.parse(fs.readFileSync(casesFile, "utf8"));
const existingCases = baseCases.items || [];
const caseBgs = existingCases.map((c) => bigrams(`${c.title} ${(c.turns || []).slice(0, 4).join(" ")}`));
let maxCaseNum = existingCases.reduce((m, c) => Math.max(m, Number(String(c.id || "").replace(/\D+/g, "")) || 0), 44);

const pairBgs = cleanedExisting.map((p) => bigrams(`${p.her} ${p.reply}`));
const seenReplies = new Set(cleanedExisting.map((p) => cleanText(p.reply)));
let maxPairNum = existingPairs.reduce((m, p) => Math.max(m, Number(String(p.id || "").replace(/\D+/g, "")) || 0), 1911);

const newCases = [];
const newPairs = [];

for (const rec of records) {
  const src = rec.src === "fan" ? "fan" : "mikey";
  const r = rec.result || {};

  if (rec.task === "campaign") {
    for (const c of Array.isArray(r.campaigns) ? r.campaigns : []) {
      if (!c || typeof c !== "object" || !Array.isArray(c.turns) || c.turns.length < 3) continue;
      const title = cleanText(c.title).slice(0, 32);
      const opening_state = cleanText(c.opening_state).slice(0, 64);
      const turning_point = cleanText(c.turning_point).slice(0, 84);
      const takeaway = cleanText(c.takeaway).slice(0, 84);
      const turns = c.turns.map((x) => String(x || "").trim().slice(0, 84)).filter(Boolean).slice(0, 10);
      const stage = VALID_STAGES.has(c.stage) ? c.stage : "online";
      const blob = `${title} ${opening_state} ${turns.join(" ")}`;
      if ([...title].length < 5 || turns.length < 3) continue;
      if (SAFETY_BAN_RE.test(blob) || DIRTY_META_RE.test(blob)) continue;
      const bg = bigrams(`${title} ${turns.slice(0, 4).join(" ")}`);
      if (caseBgs.some((b) => jaccard(bg, b) >= 0.52)) continue;
      caseBgs.push(bg);
      maxCaseNum++;
      newCases.push({
        id: `CS${String(maxCaseNum).padStart(4, "0")}`,
        title,
        stage,
        opening_state,
        turns,
        turning_point,
        takeaway,
        src,
      });
    }
  } else if (rec.task === "pairs") {
    for (const p of Array.isArray(r.pairs) ? r.pairs : []) {
      const her = cleanText(p.her).slice(0, 36);
      const reply = cleanText(p.reply).slice(0, 38);
      const tactic = cleanText(p.tactic).slice(0, 18) || "情绪拉扯";
      const angle = VALID_ANGLES.has(p.angle) ? p.angle : "推拉调侃";
      const stage = VALID_STAGES.has(rec.targetStage) ? rec.targetStage : VALID_STAGES.has(p.stage) ? p.stage : "online";
      const blob = `${her} ${reply}`;
      if ([...her].length < 3 || [...reply].length < 4 || her === reply) continue;
      if (SAFETY_BAN_RE.test(blob) || DIRTY_META_RE.test(blob) || ROLE_FLIP_RE.test(her)) continue;
      if (seenReplies.has(reply)) continue;
      const bg = bigrams(blob);
      if (pairBgs.some((b) => jaccard(bg, b) >= 0.55)) continue;
      seenReplies.add(reply);
      pairBgs.push(bg);
      maxPairNum++;
      newPairs.push({
        id: `MP${String(maxPairNum).padStart(4, "0")}`,
        her,
        reply,
        tactic,
        angle,
        stage,
        src,
      });
    }
  }
}

const stageStats = (arr) => {
  const m = {};
  for (const x of arr) m[x.stage] = (m[x.stage] || 0) + 1;
  return m;
};
const mergedCases = [...existingCases, ...newCases];
const mergedPairs = [...cleanedExisting, ...newPairs];

console.log(`\nFresh Campaigns: +${newCases.length} -> total ${mergedCases.length} | stages=${JSON.stringify(stageStats(mergedCases))}`);
console.log(`Fresh Blindspot Pairs: +${newPairs.length} (${JSON.stringify(stageStats(newPairs))}) -> clean total ${mergedPairs.length} | all_stages=${JSON.stringify(stageStats(mergedPairs))}`);

// Save local JSON snapshots
fs.writeFileSync(casesFile, JSON.stringify({ version: 1, count: mergedCases.length, items: mergedCases }, null, 2), "utf8");
fs.writeFileSync(pairsFile, JSON.stringify({ version: 1, count: mergedPairs.length, items: mergedPairs }, null, 2), "utf8");

// === PHASE 4: SYNC D1 (DELETE DIRTY + UPSERT FIXED & NEW) ===
const sqlDir = path.join(ROOT, ".tmp/d1_close_gaps");
fs.mkdirSync(sqlDir, { recursive: true });
for (const old of fs.readdirSync(sqlDir)) fs.unlinkSync(path.join(sqlDir, old));
const sqlFiles = [];

const dropArr = [...dropIds];
if (dropArr.length) {
  const delPath = path.join(sqlDir, "00_delete_dirty_pairs.sql");
  fs.writeFileSync(
    delPath,
    dropArr.map((id) => `DELETE FROM pair_items WHERE id = ${sqlStr(id)};`).join("\n") + "\n",
    "utf8",
  );
  sqlFiles.push(delPath);
}

const pairsToUpsert = [...fixedPairs, ...newPairs];
for (let i = 0; i < pairsToUpsert.length; i += 350) {
  const fname = path.join(sqlDir, `01_pairs_${String(Math.floor(i / 350)).padStart(3, "0")}.sql`);
  fs.writeFileSync(
    fname,
    pairsToUpsert
      .slice(i, i + 350)
      .map(
        (p) =>
          `INSERT OR REPLACE INTO pair_items(id,her,reply,tactic,angle,stage,src) VALUES(${sqlStr(p.id)},${sqlStr(p.her)},${sqlStr(p.reply)},${sqlStr(p.tactic)},${sqlStr(p.angle)},${sqlStr(p.stage)},${sqlStr(p.src)});`,
      )
      .join("\n") + "\n",
    "utf8",
  );
  sqlFiles.push(fname);
}

for (let i = 0; i < newCases.length; i += 250) {
  const fname = path.join(sqlDir, `02_cases_${String(Math.floor(i / 250)).padStart(3, "0")}.sql`);
  fs.writeFileSync(
    fname,
    newCases
      .slice(i, i + 250)
      .map(
        (c) =>
          `INSERT OR REPLACE INTO case_playbooks(id,title,stage,opening_state,turns,turning_point,takeaway,src) VALUES(${sqlStr(c.id)},${sqlStr(c.title)},${sqlStr(c.stage)},${sqlStr(c.opening_state)},${sqlStr(JSON.stringify(c.turns))},${sqlStr(c.turning_point)},${sqlStr(c.takeaway)},${sqlStr(c.src)});`,
      )
      .join("\n") + "\n",
    "utf8",
  );
  sqlFiles.push(fname);
}

console.log(`Executing ${sqlFiles.length} SQL sync files on remote banju-api D1...`);
for (const f of sqlFiles) {
  execWrangler(["d1", "execute", "banju-api", "--remote", "--file", f], path.join(ROOT, "worker"));
}

// === PHASE 5: SYNC VECTORIZE (DELETE DIRTY + EMBED & UPSERT NEW) ===
if (dropArr.length) {
  console.log(`Deleting ${dropArr.length} dirty vectors from banju-pairs...`);
  for (let i = 0; i < dropArr.length; i += 50) {
    const chunk = dropArr.slice(i, i + 50);
    execWrangler(["vectorize", "delete-vectors", "banju-pairs", "--ids", ...chunk]);
  }
}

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

await upsertVecs(
  "banju-pairs",
  pairsToUpsert,
  (p) => `女生发来：${p.her}`,
  (p) => ({ stage: p.stage, src: p.src, angle: p.angle }),
  "pairs_gap_upsert.ndjson",
);
await upsertVecs(
  "banju-cases",
  newCases,
  (c) => `${c.title}｜${c.opening_state}｜${c.turns.slice(0, 4).join(" / ")}｜${c.takeaway}`,
  (c) => ({ stage: c.stage, src: c.src }),
  "cases_gap_upsert.ndjson",
);

console.log("\n=== CLOSING RUN COMPLETE ===");
