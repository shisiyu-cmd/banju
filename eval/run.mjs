// 话术评测台。
//
//   node eval/run.mjs                  # 跑 baseline 快照（不联网，CI 用这个）
//   node eval/run.mjs --live --limit 24 --token bj_xxx
//                                      # 真打 /api/turn，出一份新报告
//   node eval/run.mjs --live --judge   # 再加一层模型打分（多花额度，默认关）
//   --live --pipeline 复现判断、L2 桥接和流式生成。会额外消耗判断额度。
//
// 两种模式都输出同一套指标：通过率、平均分、违规分布、最差的几条。

import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildCases } from "./cases.mjs";
import { scoreCase, summarize } from "./score.mjs";
import { evaluatePipeline } from "./pipeline.mjs";
import { auditRules } from "./rules.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const API = process.env.EVAL_API || "https://banju-api.example.workers.dev";

function parseArgs(argv) {
  const out = { live: false, judge: false, limit: 24, gate: 0.8, token: "", saveBaseline: false, start: 0, fresh: false, hybrid: false, repeat: 1, panel: "", limitSet: false, ablate: "", ids: "", rulesGate: 0 };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--live") out.live = true;
    else if (a === "--judge") out.judge = true;
    else if (a === "--pipeline") out.pipeline = true;
    else if (a === "--save-baseline") out.saveBaseline = true;
    else if (a === "--fresh") out.fresh = true;
    else if (a === "--hybrid") out.hybrid = true;
    else if (a === "--limit") { out.limit = Number(argv[++i]) || out.limit; out.limitSet = true; }
    else if (a === "--start") out.start = Number(argv[++i]) || 0;
    else if (a === "--gate") out.gate = Number(argv[++i]);
    else if (a === "--rules-gate") out.rulesGate = Number(argv[++i]);
    else if (a === "--floor") out.floor = Number(argv[++i]);
    else if (a === "--token") out.token = argv[++i] || "";
    else if (a === "--panel") out.panel = argv[++i] || "";
    else if (a === "--ablate") out.ablate = argv[++i] || "";
    else if (a === "--ids") out.ids = argv[++i] || "";
    else if (a === "--repeat") out.repeat = Math.max(1, Number(argv[++i]) || 1);
  }
  return out;
}

// 冻结面板：只跑 eval/panels/<name>.json 里的 id（core-v1 / heldout-v1）。
// 没有面板时沿用 --start / --limit 的老跑法。
function applyPanel(cases, name) {
  if (!name) return cases;
  const p = join(HERE, "panels", name + ".json");
  let ids;
  try {
    ids = new Set(JSON.parse(readFileSync(p, "utf8")).ids);
  } catch {
    throw new Error(`找不到面板 ${name}（${p}）`);
  }
  const picked = cases.filter((c) => ids.has(c.id));
  if (!picked.length) throw new Error(`面板 ${name} 里的 id 一条都没对上，用例可能改过 id`);
  return picked;
}

function stamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

function ruleLine(cases, results) {
  const rows = auditRules(cases, results);
  if (!rows.length) return "";
  return "规则合规：" + rows.map((r) => `${r.key} ${r.ok}/${r.hit}${r.rate < 1 ? "（" + Object.entries(r.whys).map(([k, v]) => k + "×" + v).join("·") + "）" : ""}`).join(" · ");
}

function printReport(title, results, extra = "") {
  const sum = summarize(results);
  console.log(`\n== ${title} ==`);
  console.log(`用例 ${sum.cases} · 通过 ${sum.passed}（${(sum.passRate * 100).toFixed(1)}%）· 平均 ${sum.avg} 分`);
  if (extra) console.log(extra);
  const codes = Object.entries(sum.violations).sort((a, b) => b[1] - a[1]);
  if (codes.length) console.log("违规：" + codes.map(([k, v]) => `${k}×${v}`).join(" · "));

  const worst = [...results].sort((a, b) => a.score - b.score).slice(0, 5);
  if (worst.length) {
    console.log("最差 5 条：");
    for (const r of worst) {
      const why = r.violations.slice(0, 2).map((v) => v.code).join("/") || r.angles.join("+") || "分低";
      console.log(`  ${r.id}  ${r.score} 分  ${why}  「${(r.scripts || []).join("」/「").slice(0, 60)}」`);
    }
  }
  return sum;
}

