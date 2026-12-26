// 教练引擎回归：局面读得对不对（窗口 / 阶段 / 投资 / 红灯 / 三计划 / 节奏 / 展示面 / 线下）。
//
// 和 eval/check.mjs 一个思路：固定样本、纯函数、不联网、不花额度。
// 这些断言是「行为契约」——改 coach.ts 的权重时，它们会告诉你哪条判断变了。
import assert from "node:assert/strict";
import { mkdirSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const TEMP = join(ROOT, ".tmp", `coach-check-${process.pid}-${Date.now()}`);
mkdirSync(TEMP, { recursive: true });

async function bundle(entry, name) {
  const outfile = join(TEMP, name);
  await build({
    entryPoints: [resolve(ROOT, entry)],
    bundle: true,
    format: "esm",
    platform: "neutral",
    target: "es2022",
    outfile,
    legalComments: "none",
  });
  return import(`${pathToFileURL(outfile).href}?v=${Date.now()}-${Math.random()}`);
}

const results = [];
function ok(name, fn) {
  try {
    fn();
    results.push(`PASS ${name}`);
  } catch (e) {
    results.push(`FAIL ${name}\n     ${e instanceof Error ? e.message.split("\n")[0] : String(e)}`);
  }
}

const { coachReport } = await bundle("web/src/core/coach.ts", "coach.mjs");
const { drillProgress, DRILL_WEEKS } = await bundle("web/src/core/drill.ts", "drill.mjs");
const { cadenceOf, herInvestmentOf } = await bundle("web/src/core/cadence.ts", "cadence.mjs");
const { showcaseOf, facetsOf } = await bundle("web/src/core/showcase.ts", "showcase.mjs");
const { bucketOf, bucketsOf, coverageOf, needinessOf } = await bundle("web/src/core/vertical.ts", "vertical.mjs");
const { dateRead } = await bundle("web/src/core/date.ts", "date.mjs");

// 1. 她给了新信息 + 没有问句：窗口不该关，阶段在筛选，计划里不能出现硬邀约
ok("disclosure opens the window and keeps plans low-pressure", () => {
  const r = coachReport({
    her: "今天加班到九点，回家路上下雨了",
    ctx: ["在吗", "刚开完会"],
    memory: { stage: "网聊" },
  });
  assert.notEqual(r.window.level, "关", `window=${r.window.level} (${r.window.score})`);
  assert.equal(r.phase, "筛选");
  assert.equal(r.plans.length, 3);
  assert.ok(!r.plans.some((p) => p.line.includes("我请你")), "半开窗口不该直接请客");
  assert.ok(r.window.evidence.length > 0);
});

// 2. 她只回两个字、连着几句都短：窗口该判关或半开，且红灯提示「一头热」
ok("short replies and an essay from me trip the flags", () => {
  const r = coachReport({
    her: "嗯",
    ctx: ["嗯", "好", "哦"],
    mine: "我今天其实也挺累的，不过想到你说过的那家店还是想问问你周末有没有空一起去看那个展顺便吃个饭",
    memory: { stage: "网聊" },
  });
  assert.ok(r.window.score < 62, `score=${r.window.score}`);
  const codes = r.redFlags.map((f) => f.code);
  assert.ok(codes.includes("essay"), `flags=${codes.join(",")}`);
  assert.ok(codes.includes("empty-invite") || codes.includes("overhang"), `flags=${codes.join(",")}`);
});

// 3. 她说「不想说」：阶段必须是守边界，三计划全部不邀约
ok("withdrawal switches to boundary mode with no invitation", () => {
  const r = coachReport({ her: "不想说", ctx: ["今天有点烦"], memory: { stage: "暧昧" } });
  assert.equal(r.phase, "守边界");
  assert.equal(r.window.level, "关");
  assert.ok(r.plans.every((p) => !p.line.includes("我请你")), "守边界还发邀约");
  assert.ok(r.plans[0].title.includes("接住"));
});

// 4. 连问 + 查户口：两个红灯都要报
ok("double question and interrogation are flagged", () => {
  const r = coachReport({
    her: "还行",
    ctx: ["还行"],
    mine: "你多大？做什么工作？",
    memory: { stage: "初识" },
  });
  const codes = r.redFlags.map((f) => f.code);
  assert.ok(codes.includes("chain-q"), `flags=${codes.join(",")}`);
  assert.ok(codes.includes("interrogate"), `flags=${codes.join(",")}`);
});

// 5. 档案禁区被踩：一致性要点出来
ok("taboo hit surfaces a consistency issue", () => {
  const r = coachReport({
    her: "今天不想聊工作",
    ctx: ["今天不想聊工作"],
    mine: "那你工作到底怎么样",
    memory: { stage: "网聊", taboo: "工作" },
  });
  assert.equal(r.consistency.ok, false);
  assert.ok(r.consistency.issues.some((t) => t.includes("工作")));
});

// 6. 已约成：阶段该是升级，计划仍是三条
ok("dating stage is treated as scheduling, not flirting", () => {
  const r = coachReport({
    her: "那就周六吧",
    ctx: ["周六有空吗", "那就周六吧"],
    memory: { stage: "约会" },
  });
  assert.equal(r.phase, "升级");
  assert.equal(r.plans.length, 3);
});

// 7. 空输入不该报警：没有原话时证据说明原因
ok("empty input degrades gracefully", () => {
  const r = coachReport({ her: "", ctx: [], memory: { stage: "" } });
  assert.equal(r.phase, "开场");
  assert.ok(r.window.evidence[0].includes("还没有她的原话"));
  assert.equal(r.redFlags.length, 0);
});

// 8. 投资比：她长你短 → 她投入更多；她短你长 → 你投入偏多
ok("investment ratio follows who writes more", () => {
  const hers = coachReport({
    her: "今天加班到九点回家路上下雨了还好我带了伞",
    ctx: ["今天加班到九点回家路上下雨了还好我带了伞"],
    mine: "嗯",
  });
  assert.ok(hers.investment.ratio > 1.2, `ratio=${hers.investment.ratio}`);
  const mineR = coachReport({
    her: "嗯",
    ctx: ["嗯"],
    mine: "我今天下班路上看到一家很小的书店，想起你上次说想找的那本书，顺便进去翻了翻没找到，下次带你去另一家看看",
  });
  assert.ok(mineR.investment.ratio < 0.9, `ratio=${mineR.investment.ratio}`);
  assert.equal(mineR.investment.estimated, false);
});

// 9. 没填自己发的话：标记成估计值，不许假装算准
ok("unrecorded outbound message is marked estimated", () => {
  const r = coachReport({ her: "哈哈哈你好搞笑", ctx: ["哈哈哈你好搞笑"] });
  assert.equal(r.investment.estimated, true);
  assert.equal(r.investment.label, "未记录");
});

// 10. 九周任务自洽：33 条、id 唯一、进度按完成数算
ok("drill program is consistent", () => {
  const ids = DRILL_WEEKS.flatMap((w) => w.tasks.map((t) => t.id));
  assert.equal(ids.length, 33);
  assert.equal(new Set(ids).size, 33);
  assert.equal(DRILL_WEEKS.length, 9);
  const p = drillProgress(["w1t1", "w1t2", "w1t3"]);
  assert.equal(p.done, 3);
  assert.equal(p.total, 33);
  assert.equal(p.weeks, 1);
  assert.equal(p.pct, 9);
});

// 11. 纯情绪的一句不许被塞进「话题/地点」槽位（线上踩过）
ok("emotion-only line never lands in topic or place slots", () => {
  const r = coachReport({ her: "说了也没用", ctx: ["说了也没用"], memory: { stage: "网聊" } });
  for (const p of r.plans) {
    assert.ok(!p.line.includes("「「"), p.line);
    assert.ok(!p.line.includes("说了也没用换我"), p.line);
    assert.ok(!p.line.includes("忙完说了也没用"), p.line);
    assert.ok(!p.line.includes("说了也没用之后"), p.line);
  }
});

// 12. 她真给了话题（在学吉他）：该用的地方要用上，不能一路占位
ok("a real topic is reused in plans", () => {
  const r = coachReport({
    her: "最近在学吉他，手指好痛，你玩什么乐器吗",
    ctx: ["最近在学吉他，手指好痛，你玩什么乐器吗"],
    memory: { stage: "网聊" },
  });
  const text = r.plans.map((p) => p.line).join("\n");
  assert.ok(text.includes("吉他"), text);
  assert.ok(!text.includes("[她刚提到的那件事]"), text);
});

// 13. 三段循环：一句话属于「聊我 / 聊你 / 聊我们」，判定口径不能飘
ok("bucketOf separates me / you / us", () => {
  assert.equal(bucketOf("刚开完会，累死了").bucket, "我");
  assert.equal(bucketOf("你平时下班都干嘛？").bucket, "你");
  assert.equal(bucketOf("明天有空的话一起去喝一杯").bucket, "我们");
  assert.equal(bucketOf("明天人少一点").bucket, "我", "「明天」单独出现不算邀约");
  assert.equal(bucketOf("").bucket, "你", "空句等于把球踢回去");
  const both = bucketsOf("我最近在学吉他，你呢？").map((h) => h.bucket);
  assert.ok(both.includes("我") && both.includes("你"), both.join(","));
});

// 14. 三条话术的覆盖度：缺「我们」就是永远约不出来
ok("coverage names the missing segment", () => {
  const noUs = coverageOf(["你最近在忙什么？", "我刚下班"]);
  assert.deepEqual(noUs.missing, ["我们"]);
  assert.ok(noUs.note.includes("下一步"));
  const full = coverageOf(["我刚下班", "你最近在忙什么？", "周六下午一起喝一杯？"]);
  assert.equal(full.ok, true);
});

// 15. 需求感 / 顶黄腔 / 查户口：并进红灯，且不重复
ok("neediness flags merge into red flags", () => {
  const r = coachReport({
    her: "嗯",
    ctx: ["嗯"],
    mine: "在吗？怎么不回我，你是不是不喜欢我了",
    memory: { stage: "初识" },
  });
  const codes = r.redFlags.map((f) => f.code);
  assert.ok(codes.includes("double-text"), codes.join(","));
  assert.equal(new Set(codes).size, codes.length, "红灯去重");
  const dirty = needinessOf("想不想我陪你睡你");
  assert.ok(dirty.flags.some((f) => f.code === "dirty-joke"));
});

// 16. 教练报告自带三段覆盖：筛选阶段要「我 + 你」，收尾阶段要「我们」
ok("report carries rhythm coverage per phase", () => {
  const screening = coachReport({
    her: "最近在学吉他，手指好痛，你玩什么乐器吗",
    ctx: ["在吗", "最近在学吉他，手指好痛，你玩什么乐器吗"],
    memory: { stage: "网聊" },
  });
  assert.equal(screening.phase, "筛选");
  assert.ok(screening.rhythm.buckets.includes("我"), screening.rhythm.buckets.join(","));
  assert.ok(screening.rhythm.buckets.includes("你"), screening.rhythm.buckets.join(","));
  const closing = coachReport({
    her: "周六我正好有空，那家店我也一直想去，你呢？",
    ctx: ["在吗", "周六我正好有空，那家店我也一直想去，你呢？"],
    mine: "那周六下午两点，我请你喝一杯",
    memory: { stage: "暧昧" },
  });
  assert.equal(closing.phase, "收尾");
  assert.ok(closing.rhythm.buckets.includes("我们"), closing.rhythm.buckets.join(","));
  assert.equal(closing.rhythm.ok, true, closing.rhythm.note);
});

// 17. 逗猫棒：她在追、你又几轮没给过，就该给一口「我们」
ok("cadence gives a bite when she is chasing", () => {
  const c = cadenceOf([
    { her: "嗯" },
    { her: "在干嘛", mine: "我刚下班，今天被老板骂了一顿" },
    { her: "哈哈哈好惨" },
    { her: "那你现在在做什么呀？我今天加班到现在" },
    { her: "我觉得跟你聊天挺开心的，你平时周末都干什么？", mine: "做饭" },
  ]);
  assert.equal(c.trend, "升");
  assert.equal(c.chased, true);
  assert.ok(c.sinceGive >= 3, String(c.sinceGive));
  assert.equal(c.giveNow, "给");
  assert.ok(c.advice.includes("我们"), c.advice);
});

// 18. 逗猫棒：她连短句、投入在降，就该收回来，不再补「我们」
ok("cadence pulls back when she cools", () => {
  const c = cadenceOf([
    { her: "我最近在学吉他，手指好痛啊", mine: "我最近也在练，改天一起交流" },
    { her: "好呀好呀，那你练到哪了？" },
    { her: "嗯" },
    { her: "哦" },
  ]);
  assert.equal(c.trend, "降");
  assert.equal(c.cooling, true);
  assert.equal(c.giveNow, "收");
  assert.ok(c.advice.includes("凉"), c.advice);
  assert.ok(herInvestmentOf("哦") <= 12);
});

// 19. 展示面门槛：只有一两件事就是太薄；有人、有面、对得上她的兴趣才算够用
ok("showcase gate scores facets, self and her interests", () => {
  const thin = showcaseOf(["加班"], "吉他 爬山");
  assert.equal(thin.verdict, "太薄");
  assert.ok(thin.advice.includes("主页"), thin.advice);
  assert.equal(facetsOf(["周末爬山", "和朋友吃饭"]).join(","), "运动,朋友");
  assert.ok(facetsOf(["自己做的一碗面"]).includes("吃的"));
  const good = showcaseOf(
    ["我周末爬山", "和朋友的合照", "自己做的火锅", "健身房", "上个月去露营", "工位"],
    "运动",
  );
  assert.equal(good.verdict, "够用");
  assert.equal(good.hasSelf, true);
  assert.equal(good.matchHer, true);
  assert.ok(good.facets.includes("运动") && good.facets.includes("朋友"), good.facets.join(","));
});

// 20. 展示面太薄时，收尾阶段不该再催他约；不填就不下结论
ok("thin showcase blocks the closing push", () => {
  const gated = coachReport({
    her: "周六我正好有空，那家店我也一直想去，你呢？",
    ctx: ["在吗", "周六我正好有空，那家店我也一直想去，你呢？"],
    mine: "那周六下午两点，我请你喝一杯",
    memory: { stage: "暧昧" },
    showcase: ["加班"],
  });
  assert.equal(gated.phase, "收尾");
  assert.equal(gated.showcase.verdict, "太薄");
  assert.ok(gated.headline.includes("主页"), gated.headline);
  const blank = coachReport({ her: "嗯", ctx: ["嗯"] });
  assert.equal(blank.showcase.count, 0);
  assert.equal(blank.cadence.cooling, true);
});

// 21. 线下：问式索取认可 = 测试服从度，必须点出来
ok("asking for her verdict is flagged as a compliance test", () => {
  const d = dateRead({ her: "哈哈", mine: "你觉得我怎么样", stage: "暧昧" });
  assert.equal(d.testing.on, true);
  assert.equal(d.testing.hit, "你觉得我怎么样");
  assert.ok(d.headline.includes("上位"), d.headline);
  const r = coachReport({ her: "哈哈", ctx: ["哈哈"], mine: "你觉得我怎么样", memory: { stage: "暧昧" } });
  assert.ok(r.date && r.date.testing.on);
  assert.ok(r.headline.includes("测她"), r.headline);
});

// 22. 线下：还没在一起就提身体接触 = 用肢体升级关系，位置会掉
ok("touch before the relationship is flagged as a pursuit move", () => {
  const early = dateRead({ her: "好啊", mine: "一会儿我牵你手", stage: "暧昧" });
  assert.equal(early.touchUpgrade.on, true);
  assert.ok(early.headline.includes("身体"), early.headline);
  const late = dateRead({ her: "好啊", mine: "一会儿我牵你手", stage: "关系" });
  assert.equal(late.touchUpgrade.on, false);
});

// 23. 可得性按她的状态给：她自己有底就不给，她在等确认就只降半格
ok("availability follows her confidence", () => {
  const sure = dateRead({ hers: ["我不想凑合", "我自己能搞定"], her: "我不太在乎这个", stage: "约会" });
  assert.equal(sure.herConfidence.level, "自信");
  assert.equal(sure.availability.level, "不给");
  const shy = dateRead({ hers: ["我这种人是不是很烦"], her: "算了", stage: "约会" });
  assert.equal(shy.herConfidence.level, "需确认");
  assert.equal(shy.availability.level, "给一点");
  assert.ok(shy.availability.move.includes("踮脚"), shy.availability.move);
});

// 24. 线下三条推进都不靠身体；没到阶段就不出这块判断
ok("date moves avoid touch and only appear after meeting", () => {
  const d = dateRead({ her: "嗯", stage: "约会" });
  assert.equal(d.moves.length, 3);
  for (const m of d.moves) assert.ok(!/牵手|抱|亲/.test(m.line), m.line);
  const online = coachReport({ her: "嗯", ctx: ["嗯"], memory: { stage: "网聊" } });
  assert.equal(online.date, undefined);
});

// 25. 情绪破防 / 延迟回复质问必须亮红灯
ok("emotional reactivity on delayed reply is flagged", () => {
  const r = coachReport({
    her: "刚才在忙",
    ctx: ["在吗"],
    mine: "你怎么不回消息啊，是不是不想理我",
    memory: { stage: "网聊" },
  });
  assert.ok(r.redFlags.some((f) => f.code === "emotional-break"), r.redFlags.map((f) => f.code).join(","));
});

// 26. 邀约/转场使用试探乞求语气必须亮红灯
ok("hesitant permission-seeking tone in invite or transition is flagged", () => {
  const r = coachReport({
    her: "刚下班",
    ctx: ["哈哈"],
    mine: "可不可以出来吃个饭好不好",
    memory: { stage: "暧昧" },
  });
  assert.ok(r.redFlags.some((f) => f.code === "hesitant-tone"), r.redFlags.map((f) => f.code).join(","));
});

// 27. 初期窗口未开时的红包/物质代偿必须亮红灯
ok("early material compensation when window not open is flagged", () => {
  const r = coachReport({
    her: "嗯",
    ctx: ["今天累死了"],
    mine: "给你发红包去买杯奶茶",
    memory: { stage: "初识" },
  });
  assert.ok(r.redFlags.some((f) => f.code === "material-comp"), r.redFlags.map((f) => f.code).join(","));
});

// 28. 初识/网聊简短回复校准为正常社交防备，不误判为彻底否定
ok("early stage short reply adds social defense calibration note", () => {
  const r = coachReport({
    her: "哦哦",
    ctx: ["刚加微信"],
    memory: { stage: "初识" },
  });
  assert.ok(r.window.evidence.some((e) => e.includes("社交防备")), r.window.evidence.join(" | "));
});

// 29. 约会/暧昧转场遇「第一次不太好吧」等矜持阻力给出三步应对计划
ok("date transition ASD hesitation returns comfort/boundary/low-pressure plans", () => {
  const r = coachReport({
    her: "第一次见面就过去不太好吧",
    ctx: ["我：附近坐坐"],
    memory: { stage: "约会" },
  });
  assert.ok(r.plans[0].title.includes("常态化安抚"), r.plans[0].title);
  assert.ok(r.plans[1].title.includes("明确边界"), r.plans[1].title);
  assert.ok(r.plans[2].title.includes("日常台阶"), r.plans[2].title);
});

// 30. 正常无阻力的约会场景仍保持原有升级/收尾计划
ok("normal date turn without hesitation preserves standard upgrade plans", () => {
  const r = coachReport({
    her: "好呀好呀，我们周六晚上八点去哪家清吧喝一杯？",
    ctx: ["刚看完电影"],
    memory: { stage: "约会" },
  });
  assert.equal(r.phase, "升级");
  assert.equal(r.plans[0].title, "把下一次定死");
});

rmSync(TEMP, { recursive: true, force: true });

const failed = results.filter((r) => r.startsWith("FAIL"));
for (const line of results) console.log(line);
if (failed.length) {
  console.error(`\n${failed.length} coach regression(s) failed.`);
  process.exit(1);
}
console.log(`\nAll ${results.length} coach regressions passed.`);
