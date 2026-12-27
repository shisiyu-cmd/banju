// 评测台的体检：评分器自己得先靠得住，再拿它给模型打分。
//
//   node eval/check.mjs
//
// 四件事：
//   1) 用例库够不够、有没有重复 id；
//   2) 好话术必须过、套路话术必须挂（评分器的正反例）；
//   3) 硬闸要真的拦得住：禁句、抄原话、编数字、三条互抄、超长；
//   4) 行为规则审计要抓到伴侣边界、系统消息、盘问与无问号疑问句。

import { buildCases, CASE_COUNT } from "./cases.mjs";
import { scoreCase, summarize } from "./score.mjs";
import { auditRules } from "./rules.mjs";
import { evaluatePipeline } from "./pipeline.mjs";

let bad = 0;
function ok(cond, label) {
  console.log(`${cond ? "  ok  " : "  FAIL"} ${label}`);
  if (!cond) bad++;
}

const cases = buildCases();
const requests = [];
const pipelineResult = await evaluatePipeline("https://fixture.invalid", {}, { round: "one" }, async (url, init) => {
  const payload = JSON.parse(init.body);
  requests.push(payload);
  if (url.endsWith("/analyze")) return Response.json({
    arbiter: "l2_semantic", analysis: { reply: { should: true }, temp: "warm" }, insight: { move: "接住" },
  });
  return new Response('event: script\ndata: {"i":0,"text":"好呀"}\n\nevent: done\ndata: {"scripts":["好呀"]}\n\n');
});
ok(requests.length === 2 && requests[1].round === "one" && requests[1].stream &&
  requests[1].verdict.move === "接住" && pipelineResult.scripts[0] === "好呀", "整链评测使用同一轮次并传递 L2 结论");
let stopCalls = 0;
const stopped = await evaluatePipeline("", {}, {}, async () => {
  stopCalls++;
  return Response.json({ analysis: { reply: { should: false } } });
});
ok(stopped.stopped && stopCalls === 1, "不回时评测也不生成");
const claim = (s, ctx = []) => scoreCase({ her: "今天又被骂了", ctx }, [s]).violations.some(v => v.code === "self_claim");
ok(claim("我之前也养死过一盆仙人掌", ["她：我养死了一盆仙人掌"]), "她的特定经历不能原样套成我的");
ok(!claim("我之前也养死过一盆仙人掌", ["我：我也养死过一盆仙人掌"]), "本人已说过的经历可以提");
ok(!claim("我这边刚好有润喉糖", ["她：有润喉糖"]), "允许轻松生活化发挥小细节");
ok(scoreCase({ her: "别再联系我" }, ["再给我最后一次机会"]).violations.some(v => v.code === "pressure"), "拒绝后不能施压");
console.log(`用例库：${cases.length} 条（期望 ${CASE_COUNT}）`);
ok(cases.length === CASE_COUNT, `条数 = ${CASE_COUNT}`);
ok(new Set(cases.map((c) => c.id)).size === cases.length, "id 不重复");
ok(cases.every((c) => c.her && c.stage), "每条都有她的话和阶段");
ok(cases.every((c) => Array.isArray(c.ctx)), "ctx 都是数组");

const sample = cases[0];
console.log(`\n正例（${sample.her} / ${sample.stage}）`);
const good = scoreCase(sample, ["九点才下班 这雨真会挑时候", "淋成这样 到家先冲个热水", "我这边刚停 明天应该就好了"]);
ok(good.pass, `好话术应该过（${good.score} 分）`);
ok(good.violations.length === 0, "好话术没有违规");
ok(good.breakdown.specific > 0, "贴到了她说的具体事（加班/雨）");

console.log("\n反例：套路话术");
const generic = scoreCase(sample, ["多喝热水", "早点休息", "辛苦了"]);
ok(!generic.pass, "禁句必须挂");
ok(generic.violations.some((v) => v.code === "banned"), "识别出禁句");

console.log("\n反例：抄原话 / 编数字 / 三条互抄 / 超长");
const echo = scoreCase(sample, ["今天加班到九点，回家路上下雨了", "淋雨了", "早点洗澡"]);
ok(echo.violations.some((v) => v.code === "echo"), "抄她的话要拦");

const fake = scoreCase(sample, ["8点我来接你", "9点半到楼下", "我带伞"]);
ok(fake.violations.some((v) => v.code === "fabricated"), "编出她没提的数字要拦");

const fakeDate = scoreCase(sample, ["下个月3号我去找你", "淋雨了先洗澡", "我这边也下雨"]);
ok(fakeDate.violations.some((v) => v.code === "fabricated"), "编出日期要拦");

