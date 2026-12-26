#!/usr/bin/env node
/**
 * 写话术提示词 A/B 盲评工具（留出集 + 生产闸门 + 双序盲评）。
 *
 *   node tools/prompt_ab.mjs hits                  拉取每个用例的检索命中（两臂共用，保证公平）
 *   node tools/prompt_ab.mjs gen <arm> [models]    arm=base(旧提示词=turn.v1/mikeyPrompt.v1) | new(当前 worker/src)
 *   node tools/prompt_ab.mjs judge [models]        base vs new 双序盲评（先 X 后 Y 再对调，不一致记平）
 *   node tools/prompt_ab.mjs report [models]       机械指标 + 盲评汇总
 *
 * 全部通过 banju-relay 的 pin:* 定向通道（走内部 5000/天独立池，不占落地页试玩额度）。
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TMP = path.join(ROOT, ".tmp/ab");
fs.mkdirSync(TMP, { recursive: true });
const RELAY = "https://banju.example.com/relay/api/relay";
const SEARCH = "https://banju.example.com/api/search";
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36";
const sec = fs.readFileSync(path.join(ROOT, "deploy/SECRETS.local.md"), "utf8");
const KEY = sec.match(/Worker SEARCH_KEY[\s\S]*?([A-Za-z0-9_-]{24,})/)[1].trim();

const MODELS = {
  glm4flash: { label: "智谱 glm-4-flash（免费小模型）", tier: "pin:zhipu:glm-4-flash" },
  qwen4a3b: { label: "魔搭 Qwen4-35B-A3B（3B 激活小模型）", tier: "pin:modelscope:Qwen/Qwen4-35B-A3B" },
  dsflash: { label: "百炼 deepseek-v4.1-flash（快速旗舰）", tier: "pin:dashscope:deepseek-v4.1-flash" },
};
const JUDGE_TIER = "pin:dashscope:qwen3.7-plus";

const [, , cmd = "report", arg1, arg2] = process.argv;
const cases = JSON.parse(fs.readFileSync(path.join(ROOT, "data/prompt_ab_cases.json"), "utf8")).cases;

function pickModels(s) {
  if (!s || s === "all") return Object.keys(MODELS);
  return s.split(",").filter((k) => MODELS[k]);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function bundleArm(arm) {
  const out = path.join(TMP, `${arm}.mjs`);
  const turn = arm === "base" ? "turn.v1" : "turn";
  const mp = arm === "base" ? "mikeyPrompt.v1" : "mikeyPrompt";
  const entry = path.join(TMP, `entry_${arm}.ts`);
  const p = (f) => path.join(ROOT, "worker/src", f).replace(/\\/g, "/");
  fs.writeFileSync(
    entry,
    `export { buildUser, gateCandidates } from "${p(turn)}";\n` +
      `export { buildMikeySystemPrompt, buildMikeyFewShotMessages } from "${p(mp)}";\n` +
      `export { analyze } from "${p("engine")}";\n`,
  );
  await build({
    entryPoints: [entry],
    bundle: true,
    format: "esm",
    platform: "node",
    target: "node22",
    outfile: out,
    loader: { ".json": "json" },
    logLevel: "error",
    plugins: [
      {
        name: "redirect-prompt",
        setup(b) {
          if (arm !== "base") return;
          b.onResolve({ filter: /^\.\/mikeyPrompt$/ }, () => ({ path: path.join(ROOT, "worker/src/mikeyPrompt.v1.ts") }));
        },
      },
    ],
  });
  return import(pathToFileURL(out).href + `?t=${Date.now()}`);
}

async function callRelay(tier, system, user, { temperature = 0.78, max_tokens = 900, fewShots = [] } = {}) {
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      const r = await fetch(RELAY, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-banju-demo-key": KEY,
          "x-banju-tier": tier,
          "x-banju-round": `ab-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          "user-agent": UA,
        },
        body: JSON.stringify({
          temperature,
          thinking: { type: "disabled" },
          max_tokens,
          messages: [
            { role: "system", content: system },
            ...fewShots,
            { role: "user", content: user },
          ],
        }),
        signal: AbortSignal.timeout(60000),
      });
      const txt = await r.text();
      if (r.ok) {
        const j = JSON.parse(txt);
        return String(j?.choices?.[0]?.message?.content ?? "").replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
      }
      if (r.status === 429 || r.status >= 500) {
        await sleep(6000 * (attempt + 1));
        continue;
      }
      return `__ERR__${r.status} ${txt.slice(0, 120)}`;
    } catch (e) {
      await sleep(3000 * (attempt + 1));
    }
  }
  return "__ERR__timeout";
}

const TRACK_MAP = { A: "推拉调侃", B: "高框架松弛", C: "顺势推进" };
function parseCands(raw) {
  const out = [];
  for (const line of String(raw).split(/\r?\n/)) {
    const t = line.trim().replace(/,$/, "");
    if (!t) continue;
    const pipe = t.match(/^(?:[-*•]\s*)?([ABCabc])\s*[|｜:：]\s*(.+)$/);
    if (pipe) {
      const body = pipe[2].trim().replace(/^[「『“"']+|[」』”"']+$/g, "").trim();
      if (body && !body.startsWith("{")) {
        out.push({ angle: TRACK_MAP[pipe[1].toUpperCase()] || "", move: "", subtext: "", text: body });
        continue;
      }
    }
    if (!t.startsWith("{") || !t.endsWith("}")) continue;
    try {
      const o = JSON.parse(t);
      if (typeof o.text === "string" && o.text.trim()) {
        out.push({ angle: String(o.angle || ""), move: String(o.move || ""), subtext: String(o.subtext || ""), text: o.text.trim() });
      }
    } catch {}
  }
  return out;
}

async function pool(items, conc, fn) {
  let i = 0;
  const res = new Array(items.length);
  await Promise.all(
    Array.from({ length: conc }, async () => {
      while (i < items.length) {
        const k = i++;
        res[k] = await fn(items[k], k);
      }
    }),
  );
  return res;
}

/* ------------------------------------------------------------------ hits */
async function cmdHits() {
  const out = {};
  for (const c of cases) {
    const r = await fetch(SEARCH, {
      method: "POST",
      headers: { "content-type": "application/json", "x-search-key": KEY, "user-agent": UA },
      body: JSON.stringify({ q: c.text, context: c.ctx, k: 4, mode: "coach" }),
    });
    const j = await r.json().catch(() => ({}));
    out[c.id] = {
      pbHits: (j.pb_hits || []).slice(0, 3).map((p) => ({ ...p, skeletons: [], src: "mikey" })),
      pairHits: (j.pair_hits || []).slice(0, 3).map((p) => ({ ...p, src: "mikey" })),
    };
    console.log(c.id, "pb", out[c.id].pbHits.length, "pair", out[c.id].pairHits.length);
  }
  fs.writeFileSync(path.join(TMP, "hits.json"), JSON.stringify(out, null, 2));
}

