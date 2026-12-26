// Worker audit regressions: body limits, private ablation gate, shared candidate gate,
// provider-path enforcement, streaming fallback, and per-account cache isolation.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";
import { repeatsReply } from "../worker/src/replyQuality.mjs";

for (const [a, b, repeated] of [
  ["今天真累", "今天好累", true],
  ["周末看来是闺蜜专场", "周末看来是闺蜜的专场", true],
  ["这雨专挑加班的人下", "这雨专挑加班的人下呀！", true],
  ["今晚7:30楼下见", "今晚7:03楼下见", false],
  ["周六下午三点门口见", "周六下午四点门口见", false],
  ["今晚七点门口等你", "今晚七点半门口等你", false],
  ["周六晚上一块去吃饭", "周日晚上一块去吃饭", false],
  ["那我今晚就去接你", "那我今晚就不去接你", false],
  ["周末看来是闺蜜专场", "那我等你们的照片", false],
  ["哈哈", "哈哈哈", false],
]) {
  assert.equal(repeatsReply(a, b), repeated, a);
  assert.equal(repeatsReply(b, a), repeated, b);
}
console.log("PASS symmetric reply similarity, intensifiers, numbers, schedules and negation");

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const TEMP = join(ROOT, ".tmp", `worker-audit-${process.pid}-${Date.now()}`);
mkdirSync(TEMP, { recursive: true });
const encoder = new TextEncoder();

async function checkRetention(worker, relay, request, vectors, queryVec) {
  const { DatabaseSync } = await import("node:sqlite");
  const sqlite = new DatabaseSync(":memory:");
  const DB = { prepare(sql) {
    const s = sqlite.prepare(sql);
    let args = [];
    return {
      bind(...values) { args = values; return this; },
      async first() { return s.get(...args); },
      async run() { return { meta: s.run(...args) }; },
    };
  } };
  try {
    const now = Date.now(), sec = Math.floor(now / 1000);
    sqlite.exec(`
      CREATE TABLE turn_cache(key TEXT PRIMARY KEY, ts INTEGER, hits INTEGER, scripts TEXT, model TEXT);
      CREATE TABLE usage(device TEXT, day TEXT, n INTEGER, PRIMARY KEY(device,day));
      CREATE TABLE rounds(round_id TEXT PRIMARY KEY, user_id INTEGER, day TEXT, at INTEGER);
      CREATE TABLE vision_cache(hash TEXT PRIMARY KEY, result TEXT, provider TEXT, created_at INTEGER);
      CREATE TABLE users(id INTEGER PRIMARY KEY, disabled INTEGER, token TEXT);
      INSERT INTO users VALUES (1,0,'one'), (2,0,'two');
      CREATE TABLE rate_limit(ip TEXT, kind TEXT, win INTEGER, n INTEGER, PRIMARY KEY(ip,kind,win));
    `);
    for (const [table, column, cutoff] of [
      ["turn_cache", "ts", sec - 14 * 86400],
      ["vision_cache", "created_at", sec - 86400],
      ["rounds", "at", now - 30 * 86400000],
    ]) sqlite.prepare(`INSERT INTO ${table}(${column}) VALUES (?), (?), (?)`).run(cutoff - 1, cutoff, cutoff + 1);
    await worker.scheduled({ scheduledTime: now }, { DB });
    await relay.scheduled({ scheduledTime: now }, { DB });
    let embeds = 0, searches = 0;
    const env = {
      DB, AI: { run: async () => { embeds++; return { data: [queryVec] }; } },
      KVEC: { query: async (...args) => { searches++; return vectors.query(...args); } },
    };
    const judge = async (changes = {}, account = "fixture-one", device = "phone") => {
      const res = await worker.fetch(request("/api/analyze", {
        text: "忙了一天刚到家，今天加班好累", profile: { name: "本人测试" }, now: Date.now(),
        rerank: false, l2: false, ...changes,
      }, { "x-banju-token": account, "x-device": device }), env);
      assert.equal(res.status, 200);
      return res.json();
    };
    const first = await judge();
    assert.equal(first.cached, false);
    assert.equal(first.hybrid?.backend, "dense");
    const coldSearches = searches;
    assert(coldSearches > 0);
    const second = await judge();
    assert.equal(second.cached, true);
    assert.deepEqual(second.analysis, first.analysis);
    assert.deepEqual(second.quota, first.quota);
    assert.deepEqual([embeds, searches], [1, coldSearches]);
    assert.equal((await judge({}, "fixture-two")).cached, false);
    assert.equal((await judge({}, "fixture-one", "desktop")).cached, false);
    for (const changes of [{ cache: false }, { accountScope: "other" }, { conv: "other" },
      { ctx: ["她：到家了"] }, { profile: { name: "小林" } }, { facts: ["爱拍照"] },
      { me: { city: "上海" } }, { l2: true }, { hybrid: false }, { rerank: true }]) {
      assert.equal((await judge(changes)).cached, false, JSON.stringify(changes));
    }
    assert((await judge()).quota.used > second.quota.used);
    const cachedRow = sqlite.prepare("SELECT * FROM analyze_cache LIMIT 1").get();
    assert.doesNotMatch(cachedRow.key + Buffer.from(cachedRow.value).toString(), /fixture|本人测试|加班/);
    assert(Math.abs(cachedRow.expires - Date.now() - 1200000) < 10000);
    sqlite.exec("UPDATE analyze_cache SET expires = 1");
    assert.equal((await judge()).cached, false);
    await worker.scheduled({ scheduledTime: now }, { DB });
    assert.equal(sqlite.prepare("SELECT COUNT(*) n FROM analyze_cache").get().n, 1);
    let arbitrations = 0;
    env.SEARCH_KEY = "local";
    env.RELAY = { fetch: async () => {
      arbitrations++;
      if (arbitrations === 1) return new Response(null, { status: 503 });
      return jsonResponse(JSON.stringify({ should: true, label: "可以回", temp: "温",
        subtext: "在分享近况", move: "顺着加班聊", reason: "有具体细节" }));
    } };
    const semantic = { l2: true, ctx: ["她：最近一直加班", "我：今天呢"] };
    assert.equal((await judge(semantic)).arbiter, "l1_rules");
    const recovered = await judge(semantic);
    assert.equal(recovered.arbiter, "l2_semantic");
    assert.equal(recovered.cached, false);
    const beforeHit = [embeds, searches, arbitrations];
    const hit = await judge(semantic);
    assert.equal(hit.cached, true);
    assert.deepEqual(hit.verdict, recovered.verdict);
    assert.equal(arbitrations, 2);
    assert.deepEqual([embeds, searches, arbitrations], beforeHit);
    console.log("PASS scoped encrypted analysis reuse, fresh quota, expiry and Cron");
    for (const table of ["turn_cache", "vision_cache", "rounds"]) {
      assert.equal(sqlite.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n, 2, table);
    }
    const { handleVision } = await bundle("deploy/worker/src/vision.js", "vision-audit.mjs");
    const image = "data:image/png;base64,AA==";
    const digest = await crypto.subtle.digest("SHA-256", encoder.encode("v4:1:chat:" + image));
    sqlite.prepare("INSERT INTO vision_cache VALUES (?, '{}', 'test', ?)").run(Buffer.from(digest).toString("hex"), sec);
    const read = code => handleVision(request("/api/vision", { image, hint: "chat" }, { "x-banju-token": code }), { DB });
    assert.equal((await (await read("one")).json()).cached, true);
    assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM rate_limit WHERE kind='vision_user'").get().n, 0);
    assert.notEqual((await (await read("two")).json()).cached, true);
    assert.equal(sqlite.prepare("SELECT n FROM rate_limit WHERE kind='vision_user'").get().n, 1);
    console.log("PASS SQLite retention boundaries, vision cache isolation and quota");
    let demos = 0;
    const demo = (device, ip, db = DB) => worker.fetch(
      request("/api/demo-turn", { text: "刚到家才发现奶茶店没给我吸管" }, { "x-device": device, "cf-connecting-ip": ip }),
      { DB: db, SEARCH_KEY:"test", IP_SALT:"test", RELAY:{fetch: async () => { demos++; return jsonResponse(validCandidates()); }} },
    );
    const a = "192.0.2.10", b = "192.0.2.11";
    assert.equal((await (await demo("one",a)).json()).left, 1);
    assert.equal((await (await demo("two",a)).json()).left, 0);
    const used = demos;
    assert(used > 0);
    assert.equal((await demo("two",a)).status, 429);
    assert.equal((await demo("two",b,{ prepare() { throw Error("D1 down"); } })).status, 503);
    assert.equal(demos, used);
    assert.equal((await (await demo("two",b)).json()).left, 0);
    assert.equal((await demo("two",b)).status, 429);
    assert.equal((await demo("three",b)).status, 200);
    const parallel = await Promise.all([1,2,3].map(() => demo("shared","192.0.2.12")));
    assert.deepEqual(parallel.map(r=>r.status).sort(), [200,200,429]);
    assert(!sqlite.prepare("SELECT k FROM demo_quota").all().some(row => row.k.includes("192.0.2.")));
    const demoCount = sqlite.prepare("SELECT COUNT(*) n FROM demo_quota").get().n;
    sqlite.exec("INSERT INTO demo_quota VALUES ('2000-01-01','stale',2)");
    await worker.scheduled({ scheduledTime: now }, { DB });
    assert.equal(sqlite.prepare("SELECT COUNT(*) n FROM demo_quota").get().n, demoCount);
    console.log("PASS landing demo limits concurrent requests by device and hashed IP before generation");
  } finally { sqlite.close(); }
}

async function bundle(entry, name, define = {}) {
  const outfile = join(TEMP, name);
  await build({
    entryPoints: [resolve(ROOT, entry)],
    bundle: true,
    format: "esm",
    platform: "neutral",
    target: "es2022",
    outfile,
    loader: { ".json": "json" },
    define,
    legalComments: "none",
  });
  return import(`${pathToFileURL(outfile).href}?v=${Date.now()}-${Math.random()}`);
}

function validCandidates() {
  return JSON.stringify(["这会儿我刚坐下", "刚准备倒杯水", "说来话长"]);
}

function unpackPackRow(pack, rowIdx) {
  const buf = Buffer.from(pack.bankB64, "base64");
  const scale = buf.readFloatLE(rowIdx * 4);
  const offset = pack.bankCount * 4 + rowIdx * pack.dim;
  return Array.from({ length: pack.dim }, (_, j) => buf.readInt8(offset + j) * scale);
}