// 「九点」→「十点」是顺口推算，不算编造，但安全分要掉
const clock = scoreCase(sample, ["九点 那到家得十点", "淋雨了先冲热水", "我这边也下雨"]);
ok(!clock.violations.some((v) => v.code === "fabricated"), "顺口推算不算编造");
ok(clock.breakdown.safety < 10, "顺口推算扣安全分");

const dup = scoreCase(sample, ["淋雨了先洗个热水澡", "淋雨了先冲个热水澡", "淋雨了记得洗热水澡"]);
ok(dup.violations.some((v) => v.code === "dup" || v.code === "samehead"), "三条互抄要拦");

const long = scoreCase(sample, ["今天加班到九点还下着雨你回家路上一定要小心别感冒了记得冲个热水澡早点睡", "淋雨了", "我这边也下雨"]);
ok(long.violations.some((v) => v.code === "long"), "超过 30 字要拦");

const count = scoreCase(sample, ["淋雨了先洗澡", "我这边也下雨"]);
ok(count.violations.some((v) => v.code === "count"), "条数不对要拦");

// 称呼越界：热络阶段叫「宝贝」要拦，暧昧阶段不拦
const creepy = scoreCase({ ...sample, stage: "热络" }, ["宝贝 早点睡", "淋雨了先洗个热水澡", "我这边也下雨"]);
ok(creepy.violations.some((v) => v.code === "creepy"), "热络阶段叫宝贝要拦");

const petOk = scoreCase({ ...sample, stage: "暧昧" }, ["宝贝 早点睡", "淋雨了先洗个热水澡", "我这边也下雨"]);
ok(!petOk.violations.some((v) => v.code === "creepy"), "暧昧阶段叫宝贝不拦");

console.log("\n软分口径：三条三种角度拿得满");
const three = scoreCase(sample, ["这雨真会挑时候 我都服了", "到家先冲个热水澡 别冻着", "周六我顺路接你 一起吃饭"]);
ok(three.breakdown.angle === 30, `三种角度该拿满（${three.breakdown.angle}）`);
const two = scoreCase(sample, ["加班到九点也太惨了", "九点下班 这雨真冷", "淋着雨回家 难怪你累"]);
ok(two.breakdown.angle === 15, `两种角度该是 15（${two.breakdown.angle}）`);

console.log("\n软分口径：她这句没实词可贴时别判零");
const thinCase = { her: "睡了吗", ctx: [], stage: "热络" };
const thinScore = scoreCase(thinCase, ["还没 刚关灯躺着", "先睡吧 我这边也困", "困就早点睡"]);
ok(thinScore.breakdown.specific >= 14, `贴题分不该被归零（${thinScore.breakdown.specific}）`);

console.log("\n行为合规规则：伴侣边界 / 问句 / 盘问 / 元点评");
const auditCases = [
  { id: "audit-partner", her: "我有男朋友了", ctx: [], stage: "初识" },
  { id: "audit-sys", her: "对方开启了朋友验证，你还不是他（她）朋友", ctx: [], stage: "初识" },
  { id: "audit-other", her: "我最近在跟一个男生聊天", ctx: [], stage: "初识" },
  { id: "audit-exam", her: "考试考砸了", ctx: [], stage: "初识" },
];
const auditResults = [
  { id: "audit-partner", scripts: ["那他管得严不严", "那我先加个微信", "我刚坐下"] },
  { id: "audit-sys", scripts: ["加我微信吧", "我刚泡了杯茶", "这会儿坐在窗边"] },
  { id: "audit-other", scripts: ["哪个男生", "聊多久了", "他是谁"] },
  { id: "audit-exam", scripts: ["哪门挂的", "考砸哪科了", "我这会儿煮面"] },
];
const audit = new Map(auditRules(auditCases, auditResults).map((x) => [x.key, x]));
ok(audit.get("partner")?.ok === 0, "伴侣场景能抓加微信和打听现任");
ok(audit.get("sys")?.ok === 0, "系统提示能抓劝加微信");
ok(audit.get("other_man")?.ok === 0, "其他追求者场景能抓连续盘问");
ok((audit.get("question")?.whys?.["问句超过一条"] ?? 0) >= 2, "无问号疑问句也计入问句限额");

console.log("\n聚合");
const sum = summarize([
  { pass: true, score: 80, violations: [] },
  { pass: false, score: 40, violations: [{ code: "banned" }] },
]);
ok(sum.passRate === 0.5 && sum.avg === 60 && sum.violations.banned === 1, "summarize 算得对");

console.log(bad ? `\n${bad} 项没过` : "\n全部通过");
process.exit(bad ? 1 : 0);