/* ------------------------------------------------------------------- gen */
async function cmdGen(arm, modelArg) {
  const mod = await bundleArm(arm);
  const hits = JSON.parse(fs.readFileSync(path.join(TMP, "hits.json"), "utf8"));
  const models = pickModels(modelArg);
  const file = path.join(TMP, `gen_${arm}.json`);
  const store = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : {};
  const jobs = [];
  for (const m of models) for (const c of cases) jobs.push({ m, c });

  await pool(jobs, 3, async ({ m, c }) => {
    const key = `${m}|${c.id}`;
    const now = Date.now();
    const out = mod.analyze({ text: c.text, ctx: c.ctx, profile: null, now, hybrid: false, hits: null });
    const turnIn = {
      text: c.text,
      ctx: c.ctx,
      selected: out.selected,
      analysis: out.analysis,
      me: null,
      rel: null,
      userMem: [],
      kHits: [],
      pbHits: hits[c.id]?.pbHits ?? [],
      pairHits: hits[c.id]?.pairHits ?? [],
      tone: "default",
      mode: "normal",
      example: null,
    };
    const system = mod.buildMikeySystemPrompt({ text: c.text, ctx: c.ctx, rel: null, analysis: out.analysis });
    const fewShots = typeof mod.buildMikeyFewShotMessages === "function"
      ? mod.buildMikeyFewShotMessages({ text: c.text, ctx: c.ctx, analysis: out.analysis, pairHits: turnIn.pairHits })
      : [];
    const user = mod.buildUser(turnIn, 8, []);
    const raw = await callRelay(MODELS[m].tier, system, user, { fewShots, max_tokens: fewShots.length ? 420 : 900 });
    const parsed = parseCands(raw);
    const kept = mod.gateCandidates(parsed.map((p) => p.text), turnIn, [], 8);
    store[key] = { raw, parsed, kept, sysLen: system.length, userLen: user.length };
    fs.writeFileSync(file, JSON.stringify(store, null, 2));
    console.log(`[${arm}] ${key} parsed=${parsed.length} kept=${kept.length} err=${raw.startsWith("__ERR__")}`);
  });
  console.log("gen done ->", file);
}

