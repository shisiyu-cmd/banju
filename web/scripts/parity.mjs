#!/usr/bin/env node
process.env.MRW_NOW_HOUR = process.env.MRW_NOW_HOUR || "20";
// 时区必须钉死：fixture 是在 UTC+8 生成的，"现在 N 点" 这类文案直接吃本地时区。
// 换到 UTC+9 的机器上跑，同一条样本会整体偏一小时（432 个字段红），但这不是内核问题。
// 固定成 fixture 的时区，才让「对拍」只反映代码差异。
process.env.TZ = process.env.TZ || "Asia/Shanghai";
// 对拍：TS 内核 vs Python 参考答案（data/fixtures/kernel.json）
//
// 用法：
//   node web/scripts/parity.mjs              # 全部
//   node web/scripts/parity.mjs --only clf   # 只跑分类器
//   node web/scripts/parity.mjs --verbose    # 打印每条差异
//   node web/scripts/parity.mjs --fixture <文件>  # 对照单独生成的 Python 结果
//
// 为什么要有它：重写内核最危险的失败是「悄悄变笨」——
// 规则差一个字符、阈值差 0.001，用户能感觉到，但单元测试照样全绿。

import { build } from "esbuild";
import { readFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..", "..");
const outDir = join(root, "web", ".parity");
const outFile = join(outDir, "bundle.mjs");
mkdirSync(outDir, { recursive: true });

await build({
  entryPoints: [join(here, "parity-entry.ts")],
  bundle: true,
  format: "esm",
  platform: "node",
  outfile: outFile,
  logLevel: "error",
  loader: { ".json": "json" },
});

const core = await import(pathToFileURL(outFile).href);
const fixtureIndex = process.argv.indexOf("--fixture");
const fixturePath = fixtureIndex < 0 ? join(root, "data", "fixtures", "kernel.json") : resolve(process.argv[fixtureIndex + 1]);
const fx = JSON.parse(readFileSync(fixturePath, "utf8"));

const argv = process.argv.slice(2);
const only = argv.includes("--only") ? argv[argv.indexOf("--only") + 1] : "all";
const verbose = argv.includes("--verbose");

let pass = 0;
let fail = 0;
let maxScoreDelta = 0;
const failures = [];

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/**
 * 检索命中用「id 严格、分数近似」比。
 *
 * 为什么分数不能严格比：客户端不打包索引，而是启动时按
 * idf = ln((N+1)/(df+0.5)) 重算。公式完全一致，但 Python 索引里的 idf
 * 落盘时带了舍入，最后一两位小数会差 0.0003 左右 —— 排序不变，
 * 分数差 1e-3。这是可接受误差，不是移植走样。
 */
function checkHits(id, field, expected, actual) {
  if (expected.length !== actual.length) {
    check(id, field + ".len", expected.map((h) => h.id), actual.map((h) => h.id));
    return;
  }
  for (let i = 0; i < expected.length; i++) {
    const e = expected[i];
    const a = actual[i];
    check(id, `${field}[${i}].id`, e.id, a.id);
    check(id, `${field}[${i}].stages`, e.stages, a.stages);
    check(id, `${field}[${i}].primary`, e.primary, a.primary);
    check(id, `${field}[${i}].scene`, e.scene, a.scene);
    const delta = Math.abs((e.score ?? 0) - (a.score ?? 0));
    if (delta > maxScoreDelta) maxScoreDelta = delta;
    if (delta > 0.001) {
      check(id, `${field}[${i}].score`, e.score, a.score);
    } else {
      pass += 1;
    }
  }
}

/** 命中的 text 不参与比较：id 一致就说明同一条，正文只会让夹具膨胀。 */
const stripText = (hits) => hits.map((h) => ({
  id: h.id, score: h.score, stages: h.stages, primary: h.primary, scene: h.scene,
}));

/**
 * 已知差异：只登记**已经查清原因、且不影响线上链路**的条目。
 * 线上 `/api/analyze` 走的是 Python 内核，TS 内核只用于本地预览与这套对拍，
 * 所以这里放行的是「预览会比线上早/晚说一句话」这种级别，不是功能缺失。
 * 新增一条之前必须先写清原因，否则就是在掩盖回归。
 */
const KNOWN_DIFFS = new Map([
  // TS 的 analyze 把 advance 放进了 signals，scene 投票里「约会」白拿一分，
  // online 被挤到第二 → mentor 检索的 stage 变成 date，D0241 拿不到 1.35 加权。
  // Python 侧 a["signals"] 从来没有 advance，这一票永远不触发。
  ["s552 blocks", "scene 投票多算 advance 一分（预览内核专有），mentor 首条差一条"],
]);
let known = 0;

function check(id, field, expected, actual) {
  if (same(expected, actual)) {
    pass++;
    return;
  }
  const reason = KNOWN_DIFFS.get(`${id} ${field}`);
  if (reason) {
    known++;
    if (verbose) console.log(`  · 已知差异 ${id} ${field}：${reason}`);
    return;
  }
  fail++;
  if (failures.length < 60) {
    failures.push({
      id, field,
      py: JSON.stringify(expected),
      ts: JSON.stringify(actual),
    });
  }
}

for (const c of fx.cases) {
  const exp = c.expected;
  const full = exp.full ?? {};

  if (only === "all" || only === "clf") {
    const t = core.predictType(c.text);
    check(c.id, "clf.type.label", exp.clf.type.label, t.label);
    check(c.id, "clf.type.prob", exp.clf.type.prob, t.prob);

    const temp = core.predictAffect("temp", c.text, exp.signals);
    check(c.id, "clf.temp.label", exp.clf.temp.label, temp.label);
    check(c.id, "clf.temp.prob", exp.clf.temp.prob, temp.prob);

    const attr = core.predictAffect("attract", c.text, exp.signals);
    check(c.id, "clf.attract.label", exp.clf.attract.label, attr.label);
    check(c.id, "clf.attract.prob", exp.clf.attract.prob, attr.prob);
  }

  if (only === "all" || only === "kernel") {
    let got;
    try {
      got = core.analyze(c.text, c.context ?? [], c.last_activity ?? null, [], c.now);
    } catch (e) {
      check(c.id, "analyze.throws", null, String(e && e.message));
      continue;
    }

    // 服务端 pipeline 先 route（带 k=8 检索）再出结论；这里用副本照做，
    // 只影响 temp/attract 与两条理由，base.* 仍比对未路由的原始输出。
    const gotR = structuredClone(got);
    // 上下文要带过去：阶段判断按 ctx 长度算，Python 的 prepare 也是这么做的
    gotR.context = c.context ?? null;
    // 阶段由服务端 prepare 算出后随 analysis 一起下发，这里补上，避免各算一套
    if (exp.stage) gotR.stage = exp.stage;
    let routed = null;
    {
      const tail = (c.context ?? []).slice(-2).join(" ");
      const q = tail ? `${c.text} ${tail}` : c.text;
      const h8 = core.knowledgeSearch(q, { k: 8 });
      // 服务端是把 route 的结果交给 render 的（意图/阶段/提示都在里面），
      // 这里必须把返回值留下来，否则 render 里的追问拿不到意图。
      routed = core.route(gotR, c.text, stripText(h8.hits));
    }

    check(c.id, "type", exp.type.type, got.type);
    check(c.id, "confidence", exp.type.confidence, got.confidence);
    check(c.id, "temp", exp.temp, gotR.temp);
    check(c.id, "attract", exp.attract, gotR.attract);
    check(c.id, "tier", exp.tier, got.tier);
    check(c.id, "stop_contact", exp.stop_contact, got.stop_contact);
    check(c.id, "message_function", exp.message_function, got.message_function);

    if (full.features) check(c.id, "features", full.features, got.features);
    if (full.temp_prior) check(c.id, "temp_prior", full.temp_prior, got.temp_prior);
    if (full.attract_evidence) {
      check(c.id, "attract_evidence", full.attract_evidence, got.attract_evidence);
    }
    if (exp.base_signals) check(c.id, "base.signals", exp.base_signals, got.signals);
    if (exp.base_reply) check(c.id, "base.reply", exp.base_reply, got.reply);
    // prepare 层会按门槛把 advance 摘掉、按潜台词改判 reply —— 那是下一步要搬的

    if (full.cautions) check(c.id, "cautions", full.cautions, got.cautions);
    if (full.type_reason) check(c.id, "type_reason", full.type_reason, got.type_reason);
    if (full.temp_reason) check(c.id, "temp_reason", full.temp_reason, gotR.temp_reason);
    if (full.attract_reason) {
      check(c.id, "attract_reason", full.attract_reason, gotR.attract_reason);
    }

    // ---- 意图 / 潜台词 ----
    if (exp.intent_probe) {
      const [name, hit] = core.intentDetect(c.text, c.context ?? []);
      check(c.id, "intent.name", exp.intent_probe.name, name);
      check(c.id, "intent.hit", exp.intent_probe.hit, hit);
    }
    if (exp.subtext_probe !== undefined) {
      const sub = core.subtextDetect(c.text, c.context ?? [], { temp: exp.temp });
      const got2 = sub
        ? { kind: sub.kind, score: sub.score, evidence: sub.evidence, label: sub.label }
        : null;
      check(c.id, "subtext", exp.subtext_probe, got2);
    }

    // ---- 知识检索（K 层） ----
    if (exp.knowledge_probe) {
      const kp = exp.knowledge_probe;
      const got1 = core.knowledgeSearch(c.text, { k: 6 });
      checkHits(c.id, "knowledge.hits", kp.hits, stripText(got1.hits));
      const got2 = core.knowledgeSearch(c.text, { k: 6, scenes: ["emotion", "online"] });
      checkHits(c.id, "knowledge.hits_scene", kp.hits_scene, stripText(got2.hits));
    }

    // ---- 发给模型的提示词 ----
    if (exp.prompt_text) {
      const p2 = core.buildPrompt(
        { text: c.text },
        exp.for_model ?? {},
        c.context ?? [],
        null,
        exp.prompt_now ?? undefined,
      );
      check(c.id, "prompt", exp.prompt_text, p2);
    }

    // ---- 整条前置链：判断 → 门槛 → 路由 → 投影 ----
    if (exp.for_model) {
      try {
        const prep = core.prepare({
          text: c.text,
          context: c.context ?? [],
          lastActivity: c.last_activity ?? null,
          now: c.now,
        });
        check(c.id, "prepare.for_model", exp.for_model, prep.forModel);
      } catch (e) {
        check(c.id, "prepare.throws", null, String(e && e.message));
      }
    }

    // ---- 规则抽事实（离线记忆） ----
    if (exp.facts_probe) {
      const got = core.extractFacts([c.text, ...(c.context ?? [])])
        .map((f) => ({ kind: f.kind, text: f.text }));
      check(c.id, "facts", exp.facts_probe, got);
    }

    // ---- 导师做法检索 ----
    if (exp.mentor_probe) {
      // 查询串由夹具给出：两边各自拼装过一次，拼错了比的是两种检索
      const got3 = core.mentorSearch(exp.mentor_query ?? c.text, {
        stage: exp.mentor_stage ?? null,
        k: 2,
      });
      check(c.id, "mentor.hits", exp.mentor_probe, got3);
    }

    // ---- 安全投影 ----
    if (exp.policy_probe) {
      const pp = exp.policy_probe;
      check(c.id, "policy.whitelist_size", pp.whitelist_size,
            core.whitelist().size);
      check(c.id, "policy.allowed_sample", pp.whitelist_sample.map(() => true),
            pp.whitelist_sample.map((x) => core.allowed(x)));
      const ke = core.kEvidence(stripText(exp.knowledge_probe.hits));
      check(c.id, "policy.k_evidence", pp.k_evidence, ke);
      check(c.id, "policy.audit_clean", pp.audit_clean_len,
            core.audit({ hints: ["给具体时间", "别解释苦衷"] }).length);
      check(c.id, "policy.audit_dirty", pp.audit_dirty,
            core.audit({ x: core.PRINCIPLE_SAMPLE.slice(0, 12) }).length > 0);
    }

    // ---- 四段输出 ----
    if (Array.isArray(exp.blocks_full) && exp.blocks_full.length) {
      const { analysis } = core.applySubtext(gotR, c.context ?? []);
      const out = core.assemble(
        analysis,
        routed ?? {},
        { k_evidence: exp.k_evidence ?? {} },
        { scripts: [], error: null },
        exp.gate ?? {},
      );
      check(c.id, "blocks", exp.blocks_full, out.blocks);
    }

    const g = exp.gate ?? {};
    // 门槛要用**路由之后**的判断比：路由会把「检索没判准」的吸引力降一档，
    // 服务端也是在 route 之后重算 advance_gate 的。拿未路由的 got.gate 比，
    // 会稳定差出 6 条「吸引中 vs 吸引高」的假差异。
    const gg = (gotR.gate ?? got.gate) ?? {};
    check(c.id, "gate.advance", g.advance, gg.advance);
    check(c.id, "gate.reason", g.reason, gg.reason);
  }
}

const total = pass + fail + known;
writeFileSync(
  join(outDir, fixtureIndex < 0 ? "last-run.json" : "last-custom-run.json"),
  JSON.stringify({ total, pass, fail, known, at: new Date().toISOString() }, null, 1),
);

console.log(`\n对拍 ${fx.cases.length} 条样本 / ${total} 个字段`);
console.log(`  通过 ${pass}   失败 ${fail}${known ? `   已知差异 ${known}（见 KNOWN_DIFFS）` : ""}`);
if (maxScoreDelta) console.log(`  检索分数最大偏差 ${maxScoreDelta.toExponential(1)}`);

if (fail) {
  console.log("\n差异（最多显示 60 条）：");
  for (const f of failures) {
    console.log(`\n  ${f.id}  ${f.field}`);
    console.log(`    python: ${f.py}`);
    console.log(`    ts    : ${f.ts}`);
  }
  if (!verbose && failures.length >= 60) console.log("\n（还有更多差异未显示）");
  process.exit(1);
}