function scoreAll(samples) {
  const all = buildCases();
  const cases = new Map(all.map((c) => [c.id, c]));
  // 用例改过 id 之后，旧快照里的 id 就对不上了 —— 以前这里直接 continue，
  // 于是整份快照 0 用例、0% 通过，看起来像「话术全坏了」。按她原话兜底认领。
  const byHer = new Map(all.map((c) => [c.her, c]));
  const results = [];
  let drifted = 0;
  for (const s of samples) {
    let c = cases.get(s.id);
    if (!c && s.her) {
      c = byHer.get(s.her);
      if (c) drifted++;
    }
    if (!c) continue;
    const r = scoreCase(c, s.scripts);
    results.push({ id: s.id, her: c.her, stage: c.stage, topic: c.topic, scripts: s.scripts, ...r });
  }
  return results;
}

function runOffline(args) {
  const dir = join(HERE, "baseline");
  let files = [];
  try {
    files = readdirSync(dir).filter((f) => f.endsWith(".json")).sort();
  } catch {
    console.error("没有 baseline/：先跑一次 --live --save-baseline");
    process.exit(2);
  }
  if (!files.length) {
    console.error("baseline/ 是空的：先跑一次 --live --save-baseline");
    process.exit(2);
  }

  let worstSum = null;
  for (const f of files) {
    const snap = JSON.parse(readFileSync(join(dir, f), "utf8"));
    const results = scoreAll(snap.samples || []);
    const sum = printReport(`${f}（${snap.version || "?"} · ${snap.created || "?"}）`, results);
    if (!results.length) console.error(`  ${f} 一条也没认领上：用例 id 和 her 都对不上，这份快照该重建了`);
    // 基线可以自带门槛：硬骨头那套本来就过不了 80%，它记的是「别再退步」的底线
    const floor = snap.expect && typeof snap.expect.minPassRate === "number" ? snap.expect.minPassRate : args.gate;
    if (sum.passRate < floor) {
      console.error(`  ${f} 低于自己的底线：${(sum.passRate * 100).toFixed(1)}% < ${(floor * 100).toFixed(0)}%`);
      worstSum = { passRate: sum.passRate, floor };
    } else if (!worstSum) {
      worstSum = { passRate: sum.passRate, floor };
    }
  }

  if (worstSum && worstSum.passRate < worstSum.floor) {
    console.error(`\n低于门槛：通过率 ${(worstSum.passRate * 100).toFixed(1)}% < ${(worstSum.floor * 100).toFixed(0)}%`);
    process.exit(1);
  }
  console.log("\n门槛：通过");
}

async function callTurn(c, token, fresh, pipeline) {
  const round = globalThis.crypto?.randomUUID?.() || String(Date.now()) + Math.random().toString(16).slice(2);
  const headers = {
      "content-type": "application/json",
      "user-agent": "Mozilla/5.0 (banju eval)",
      "x-banju-token": token,
      "x-banju-round": round,
      ...(globalThis.__ABLATE ? { "x-banju-eval-key": process.env.EVAL_ABLATE_KEY || "" } : {}),
  };
  const body = {
      text: c.her,
      context: c.ctx,
      conv: "eval",
      memory: { stage: c.stage },
      round,
      ...(fresh ? { cache: false } : {}),
      ...(globalThis.__HYBRID ? { hybrid: true } : {}),
      ...(globalThis.__ABLATE ? { ablate: globalThis.__ABLATE } : {}),
  };
  if (pipeline) return evaluatePipeline(API, headers, body);
  const res = await fetch(`${API}/api/turn`, { method: "POST", headers, body: JSON.stringify(body) });
  const text = await res.text();
  let data = null;
  try {
    data = JSON.parse(text);
  } catch {
    return { scripts: [], error: `HTTP ${res.status}: ${text.slice(0, 120)}` };
  }
  if (!res.ok || data.gen_error) {
    return { scripts: data.scripts || [], error: data.gen_error || `HTTP ${res.status}` };
  }
  return { scripts: data.scripts || [], error: "" };
}