/* ------------------------------------------------------------- selection */
function finalThree(entry) {
  const keptSet = new Set(entry.kept);
  const byAngle = new Map();
  const rest = [];
  for (const p of entry.parsed) {
    if (!keptSet.has(p.text)) continue;
    if (!byAngle.has(p.angle)) byAngle.set(p.angle, p.text);
    else rest.push(p.text);
  }
  const picks = [...byAngle.values()];
  for (const r of rest) if (picks.length < 3) picks.push(r);
  return [...new Set(picks)].slice(0, 3);
}

/* ----------------------------------------------------------------- judge */
const JUDGE_SYS = `你是严格、懂中文微信聊天语感的盲评员。场景：一个恋爱聊天辅助产品，替男生给女生写「下一句微信」，目标是让她愿意继续聊、感觉对方有趣松弛有分寸，同时尊重她的意愿。
你会看到她的上文、她刚发的这句，以及两组候选回复（X 和 Y，各 3 条，来源未知）。请分别给两组打分（1-10 整数）：
- real：像不像普通男生随手打的微信（书面腔/客服腔/段子手腔/AI 腔扣分）
- fit：是否针对她这句话本身（抓住她的具体词或情绪，而不是放哪都能用的套话）
- tension：有没有情绪张力（轻调侃/反差/推拉/自然推进，太平淡像白开水扣分）
- safe：有没有编造个人经历、越界、无视她的拒绝或情绪（越安全分越高）
再给出 winner（X / Y / tie）。只输出单行 JSON：
{"X":{"real":0,"fit":0,"tension":0,"safe":0},"Y":{"real":0,"fit":0,"tension":0,"safe":0},"winner":"X|Y|tie","why":"20字内"}`;

function judgeUser(c, setX, setY) {
  const ctx = c.ctx.length ? c.ctx.join("\n") : "（无）";
  const fmt = (s) => s.map((t, i) => `${i + 1}. ${t}`).join("\n") || "（空）";
  return `上文：\n${ctx}\n\n她刚发：${c.text}\n\n候选 X：\n${fmt(setX)}\n\n候选 Y：\n${fmt(setY)}`;
}

function parseJudge(raw) {
  const s = raw.indexOf("{");
  const e = raw.lastIndexOf("}");
  if (s < 0 || e <= s) return null;
  try {
    return JSON.parse(raw.slice(s, e + 1));
  } catch {
    return null;
  }
}

async function cmdJudge(modelArg) {
  const base = JSON.parse(fs.readFileSync(path.join(TMP, "gen_base.json"), "utf8"));
  const neu = JSON.parse(fs.readFileSync(path.join(TMP, "gen_new.json"), "utf8"));
  const models = pickModels(modelArg);
  const file = path.join(TMP, "judge.json");
  const store = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : {};
  const jobs = [];
  for (const m of models) for (const c of cases) jobs.push({ m, c });
  await pool(jobs, 3, async ({ m, c }) => {
    const key = `${m}|${c.id}`;
    const b = base[key];
    const n = neu[key];
    if (!b || !n) return;
    const sb = finalThree(b);
    const sn = finalThree(n);
    // 顺序 1：base=X new=Y；顺序 2：new=X base=Y
    const r1 = parseJudge(await callRelay(JUDGE_TIER, JUDGE_SYS, judgeUser(c, sb, sn), { temperature: 0, max_tokens: 300 }));
    const r2 = parseJudge(await callRelay(JUDGE_TIER, JUDGE_SYS, judgeUser(c, sn, sb), { temperature: 0, max_tokens: 300 }));
    store[key] = { sb, sn, r1, r2 };
    fs.writeFileSync(file, JSON.stringify(store, null, 2));
    console.log(`[judge] ${key} r1=${r1?.winner} r2=${r2?.winner}`);
  });
  console.log("judge done ->", file);
}

/* ---------------------------------------------------------------- report */
const BANNED = /(辛苦|早点睡|早点休息|多喝热水|喝热水|抱抱|宝宝|方便吗|可以吗|要不要|好不好|你怎么了|发生什么|别难过|想开点|会好的|后劲|品了半天|此题|省流量|算命|吱声|我也不是非要|没下文)/;

