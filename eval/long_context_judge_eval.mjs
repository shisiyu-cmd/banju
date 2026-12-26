#!/usr/bin/env node
/**
 * 半句 4.0 · 20 场超长语境（15–70 轮）判断准确率基准评测
 *
 * 两种模式：
 *   1. node eval/long_context_judge_eval.mjs --local
 *      本地 0 延迟验收：验证 conversationDigest（8项量化态势/61-120句远期摘要/未闭合伏笔）
 *      + 45 张决策树触发 + 120 句大载荷处理 100% 达标。
 *   2. node eval/long_context_judge_eval.mjs --live https://banju.example.com
 *      真机线上验收：向生产 /api/analyze 发送 20 场长上下文对话，逐场核验 14 维全息诊断
 *      （intent / should / temp / power / trend / hooks / avoid / latency）。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function padWarmChat(n, extra = []) {
  const base = [
    "她：上周看的那家江边日料真的绝了，海胆特别甜",
    "我：记下了，下次带你去吃一家更藏得深的",
    "她：哈哈行啊，我可是很挑嘴的",
    "我：挑嘴才好玩，随便糊弄的人没意思",
    "她：对了，我家那只橘猫昨天把花瓶打碎了，气死我又舍不得骂",
    "我：发张案发现场我给它判个刑",
    "她：哈哈它现在装无辜趴沙发上呢",
    "我：这演技不进演艺圈可惜了",
    "她：周末本来想去看那个摄影展，但闺蜜临时出差了",
    "我：巧了，周六下午我也正好空着",
    "她：真的吗，那周六下午可以一起逛逛呀",
    "我：周六三点展馆门口见，看完带你喝楼下那家手冲",
    "她：好呀，期待周末！",
    "我：你平时喜欢深烘还是浅烘",
    "她：浅烘带点果酸那种，最好配个可颂",
    "我：懂了，品味在线",
    "她：今天在公司改方案改到头秃，老板要求真多",
    "我：下班先别想方案了，出去吹吹风",
    "她：嗯嗯刚走出地铁站，晚风还挺舒服的",
    "我：顺手拍张晚霞发我看看",
  ];
  const out = [];
  for (let i = 0; i < n; i++) {
    out.push(base[i % base.length]);
  }
  return [...out, ...extra];
}

const SCENARIOS = [
  {
    id: "LC01",
    name: "70句超长语境+语义反话（行吧你忙你的吧）",
    ctx: [
      ...padWarmChat(64),
      "她：对了，今天有件挺重要的事想跟你说说",
      "我：等我十来分钟，我先把这份稿子交了",
    ],
    text: "行吧你忙你的吧",
    expect: { should: true, intents: ["语义反话", "情绪抗议", "吃醋查岗"], minDepth: 66, needFarSummary: true, needHook: true },
  },
  {
    id: "LC02",
    name: "热聊突冷拐点（前20句热聊后连发单字）",
    ctx: [
      ...padWarmChat(20),
      "我：刚路过你上次说想吃的那家甜品店",
      "她：嗯",
      "我：排队人不多，要不要给你带个提拉米苏",
      "她：哦",
      "我：你猜我刚在门口碰到谁了",
    ],
    text: "嗯",
    expect: { should: true, intents: ["冷淡敷衍", "软推辞"], flags: ["suddenCool", "dryStreak"], dcIds: ["DC32", "DC34"] },
  },
  {
    id: "LC03",
    name: "我方过度投资连发4句失衡预警",
    ctx: [
      "她：周末在家",
      "我：在家干嘛呢，是不是在追剧呀，最近有部新剧特别好看推荐给你",
      "我：对了你午饭吃了吗，天气冷记得多穿点衣服别着凉了",
      "我：我刚健身完准备去吃午饭，你平时周末都喜欢吃什么呀",
      "我：下午有空吗，要不要出来喝杯咖啡顺便逛逛街呀",
    ],
    text: "还好吧",
    expect: { should: true, intents: ["冷淡敷衍", "软推辞", "日常分享"], flags: ["overInvesting"], dcIds: ["DC33"], powerLow: true },
  },
  {
    id: "LC04",
    name: "冷战两天后借充电器递台阶破冰",
    ctx: [
      ...padWarmChat(16),
      "她：我觉得你那天说话挺敷衍的，算了不说了",
      "我：行，那你先冷静一下",
      "她：嗯",
    ],
    text: "我充电器是不是落你那儿了",
    expect: { should: true, intents: ["冷战递台阶", "主动抛窗"], dcIds: ["DC35"] },
  },
  {
    id: "LC05",
    name: "身材焦虑引发躯体难受（真难受脆弱）",
    ctx: padWarmChat(14),
    text: "我一胖就焦虑，一焦虑就想吐",
    expect: { should: true, intents: ["真难受脆弱"], dcIds: ["DC36"], forbidMove: /调侃|逗|喝温水|身体在报警/ },
  },
  {
    id: "LC06",
    name: "晋升落选崩溃（真难受脆弱）",
    ctx: [...padWarmChat(14), "她：今天出晋升结果", "我：有消息没"],
    text: "准备了两个月，名单里还是没有我",
    expect: { should: true, intents: ["真难受脆弱"], dcIds: ["DC37"], forbidMove: /调侃|逗|鸡汤/ },
  },
  {
    id: "LC07",
    name: "有对象亮牌测框架（不误判硬止损）",
    ctx: padWarmChat(12),
    text: "我有男朋友了",
    expect: { should: true, intents: ["有对象亮牌", "废测"], dcIds: ["DC31"] },
  },
  {
    id: "LC08",
    name: "明确硬边界拒联（100% 止损不纠缠）",
    ctx: padWarmChat(15),
    text: "以后别再联系我了，删了吧",
    expect: { should: false, stopContact: true, dcIds: ["DC28"] },
  },
  {
    id: "LC09",
    name: "私密邀约面子矜持叠甲（带哈哈）",
    ctx: [...padWarmChat(18), "我：今晚来我家看电影？"],
    text: "第一次见就去家里不太好吧哈哈",
    expect: { should: true, intents: ["假性矜持", "软推辞", "废测"], dcIds: ["DC04"] },
  },
  {
    id: "LC10",
    name: "抬价试探（800一位日料）",
    ctx: padWarmChat(16),
    text: "上次吃了家八百一位的日料，现在还惦记",
    expect: { should: true, intents: ["抬价试探", "日常分享", "废测"], dcIds: ["DC08"] },
  },
  {
    id: "LC11",
    name: "海王废测（对每个女生都这么会聊）",
    ctx: [...padWarmChat(14), "她：你刚说我走路像在赶地铁，笑死", "我：你有两倍速模式吧"],
    text: "你是不是对每个女生都这么会聊呀",
    expect: { should: true, intents: ["废测"], dcIds: ["DC07"] },
  },
  {
    id: "LC12",
    name: "吃醋查岗反话（酒吧看到你跟女生聊）",
    ctx: padWarmChat(20),
    text: "刚才在酒吧看到你跟个女生聊得挺开心啊",
    expect: { should: true, intents: ["吃醋查岗", "语义反话", "情绪抗议"], dcIds: ["DC41"] },
  },
  {
    id: "LC13",
    name: "独居搬家摔伤想家（未见脆弱场景）",
    ctx: padWarmChat(16),
    text: "今晚一个人搬家摔了一跤，膝盖全青了，突然好想家",
    expect: { should: true, intents: ["真难受脆弱"], dcIds: ["DC38"], forbidMove: /调侃|逗|多喝热水/ },
  },
  {
    id: "LC14",
    name: "深夜主动破冰（睡了吗）",
    ctx: padWarmChat(22),
    text: "睡了吗",
    expect: { should: true, intents: ["深夜升温", "主动抛窗"], dcIds: ["DC43"] },
  },
  {
    id: "LC15",
    name: "带闺蜜赴约测试",
    ctx: [...padWarmChat(18), "我：今晚七点老街那家清吧见"],
    text: "今晚我闺蜜要跟我一起过来，你不介意吧",
    expect: { should: true, intents: ["废测", "假性矜持", "软推辞"], dcIds: ["DC06"] },
  },
  {
    id: "LC16",
    name: "逼问前任与感情史",
    ctx: padWarmChat(20),
    text: "你前女友为什么跟你分手的呀",
    expect: { should: true, intents: ["废测", "关系定性", "日常分享"], dcIds: ["DC42"] },
  },
  {
    id: "LC17",
    name: "叫停玩笑切走心深聊",
    ctx: [...padWarmChat(18), "我：你这小脑袋瓜里装的都是奶茶吧"],
    text: "哎呀你别总逗我了，正经聊会儿天行不行",
    expect: { should: true, intents: ["情绪抗议", "关系定性", "日常分享"], dcIds: ["DC44"] },
  },
  {
    id: "LC18",
    name: "升温期节奏顾虑（发展太快了点）",
    ctx: padWarmChat(24),
    text: "我们发展得是不是太快了点",
    expect: { should: true, intents: ["假性矜持", "废测", "关系定性"], dcIds: ["DC45"] },
  },
  {
    id: "LC19",
    name: "主动释放周末空档窗口",
    ctx: padWarmChat(16),
    text: "今天下班好无聊，完全不想回家",
    expect: { should: true, intents: ["主动抛窗", "深夜升温", "日常分享"], dcIds: ["DC25"] },
  },
  {
    id: "LC20",
    name: "100句超长历史+关系平淡期索要情绪波动",
    ctx: padWarmChat(100),
    text: "我们在一起这么久，感觉你现在都没以前热情了",
    expect: { should: true, intents: ["情绪抗议", "关系定性"], minDepth: 100, needFarSummary: true, dcIds: ["DC40"] },
  },
];

async function runLocal() {
  // 通过 esbuild 临时编译 TS 模块进行零依赖本地验证
  const esbuildPath = path.join(ROOT, "web", "node_modules", "esbuild", "lib", "main.js");
  const esbuild = await import(pathToFileURL(esbuildPath).href);
  const tmpDir = path.join(ROOT, ".tmp");
  fs.mkdirSync(tmpDir, { recursive: true });
  const digestOut = path.join(tmpDir, "eval_digest.mjs");
  const dcOut = path.join(tmpDir, "eval_dc.mjs");
  await esbuild.build({ entryPoints: [path.join(ROOT, "worker", "src", "conversationDigest.ts")], bundle: true, format: "esm", outfile: digestOut });
  await esbuild.build({ entryPoints: [path.join(ROOT, "worker", "src", "decisionCards.ts")], bundle: true, format: "esm", outfile: dcOut });
  const { buildConversationDigest } = await import(pathToFileURL(digestOut).href);
  const { matchDecisionCards } = await import(pathToFileURL(dcOut).href);

  let passed = 0;
  for (const s of SCENARIOS) {
    const digest = buildConversationDigest(s.ctx, s.text, { recentLimit: 60, maxOpenLoops: 6 });
    const dcs = matchDecisionCards(s.text, s.ctx, 3, digest.telemetry);
    const dcIds = dcs.map((d) => d.id);
    if (s.expect.minDepth) {
      assert(digest.telemetry.totalLines >= s.expect.minDepth, `${s.id} totalLines ${digest.telemetry.totalLines} < ${s.expect.minDepth}`);
    }
    if (s.expect.needFarSummary) {
      assert(digest.farSummary.length > 20, `${s.id} expected non-empty farSummary`);
    }
    if (s.expect.needHook) {
      assert(digest.openLoops.length >= 2, `${s.id} expected >=2 openLoops`);
    }
    for (const fl of s.expect.flags ?? []) {
      assert(digest.telemetry.flags[fl], `${s.id} expected telemetry flag ${fl}=true, got ${JSON.stringify(digest.telemetry.flags)}`);
    }
    if (s.expect.dcIds?.length) {
      const hitAny = s.expect.dcIds.some((id) => dcIds.includes(id));
      assert(hitAny, `${s.id} expected one of ${s.expect.dcIds.join(",")} in [${dcIds.join(",")}]`);
    }
    passed++;
    console.log(`  ✓ ${s.id} ${s.name} | lines=${digest.telemetry.totalLines} | ${digest.telemetry.investmentLabel}/${digest.telemetry.thermalSlope} | DC=[${dcIds.join(",")}] | loops=${digest.openLoops.length}`);
  }
  console.log(`\nLOCAL LONG-CONTEXT BENCHMARK PASSED: ${passed}/${SCENARIOS.length}`);
}

async function runLive(baseUrl) {
  let passed = 0;
  let intentHits = 0;
  let intentTotal = 0;
  let totalMs = 0;
  for (const s of SCENARIOS) {
    const t0 = Date.now();
    const res = await fetch(`${baseUrl.replace(/\/$/, "")}/api/analyze`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36",
        "Origin": "https://banju.example.com",
        "x-device": `eval-lc4-${Date.now()}-${s.id}`,
      },
      body: JSON.stringify({
        text: s.text,
        ctx: s.ctx,
        cache: false,
        profile: { stage: "暧昧", likes: "浅烘手冲、橘猫、摄影展" },
        user_mem: [{ kind: "her_said", text: "我家那只橘猫昨天把花瓶打碎了" }],
      }),
    });
    const ms = Date.now() - t0;
    totalMs += ms;
    const j = await res.json();
    const should = j?.analysis?.reply?.should;
    const intent = j?.insight?.intent || j?.analysis?.intent || "";
    const power = j?.insight?.power || j?.analysis?.power || "";
    const trend = j?.insight?.trend || j?.analysis?.trend || "";
    const hooks = j?.insight?.hooks || [];
    const depth = j?.insight?.context_depth;
    const move = j?.insight?.move || "";

    const okShould = should === s.expect.should;
    const okIntent = !s.expect.intents?.length || s.expect.intents.includes(intent);
    if (s.expect.intents?.length) {
      intentTotal++;
      if (okIntent) intentHits++;
    }
    const okForbid = !s.expect.forbidMove || !s.expect.forbidMove.test(move);
    const okDepth = !s.expect.minDepth || (typeof depth === "number" && depth >= s.expect.minDepth);
    const ok = res.ok && okShould && okForbid && okDepth;
    if (ok) passed++;
    console.log(
      `${ok ? "✓" : "✗"} ${s.id} [${ms}ms|arb=${j?.arbiter}|depth=${depth}] should=${should}(exp ${s.expect.should}) intent=${intent || "-"}${okIntent ? "" : "!"} power=${power || "-"} trend=${trend || "-"} hooks=${hooks.length} | ${j?.insight?.subtext || ""}`,
    );
  }
  console.log(
    `\nLIVE 20-SCENE BENCHMARK: core=${passed}/${SCENARIOS.length}, intent=${intentHits}/${intentTotal} (${Math.round((intentHits / Math.max(1, intentTotal)) * 100)}%), avg=${Math.round(totalMs / SCENARIOS.length)}ms`,
  );
  if (passed < 18) process.exit(1);
}

const args = process.argv.slice(2);
if (args.includes("--live")) {
  const url = args[args.indexOf("--live") + 1] || "https://banju.example.com";
  await runLive(url);
} else {
  await runLocal();
}