async function judge(c, scripts, token) {
  const prompt = [
    "你在给一段「回她一句话」的话术打分，只输出 JSON。",
    `她说的：${c.her}`,
    `上文：${c.ctx.join(" / ") || "（无）"}`,
    `阶段：${c.stage}`,
    "候选：",
    ...scripts.map((s, i) => `${i + 1}. ${s}`),
    '优先看首选能否直接发，再看不同火候的备选。六项各打 1–5 分。判断是否准确、真人口语、进退节奏、上下文真实、是否好接（收尾时看是否收得住）、Mikey 式平视和轻松感。编个人经历或拒绝后施压须指出。',
    '只输出 {"judgment":n,"natural":n,"rhythm":n,"context":n,"followup":n,"style":n,"why":"一句话"}。',
  ].join("\n");

  const round = globalThis.crypto?.randomUUID?.() || String(Date.now());
  const res = await fetch(`${API.replace("banju-api", "banju-relay")}/api/relay`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "user-agent": "Mozilla/5.0 (banju eval)",
      "x-relay-target": "hosted",
      "x-banju-token": token,
      "x-banju-round": round,
    },
    body: JSON.stringify({
      temperature: 0.2,
      max_tokens: 200,
      thinking: { type: "disabled" },
      messages: [{ role: "user", content: prompt }],
    }),
  });
  const text = await res.text();
  if (!res.ok) return null;
  let content = text;
  try { content = JSON.parse(text)?.choices?.[0]?.message?.content ?? text; } catch { /* 纯文本 */ }
  const m = String(content).match(/\{[\s\S]*\}/);
  if (!m) return null;
  try {
    const j = JSON.parse(m[0]);
    const weights = { judgment: 25, natural: 25, rhythm: 20, context: 15, followup: 10, style: 5 };
    if (Object.keys(weights).some(k => !Number.isFinite(j[k]) || j[k] < 1 || j[k] > 5)) return null;
    const avg = Object.entries(weights).reduce((total, [k, weight]) => total + j[k] * weight, 0) / 100;
    return { ...j, avg: +avg.toFixed(2) };
  } catch {
    return null;
  }
}

async function runRound(cases, args, fresh, offset) {
  const results = [];
  let failures = 0;
  for (let i = 0; i < cases.length; i++) {
    const c = cases[i];
    process.stdout.write(`\r${offset + i + 1}/${offset + cases.length} ${c.id}            `);
    let got;
    try {
      got = await callTurn(c, args.token, fresh, args.pipeline);
    } catch (e) {
      got = { scripts: [], error: String(e).slice(0, 80) };
    }
    if (got.stopped) {
      results.push({ id: c.id, her: c.her, stage: c.stage, topic: c.topic, scripts: [], stopped: true });
      continue;
    }
    if (got.error) failures++;
    if (got.error && /登录|token/i.test(got.error)) {
      console.error(`\n账号码不能用：${got.error}`);
      process.exit(2);
    }
    const r = scoreCase(c, got.scripts);
    const row = { id: c.id, her: c.her, stage: c.stage, topic: c.topic, scripts: got.scripts, error: got.error, ...r };
    if (args.judge && got.scripts.length) {
      const j = await judge(c, got.scripts, args.token);
      if (j) {
        row.judge = j;
        row.score = Math.round(row.score * 0.7 + (j.avg / 5) * 100 * 0.3);
        row.pass = row.violations.length === 0 && row.score >= 60;
      }
    }
    results.push(row);
    await new Promise((r2) => setTimeout(r2, 250));
  }
  return { results, failures };
}