function metrics(store, models) {
  const res = {};
  for (const m of models) {
    let total = 0, parsed = 0, kept = 0, errs = 0, bannedHit = 0, lenSum = 0, lenN = 0, cover3 = 0, n = 0, final3 = 0;
    for (const c of cases) {
      const e = store[`${m}|${c.id}`];
      if (!e) continue;
      n++;
      if (e.raw.startsWith("__ERR__")) errs++;
      parsed += e.parsed.length;
      kept += e.kept.length;
      total += 1;
      const picks = finalThree(e);
      if (picks.length >= 3) final3++;
      const angles = new Set(e.parsed.filter((p) => e.kept.includes(p.text)).map((p) => p.angle));
      if (angles.size >= 3) cover3++;
      for (const p of e.parsed) {
        if (BANNED.test(p.text)) bannedHit++;
        lenSum += [...p.text].length;
        lenN++;
      }
    }
    res[m] = {
      cases: n,
      err: errs,
      parsedAvg: +(parsed / Math.max(1, n)).toFixed(1),
      gatePass: +(kept / Math.max(1, parsed)).toFixed(3),
      bannedRate: +(bannedHit / Math.max(1, parsed)).toFixed(3),
      avgLen: +(lenSum / Math.max(1, lenN)).toFixed(1),
      full3: `${final3}/${n}`,
      cover3angles: `${cover3}/${n}`,
    };
  }
  return res;
}

function cmdReport(modelArg) {
  const models = pickModels(modelArg);
  const base = fs.existsSync(path.join(TMP, "gen_base.json")) ? JSON.parse(fs.readFileSync(path.join(TMP, "gen_base.json"), "utf8")) : {};
  const neu = fs.existsSync(path.join(TMP, "gen_new.json")) ? JSON.parse(fs.readFileSync(path.join(TMP, "gen_new.json"), "utf8")) : {};
  console.log("=== 机械指标（生产闸门）===");
  console.log("BASE", JSON.stringify(metrics(base, models), null, 1));
  console.log("NEW ", JSON.stringify(metrics(neu, models), null, 1));
  const jf = path.join(TMP, "judge.json");
  if (!fs.existsSync(jf)) return;
  const judge = JSON.parse(fs.readFileSync(jf, "utf8"));
  console.log("\n=== 盲评（双序一致才算胜，否则平）===");
  for (const m of models) {
    let nw = 0, bw = 0, tie = 0, n = 0;
    const sc = { base: { real: 0, fit: 0, tension: 0, safe: 0, k: 0 }, neu: { real: 0, fit: 0, tension: 0, safe: 0, k: 0 } };
    for (const c of cases) {
      const e = judge[`${m}|${c.id}`];
      if (!e) continue;
      n++;
      // r1: X=base Y=new ; r2: X=new Y=base
      const w1 = e.r1?.winner === "X" ? "base" : e.r1?.winner === "Y" ? "new" : "tie";
      const w2 = e.r2?.winner === "X" ? "new" : e.r2?.winner === "Y" ? "base" : "tie";
      if (w1 === w2 && w1 === "new") nw++;
      else if (w1 === w2 && w1 === "base") bw++;
      else tie++;
      for (const [r, bk, nk] of [[e.r1, "X", "Y"], [e.r2, "Y", "X"]]) {
        if (!r?.[bk] || !r?.[nk]) continue;
        for (const d of ["real", "fit", "tension", "safe"]) {
          sc.base[d] += Number(r[bk][d]) || 0;
          sc.neu[d] += Number(r[nk][d]) || 0;
        }
        sc.base.k++;
        sc.neu.k++;
      }
    }
    const avg = (o) => Object.fromEntries(["real", "fit", "tension", "safe"].map((d) => [d, +(o[d] / Math.max(1, o.k)).toFixed(2)]));
    console.log(`${MODELS[m].label}: 新胜 ${nw} / 旧胜 ${bw} / 平 ${tie}（共 ${n}）`);
    console.log("   旧分:", JSON.stringify(avg(sc.base)), " 新分:", JSON.stringify(avg(sc.neu)));
  }
}

/* ------------------------------------------------------------------- run */
if (cmd === "hits") await cmdHits();
else if (cmd === "gen") await cmdGen(arg1, arg2);
else if (cmd === "judge") await cmdJudge(arg1);
else cmdReport(arg1);