function jsonResponse(content) {
  return new Response(JSON.stringify({ choices: [{ message: { content } }] }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

class MemoryStatement {
  constructor(db, sql) {
    this.db = db;
    this.sql = sql;
    this.args = [];
  }
  bind(...args) {
    this.args = args;
    return this;
  }
  async run() {
    if (this.sql.startsWith("INSERT OR REPLACE INTO turn_cache")) {
      const [key, ts, , scripts] = this.args;
      this.db.rows.set(key, { scripts, ts, hits: 0 });
    } else if (this.sql.startsWith("UPDATE turn_cache SET hits")) {
      const row = this.db.rows.get(this.args[0]);
      if (row) row.hits++;
    }
    return { meta: { changes: 1 } };
  }
  async first() {
    if (this.sql.startsWith("SELECT scripts, ts FROM turn_cache")) {
      return this.db.rows.get(this.args[0]) ?? null;
    }
    return null;
  }
  async all() {
    const results = this.sql.includes("FROM pair_items")
      ? (this.db.pairs ?? []).filter((pair) => this.args.includes(pair.id)) : [];
    return { results };
  }
}

class MemoryDb {
  constructor() {
    this.rows = new Map();
  }
  prepare(sql) {
    return new MemoryStatement(this, sql);
  }
}

async function waitForRows(db, count) {
  for (let i = 0; i < 40; i++) {
    if (db.rows.size >= count) return;
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  assert.equal(db.rows.size, count, `cache rows should reach ${count}`);
}

try {
  const turn = await bundle("worker/src/turn.ts", "turn-audit.mjs");
  const { gateCandidates, writeScripts, streamScripts } = turn;
  const grounded = { text: "我有润喉糖", ctx: ["她：有润喉糖"] };
  // 允许适度生活化发挥（润喉糖/刚被组长念完），同时依然拦截临床/客服套话（喝口温水）
  assert.deepEqual(gateCandidates(["我这边刚好有润喉糖", "我这边刚被组长念完", "喝口温水别硬扛"], grounded), ["我这边刚好有润喉糖", "我这边刚被组长念完"]);
  const shared = { text: "这盆绿萝的叶子都黄了", ctx: ["她：我养死过一盆仙人掌"] };
  // 依然拦照搬她刚说过的「养死仙人掌」以及凭空编造「上次约的/又扑空」
  assert.deepEqual(gateCandidates(["我养死过一盆仙人掌", "上次约的咖啡还算数不", "别又让我扑空"], shared), []);
  assert.deepEqual(gateCandidates(["我养死过一盆仙人掌"], { ...shared, ctx: ["我：之前养死过一盆仙人掌"] }), ["我养死过一盆仙人掌"]);
  assert.deepEqual(gateCandidates(["烧到多少度了？药吃了没", "还惦记着回我，这待遇不错"], { text:"今天发烧了", ctx:[] }), []);
  // 真难受允许真诚温暖安慰，依然拦截「身体在报警/胖瘦先不评价/嘲讽」
  assert.deepEqual(gateCandidates(["别自己跟自己较劲了 歇会儿", "胖瘦先不评价，焦虑到想吐是身体在报警了"], { text: "焦虑得想吐", ctx: [] }), ["别自己跟自己较劲了 歇会儿"]);
  const hesitant = { text: "有点快吧哈哈", ctx: ["我：来我家看电影？"] };
  assert.deepEqual(gateCandidates(["快什么呀，咱们慢慢来"], hesitant), []);
  assert.deepEqual(gateCandidates(["第一次见面选你家确实不太方便"], {text:"第一次见就去你家不太好吧",ctx:[]}), []);
  // 恢复 Mikey 低压短台阶（不自在随时走 / 先去楼下逛一圈）放行
  assert.deepEqual(gateCandidates(["不自在随时走 我不拦", "先去楼下逛一圈 再决定上不上"], hesitant), ["不自在随时走 我不拦", "先去楼下逛一圈 再决定上不上"]);
  assert.deepEqual(gateCandidates(["对着你这狗才甜起来的"], {text:"背了多少句",ctx:["我：小狗拉花不错"]}), []);
  assert.deepEqual(gateCandidates(["橘子够不够换你的展", "你平时喜欢逛哪儿？"], {text:"你都不说自己，老问我",ctx:[]}), []);
  assert.deepEqual(gateCandidates(["舍得吃，为何又焦虑？", "焦虑到想吐，这感觉挺实在的"], {text:"焦虑得想吐",ctx:[]}), []);
  assert.deepEqual(gateCandidates(["两个月白熬了，这名单眼瞎"], {text:"名单里还是没有我",ctx:[]}), []);
  const prompts = await bundle("worker/src/mikeyPrompt.ts", "voice-audit.mjs");
  // 硬止损（别联系）才隐藏对答示例，普通矜持/高张力局照常喂入四层知识库
  const stoppedPrompt = prompts.buildMikeyUserPrompt({
    text: "以后别再联系我了", ctx: [], want: 6, guardrails: [],
    example: "上楼吧", pairHits: [{src:"mikey",her:"来呀",reply:"现在就去你家"}],
  });
  assert.doesNotMatch(stoppedPrompt, /上楼吧|现在就去你家/);
  const aggressivePrompt = prompts.buildMikeyUserPrompt({
    text: "我有男朋友了", ctx: [], want: 6, tone: "aggressive", guardrails: [],
    pairHits: [{src:"mikey",her:"我有男朋友",reply:"那我先排个队看看他眼光"}],
  });
  assert.match(aggressivePrompt, /强势进攻模式/);
  assert.match(aggressivePrompt, /那我先排个队看看他眼光/);
  assert.equal(prompts.selectScenarioCard("我有男朋友了", []).id, "SHIT_TEST");
  assert.equal(prompts.selectScenarioCard("周末和朋友出去玩", []).id, "DAILY_FLIRT");
  assert.equal(prompts.selectScenarioCard("周末要不要一起去逛逛", []).id, "DATE_CLOSE");
  assert.equal(prompts.selectScenarioCard("焦虑得想吐", []).id, "VULNERABLE");
  console.log("PASS writing allows natural fabrication, warm comfort, partner progression, aggressive mode and KB injection");

  const base = { text: "考试考砸了", ctx: [], selected: null, analysis: null };
  const exam = gateCandidates(["哪门挂的", "考砸哪科了", "我这会儿刚坐下"], base, [], 3);
  assert.equal(exam.filter((s) => /^(哪|什么|怎么|谁|几|多少|多久)/.test(s)).length, 1);
  console.log("PASS shared gate limits leading-question candidates to one");

  // 有对象时依然拦低框架打听（他管得严不严），但允许自然推进/换微信
  const partner = gateCandidates(
    ["那他管得严不严", "那我先加个微信"],
    { ...base, text: "我有男朋友了" },
    [],
    3,
  );
  assert.deepEqual(partner, ["那我先加个微信"]);
  const systemMessage = gateCandidates(
    ["那我先加个微信", "我这边刚坐下"],
    { ...base, text: "[对方开启了朋友验证，你还不是他（她）朋友]" },
    [],
    3,
  );
  assert(!systemMessage.some((s) => /加.*微信|微信上聊/.test(s)));
  console.log("PASS partner and system-message candidates pass through shared gates");

  const db = new MemoryDb();
  let generationCalls = 0;
  const fetcher = async () => {
    generationCalls++;
    return jsonResponse(validCandidates());
  };
  const inputA = {
    text: "你好",
    ctx: ["前文"],
    selected: null,
    analysis: null,
    me: { city: "杭州" },
    rel: { stage: "初识" },
    token: "audit-account-A",
    device: "shared-device",
    relayUrl: "https://relay.example/api/relay",
    fetcher,
    db,
  };
  const first = await writeScripts(inputA);
  assert(first.scripts.length > 0);
  await waitForRows(db, 1);
  const second = await writeScripts({ ...inputA, token: "audit-account-B" });
  assert(second.scripts.length > 0);
  await waitForRows(db, 2);
  const afterDistinctAccounts = generationCalls;
  const cached = await writeScripts(inputA);
  assert.equal(cached.cached, true);
  assert.equal(generationCalls, afterDistinctAccounts, "same account/input should not call the model again");
  const profileChanged = await writeScripts({ ...inputA, me: { city: "上海" } });
  assert(profileChanged.scripts.length > 0);
  await waitForRows(db, 3);
  assert(generationCalls > afterDistinctAccounts, "changed profile must not reuse the old personalized result");
  assert([...db.rows.keys()].every((key) => /^[0-9a-f]{64}$/.test(key)));
  assert(!JSON.stringify([...db.rows]).includes("audit-account-A"));
  assert(!JSON.stringify([...db.rows]).includes("audit-account-B"));
  console.log("PASS D1 cache is account-scoped, input-scoped, and stores no raw token");

  let streamCalls = 0;
  const badForOtherMan = JSON.stringify(["哪个男生啊", "聊多久了", "听你这么说我挺意外的"]);
  const streamingFetcher = async (_url, init) => {
    streamCalls++;
    const requestBody = JSON.parse(init.body);
    if (requestBody.stream) {
      const event = `data: ${JSON.stringify({ choices: [{ delta: { content: badForOtherMan } }] })}\n\ndata: [DONE]\n\n`;
      return new Response(event, { status: 200, headers: { "content-type": "text/event-stream" } });
    }
    return jsonResponse(JSON.stringify(["哪个男生啊", "我没想到你会跟我提这个", "原来你刚才想说的是这件事"]));
  };
  const streamed = await streamScripts(
    {
      text: "我最近在跟一个男生聊天",
      ctx: [],
      selected: null,
      analysis: null,
      token: "stream-account",
      fetcher: streamingFetcher,
      cache: false,
    },
    () => {},
  );
  assert.equal(streamed.scripts.length, 3);
  assert(!streamed.scripts.some((s) => /哪个男生|聊多久/.test(s)));
  assert(streamCalls >= 2, "fallback must top up through the same gate");
  console.log("PASS streaming JSON-array fallback and top-up use the shared gate");

  const fullTrackDraft = [
    "读心：接她说的新店",
    "Ａ｜这下你每天多了个下楼的理由",
    "B：我进面包店一般先看咸口的",
    "Ｃ|有咸可颂的话，给这家店记一票",
  ];
  const streamInput = {
    text: "刚下班，楼下新开了家面包店", ctx: [], selected: null, analysis: null,
    token: "stream-tracks-account", cache: false, polish: true, example: null,
  };
  {
    const seen = [];
    const output = await streamScripts({
      ...streamInput, text:"我骑车听摇滚，轮到你了", ctx:["我：你下班怎么回去","她：骑单车","我：路上听什么？"],
      me:{hobbies:"通勤听爵士乐"}, polish:false, fetcher: async () => {
        const content = "A|爵士配单车 我试试\nB|我这爵士 太慢热了\nC|我通勤听爵士\n";
        return new Response("data: " + JSON.stringify({choices:[{delta:{content}}]}) + "\n\ndata: [DONE]\n\n");
      },
    }, (i,text) => { seen[i] = text; });
    assert.equal(seen[0],"我通勤听爵士");
    assert.deepEqual(seen,output.scripts);
    console.log("PASS a direct personal answer beats a loose profile keyword match on the first streamed card");
  }
  {
    const seen = [];
    const repeated = "这下你每天多了个下楼的理由";
    let calls = 0;
    const output = await streamScripts({
      ...streamInput, ctx: ["我：" + repeated], fetcher: async (_url, init) => {
        calls++;
        assert.equal(JSON.parse(init.body).stream, true);
        const rows = [...fullTrackDraft, "A|楼下这家面包店挺会挑邻居", "B|我比较偏爱刚出炉的", "C|路过看看有没有刚出炉的"];
        return new Response(rows.map(row => "data: " + JSON.stringify({
          choices: [{ delta: { content: row + "\n" } }],
        }) + "\n\n").join("") + "data: [DONE]\n\n");
      },
    }, (i, text) => { seen[i] = text; });
    assert.equal(calls, 1);
    assert.equal(output.scripts.length, 3);
    assert.notEqual(seen[0], repeated);
    assert.deepEqual(seen, output.scripts);
    console.log("PASS ranked SSE avoids repeating the previous reply as first choice in one call");
  }
  for (const fixture of ["full-width", "one-missing-track", "fallback-model"]) {
    const visible = [];
    const calls = [];
    const out = await streamScripts({
      ...streamInput,
      fetcher: async (_url, init) => {
        const headers = new Headers(init.headers);
        calls.push(headers.get("x-banju-tier"));
        const body = JSON.parse(init.body);
        if (body.stream) {
          const reply = fullTrackDraft.slice(0, fixture === "one-missing-track" ? 3 : 4).join("\n") + "\n";
          const event = JSON.stringify({ choices: [{ delta: { content: reply } }] });
          return new Response("data: " + event + "\n\ndata: [DONE]\n\n", {
            headers: { "content-type": "text/event-stream", "x-banju-model-fallback": fixture === "fallback-model" ? "1" : "0" },
          });
        }
        if (fixture === "one-missing-track") {
          assert.equal(visible.length, 2);
          assert.match(body.messages.at(-1).content, /只补「顺势推进」/);
          return jsonResponse(fullTrackDraft.at(-1));
        }
        assert.equal(fixture, "fallback-model");
        assert.equal(visible.length, 0, "fallback review must finish before showing a rewriteable draft");
        return jsonResponse(fullTrackDraft.join("\n"));
      },
    }, (i, text, meta) => { assert.equal(i, visible.length); visible.push({ text, meta }); });
    assert.equal(out.scripts.length, 3);
    assert.deepEqual(visible.map((s) => s.text), out.scripts, "done must not change already streamed replies");
    assert.equal(new Set(out.meta.map((m) => m.angle)).size, 3);
    assert.deepEqual(calls, fixture === "full-width" ? ["draft"]
      : fixture === "one-missing-track" ? ["draft", "draft"] : ["draft", "critic"]);
  }
  console.log("PASS streaming handles full-width tracks, fills one track, and never replaces visible replies");

  const allBlocked = await writeScripts({
    text: "我最近在跟一个男生聊天", ctx: [], selected: null, analysis: null,
    token: "stream-account", cache: false,
    fetcher: async () => jsonResponse(JSON.stringify(["哪个男生啊", "聊多久了", "他叫什么名字"])),
  });
  assert.equal(allBlocked.scripts.length, 0, "rejected drafts must not be replaced with unrelated canned lines");
  assert.match(allBlocked.error, /有效候选不足/);
  console.log("PASS rejected drafts produce an honest partial/error state");

  const index = await bundle("worker/src/index.ts", "worker-audit.mjs");
  const worker = index.default;
  const ua = "Mozilla/5.0 worker-audit";
  const makeJsonRequest = (path, body, extraHeaders = {}) => new Request(`https://audit.test${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", "user-agent": ua, ...extraHeaders },
    body: JSON.stringify(body),
  });

  const earlyDb = new MemoryDb();
  let earlyAiCalls = 0;
  let earlyVectorCalls = 0;
  let earlyRelayCalls = 0;
  const earlyEnv = {
    DB: earlyDb,
    AI: { run: async (_model, input) => {
      earlyAiCalls++;
      return { data: input.text.map(() => Array.from({ length: 1024 }, (_, i) => i === 0 ? 1 : 0)) };
    } },
    KVEC: { query: async () => { earlyVectorCalls++; return { matches: [{ id: "K0708", score: 0.9 }] }; } },
    RELAY: { fetch: async () => { earlyRelayCalls++; return jsonResponse(validCandidates()); } },
  };
  const turnRequest = (overrides) => makeJsonRequest("/api/turn", {
    text: "雨停了，楼下小店刚开门", rerank: false, polish: false, ...overrides,
  }, { "x-banju-token": "early-cache-account" });
  for (const test of [hesitant, { text: "第一次见就去你家不太好吧哈哈", ctx: [] }]) {
    const msg = { text: test.text, context: test.ctx };
    const data = await (await worker.fetch(makeJsonRequest("/api/analyze", msg), {})).json();
    assert.equal(data.analysis.fast_track, false);
    assert.match(data.insight.move, /台阶/);
    const captured = [];
    const verdict = { should: true, fast_track: true, move: "就坐二十分钟", if_warm: "上楼吧" };
    await worker.fetch(turnRequest({ ...msg, verdict, cache: false }), {
      RELAY: { fetch: async (_, init) => {
        captured.push(JSON.parse(init.body).messages.at(-1).content);
        return jsonResponse("A| 你这防备心 比银行密码还严\nB| 不自在随时走 我不拦\nC| 先去楼下逛一圈 再决定上不上");
      } },
    });
    assert.match(captured[0], /台阶/);
    assert.doesNotMatch(captured.join(" "), /就坐二十分钟/);
  }
  console.log("PASS private invitations respect hesitancy in both analysis and replayed writing verdicts");
  const firstRoute = await (await worker.fetch(turnRequest({}), earlyEnv)).json();
  assert.equal(firstRoute.scripts.length, 3);
  assert(earlyAiCalls && earlyVectorCalls && earlyRelayCalls);
  const counts = () => [earlyAiCalls, earlyVectorCalls, earlyRelayCalls];
  const beforeHit = counts();
  assert.equal((await (await worker.fetch(turnRequest({}), earlyEnv)).json()).cached, true);
  const warmStream = await (await worker.fetch(turnRequest({ stream: true }), earlyEnv)).text();
  assert.match(warmStream, /"methods":\["缓存"\]/);
  assert.deepEqual(counts(), beforeHit, "JSON and SSE cache hits must skip every retrieval and generation call");
  assert.equal((await (await worker.fetch(turnRequest({ polish: true }), earlyEnv)).json()).cached, false);
  assert.equal((await (await worker.fetch(turnRequest({ cache: false }), earlyEnv)).json()).cached, false);
  console.log("PASS /api/turn reads the shared JSON/SSE cache before Workers AI or Vectorize");

  const { createApi } = await bundle("web/src/api.ts", "client-api-audit.mjs", {
    __MRW_TURNSTILE_SITEKEY__: '""', __MRW_API_BASE__: '""', __MRW_SAME_ORIGIN__: "false",
  });
  const savedEmbedFetch = globalThis.fetch;
  const remoteBatches = [];
  globalThis.fetch = async (_url, init) => {
    const { texts } = JSON.parse(init.body);
    remoteBatches.push(texts);
    return Response.json({ ok: true, items: texts.map((text) => text === "空结果" ? null : { text, scale: 1, b64: "AA==" }) });
  };
  try {
    const api = createApi(() => "");
    const [stored, recalled] = await Promise.all([api.embed([" 月亮 ", "雨", "雨"]), api.embed(["雨", "空结果"])]);
    assert.deepEqual(stored.map((x) => x.text), ["月亮", "雨", "雨"]);
    assert.deepEqual(recalled.map((x) => x?.text ?? null), ["雨", null]);
    assert.deepEqual(remoteBatches, [["月亮", "雨"], ["空结果"]]);
    await api.embed(["雨", "空结果"]);
    assert.deepEqual(remoteBatches.at(-1), ["空结果"], "failed vectors can be retried, successful vectors stay cached");
  } finally {
    globalThis.fetch = savedEmbedFetch;
  }
  console.log("PASS browser embedding cache coalesces in-flight duplicates and keeps item order");

  const chat = await bundle("web/src/core/chatlog.ts", "chatlog-audit.mjs");
  const { extractFacts } = await bundle("web/src/core/facts.ts", "facts-audit.mjs");
  assert.deepEqual(extractFacts(["我对你来说算什么"]), []);
  assert.equal(extractFacts(["我对花生过敏"])[0].kind, "taboo");
  const { wechatContact } = await bundle("web/src/core/wechatFilter.ts", "contact-audit.mjs");
  assert.equal(wechatContact("  小鹿 "), "小鹿");
  for (const name of ["微信", "WeChat (2)", "小鹿…", "小鹿\n更多", "__proto__", ""]) {
    assert.equal(wechatContact(name), undefined);
  }
  const storage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const items = new Map();
  try {
    Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
      getItem: key => items.get(key), setItem: (key, val) => items.set(key, val),
    } });
    const rows = chat.parseTurns(["她：哈哈", "我：周末还去吗", "她：哈哈", "我：😂"]);
    assert.equal(chat.importChat("A", rows).added, 4);
    assert.equal(chat.importChat("A", rows).added, 0);
    assert.equal(chat.importChat("A", [...rows.slice(-2), { side: "她", text: "好", time: "09:30" }]).added, 1);
    assert.equal(chat.importChat("A", rows).added, 0);
    assert.equal(chat.importChat("A", [{ side: "她", text: "好", time: "10:30" }]).added, 1);
    assert.equal(chat.loadChat("A").length, 6);
    assert.equal(chat.loadChat("B").length, 0);
    globalThis.localStorage.setItem = () => { throw Error("full"); };
    assert.equal(chat.importChat("B", rows).failed, true);
  } finally {
    if (storage) Object.defineProperty(globalThis, "localStorage", storage);
    else delete globalThis.localStorage;
  }
  console.log("PASS desktop contact validation, ordered chat overlap, repeated replies and storage failure");
  try {
    const api = createApi(() => "");
    for (const fixture of [401, 429, 503, "json", "partial", "empty", "offline"]) {
      let calls = 0;
      globalThis.fetch = async () => {
        calls++;
        if (fixture === "offline") throw Error("offline");
        if (typeof fixture === "number") return Response.json({ error: "quota" }, { status: fixture });
        if (fixture === "json") return Response.json({ scripts: ["已有结果"] });
        return new Response(fixture === "empty" ? "" :
          'event: script\r\ndata: {"i":0,"text":"已收到","angle":"接住"}\r\n\r\n', { headers: { "content-type": "text/event-stream" } });
      };
      const req = api.turnStream({ text: "你好", context: [] }, () => {});
      if (fixture === "partial") {
        const result = await req;
        assert.deepEqual(result.scripts, ["已收到"]);
        assert.equal(result.meta[0].angle, "接住");
        assert.match(result.gen_error, /保留/);
      } else if (fixture === "json") assert.deepEqual((await req).scripts, ["已有结果"]);
      else await assert.rejects(req, err => typeof fixture !== "number" || err.status === fixture);
      assert.equal(calls, 1, String(fixture));
    }
  } finally { globalThis.fetch = savedEmbedFetch; }
  console.log("PASS no automatic re-generation on 401/429/503, JSON, cutoff or network failure");

  const publicAblate = await worker.fetch(
    makeJsonRequest("/api/turn", { text: "今天不想动", ablate: "lowmood" }),
    {},
  );
  assert.equal(publicAblate.status, 403);
  const badAblate = await worker.fetch(
    makeJsonRequest("/api/turn", { text: "你好", ablate: "unknown" }, { "x-banju-eval-key": "secret" }),
    { EVAL_ABLATE_KEY: "secret" },
  );
  assert.equal(badAblate.status, 400);
  const allowedAblate = await worker.fetch(
    makeJsonRequest("/api/turn", { text: "你好", ablate: "lowmood" }, { "x-banju-eval-key": "secret" }),
    { EVAL_ABLATE_KEY: "secret" },
  );
  assert.equal(allowedAblate.status, 200);
  console.log("PASS production ablation requires the private evaluation key");

  const savedFetchForTokenCheck = globalThis.fetch;
  let unexpectedRelayCalls = 0;
  globalThis.fetch = async () => {
    unexpectedRelayCalls++;
    throw new Error("body.token must not be used as relay credentials");
  };
  try {
    const captchaTokenOnly = await worker.fetch(
      makeJsonRequest("/api/analyze", { text: "你好", token: "turnstile-ticket", gen: "server" }),
      {},
    );
    assert.equal(captchaTokenOnly.status, 200);
    assert.equal((await captchaTokenOnly.json()).gen_error, "登录后才写话术");
    assert.equal(unexpectedRelayCalls, 0);
  } finally {
    globalThis.fetch = savedFetchForTokenCheck;
  }
  console.log("PASS Turnstile body token is not reused as a relay account credential");

  const cryptoDescriptor = Object.getOwnPropertyDescriptor(globalThis, "crypto");
  Object.defineProperty(globalThis, "crypto", {
    configurable: true,
    value: { subtle: { digest: async () => { throw new Error("stream-private-error-sentinel"); } } },
  });
  try {
    const streamFailure = await worker.fetch(
      makeJsonRequest("/api/turn", { text: "你好", stream: true }, { "x-banju-token": "audit-account" }),
      { DB: new MemoryDb() },
    );
    const streamFailureText = await streamFailure.text();
    assert(streamFailureText.includes("写话术暂时失败，请稍后重试"));
    assert(!streamFailureText.includes("stream-private-error-sentinel"));
  } finally {
    Object.defineProperty(globalThis, "crypto", cryptoDescriptor);
  }
  console.log("PASS streaming exceptions return a generic message without exception details");

  const oversizedTurn = await worker.fetch(
    makeJsonRequest("/api/turn", { text: "x".repeat(270_000) }),
    {},
  );
  assert.equal(oversizedTurn.status, 413);
  const oversizedTurnProfile = await worker.fetch(
    makeJsonRequest("/api/turn", { text: "你好", profile: { name: "中".repeat(6_000) } }),
    {},
  );
  assert.equal(oversizedTurnProfile.status, 400);
  assert.equal((await oversizedTurnProfile.json()).error, "profile 太大");

  const largeBytes = encoder.encode(JSON.stringify({ text: "x".repeat(270_000) }));
  const chunkedBody = new ReadableStream({
    start(controller) {
      controller.enqueue(largeBytes.subarray(0, 100_000));
      controller.enqueue(largeBytes.subarray(100_000));
      controller.close();
    },
  });
  const oversizedAnalyze = await worker.fetch(
    new Request("https://audit.test/api/analyze", {
      method: "POST",
      headers: { "content-type": "application/json", "user-agent": ua },
      body: chunkedBody,
      duplex: "half",
    }),
    {},
  );
  assert.equal(oversizedAnalyze.status, 413);
  const oversizedProfile = await worker.fetch(
    makeJsonRequest("/api/analyze", { text: "你好", profile: { name: "中".repeat(6_000) } }),
    {},
  );
  assert.equal(oversizedProfile.status, 400);
  assert.equal((await oversizedProfile.json()).error, "profile 太大");
  console.log("PASS /api/turn, chunked /api/analyze, and UTF-8 profile byte limits");

  const originalFetch = globalThis.fetch;
  let providerCalls = 0;
  globalThis.fetch = async (input) => {
    if (!String(input).startsWith("https://provider.audit/")) throw new Error(`unexpected fetch ${input}`);
    providerCalls++;
    return jsonResponse(JSON.stringify(["那他管得严不严", "那我先加个微信", "我刚坐下"]));
  };
  try {
    const providerResponse = await worker.fetch(
      makeJsonRequest("/api/analyze", { text: "我有男朋友了", gen: "server", memory: { stage: "初识" } }),
      { PROVIDER_BASE: "https://provider.audit", PROVIDER_KEY: "test-key", PROVIDER_MODEL: "test-model" },
    );
    assert.equal(providerResponse.status, 200);
    const payload = await providerResponse.json();
    assert.equal(providerCalls, 1);
    assert(!payload.scripts.some((s) => /管得严/.test(s)));
  } finally {
    globalThis.fetch = originalFetch;
  }
  console.log("PASS self-hosted provider output is rechecked by the shared final gate");

  const savedFetchForOutage = globalThis.fetch;
  globalThis.fetch = async () => { throw new Error("provider-outage-sentinel"); };
  try {
    const providerOutage = await worker.fetch(
      makeJsonRequest("/api/analyze", { text: "你好", gen: "server" }),
      { PROVIDER_BASE: "https://provider.audit", PROVIDER_KEY: "test-key", PROVIDER_MODEL: "test-model" },
    );
    assert.equal(providerOutage.status, 200);
    const payload = await providerOutage.json();
    assert.equal(payload.gen_error, "登录后才写话术");
    assert(!JSON.stringify(payload).includes("provider-outage-sentinel"));
  } finally {
    globalThis.fetch = savedFetchForOutage;
  }
  console.log("PASS provider network failure degrades without leaking exception details");

  // Example semantic recall + cache short-circuit + copy guard
  const examplesMod = await bundle("worker/src/examples.ts", "examples-audit.mjs");
  const pack = JSON.parse(readFileSync(resolve(ROOT, "worker/src/examples.pack.json"), "utf8"));
  const idxWanted = pack.texts.findIndex(
    (t) => t.length >= 6 && !/[？?]$|吗$/.test(t) && !/改天|滚|烦|闭嘴|不想|分手|拉黑|有病|别/.test(t) && !pack.deny.includes(t),
  );
  const rowIdx = idxWanted >= 0 ? idxWanted : 0;
  const queryVec = unpackPackRow(pack, rowIdx);
  const targetText = pack.texts[rowIdx];

  let negAiCalls = 0;
  const negHit = await examplesMod.pickExampleSemantic(
    { run: async () => { negAiCalls++; return { data: [queryVec] }; } },
    "不想跟你聊了",
  );
  assert.equal(negHit, null);
  assert.equal(negAiCalls, 0, "negative inputs must skip Workers AI call");

  const exDb = new MemoryDb();
  let aiCalls = 0;
  let capturedPrompt = "";
  const exFetcher = async (_url, init) => {
    const body = JSON.parse(init.body);
    capturedPrompt = body.messages?.at(-1)?.content ?? "";
    return jsonResponse(JSON.stringify([
      targetText,
      "那我晚点再找你聊",
      "刚吃饱准备下楼溜达",
      "听说今天风挺大的",
    ]));
  };
  const exInput = {
    text: targetText,
    ctx: [],
    selected: null,
    analysis: null,
    token: "ex-account",
    device: "ex-device",
    relayUrl: "https://relay.example/api/relay",
    fetcher: exFetcher,
    db: exDb,
    ai: {
      run: async (model) => {
        aiCalls++;
        assert.equal(model, "@cf/baai/bge-m3");
        return { data: [queryVec] };
      },
    },
  };
  const exOut1 = await writeScripts(exInput);
  assert.equal(exOut1.scripts.length, 3);
  assert.equal(aiCalls, 1);
  assert(capturedPrompt.includes(`【近似场景的口语参考】${targetText}`));
  assert(!exOut1.scripts.includes(targetText), "candidate gate must reject verbatim copy of example");
  await waitForRows(exDb, 1);
  const exOut2 = await writeScripts(exInput);
  assert.equal(exOut2.cached, true);
  assert.equal(aiCalls, 1, "cache hit must skip Workers AI embedding call");
  console.log("PASS semantic example recall injects reference, blocks verbatim echo, and skips AI on cache hit");

  // Cloud K-layer dense retrieval via Vectorize: /api/search, /api/analyze, skip-on-no-reply, and /api/turn batching
  const kMod = await bundle("worker/src/knowledgeCloud.ts", "kcloud-audit.mjs");
  const kBundle = JSON.parse(readFileSync(resolve(ROOT, "plugin/skills/material-library/references/knowledge/_bundle.json"), "utf8"));
  const kTargetId = kBundle.entries.find((e) => e.id === "K0708")?.id ?? kBundle.entries[0].id;
  const otherIds = kBundle.entries.filter((e) => e.id !== kTargetId).slice(0, 2).map((e) => e.id);
  const kQueryVec = Array.from({ length: 1024 }, (_, i) => (i === 0 ? 1 : 0));
  const mockKVec = {
    query: async (_vec, opts) => ({
      matches: [
        { id: kTargetId, score: 0.9123 },
        ...otherIds.map((id, idx) => ({ id, score: 0.85 - idx * 0.05 })),
      ].slice(0, opts?.topK ?? 8),
    }),
  };

  const denseHits = await kMod.searchKnowledgeDense(
    { run: async () => ({ data: [kQueryVec] }) },
    "约她出来吃饭怎么约",
    3,
    mockKVec,
  );
  assert(denseHits && denseHits.length === 3 && denseHits[0].id === kTargetId);
  assert.equal(await kMod.searchKnowledgeDense(null, "约她", 3, mockKVec), null);
  assert.equal(await kMod.searchKnowledgeDense({ run: async () => ({ data: [kQueryVec] }) }, "约她", 3, null), null);

  const searchDenseRes = await worker.fetch(
    makeJsonRequest("/api/search", { q: "第一次见面约哪里", k: 3 }, { "x-search-key": "skey" }),
    { SEARCH_KEY: "skey", AI: { run: async () => ({ data: [kQueryVec] }) }, KVEC: mockKVec },
  );
  const searchDenseJson = await searchDenseRes.json();
  assert.equal(searchDenseJson.backend, "dense");
  assert.equal(searchDenseJson.hits[0].id, kTargetId);

  const rowsByTable = {
    kb_entries: [
      { id: kBundle.entries.find((row) => row.id !== kTargetId).id, text: "D1 正文应该优先于随包同 ID 条目", primary_stage: "online" },
      { id: "K-AUDIT-ONLY", text: "遇到犹豫先回应对方实际在意的顾虑", primary_stage: "td" },
    ],
    pb_rules: [{ id: "D-AUDIT-ONLY", when_txt: "对方临时取消", do_txt: "先接受安排变化", stage: "close", src: "mikey" }],
    pair_items: [{ id: "P-AUDIT-ONLY", her: "今天临时有事", reply: "好，那先各忙各的", stage: "online" }],
    case_playbooks: [{ id: "C-AUDIT-ONLY", title: "先撤回邀约", takeaway: "先保持来回", stage: "close" }],
  };
  let kbReads = 0;
  const coachDb = {
    prepare(sql) {
      const table = sql.match(/FROM (\w+)/)?.[1];
      return { bind: (...ids) => ({ all: async () => {
        if (table === "kb_entries" && ++kbReads === 1) throw new Error("first D1 read failed");
        return { results: (rowsByTable[table] ?? []).filter((r) => ids.includes(r.id)) };
      } }) };
    },
  };
  const coachVector = (table) => ({ query: async () => ({
    matches: rowsByTable[table].map((row, i) => ({ id: row.id, score: 0.9 - i * 0.05 })),
  }) });
  let coachReranks = 0;
  const coachAt = Date.now();
  const coachRes = await worker.fetch(makeJsonRequest("/api/search", {
    q: "对方突然改期，怎么回才不显得我在催？", mode: "coach",
  }, { "x-search-key": "skey" }), {
    SEARCH_KEY: "skey", DB: coachDb, KVEC: coachVector("kb_entries"), PBVEC: coachVector("pb_rules"),
    PAIRVEC: coachVector("pair_items"), CASEVEC: coachVector("case_playbooks"),
    AI: { run: (_model, input) => {
      if (input.text) return Promise.resolve({ data: [kQueryVec] });
      coachReranks++;
      return new Promise(() => {});
    } },
  });
  const coachResult = await coachRes.json();
  assert.equal(coachResult.backend, "dense");
  assert.equal(kbReads, 2);
  assert.equal(coachReranks, 1);
  assert(coachResult.hits.some((h) => h.text === rowsByTable.kb_entries[0].text));
  assert(coachResult.hits.some((h) => h.id === "K-AUDIT-ONLY"));
  assert.equal(coachResult.pb_hits[0]?.id, "D-AUDIT-ONLY");
  assert.equal(coachResult.pair_hits[0]?.id, "P-AUDIT-ONLY");
  assert.equal(coachResult.case_hits[0]?.id, "C-AUDIT-ONLY");
  assert(Date.now() - coachAt < 1750, "slow rerank must not block coarse recall");
  console.log("PASS coach keeps four D1-backed corpora when rerank times out and retries a failed corpus read");

  {
    const { default: relay } = await bundle("deploy/worker/src/index.js", "relay-coach-audit.mjs");
    await checkRetention(worker, relay, makeJsonRequest, mockKVec, kQueryVec);
    const originalFetch = globalThis.fetch;
    const user = { id: 12, plan: "trial", quota_daily: 15 };
    let refunds = 0;
    const env = {
      DASHSCOPE_API_KEY: "local-fixture", SEARCH_KEY: "local-fixture",
      DB: {
        prepare(sql) {
          return {
            bind() { return this; },
            async first() { return sql.includes("usage_user") ? { n: 1 } : user; },
            async run() {
              if (sql.includes("MAX(0, n - 1)")) refunds++;
              return { meta: { changes: 1 } };
            },
          };
        },
      },
      API: {
        async fetch(url) {
          assert.equal(new URL(url).pathname, "/api/search");
          return Response.json({
            ok: true, stages: ["网聊"],
            hits: [{ id: "K1687", text: "私有原则正文" }],
            pb_hits: [{ id: "D1", when: "她只是分享安排", do: "接具体词", avoid: "别追问行程" }],
            pair_hits: [{ id: "P1", her: "这是范例原话", reply: "这是范例原回复", tactic: "降一点互动压力" }],
            case_hits: [{ id: "C1", title: "留住周末的分享", opening_state: "刚分手还借钱", takeaway: "先接分享" }],
            decision_cards: [{ id: "T1", name: "平视接住", rule: "私有决策树正文" }],
          });
        },
      },
    };
    const body = { question: "如果按上一轮第二点走呢？", context: ["她：周末和闺蜜出去玩"],
      memory: { likes: "摄影" }, facts: ["她用胶片机"],
      history: [1, 2, 3, 4].map((n) => ({ question: `提问 ${n}`, answer: `建议 ${n}` })) };
    let sent;
    let modelAnswer = [
      "【局势】她在分享周末安排，接住就行。",
      "【可发】平视｜「这周末安排得挺满。」",
      "【可发】问诊｜你怎么了？哪儿不舒服？",
      "【可发】客服｜先喝点温水坐会儿",
      "【可发】自证｜我不拿你体重开玩笑",
      "【可发】太长｜我觉得你现在最应该做的事情是先把所有周末的详细行程发给我",
      "【可发】轻松|周末看来是闺蜜专场",
      "【下一步】等她自己展开。",
      "【避坑】别追着问行程。",
    ].join("\n");
    globalThis.fetch = async (url, init) => {
      assert.equal(new URL(url).hostname, "dashscope.aliyuncs.com");
      sent = JSON.parse(init.body);
      return jsonResponse(modelAnswer);
    };
    const ask = async () => {
      const response = await relay.fetch(makeJsonRequest("/api/ask", body, { "x-banju-token": "local-fixture" }), env);
      const result = await response.json();
      assert.equal(response.status, 200, JSON.stringify(result));
      return result;
    };
    try {
      const result = await ask();
      assert.deepEqual(result.scripts, [
        { angle: "平视", text: "这周末安排得挺满" },
        { angle: "轻松", text: "周末看来是闺蜜专场" },
      ]);
      assert.equal(result.next_step, "等她自己展开。");
      assert.equal(result.avoid, "别追着问行程。");
      assert.deepEqual(result.reference_summary, { counts: { decision: 1, k: 1, pb: 1, pair: 1, case: 1 },
        tags: ["决策树·平视接住", "案例·留住周末的分享"], stages: ["网聊"] });
      assert.doesNotMatch(JSON.stringify(result), /私有|刚分手|问诊|喝点温水/);
      assert.match(sent.messages[0].content, /6–20 字/);
      assert.match(sent.messages[0].content, /温暖安抚/);
      assert.match(sent.messages[0].content, /不与已知档案矛盾/);
      assert.deepEqual(sent.messages.filter((m) => m.role === "assistant").map((m) => m.content), ["建议 1", "建议 2", "建议 3", "建议 4"]);
      const prompt = sent.messages.at(-1).content;
      assert.match(prompt, /【最近聊天[^】]*】[^]*周末和闺蜜出去玩[^]*【关系档案】[^]*她用胶片机/);
      assert.match(prompt, /降一点互动压力[^]*先接分享/);
      assert.doesNotMatch(prompt, /刚分手还借钱|这是范例原话|这是范例原回复/);
      const { readCoachReply } = await bundle("web/src/coachStream.ts", "coach-client.mjs");
      const stream = () => relay.fetch(makeJsonRequest("/api/ask", { ...body, stream: true },
        { "x-banju-token": "local-fixture" }), env);
      const events = [];
      const update = (text, status) => events.push([text, status]);
      const regular = globalThis.fetch;
      let truncate = false;
      globalThis.fetch = async (_, init) => {
        const args = JSON.parse(init.body);
        assert.equal(args.stream, true);
        assert.equal(args.enable_thinking, true);
        const parts = ["<thi", "nk>不要泄露", "</thi", "nk>【局", "势】她在", modelAnswer.slice(6)];
        const frames = parts.map(content => "data: " + JSON.stringify({
          choices: [{ delta: { reasoning_content: "隐藏推理", content } }],
        }) + "\r\n\r\n").join("") + (truncate ? "" : "data: [DONE]\r\n\r\n");
        return new Response(new ReadableStream({ start(controller) {
          const bytes = encoder.encode(frames);
          for (let i = 0; i < bytes.length; i += 7) controller.enqueue(bytes.slice(i, i + 7));
          controller.close();
        } }), { headers: { "Content-Type": "text/event-stream" } });
      };
      // Hold search open. The first frame must be readable before retrieval or generation resolves.
      const originalSearch = env.API.fetch;
      const blocked = Promise.withResolvers();
      env.API.fetch = async (...args) => {
        await blocked.promise;
        return originalSearch(...args);
      };
      const firstStatus = Promise.withResolvers();
      const start = performance.now();
      const inFlight = stream().then(res => readCoachReply(res, (text, status) => {
        firstStatus.resolve(text);
        update(text, status);
      }));
      try {
        const deadline = new Promise(resolve => setTimeout(() => resolve("buffered"), 1500).unref());
        assert.equal(await Promise.race([firstStatus.promise, deadline]), "检索策略中…");
        console.log("PASS first SSE status during blocked search in " + Math.round(performance.now() - start) + " ms (local)");
      } finally {
        blocked.resolve();
        env.API.fetch = originalSearch;
      }
      const streamed = await inFlight;
      assert.deepEqual(events.slice(0, 3), [["检索策略中…", true], ["思考中…", true], ["她在", false]]);
      assert.equal(events.at(-1)[0], result.advice);
      assert.deepEqual(streamed, result);
      assert.doesNotMatch(JSON.stringify(events), /隐藏|泄露|喝点温水|可发|think/);
      truncate = true;
      await assert.rejects(readCoachReply(await stream(), update), /中断/);
      assert.equal(refunds, 1);
      globalThis.fetch = regular;
      assert.deepEqual(await readCoachReply(await stream(), update), result);
      assert.deepEqual(await readCoachReply(Response.json(result), update), result);
      console.log("PASS coach SSE status, split UTF-8/thinking tags, safe previews, final cards, refund and JSON");
      modelAnswer = "【可发】平视｜这周末安排得挺满";
      assert.deepEqual((await ask()).scripts, []);
      modelAnswer = "接着聊她刚提到的事，等她自己展开。";
      assert.equal((await ask()).answer, modelAnswer);
      assert.equal((await ask()).scripts, undefined);
      console.log("PASS coach filters copyable scripts, keeps follow-ups, grounds facts, and summarizes private references");
    } finally {
      globalThis.fetch = originalFetch;
    }
  }

  const { recordProviderAttempts, readProviderMetrics } = await bundle("deploy/worker/src/observability.js", "relay-metrics-audit.mjs");
  let writes = [];
  const metricsEnv = { DB: {
    prepare(sql) { return {
      run: async () => {},
      bind: (...args) => ({ sql, args, all: async () => ({ results: [
        { provider: "dashscope", status: 200, bucket_ms: 500, n: 18 },
        { provider: "dashscope", status: 429, bucket_ms: 3000, n: 2 },
        { provider: "groq", status: 200, bucket_ms: 250, n: 2 },
      ] }) }),
    }; },
    batch: async (entries) => { writes = entries; },
  } };
  await recordProviderAttempts(metricsEnv, [
    { host: "dashscope.aliyuncs.com", status: 429, ms: 824 },
    { host: "ark.cn-beijing.volces.com", status: 200, ms: 400 },
  ]);
  assert.deepEqual(writes.filter((row) => row.sql.startsWith("INSERT")).map((row) => row.args.slice(1)), [["dashscope", 429, 1000]]);
  const metrics = await readProviderMetrics(metricsEnv);
  assert.deepEqual(metrics.dashscope, { attempts: 20, success: 18, success_rate: 0.9, hit_share: 0.9,
    rate_limited: 2, p95_headers_ms: 3000 });
  console.log("PASS provider metrics aggregate attempts, hit share, rate limits, and first-header P95");

  const searchNoVecRes = await worker.fetch(
    makeJsonRequest("/api/search", { q: "第一次见面约哪里", k: 3 }, { "x-search-key": "skey" }),
    { SEARCH_KEY: "skey", AI: { run: async () => ({ data: [kQueryVec] }) } },
  );
  assert.equal((await searchNoVecRes.json()).backend, "sparse");

  const searchSparseRes = await worker.fetch(
    makeJsonRequest("/api/search", { q: "第一次见面约哪里", k: 3 }, { "x-search-key": "skey" }),
    { SEARCH_KEY: "skey" },
  );
  assert.equal((await searchSparseRes.json()).backend, "sparse");

  let analyzeAiCalls = 0;
  const analyzeAi = {
    run: async (_m, input) => {
      analyzeAiCalls++;
      return { data: (input.text || []).map(() => kQueryVec) };
    },
  };
  const aDense = await worker.fetch(
    makeJsonRequest("/api/analyze", { text: "今天加班好累", rerank: false }),
    { AI: analyzeAi, KVEC: mockKVec },
  );
  const aDenseJson = await aDense.json();
  assert.equal(analyzeAiCalls, 1);
  assert.equal(aDenseJson.hybrid?.backend, "dense");
  assert.equal(aDenseJson.hybrid?.first, kTargetId);

  // Explicit hybrid:false and closing/stop-contact turns must skip Workers AI
  await worker.fetch(
    makeJsonRequest("/api/analyze", { text: "今天加班好累", hybrid: false }),
    { AI: analyzeAi, KVEC: mockKVec },
  );
  await worker.fetch(
    makeJsonRequest("/api/analyze", { text: "别烦我，真拉黑了" }),
    { AI: analyzeAi, KVEC: mockKVec },
  );
  assert.equal(analyzeAiCalls, 1, "hybrid:false and no-reply turns must skip Workers AI embedding");

  // /api/turn batches K-layer query + rewritten example query in 1 Workers AI call
  // and injects full K principles + Playbook tactical rules + Mikey pairs into RELAY prompt (not response)
  let turnAiCalls = 0;
  let turnAiBatchSizes = [];
  let relayUserPrompt = "";
  const savedTurnFetch = globalThis.fetch;
  globalThis.fetch = async () => jsonResponse(JSON.stringify(["这会儿我刚坐下", "刚倒好热水", "明天早点睡"]));
  const pbRule = JSON.parse(readFileSync(resolve(ROOT, "data/distill/playbook.client.json"), "utf-8")).rules
    .find((r) => r[4] === "online" || r[4] === "td") ?? ["D0001", "聊天互动后想邀约对方", "趁热打铁", ["你晚点还有事吗"], "close", ""];
  const pairsData = JSON.parse(readFileSync(resolve(ROOT, "data/distill/mikey_pairs.json"), "utf-8"));
  const p0 = pairsData.items.find((pair) => pair.id === "MP0011");
  const turnDb = new MemoryDb();
  turnDb.pairs = [p0];
  const mockPbVec = {
    query: async () => ({
      matches: [{ id: pbRule[0], score: 0.91, metadata: { stage: pbRule[4], src: "mikey" } }],
    }),
  };
  const mockPairVec = {
    query: async () => ({
      matches: [
        { id: p0.id, score: 0.92, metadata: { stage: p0.stage, src: p0.src } },
      ],
    }),
  };
  const jsonlMock = [
    "A|这下你每天多了个下楼的理由",
    "B|我进面包店一般先看咸口的",
    "C|有咸可颂的话，给这家店记一票",
  ].join("\n");
  try {
    const turnBatchRes = await worker.fetch(
      makeJsonRequest("/api/turn", { text: "刚下班，楼下新开了家面包店", ctx: ["她：今天挺顺利", "我：刚忙完手头事"], tone: "playful", rerank: false }, { "x-banju-token": "t-tok" }),
      {
        AI: {
          run: async (model, input) => {
            turnAiCalls++;
            assert.equal(model, "@cf/baai/bge-m3");
            turnAiBatchSizes.push((input.text || []).length);
            return { data: (input.text || []).map((_, i) => (i === 0 ? kQueryVec : queryVec)) };
          },
        },
        KVEC: mockKVec,
        PBVEC: mockPbVec,
        PAIRVEC: mockPairVec,
        DB: turnDb,
        RELAY: {
          fetch: async (_url, init) => {
            try {
              const payload = JSON.parse(String(init?.body || "{}"));
              const userMsg = (payload.messages || []).findLast((m) => m.role === "user");
              if (!relayUserPrompt && userMsg?.content) relayUserPrompt = String(userMsg.content);
            } catch {}
            return jsonResponse(jsonlMock);
          },
        },
      },
    );
    assert.equal(turnBatchRes.status, 200);
    const turnBatchJson = await turnBatchRes.json();
    assert.equal(turnBatchJson.scripts?.length, 3);
    assert.equal(turnBatchJson.meta?.length, 3);
    assert.deepEqual(new Set(turnBatchJson.meta.map((entry) => entry.angle)), new Set(["推拉调侃", "高框架松弛", "顺势推进"]));
    assert.equal(turnAiCalls, 1, "/api/turn must batch K-layer + example embeddings into a single AI call");
    assert.equal(turnAiBatchSizes[0], 2);
    const kTargetEntry = kBundle.entries.find((e) => e.id === kTargetId) ?? kBundle.entries[0];
    assert.ok(relayUserPrompt.includes("本轮命中的知识库实战原则"), "RELAY prompt must include grounded K+Playbook block");
    assert.ok(relayUserPrompt.includes(kTargetEntry.text), "RELAY prompt must include full K principle text");
    assert.ok(relayUserPrompt.includes(pbRule[2]), "RELAY prompt must include Playbook tactical rule");
    assert.ok(relayUserPrompt.includes(p0.reply), "RELAY prompt must include Mikey dialogue pair bank hit");
    assert.ok(relayUserPrompt.includes("【更坏一点】"), "RELAY prompt must honor tone=playful directive");

    const badToneRes = await worker.fetch(
      makeJsonRequest("/api/turn", { text: "最近好累", tone: "badtone" }, { "x-banju-token": "t-tok" }),
      {},
    );
    assert.equal(badToneRes.status, 400);
  } finally {
    globalThis.fetch = savedTurnFetch;
  }
  console.log("PASS cloud dense K-layer, Playbook & Mikey pairs ground /api/turn prompt in 1 batched AI call with tone/meta");

  // Phase 2 & 4 checks: short-message query enrichment, stage soft-boost + bigram diversity, and candidate gate
  const engMod = await bundle("worker/src/engine.ts", "engine-audit.mjs");
  const shortCtx = engMod.knowledgeQueryContext({ text: "改天吧", ctx: ["我：周末一起喝杯咖啡"] });
  assert.equal(shortCtx.enabled, true);
  assert.ok(shortCtx.query.includes("[") && shortCtx.query.includes("改天吧"), shortCtx.query);

  const stageA = kBundle.entries.find((e) => e.primary === "online")?.id ?? kBundle.entries[0].id;
  const stageB = kBundle.entries.find((e) => e.primary === "td")?.id ?? kBundle.entries[1].id;
  const boostVec = {
    query: async () => ({
      matches: [
        { id: stageA, score: 0.88 },
        { id: stageB, score: 0.86 },
      ],
    }),
  };
  const boostedHits = await kMod.searchKnowledgeFromVector(boostVec, kQueryVec, 2, 1500, { stages: ["td"] });
  assert.equal(boostedHits?.[0]?.id, stageB, "stage soft-boost should elevate matching primary stage candidate");

  const gatedLowFrame = gateCandidates(
    ["你怎么不回消息啊", "求你了行不行嘛", "周四晚上老地方见"],
    { text: "最近有点忙", ctx: [], selected: null, analysis: null },
    [],
    3,
  );
  assert.deepEqual(gatedLowFrame, ["周四晚上老地方见"]);
  console.log("PASS phase 2 query enrichment/stage boost and phase 4 low-frame gate work");

  // #1: Two-stage SSE /api/analyze (draft -> done) + /api/analyze -> /api/turn 0-AI RAG cache reuse
  {
    let sseAiCalls = 0;
    const sseText = "周末去你那儿是不是太快了";
    const sseCtx = ["我：周六晚上来我家看片吧"];
    const sseEnv = {
      AI: {
        run: async (_model, input) => {
          sseAiCalls++;
          return { data: (input.text || []).map(() => kQueryVec) };
        },
      },
      KVEC: mockKVec,
      PBVEC: mockPbVec,
      PAIRVEC: mockPairVec,
      DB: turnDb,
      RELAY: {
        fetch: async () => jsonResponse(jsonlMock),
      },
    };
    const sseRes = await worker.fetch(
      makeJsonRequest("/api/analyze", {
        text: sseText,
        context: sseCtx,
        stream: true,
        rerank: false,
        l2: false,
        cache: false,
      }),
      sseEnv,
    );
    assert.equal(sseRes.status, 200);
    assert.ok(String(sseRes.headers.get("content-type") || "").includes("text/event-stream"));
    const sseBody = await sseRes.text();
    const events = [];
    for (const chunk of sseBody.split(/\n\n+/)) {
      const ev = /^event:\s*(\S+)/m.exec(chunk)?.[1];
      const dat = /^data:\s*(.+)$/m.exec(chunk)?.[1];
      if (ev && dat) events.push({ ev, data: JSON.parse(dat) });
    }
    assert.equal(events[0]?.ev, "draft", "SSE /api/analyze must emit draft first");
    assert.equal(events[0]?.data?.arbiter, "l1_rules");
    const doneEv = events.find((e) => e.ev === "done");
    assert.ok(doneEv, "SSE /api/analyze must emit done");
    assert.equal(doneEv.data.ok, true);
    assert.equal(doneEv.data.rag_cached, true, "/api/analyze should populate 4-corpus RAG cache");
    assert.equal(sseAiCalls, 1, "/api/analyze should call bge-m3 once");

    // Immediately call /api/turn for the same turn -> must hit RAG cache with ZERO extra AI calls!
    const turnReuseRes = await worker.fetch(
      makeJsonRequest(
        "/api/turn",
        {
          text: sseText,
          context: sseCtx,
          rerank: false,
          cache: false,
        },
        { "x-banju-token": "t-tok" },
      ),
      sseEnv,
    );
    assert.equal(turnReuseRes.status, 200);
    const turnReuseJson = await turnReuseRes.json();
    assert.equal(turnReuseJson.scripts?.length, 3);
    assert.equal(sseAiCalls, 1, "/api/turn right after /api/analyze must reuse 4-corpus RAG cache with 0 extra AI calls");
  }
  console.log("PASS #1 two-stage SSE /api/analyze (draft -> done) and 0-AI /api/analyze -> /api/turn RAG cache reuse");

  // #2: Multimodal vision payload normalization (chat rich cues up to 50 msgs + moments comments/subtext/avoid)
  {
    const { normalizeVisionPayload } = await import(pathToFileURL(resolve(ROOT, "deploy/worker/src/vision.js")).href);
    const fiftyMsgs = Array.from({ length: 55 }, (_, i) => ({
      side: i % 2 === 0 ? "她" : "我",
      text: i === 0 ? "[表情包:委屈巴巴小猫抹眼泪]" : `第${i + 1}条测试消息`,
      time: i === 0 ? "23:41" : undefined,
    }));
    const normChat = normalizeVisionPayload({
      kind: "chat",
      contact_name: "小晴",
      note: "她连发委屈表情包求哄",
      visual_summary: "她发了委屈小猫表情包且撤回一条，带明显撒娇求哄信号",
      mood_signal: "热/粘人",
      msgs: fiftyMsgs,
    });
    assert.equal(normChat.msgs.length, 50, "chat vision should retain up to 50 bubbles");
    assert.equal(normChat.visual_summary, "她发了委屈小猫表情包且撤回一条，带明显撒娇求哄信号");
    assert.equal(normChat.mood_signal, "热/粘人");

    const normMoments = normalizeVisionPayload({
      kind: "moments",
      vibe: "深夜微醺自拍",
      subtext: "半夜发微醺图，核心在放窗口等懂她的人来聊",
      details: ["红酒杯", "窗边夜景", "胶片滤镜"],
      comments: [
        { angle: "轻调侃", text: "这杯看着像葡萄汁" },
        { angle: "细节梗", text: "窗外这夜景比酒抢镜" },
      ],
      openers: [
        { angle: "调侃反差", text: "大晚上独酌 这是又被谁气着了" },
        { angle: "细节切入", text: "你这滤镜调得挺像老港片" },
        { angle: "强势勾搭", text: "留半杯 下次带我去这家店喝" },
      ],
      avoid: ["别评「好美」「女神」——一眼低位跪舔"],
    });
    assert.equal(normMoments.subtext, "半夜发微醺图，核心在放窗口等懂她的人来聊");
    assert.equal(normMoments.comments.length, 2);
    assert.equal(normMoments.openers.length, 3);
    assert.equal(normMoments.avoid.length, 1);
  }
  console.log("PASS #2 multimodal vision chat (50 msgs + visual_summary/mood_signal) and moments (subtext/comments/avoid)");

  // #3: Auto profile write-back (local rules + L2 profile_patch + stage progression) & relationship timeline engine
  {
    const autoMod = await bundle("web/src/core/autoprofile.ts", "autoprofile-audit.mjs");
    const tlMod = await bundle("web/src/core/relationTimeline.ts", "timeline-audit.mjs");
    const detected = autoMod.detectFacts("我是INFP，天蝎座，平时超爱吃寿喜烧，不吃香菜");
    const byField = Object.fromEntries(detected.map((d) => [d.field, d.value]));
    assert.equal(byField.mbti, "INFP");
    assert.equal(byField.zodiac, "天蝎");
    assert.equal(byField.likes, "寿喜烧");
    assert.equal(byField.taboo, "不吃香菜");

    const wb1 = autoMod.applyL2ProfilePatch({
      mem: { profile: "", stage: "网聊", taboo: "", name: "", age: "", mbti: "", zodiac: "", likes: "", met: "" },
      patch: { likes: ["精酿啤酒"], taboo: ["别提前任"], facts: ["刚换到外企工作"], mbti: "ENFP", zodiac: "双子" },
      stage: "暧昧",
      recentStages: ["网聊", "暧昧"],
      seen: [],
    });
    assert.equal(wb1.mem.mbti, "ENFP");
    assert.equal(wb1.mem.zodiac, "双子");
    assert.equal(wb1.mem.likes, "精酿啤酒");
    assert.equal(wb1.mem.taboo, "别提前任");
    assert.equal(wb1.mem.stage, "暧昧");
    assert.ok(wb1.factEntries.length >= 3);

    // User-deleted item in `seen` must never be re-written
    const wb2 = autoMod.applyL2ProfilePatch({
      mem: { ...wb1.mem, taboo: "" },
      patch: { taboo: ["别提前任"] },
      stage: "暧昧",
      recentStages: ["暧昧"],
      seen: wb1.seenKeys,
    });
    assert.equal(wb2.mem.taboo, "");

    const sampleTurns = [
      { her: "刚通过，你好呀", ts: 1700000000, blocks: [], analysis: { temp: "温", attract: "中", stage: { stage: "初识" } }, insight: { intent: "日常分享", subtext: "礼貌破冰" } },
      { her: "哈哈你好逗啊", ts: 1700003600, blocks: [], analysis: { temp: "热", attract: "高", tension: "有波动", stage: { stage: "网聊" } }, insight: { intent: "日常分享", subtext: "情绪打开" } },
      { her: "周六晚上我刚好有空", ts: 1700010800, blocks: [], analysis: { temp: "热", attract: "高", tension: "高张力", fast_track: true, stage: { stage: "暧昧" } }, insight: { intent: "主动抛窗", power: "我方高位", trend: "持续升温", milestone: "主动释放周六约见窗口", subtext: "等你定时间地点" } },
      { her: "行吧你忙你的吧", ts: 1700014400, blocks: [], analysis: { temp: "热", attract: "高", tension: "高张力", stage: { stage: "暧昧" } }, insight: { intent: "语义反话", power: "略处低位", trend: "高位拉扯", milestone: "因晚回触发语义反话求哄", subtext: "表面放人其实在意" } },
    ];
    const tl = tlMod.buildRelationTimeline(sampleTurns, wb1.mem);
    assert.equal(tl.analyzedTurns, 4);
    assert.equal(tl.heatPoints.length, 4);
    assert.equal(tl.currentStage, "暧昧");
    assert.ok(tl.milestones.length >= 2);
    assert.equal(tl.milestones[0].title, "因晚回触发语义反话求哄");
    const prompt = tlMod.buildTimelineReviewPrompt("小晴", tl, wb1.mem);
    assert.ok(prompt.includes("主动释放周六约见窗口") && prompt.includes("暧昧"));
  }
  console.log("PASS #3 auto profile write-back (MBTI/zodiac/likes/stage/seen) and relationship timeline engine");

  // #4: Hot-pluggable custom fine-tuned LLM channel in banju-relay (priority, SSRF guard, tier scoping, auto-fallback & 90s cooldown)
  {
    const relayMod = await bundle("deploy/worker/src/index.js", "relay-custom-llm-audit.mjs");
    const { default: relay, parseCustomLlm } = relayMod;

    // 1) URL normalization + SSRF rejection
    assert.equal(parseCustomLlm({ CUSTOM_LLM_URL: "http://example.com" }), null, "must reject non-https");
    assert.equal(parseCustomLlm({ CUSTOM_LLM_URL: "https://localhost:8000" }), null, "must reject localhost");
    assert.equal(parseCustomLlm({ CUSTOM_LLM_URL: "https://192.168.1.10/v1" }), null, "must reject private IP");
    const parsedBare = parseCustomLlm({ CUSTOM_LLM_URL: "https://qwen35.example.com" });
    assert.equal(parsedBare?.url.toString(), "https://qwen35.example.com/v1/chat/completions");
    assert.equal(parsedBare?.model, "banju-qwen35-9b");
    const parsedV1 = parseCustomLlm({ CUSTOM_LLM_URL: "https://qwen35.example.com/v1", CUSTOM_LLM_MODEL: "Qwen3.5-9B" });
    assert.equal(parsedV1?.url.toString(), "https://qwen35.example.com/v1/chat/completions");
    assert.equal(parsedV1?.model, "Qwen3.5-9B");

    const savedFetch = globalThis.fetch;
    const calledUrls = [];
    let customFail = false;
    globalThis.fetch = async (url, init) => {
      const u = String(url);
      calledUrls.push({ url: u, auth: init?.headers?.Authorization || init?.headers?.authorization || "" });
      if (u.includes("qwen35-live.example.com")) {
        if (customFail) throw new Error("connection refused");
        return new Response(
          JSON.stringify({ choices: [{ message: { content: "A|专属模型直接出句" } }] }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response(
        JSON.stringify({ choices: [{ message: { content: "A|百炼主力无缝接管" } }] }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    };
    try {
      const mockDb = {
        prepare(sql) {
          return {
            bind() { return this; },
            async first() {
              if (sql.includes("SELECT 1")) return { 1: 1 };
              if (sql.includes("FROM users")) return { id: 9, plan: "pro", quota_daily: 100 };
              if (sql.includes("FROM usage_user")) return { n: 1 };
              return null;
            },
            async run() { return { meta: { changes: 1 } }; },
            async all() { return { results: [] }; },
          };
        },
        async batch() { return []; },
      };
      const baseEnv = {
        DB: mockDb,
        SEARCH_KEY: "skey",
        DASHSCOPE_API_KEY: "ds-key",
        CUSTOM_LLM_URL: "https://qwen35-live.example.com",
        CUSTOM_LLM_KEY: "custom-secret",
        CUSTOM_LLM_MODEL: "banju-qwen35-9b",
      };

      // 2) Health reports custom_llm configured vs off
      const hOn = await (await relay.fetch(new Request("https://relay.test/api/health"), baseEnv)).json();
      assert.equal(hOn.checks.custom_llm, "configured");
      const hOff = await (await relay.fetch(new Request("https://relay.test/api/health"), { DB: mockDb })).json();
      assert.equal(hOff.checks.custom_llm, "off");

      // 3) draft tier hits custom model first
      const draftRes = await relay.fetch(
        new Request("https://relay.test/api/relay", {
          method: "POST",
          headers: { "content-type": "application/json", "x-banju-token": "tok-9", "x-banju-tier": "draft" },
          body: JSON.stringify({ messages: [{ role: "user", content: "测试" }] }),
        }),
        baseEnv,
      );
      assert.equal(draftRes.status, 200);
      assert.equal(draftRes.headers.get("x-banju-model"), "banju-qwen35-9b");
      assert.equal(draftRes.headers.get("x-banju-model-custom"), "1");
      assert.equal(draftRes.headers.get("x-banju-model-fallback"), "0");
      assert.equal(calledUrls.at(-1)?.auth, "Bearer custom-secret");

      // 4) arbiter tier stays on DashScope by default (CUSTOM_LLM_TIERS defaults to draft)
      const arbRes = await relay.fetch(
        new Request("https://relay.test/api/relay", {
          method: "POST",
          headers: { "content-type": "application/json", "x-banju-demo-key": "skey", "x-banju-tier": "arbiter" },
          body: JSON.stringify({ messages: [{ role: "user", content: "判断" }] }),
        }),
        baseEnv,
      );
      assert.equal(arbRes.status, 200);
      assert.equal(arbRes.headers.get("x-banju-model-custom"), "0");
      assert.ok(calledUrls.at(-1)?.url.includes("dashscope.aliyuncs.com"));

      // 5) Custom model goes offline -> auto fallback to DashScope + 90s cooldown skips dead node on next call
      customFail = true;
      const beforeFailCount = calledUrls.filter((c) => c.url.includes("qwen35-live.example.com")).length;
      const fbRes1 = await relay.fetch(
        new Request("https://relay.test/api/relay", {
          method: "POST",
          headers: { "content-type": "application/json", "x-banju-token": "tok-9", "x-banju-tier": "draft" },
          body: JSON.stringify({ messages: [{ role: "user", content: "离线降级1" }] }),
        }),
        baseEnv,
      );
      assert.equal(fbRes1.status, 200);
      assert.equal(fbRes1.headers.get("x-banju-model-custom"), "0");
      assert.equal(fbRes1.headers.get("x-banju-model-fallback"), "1");
      const afterFail1 = calledUrls.filter((c) => c.url.includes("qwen35-live.example.com")).length;
      assert.equal(afterFail1, beforeFailCount + 1);

      // Next request within 90s cooldown skips the offline custom host immediately (0 calls to custom host)
      const fbRes2 = await relay.fetch(
        new Request("https://relay.test/api/relay", {
          method: "POST",
          headers: { "content-type": "application/json", "x-banju-token": "tok-9", "x-banju-tier": "draft" },
          body: JSON.stringify({ messages: [{ role: "user", content: "冷却跳过2" }] }),
        }),
        baseEnv,
      );
      assert.equal(fbRes2.status, 200);
      assert.equal(fbRes2.headers.get("x-banju-model-custom"), "0");
      const afterFail2 = calledUrls.filter((c) => c.url.includes("qwen35-live.example.com")).length;
      assert.equal(afterFail2, afterFail1, "offline custom host should be skipped during 90s cooldown");
    } finally {
      globalThis.fetch = savedFetch;
    }
  }
  console.log("PASS #4 banju-relay hot-pluggable custom LLM channel (priority, SSRF guard, tier scoping, auto-fallback & 90s cooldown)");

  // #5 + #6: Studio endpoints (/api/distill, /api/report, /api/spar) + dynamic persona merge & auto-distill gating
  {
    globalThis.__MRW_TURNSTILE_SITEKEY__ ??= "";
    globalThis.__MRW_RELAY_URL__ ??= "https://relay.test";
    globalThis.__MRW_API_BASE__ ??= "";
    const { default: relay } = await bundle("deploy/worker/src/index.js", "relay-studio-audit.mjs");
    const studioClient = await bundle("web/src/core/studioClient.ts", "studio-client-audit.mjs");
    const savedFetch = globalThis.fetch;
    globalThis.fetch = async (_url, init) => {
      const body = JSON.parse(String(init?.body || "{}"));
      const sys = String(body?.messages?.[0]?.content || "");
      if (sys.includes("增量人物画像蒸馏")) {
        return new Response(
          JSON.stringify({
            choices: [{
              message: {
                content: JSON.stringify({
                  summary: "外冷内热的外企运营，吃幽默反差不吃说教",
                  schedule: "周中加班到9点，周末午后活跃",
                  likes: ["寿喜烧", "银渐层猫", "胶片摄影"],
                  soft_spots: "吃具体细节关心和轻调侃，反感连续追问",
                  taboo: ["不吃香菜", "别提前任"],
                  promises: ["欠她一顿寿喜烧"],
                  lessons: ["连发3句追问会降温，短句抽离反而回暖"],
                  mbti: "INFP",
                  zodiac: "天蝎座",
                  stage: "暧昧",
                  stale_facts: ["上周感冒没好"],
                }),
              },
            }],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (sys.includes("整段关系体检报告")) {
        return new Response(
          JSON.stringify({
            choices: [{
              message: {
                content: JSON.stringify({
                  grade: "A",
                  score: 82,
                  verdict: "整体处在高位升温期，就差一次轻松收口定见面",
                  best_styles: [{ style: "抓词反咬", why: "她每次都会笑着接梗", example: "那我可得提前练练酒量" }],
                  top_mistakes: [{ moment: "周二晚回追问", her_said: "刚忙完", my_mistake: "连发3句关心显得需求感偏高", better_reply: "那正好 出来透口气" }],
                  roadmap: [
                    { step: "第1步", goal: "拉高情绪波动", action: "用共同梗轻调侃一轮", red_line: "别查户口" },
                    { step: "第2步", goal: "锁定短时约见", action: "周四敲定周五晚喝一杯", red_line: "别问你觉得行不行" },
                    { step: "第3步", goal: "现场升温升级", action: "线下松弛主导转场", red_line: "别急着表白定性" },
                  ],
                  window_advice: "明晚 8 点后窗口最好，直接给二选一邀约",
                }),
              },
            }],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response(
        JSON.stringify({
          choices: [{
            message: {
              content: JSON.stringify({
                score: 88,
                heat_delta: 12,
                critique: "不辩解直接幽默反咬，稳稳接住废测还拉升了张力",
                better_reply: "那你排在第几位 猜对有奖",
                her_next: "少贫了，嘴这么甜肯定没少哄女生",
                final_summary: {
                  rank: "A",
                  verdict: "整体框架很稳，反调侃节奏已经成型",
                  strengths: ["废测不辩解", "字数克制有松弛感"],
                  weaknesses: ["收口邀约略保守"],
                  next_drill: "练一局面子矜持叠甲",
                },
              }),
            },
          }],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    };
    try {
      const studioEnv = { SEARCH_KEY: "skey", DASHSCOPE_API_KEY: "ds-key" };
      // /api/distill
      const dRes = await relay.fetch(
        new Request("https://relay.test/api/distill", {
          method: "POST",
          headers: { "content-type": "application/json", "x-banju-demo-key": "skey" },
          body: JSON.stringify({
            messages: ["她：我平日在外企做运营常加班到9点", "我：那周末好好补觉", "她：嗯超爱吃寿喜烧，欠我一顿哦"],
            existing_facts: ["上周感冒没好"],
          }),
        }),
        studioEnv,
      );
      assert.equal(dRes.status, 200);
      const dJson = await dRes.json();
      assert.equal(dJson.ok, true);
      assert.equal(dJson.distill.mbti, "INFP");
      assert.equal(dJson.distill.zodiac, "天蝎");
      assert.deepEqual(dJson.distill.stale_facts, ["上周感冒没好"]);

      // mergeDistillIntoMemory + shouldAutoDistill
      const merged = studioClient.mergeDistillIntoMemory(
        { profile: "", stage: "", taboo: "", name: "小晴", age: "", mbti: "", zodiac: "", likes: "", met: "" },
        dJson.distill,
        18,
      );
      assert.equal(merged.mem.schedule, "周中加班到9点，周末午后活跃");
      assert.equal(merged.mem.promises, "欠她一顿寿喜烧");
      assert.equal(studioClient.shouldAutoDistill(merged.mem, 20, Date.now() + 20 * 60 * 1000), false);
      assert.equal(studioClient.shouldAutoDistill(merged.mem, 35, Date.now() + 20 * 60 * 1000), true);

      // /api/report
      const rRes = await relay.fetch(
        new Request("https://relay.test/api/report", {
          method: "POST",
          headers: { "content-type": "application/json", "x-banju-demo-key": "skey" },
          body: JSON.stringify({
            name: "小晴",
            metrics: { totalMsgs: 60, herCharRatio: 54 },
            sample_transcript: ["她：刚下班好累", "我：那正好出来喝一杯", "她：哈哈你倒是不客气"],
          }),
        }),
        studioEnv,
      );
      assert.equal(rRes.status, 200);
      const rJson = await rRes.json();
      assert.equal(rJson.report.grade, "A");
      assert.equal(rJson.report.roadmap.length, 3);

      // /api/spar (Round 6 with final_summary)
      const sRes = await relay.fetch(
        new Request("https://relay.test/api/spar", {
          method: "POST",
          headers: { "content-type": "application/json", "x-banju-demo-key": "skey" },
          body: JSON.stringify({
            persona_id: "shit_tester",
            turn_no: 6,
            heat: 60,
            user_reply: "分人 对有趣的不自觉就话多",
          }),
        }),
        studioEnv,
      );
      assert.equal(sRes.status, 200);
      const sJson = await sRes.json();
      assert.equal(sJson.score, 88);
      assert.equal(sJson.new_heat, 72);
      assert.equal(sJson.final_summary?.rank, "A");
    } finally {
      globalThis.fetch = savedFetch;
    }
  }
  console.log("PASS #5+#6 studio endpoints (/api/distill, /api/report, /api/spar) and dynamic persona distillation");

  // Writing #1: High-stakes dual-model heterogeneous ensemble (draft + draft_alt) + Her-POV 9-to-3 semantic selector
  {
    const { isHighStakesEnsembleTurn } = turn;
    assert.equal(isHighStakesEnsembleTurn({ text: "楼下新开的面包店挺香", ctx: [], selected: null, analysis: null }), false);
    assert.equal(isHighStakesEnsembleTurn({ text: "你是不是对每个女生都这么会聊", ctx: [], selected: null, analysis: null }), true);
    assert.equal(isHighStakesEnsembleTurn({ text: "楼下新开的面包店挺香", ctx: [], avoid: ["上一句"], selected: null, analysis: null }), true);

    const tiersCalled = [];
    const roundsSeen = new Set();
    const res = await writeScripts({
      text: "你是不是对每个女生都这么会聊",
      ctx: ["她：哈哈你也太会接梗了"],
      selected: null,
      analysis: { temp: "热", attract: "高", reply: { should: true, label: "回" } },
      l2: { should: true, intent: "废测", move: "不辩解幽默反咬", subtext: "测你是不是海王" },
      token: "ens-tok",
      round: "ens-round-1",
      cache: false,
      fetcher: async (_url, init) => {
        const h = new Headers(init.headers);
        const tier = h.get("x-banju-tier");
        tiersCalled.push(tier);
        roundsSeen.add(h.get("x-banju-round"));
        if (tier === "draft") {
          return jsonResponse([
            "读心|废测看你会不会急着自证",
            "A|看人吧 遇上有趣的才话多",
            "B|平时话挺少的 今天算例外",
            "C|那你猜猜看我是不是",
          ].join("\n"));
        }
        if (tier === "draft_alt") {
          return jsonResponse([
            "读心|想听你松弛反撩",
            "A|对啊 所以你得排号 刚到你",
            "B|分场合 对你就比较容易破功",
            "C|嘴甜归嘴甜 约饭还得看表现",
          ].join("\n"));
        }
        if (tier === "selector") {
          // Pick the sharpest lines from both models (including alt model's "对啊 所以你得排号 刚到你"!)
          const body = JSON.parse(String(init.body || "{}"));
          const listTxt = String(body.messages?.[1]?.content || "");
          const altIdx = listTxt.split("\n").find((l) => l.includes("所以你得排号"))?.match(/^(\d+)\./)?.[1] || "1";
          const bIdx = listTxt.split("\n").find((l) => l.includes("比较容易破功"))?.match(/^(\d+)\./)?.[1] || "2";
          const cIdx = listTxt.split("\n").find((l) => l.includes("约饭还得看表现"))?.match(/^(\d+)\./)?.[1] || "3";
          return jsonResponse(`${altIdx},${bIdx},${cIdx}`);
        }
        return jsonResponse("A|兜底");
      },
    });
    assert.ok(tiersCalled.includes("draft") && tiersCalled.includes("draft_alt") && tiersCalled.includes("selector"), `expected draft+draft_alt+selector, got ${tiersCalled}`);
    assert.equal(roundsSeen.size, 1, "all ensemble+selector calls must share 1 idempotent round");
    assert.equal(res.scripts.length, 3);
    assert.equal(res.scripts[0], "对啊 所以你得排号 刚到你", "Her-POV selector must promote winning alt-model candidate to #1");
  }
  console.log("PASS writing #1: high-stakes dual-model ensemble (draft + draft_alt) + Her-POV 9-to-3 selector");

  // ---- Banju 4.5: L1/L2 judgment accuracy overhaul regressions ----
  {
    const { buildConversationDigest } = await bundle("worker/src/conversationDigest.ts", "digest-45-audit.mjs");
    // 1) Unilateral context (meLines=0) must NOT falsely claim "她高投入主动"
    const uni = buildConversationDigest(["她：早上好", "她：今天好忙", "她：刚开完会", "她：准备下班了"], "刚吃完晚饭");
    assert.equal(uni.telemetry.investmentLabel, "我方发言未记录（单边视角）");
    assert.match(uni.radarLine, /我方发言未记录/);

    // 2) Playful stop-contact ("哈哈再逗我把你拉黑了哦") must reach L2 and clear L1 false stop_contact
    let l2Calls = 0;
    const l2Env = {
      SEARCH_KEY: "audit-key",
      RELAY: {
        fetch: async (_u, init) => {
          l2Calls++;
          const body = JSON.parse(String(init.body || "{}"));
          const userTxt = String(body.messages?.[1]?.content || "");
          if (userTxt.includes("拉黑了哦")) {
            return jsonResponse(JSON.stringify({
              think: "前文热聊带笑意，属于撒娇打趣而非拒联",
              should: true, label: "撒娇打趣，顺势接梗", reason: "带笑声的玩笑拉黑是升温信号",
              intent: "语义反话", temp: "热", attract: "中", stage: "暧昧", tension: "高张力",
              power: "势均力敌", trend: "持续升温", window: "立刻回", fast_track: false,
              subtext: "她在撒娇斗嘴，想看你怎么接招", move: "轻松坏笑反咬回去，绝不当真认错",
              if_warm: "顺势约周末", if_cold: "收住换日常",
            }));
          }
          if (userTxt.includes("不太舒服想直接回家了")) {
            return jsonResponse(JSON.stringify({
              think: "明确身体不适想直接回家，属于真拒绝而非假性矜持",
              should: true, label: "身体不适，体面撤回", reason: "她明确说不舒服想回家，不是面子矜持",
              intent: "软推辞", temp: "凉", attract: "未知", stage: "网聊", tension: "偏平淡",
              power: "势均力敌", trend: "陷入平淡", window: "立刻回", fast_track: false,
              subtext: "今天真没状态，想早点回去休息", move: "大方取消去家里并关心到家安全，不硬给台阶",
              if_warm: "改天状态好再约", if_cold: "先不打扰",
            }));
          }
          return jsonResponse(JSON.stringify({
            should: true, label: "正常接住", reason: "日常交流",
            intent: "日常分享", temp: "温", attract: "中", stage: "网聊",
            subtext: "在分享动态", move: "自然接话",
          }));
        },
      },
    };
    const playfulRes = await (await worker.fetch(makeJsonRequest("/api/analyze", {
      text: "哈哈你再逗我我就把你拉黑了哦",
      ctx: ["她：笑死我了你真讨厌", "我：那你来咬我啊"],
      hybrid: false, cache: false,
    }), l2Env)).json();
    assert.equal(playfulRes.arbiter, "l2_semantic", "playful stop phrase must reach L2");
    assert.equal(playfulRes.analysis.stop_contact, false, "L2 must clear L1 false stop_contact");
    assert.equal(playfulRes.analysis.reply.should, true);
    assert.equal(playfulRes.analysis.stage.stage, "暧昧");
    assert.doesNotMatch(playfulRes.analysis.stage.hint, /换到微信/, "stage.hint must be WeChat-native");
    assert.match(playfulRes.blocks.find((b) => b.name === "判断")?.body || "", /轻松坏笑反咬/, "blocks must sync L2 move");

    // 3) Real private refusal with discomfort must NOT be hijacked by holdPrivate
    const realRefuseRes = await (await worker.fetch(makeJsonRequest("/api/analyze", {
      text: "去家里不太好吧，我真的不太舒服想直接回家了",
      ctx: ["我：吃完饭来我家看电影？"],
      hybrid: false, cache: false,
    }), l2Env)).json();
    assert.equal(realRefuseRes.arbiter, "l2_semantic", "real private refusal must reach L2 instead of holdPrivate");
    assert.equal(realRefuseRes.analysis.intent, "软推辞");
    assert.equal(realRefuseRes.analysis.fast_track, false);
    assert.doesNotMatch(realRefuseRes.insight.move, /楼下逛一圈/);

    // 4) Unambiguous hard stop still bypasses L2 at 0ms
    const beforeHard = l2Calls;
    const hardStopRes = await (await worker.fetch(makeJsonRequest("/api/analyze", {
      text: "以后别再联系我了，删了吧",
      ctx: [],
      hybrid: false, cache: false,
    }), l2Env)).json();
    assert.equal(l2Calls, beforeHard, "unambiguous hard stop must not call L2");
    assert.equal(hardStopRes.analysis.stop_contact, true);
    assert.equal(hardStopRes.analysis.reply.should, false);
  }
  console.log("PASS judgment 4.5: L1/L2 boundary, false-stop clearing, real private refusal, unilateral radar & card sync");

  // ---- Banju 5.0: Temporal radar, forensic L2 fields (confidence/evidence/missing), goal & Coach digest ----
  {
    const { buildConversationDigest } = await bundle("worker/src/conversationDigest.ts", "digest-50-audit.mjs");
    const slowDigest = buildConversationDigest(
      [
        "我：在干嘛呀 @ 2026-12-19 10:00",
        "她：刚起床 @ 2026-12-19 10:12",
        "我：周日逛展吗 @ 2026-12-20 11:00",
        "她：在家躺着 @ 2026-12-20 14:30",
        "我：忙完了没 @ 2026-12-22 10:00",
      ],
      "刚看到",
      { nowMs: Date.UTC(2026, 11, 22, 11, 0) }, // 东八区 19:00（隔 9 小时）
    );
    assert.equal(slowDigest.telemetry.temporal.hasTimestamps, true);
    assert.equal(slowDigest.telemetry.temporal.herLastGapMin, 540);
    assert.match(slowDigest.telemetry.temporal.herLastGapLabel || "", /轮回/);
    assert.equal(slowDigest.telemetry.temporal.meInitiatedSessions, 2);
    assert.match(slowDigest.radarLine, /本句回速:轮回/);

    const restartDigest = buildConversationDigest(
      ["我：行，那你先忙 @ 2026-12-18 20:15"],
      "在干嘛呢",
      { nowMs: Date.UTC(2026, 11, 22, 13, 0) }, // 东八区 21:00（4 天后）
    );
    assert.equal(restartDigest.telemetry.flags.silenceRestart, true);
    assert.ok(restartDigest.telemetry.temporal.silenceDays >= 4);
    assert.match(restartDigest.radarLine, /断联4天后重联/);

    // Verify L2 confidence / evidence / missing / reply_gap flow through /api/analyze
    const forensicEnv = {
      SEARCH_KEY: "audit-key",
      RELAY: {
        fetch: async () =>
          jsonResponse(JSON.stringify({
            think: "孤立单字无前文，正反假设均无法排除，诚实标需补信息",
            should: true, label: "信息不足，暂轻接", reason: "单字行吧缺少前文背景",
            confidence: "需补信息",
            evidence: ["仅收到孤立「行吧」2字", "无前文可判是否刚起冲突"],
            missing: "补录你上一句发了什么，立刻能判清是不是反话",
            intent: "冷淡敷衍", temp: "温", attract: "未知", stage: "网聊",
            subtext: "态度模糊，需结合前文判断", move: "先确认上一句语境再回",
          })),
      },
    };
    const fRes = await (await worker.fetch(makeJsonRequest("/api/analyze", {
      text: "行吧", ctx: [], hybrid: false, cache: false,
    }), forensicEnv)).json();
    assert.equal(fRes.insight.confidence, "需补信息");
    assert.deepEqual(fRes.insight.evidence, ["仅收到孤立「行吧」2字", "无前文可判是否刚起冲突"]);
    assert.match(fRes.insight.missing, /补录你上一句/);

    // Verify /api/search returns digest for Coach /api/ask
    const sRes = await (await worker.fetch(makeJsonRequest("/api/search", {
      q: "怎么破冰", context: ["我：上次约你忙 @ 2026-12-18 19:00", "她：嗯 @ 2026-12-22 20:00"], mode: "coach",
    }, { "x-search-key": "audit-key" }), { SEARCH_KEY: "audit-key" })).json();
    assert.equal(sRes.ok, true);
    assert.ok(sRes.digest && typeof sRes.digest.radarLine === "string");
  }
  console.log("PASS Banju 5.0: temporal reply-gap radar, forensic confidence/evidence/missing, & coach digest");
} finally {
  rmSync(TEMP, { recursive: true, force: true });
}

console.log("All Worker audit regressions passed.");
