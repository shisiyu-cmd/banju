#!/usr/bin/env node
/**
 * 知识库全量迁入 Cloudflare D1（解除 Worker 3MB 代码包红线）+ 捡回 1,304 条被砍 K 原则
 * + 吸收 social-wingman 精华手册与 moments_ocr 朋友圈素材 + 全量重建 Vectorize 阶段硬过滤元数据索引。
 *
 * 费用：0 元（仅对新增 ~1,450 条跑一次 bge-m3，约消耗 ~120 Neurons，占每日 10,000 免费池的 1.2%；
 * 已有 7,836 条直接复用本地缓存向量重新 upsert，0 Neurons 消耗）。
 *
 * 用法：
 *   node tools/migrate_kb_to_d1.mjs [--skip-d1] [--skip-vec]
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const WS = path.dirname(ROOT);
const WRANGLER_JS = path.join(ROOT, "node_modules", "wrangler", "bin", "wrangler.js");
const WRANGLER_CFG = path.join(ROOT, ".wrangler-cfg", ".wrangler", "config", "default.toml");
const CF_ACCOUNT_ID = process.env.CLOUDFLARE_ACCOUNT_ID || "YOUR_CLOUDFLARE_ACCOUNT_ID";
const SKIP_D1 = process.argv.includes("--skip-d1");
const SKIP_VEC = process.argv.includes("--skip-vec");

const WRANGLER_ENV = {
  ...process.env,
  XDG_CONFIG_HOME: path.join(ROOT, ".wrangler-cfg"),
  CLOUDFLARE_ACCOUNT_ID: CF_ACCOUNT_ID,
  TEMP: path.join(ROOT, ".tmp", "tmp"),
  TMP: path.join(ROOT, ".tmp", "tmp"),
};

function sqlStr(v) {
  return "'" + String(v ?? "").replace(/'/g, "''") + "'";
}

function execWrangler(args, cwd = ROOT) {
  execFileSync(process.execPath, [WRANGLER_JS, ...args], {
    cwd,
    env: WRANGLER_ENV,
    stdio: "inherit",
  });
}

// 1. Collect ALL K entries: 4450 existing + 1304 recovered + social-wingman manuals + moments_ocr
const bundle = JSON.parse(
  fs.readFileSync(path.join(ROOT, "plugin/skills/material-library/references/knowledge/_bundle.json"), "utf8"),
);
const kAll = [];
const seenKText = new Set();
let maxKNum = 0;

for (const e of bundle.entries || []) {
  const txt = String(e.text || "").trim();
  if (!txt) continue;
  const num = Number(String(e.id || "").replace(/\D+/g, "")) || 0;
  if (num > maxKNum) maxKNum = num;
  seenKText.add(txt);
  const stages = Array.isArray(e.stages) && e.stages.length ? e.stages : [e.primary || "online"];
  const primary = e.primary || stages[0] || "online";
  kAll.push({
    id: e.id,
    text: txt,
    primary,
    stages,
    scene: e.scene || "online",
    src: "bundle",
    isNew: false,
  });
}
console.log(`Loaded ${kAll.length} baseline K entries (max id=K${maxKNum})`);

const newK = [];
function addFreshK(text, primary, stages, scene, src) {
  const clean = String(text || "")
    .replace(/\s+/g, " ")
    .replace(/^[-*•\d.、\s]+/, "")
    .trim();
  if ([...clean].length < 16 || [...clean].length > 260) return;
  if (seenKText.has(clean)) return;
  seenKText.add(clean);
  maxKNum += 1;
  const id = `K${String(maxKNum).padStart(4, "0")}`;
  const stArr = Array.isArray(stages) && stages.length ? [...new Set(stages)] : [primary];
  const item = { id, text: clean, primary, stages: stArr, scene: scene || "online", src, isNew: true };
  kAll.push(item);
  newK.push(item);
}

// 1a. Recover 1,304 dropped K entries from .tmp/ingest_full_corpus_cache.jsonl
const cachePath = path.join(ROOT, ".tmp/ingest_full_corpus_cache.jsonl");
if (fs.existsSync(cachePath)) {
  let recCount = 0;
  for (const ln of fs.readFileSync(cachePath, "utf8").split(/\r?\n/).filter(Boolean)) {
    try {
      const row = JSON.parse(ln);
      for (const it of row.k_items || []) {
        const stages = Array.isArray(it.stages) && it.stages.length ? it.stages : ["online"];
        const before = newK.length;
        addFreshK(it.text, stages[0], stages, it.scene || "online", "recovered_corpus");
        if (newK.length > before) recCount++;
      }
    } catch {}
  }
  console.log(`Recovered ${recCount} dropped K entries from ingest_full_corpus_cache.jsonl`);
}

// 1b. Distill high-signal rules from skill-package/social-wingman/references/*.md (especially thin stages!)
const REF_STAGE_MAP = {
  "longterm.md": { primary: "longterm", stages: ["longterm", "conflict"], scene: "emotion" },
  "recover.md": { primary: "recover", stages: ["recover", "conflict"], scene: "boundary" },
  "shit-test.md": { primary: "online", stages: ["online", "connect", "conflict"], scene: "online" },
  "moments.md": { primary: "online", stages: ["online", "base"], scene: "attract" },
  "mentor-cases.md": { primary: "online", stages: ["online", "offline", "td"], scene: "online" },
  "judgment.md": { primary: "base", stages: ["base", "online"], scene: "emotion" },
  "playbooks.md": { primary: "online", stages: ["online", "offline", "close"], scene: "date" },
  "speech.md": { primary: "online", stages: ["online", "connect"], scene: "online" },
};
const refDir = path.join(WS, "skill-package/social-wingman/references");
let refCount = 0;
if (fs.existsSync(refDir)) {
  for (const [fname, meta] of Object.entries(REF_STAGE_MAP)) {
    const p = path.join(refDir, fname);
    if (!fs.existsSync(p)) continue;
    const raw = fs.readFileSync(p, "utf8");
    let section = "";
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (/^#{2,3}\s+/.test(trimmed)) {
        section = trimmed.replace(/^#+\s+/, "").replace(/^\d+(?:\.\d+)?\s*/, "").trim().slice(0, 24);
        continue;
      }
      if (!trimmed || trimmed.startsWith("|") || trimmed.startsWith("```") || trimmed.startsWith(">")) continue;
      if (/^[-*]\s+/.test(trimmed) || trimmed.includes("**")) {
        const plain = trimmed
          .replace(/\*\*/g, "")
          .replace(/`([^`]+)`/g, "$1")
          .replace(/^[-*]\s+/, "")
          .trim();
        if ([...plain].length >= 18 && [...plain].length <= 180 && !/\.py|scripts\/|prejudge|fixture|json/i.test(plain)) {
          const fullTxt = section ? `【${section}】${plain}` : plain;
          const before = newK.length;
          addFreshK(fullTxt, meta.primary, meta.stages, meta.scene, `wingman:${fname}`);
          if (newK.length > before) refCount++;
        }
      }
    }
  }
}
console.log(`Extracted ${refCount} curated K entries from social-wingman references`);

// 1c. Absorb clean mentor/moments insights from bot/data/moments_ocr/*.txt
const momDir = path.join(WS, "bot/data/moments_ocr");
let momCount = 0;
if (fs.existsSync(momDir)) {
  for (const f of fs.readdirSync(momDir).filter((x) => x.endsWith(".txt"))) {
    const raw = fs.readFileSync(path.join(momDir, f), "utf8").replace(/\s+/g, " ").trim();
    if ([...raw].length < 24) continue;
    // Strip timestamps and take crisp 25..220 char tactical insight
    const cleaned = raw.replace(/\b\d{1,2}:\d{2}\b/g, "").replace(/\s+/g, " ").trim();
    if ([...cleaned].length >= 24) {
      const slice = [...cleaned].slice(0, 210).join("");
      const st = /(约会|见面|邀约|吃喝闪)/.test(slice)
        ? "offline"
        : /(朋友圈|展示面|点赞|评论)/.test(slice)
          ? "online"
          : /(家里|酒店|私密|升级)/.test(slice)
            ? "td"
            : "online";
      const before = newK.length;
      addFreshK(`【朋友圈与实战点评】${slice}`, st, [st, "online"], "online", "moments_ocr");
      if (newK.length > before) momCount++;
    }
  }
}
console.log(`Absorbed ${momCount} entries from bot/data/moments_ocr`);
console.log(`TOTAL K entries ready: ${kAll.length} (newly added: ${newK.length})`);

// 2. Load Playbook rules (2219)
const pbData = JSON.parse(fs.readFileSync(path.join(ROOT, "data/distill/playbook.json"), "utf8"));
const pbRules = pbData.rules || [];
console.log(`Loaded ${pbRules.length} Playbook rules`);

// 3. Load & lightly purify Mikey Pairs (1167)
const pairData = JSON.parse(fs.readFileSync(path.join(ROOT, "data/distill/mikey_pairs.json"), "utf8"));
const ASR_FIXES = [
  [/生活碟子/g, "生活佛系"],
  [/得吃👩️技术/g, "约会实战技巧"],
];
const pairItems = (pairData.items || []).map((p) => {
  let her = String(p.her || "").trim();
  let reply = String(p.reply || "").trim();
  for (const [re, rep] of ASR_FIXES) {
    her = her.replace(re, rep);
    reply = reply.replace(re, rep);
  }
  return { ...p, her, reply };
});
console.log(`Loaded ${pairItems.length} Pair items`);

// 4. Write batched SQL files and seed remote banju-api D1
if (!SKIP_D1) {
  const sqlDir = path.join(ROOT, ".tmp/d1_seed");
  fs.mkdirSync(sqlDir, { recursive: true });
  for (const old of fs.readdirSync(sqlDir)) fs.unlinkSync(path.join(sqlDir, old));

  const sqlFiles = [];
  function writeBatches(prefix, rows, buildStmt, batchSize = 300) {
    for (let i = 0; i < rows.length; i += batchSize) {
      const slice = rows.slice(i, i + batchSize);
      const fname = path.join(sqlDir, `${prefix}_${String(Math.floor(i / batchSize)).padStart(3, "0")}.sql`);
      const stmts = slice.map(buildStmt).join("\n");
      fs.writeFileSync(fname, stmts + "\n", "utf8");
      sqlFiles.push(fname);
    }
  }

  writeBatches(
    "kb",
    kAll,
    (k) =>
      `INSERT OR REPLACE INTO kb_entries(id,text,primary_stage,stages,scene,src) VALUES(${sqlStr(k.id)},${sqlStr(k.text)},${sqlStr(k.primary)},${sqlStr(JSON.stringify(k.stages))},${sqlStr(k.scene)},${sqlStr(k.src)});`,
    400,
  );
  writeBatches(
    "pb",
    pbRules,
    (p) =>
      `INSERT OR REPLACE INTO pb_rules(id,when_txt,do_txt,skeletons,stage,avoid,src) VALUES(${sqlStr(p.id)},${sqlStr(p.when)},${sqlStr(p.do)},${sqlStr(JSON.stringify(p.skeletons || []))},${sqlStr(p.stage || "online")},${sqlStr(p.avoid || "")},${sqlStr(p.src || "mikey")});`,
    400,
  );
  writeBatches(
    "pairs",
    pairItems,
    (p) =>
      `INSERT OR REPLACE INTO pair_items(id,her,reply,tactic,angle,stage,src) VALUES(${sqlStr(p.id)},${sqlStr(p.her)},${sqlStr(p.reply)},${sqlStr(p.tactic || "")},${sqlStr(p.angle || "推拉调侃")},${sqlStr(p.stage || "online")},${sqlStr(p.src || "mikey")});`,
    400,
  );

  console.log(`Seeding ${sqlFiles.length} SQL batch files to remote banju-api D1...`);
  for (let i = 0; i < sqlFiles.length; i++) {
    console.log(`  D1 batch ${i + 1}/${sqlFiles.length}: ${path.basename(sqlFiles[i])}`);
    execWrangler(["d1", "execute", "banju-api", "--remote", "--file", sqlFiles[i]], path.join(ROOT, "worker"));
  }
  console.log("D1 full knowledge migration complete!");
}

// 5. Embed ONLY newK via Cloudflare Workers AI @cf/baai/bge-m3 (~120 Neurons) & upsert all 3 indexes with stage/primary metadata!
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
    if ((i + 40) % 200 === 0 || i + 40 >= texts.length) {
      console.log(`  embedded ${Math.min(i + 40, texts.length)}/${texts.length}`);
    }
  }
  return vecs;
}

if (!SKIP_VEC) {
  // 5a. Embed & upsert newly added K entries
  if (newK.length) {
    console.log(`Embedding ${newK.length} newly added K entries via @cf/baai/bge-m3...`);
    const vecs = await embedViaCloudflare(newK.map((k) => k.text));
    const newKFile = path.join(ROOT, ".tmp/k_recovered_vectorize.ndjson");
    const lines = newK.map((k, i) =>
      JSON.stringify({
        id: k.id,
        values: vecs[i],
        metadata: { primary: k.primary, scene: k.scene, src: k.src },
      }),
    );
    fs.writeFileSync(newKFile, lines.join("\n") + "\n", "utf8");
    console.log(`Upserting ${lines.length} newly recovered K vectors to banju-k...`);
    execWrangler(["vectorize", "upsert", "banju-k", "--file", newKFile, "--batch-size", "500"]);
  }

  // 5b. Re-upsert existing k_vectorize.ndjson with guaranteed metadata.primary so metadata index covers 100% of banju-k (0 Neurons!)
  const oldKFile = path.join(ROOT, ".tmp/k_vectorize.ndjson");
  if (fs.existsSync(oldKFile)) {
    const kMetaMap = new Map(kAll.map((k) => [k.id, k]));
    const patchedFile = path.join(ROOT, ".tmp/k_vectorize_meta.ndjson");
    const outLines = [];
    for (const ln of fs.readFileSync(oldKFile, "utf8").split(/\r?\n/).filter(Boolean)) {
      const rec = JSON.parse(ln);
      const km = kMetaMap.get(rec.id);
      rec.metadata = {
        ...(rec.metadata || {}),
        primary: km?.primary || rec.metadata?.primary || "online",
        scene: km?.scene || rec.metadata?.scene || "online",
      };
      outLines.push(JSON.stringify(rec));
    }
    fs.writeFileSync(patchedFile, outLines.join("\n") + "\n", "utf8");
    console.log(`Re-upserting ${outLines.length} baseline K vectors with primary metadata index (0 Neurons)...`);
    execWrangler(["vectorize", "upsert", "banju-k", "--file", patchedFile, "--batch-size", "500"]);
  }

  // 5c. Re-upsert existing PB (2219) and Pairs (1167) so their stage metadata indexes cover 100% (0 Neurons!)
  const pbNd = path.join(ROOT, ".tmp/pb_vectorize.ndjson");
  if (fs.existsSync(pbNd)) {
    console.log("Re-upserting pb_vectorize.ndjson with stage metadata index (0 Neurons)...");
    execWrangler(["vectorize", "upsert", "banju-pb", "--file", pbNd, "--batch-size", "500"]);
  }
  for (const pf of ["pairs_vectorize.ndjson", "pairs_expanded_vectorize.ndjson"]) {
    const full = path.join(ROOT, ".tmp", pf);
    if (fs.existsSync(full)) {
      console.log(`Re-upserting ${pf} with stage metadata index (0 Neurons)...`);
      execWrangler(["vectorize", "upsert", "banju-pairs", "--file", full, "--batch-size", "500"]);
    }
  }

  // Verify final counts
  for (const idx of ["banju-k", "banju-pb", "banju-pairs"]) {
    execWrangler(["vectorize", "info", idx]);
  }
}