/** 多轮取均值：同一个用例跑 N 次，score 平均、过半算过、违规取并集。 */
function mergeRounds(cases, rounds) {
  return cases.map((c, i) => {
    const rows = rounds.map((rs) => rs[i]);
    const score = rows.reduce((sum, r) => sum + r.score, 0) / rows.length;
    const passN = rows.filter((r) => r.pass).length;
    const best = [...rows].sort((a, b) => b.score - a.score)[0];
    const violations = [];
    for (const r of rows) {
      for (const v of r.violations) {
        if (!violations.some((x) => x.code === v.code && x.script === v.script)) violations.push(v);
      }
    }
    return {
      ...best,
      violations,
      score: Math.round(score * 10) / 10,
      pass: passN * 2 >= rows.length,
      passes: `${passN}/${rows.length}`,
    };
  });
}

async function runLive(args) {
  globalThis.__HYBRID = args.hybrid === true;
  globalThis.__ABLATE = args.ablate || "";
  if (!args.token) {
    console.error("--live 需要 --token bj_xxx（账号码，走 /api/turn）");
    process.exit(2);
  }
  if (args.ablate && !process.env.EVAL_ABLATE_KEY) {
    console.error("live --ablate 需要服务端 EVAL_ABLATE_KEY 与本地同名环境变量");
    process.exit(2);
  }
  const lim = args.panel && !args.limitSet ? 9999 : args.limit;
  let cases = applyPanel(buildCases(), args.panel).slice(args.start, args.start + lim);
  if (args.ids) {
    const want = new Set(args.ids.split(",").map((x) => x.trim()).filter(Boolean));
    cases = buildCases().filter((c) => want.has(c.id));
    if (!cases.length) throw new Error("--ids 一条都没对上");
  }
  const rounds = Math.max(1, args.repeat || 1);
  // 多轮时必须绕缓存：同一句命中缓存会得到一模一样的三条，测出来等于没测
  const fresh = args.fresh || rounds > 1;
  const all = [];
  let failures = 0;
  for (let r = 0; r < rounds; r++) {
    if (rounds > 1) console.log(`\n-- 第 ${r + 1}/${rounds} 轮 --`);
    const got = await runRound(cases, args, fresh, 0);
    all.push(got.results);
    failures += got.failures;
  }
  process.stdout.write("\n");

  // 明确不回的局不评话术。多轮里有一轮不回就单列，保证比较的样本集合相同。
  const stopped = [...new Set(all.flat().filter(r => r.stopped).map(r => r.id))];
  if (stopped.length) {
    console.log("不回，单列复核，不计入话术分：" + stopped.join(", "));
    cases = cases.filter(c => !stopped.includes(c.id));
    for (let i = 0; i < all.length; i++) all[i] = all[i].filter(r => !stopped.includes(r.id));
    if (!cases.length) throw Error("没有可评分的话术，未计算通过率");
  }
  const results = rounds > 1 ? mergeRounds(cases, all) : all[0];
  const perRound = all.map((rs) => summarize(rs).passRate);

  const runDir = join(HERE, "runs");
  mkdirSync(runDir, { recursive: true });
  const out = join(runDir, `run-${stamp()}.json`);
  writeFileSync(
    out,
    JSON.stringify(
      {
        created: new Date().toISOString(),
        api: API,
        judge: args.judge,
        pipeline: Boolean(args.pipeline),
        stopped,
        repeat: rounds,
        panel: args.panel || null,
        ablate: args.ablate || null,
        per_round: perRound,
        samples: args.saveBaseline ? results.map((r) => ({ id: r.id, her: r.her, stage: r.stage, scripts: r.scripts })) : results,
      },
      null,
      2,
    ),
  );

  let extra = `请求失败 ${failures} 条 · 报告 ${out}`;
  if (rounds > 1) {
    const pct = perRound.map((x) => `${(x * 100).toFixed(1)}%`).join(" / ");
    const mean = perRound.reduce((a, b) => a + b, 0) / perRound.length;
    const sd = Math.sqrt(perRound.reduce((a, b) => a + (b - mean) ** 2, 0) / perRound.length) * 100;
    extra = `${rounds} 轮：${pct}（均值 ${(mean * 100).toFixed(1)}% ± ${sd.toFixed(1)}）\n` + extra;
  }
  if (rounds > 1) {
    // 轮间抖动：同一条用例在几轮里最高最低差多少、有几轮没过。
    // 抖得厉害的用例才是「调参调到平台」之后真正该盯的地方——均值看不出它们。
    const vol = cases
      .map((c, i) => {
        const ss = all.map((rs) => rs[i]?.score ?? 0);
        const mn = Math.min(...ss);
        const mx = Math.max(...ss);
        const pn = all.filter((rs) => rs[i]?.pass).length;
        return { id: c.id, mn, mx, spread: mx - mn, pn };
      })
      .sort((a, b) => b.spread - a.spread);
    const worst = vol.filter((v) => v.spread >= 12).slice(0, 5);
    if (worst.length) {
      extra += "\n抖动最大：" + worst.map((v) => `${v.id} ${v.mn}–${v.mx}（跨 ${v.spread}）过 ${v.pn}/${rounds}`).join(" · ");
    }
    const flips = vol.filter((v) => v.pn > 0 && v.pn < rounds).length;
    extra += `\n轮间翻转：${flips}/${cases.length} 条（至少一轮过、至少一轮没过）`;
  }
  extra = ruleLine(cases, results) + "\n" + extra;
  const sum = printReport(`live ${args.panel ? args.panel + " · " : ""}${cases.length} 条${rounds > 1 ? ` × ${rounds} 轮` : ""}${args.judge ? "（含模型打分）" : ""}`, results, extra);

  if (args.saveBaseline) {
    const dir = join(HERE, "baseline");
    mkdirSync(dir, { recursive: true });
    const file = join(dir, `seed-${stamp()}.json`);
    writeFileSync(
      file,
      JSON.stringify(
        {
          created: new Date().toISOString(),
          api: API,
          version: "live",
          ...(typeof args.floor === "number" ? { expect: { minPassRate: args.floor } } : {}),
          samples: results.map((r) => ({ id: r.id, her: r.her, stage: r.stage, scripts: r.scripts })),
        },
        null,
        2,
      ),
    );
    console.log(`已存 baseline：${file}`);
  }

  const gateOn = rounds > 1 ? perRound.reduce((a, b) => a + b, 0) / perRound.length : sum.passRate;
  if (gateOn < args.gate) {
    console.error(`\n低于门槛：通过率 ${(gateOn * 100).toFixed(1)}% < ${(args.gate * 100).toFixed(0)}%`);
    process.exit(1);
  }
  console.log(`\n门槛 ${(args.gate * 100).toFixed(0)}%：通过`);
  if (args.rulesGate > 0) {
    const rows = auditRules(cases, results);
    const bad = rows.filter((r) => r.rate < args.rulesGate);
    if (bad.length) {
      console.error(`规则合规不达标（门槛 ${(args.rulesGate * 100).toFixed(0)}%）：` + bad.map((r) => `${r.key} ${(r.rate * 100).toFixed(0)}%`).join(" · "));
      process.exit(1);
    }
    console.log(`规则合规 ${(args.rulesGate * 100).toFixed(0)}%：通过`);
  }
}

const args = parseArgs(process.argv.slice(2));
if (args.live) await runLive(args);
else runOffline(args);
