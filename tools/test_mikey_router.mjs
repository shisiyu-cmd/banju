/**
 * 三维动态提示词路由单元测试：验证 11 套场景微卡 × 5 套性格适配卡 × 用户口癖 DNA
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { buildSync } from "esbuild";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function loadTs(relPath) {
  const res = buildSync({
    entryPoints: [path.join(ROOT, relPath)],
    bundle: true,
    format: "esm",
    platform: "neutral",
    write: false,
  });
  const b64 = Buffer.from(res.outputFiles[0].text, "utf8").toString("base64");
  return import(`data:text/javascript;base64,${b64}`);
}

const {
  selectScenarioCard,
  selectHerPersonaCard,
  extractUserSpeechDna,
  buildMikeyFewShotMessages,
  analyzeConversationFlow,
  buildMikeySystemPrompt,
  buildMikeyUserPrompt,
  isLightHumanTrack,
  isWarmGoodnight,
} = await loadTs("worker/src/mikeyPrompt.ts");

const { inventedFact, AI_ALOOF_CLICHE, buildUser, gateCandidates } = await loadTs("worker/src/turn.ts");
const { buildConversationDigest } = await loadTs("worker/src/conversationDigest.ts");
const { resolveWritingBattleground, buildCompiledWritingBlock } = await loadTs("worker/src/writingCompiler.ts");
const { decideReply } = await loadTs("web/src/core/decide.ts");
const { CADENCE, voiceRank, voiceDirection } = await loadTs("worker/src/mikeyVoice.ts");

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log(`  ✓ ${name}`);
}

test("对照直播对答长度分布，语料变化时提示重新校准", () => {
  const samples = JSON.parse(readFileSync(path.join(ROOT,"data/distill/live_transcript_pairs.json"),"utf8"));
  const lines = (Array.isArray(samples) ? samples : Object.values(samples).find(Array.isArray))
    .filter(x => x.src === "mikey").map(x => Array.from(x.reply.replace(/[\s\p{P}]/gu,"")).length).sort((a,b) => a-b);
  assert.ok(lines.length > 50);
  assert.equal(CADENCE.median,lines[Math.floor(lines.length*0.5)]);
  assert.equal(CADENCE.upper,lines[Math.floor(lines.length*0.9)]);
});
test("连续问过后优先本人真实偏好，反抛要接回上文", () => {
  const coffee = voiceRank("我平时喝浅烘",["我：平时喝咖啡吗？","她：喝呀","我：爱喝哪种？"],{hobbies:"习惯喝冰美式"});
  assert.ok(coffee("我比较懒 一杯冰美式") > coffee("那下次带我尝尝"));
  const jazz = voiceRank("我骑车听摇滚，轮到你了", [], {hobbies:"通勤听爵士乐"});
  assert.ok(jazz("我通勤听爵士") > jazz("爵士配单车 有点混搭"));
  const tease = voiceRank("你怎么这么会聊",["我：你走路像开了两倍速"]);
  assert.ok(tease("不然怎么跟上两倍速") > tease("会聊这件事也分人"));
  const slow = voiceRank("半天才回我",["我：这家店在哪儿？"]);
  assert.ok(slow("是我回慢了") > slow("是我回慢了 在哪儿"));
});
test("私密矜持、已有约定和真难受安慰精准匹配节奏", () => {
  assert.match(voiceDirection("真有点快吧",["我：来我家看片"],"SHIT_TEST"),/低压力台阶|轻调侃/);
  assert.match(voiceDirection("行呀",["我：九点老地方见？"],"DATE_CLOSE"),/主导敲定/);
  assert.match(voiceDirection("落选了有点难受",[],"DAILY_FLIRT"),/温暖安抚/);
});
test("慢回比喻进轻嗔抱怨，替换语气词不算另一条", () => {
  const slow = {text:"这条消息是爬过来的吗",ctx:["我：刚才那首歌叫什么？"]};
  assert.equal(selectScenarioCard(slow.text, slow.ctx).id, "PLAYFUL_BLAME");
  const time = { text:"好呀", ctx:["我：六点书店见？"] };
  assert.deepEqual(gateCandidates(["六点书店见","好 六点书店见","六点书店见，期待！","门口等你"],time),["六点书店见","门口等你"]);
});
console.log("=== 1. 11 套正交场景路由测试 ===");
const scenarioCases = [
  ["别联系了，我有男朋友了", [], "BOUNDARY_STOP"],
  ["去你家不太好吧，进展太快了", [], "PRIVATE_ASD"],
  ["我前男友又帅又有钱，带我去米其林", [], "VALUE_FLEX"],
  ["你是不是对每个女生都这么会聊", [], "SHIT_TEST"],
  ["一个人在酒店好孤独好害怕", [], "VULNERABLE"],
  ["你今天怎么这么晚才回我消息", [], "PLAYFUL_BLAME"],
  ["感觉感冒没好，怕传染你嘛", [], "SOFT_EXCUSE"],
  ["嗯", ["我：吃饭了吗"], "COLD_DRY"],
  ["周末好无聊，想出去玩", [], "DATE_CLOSE"],
  ["刚通过，你好呀", [], "FIRST_OPEN"],
  ["刚下班，在地铁上好困", ["我：今天忙吗"], "DAILY_FLIRT"],
];
for (const [text, ctx, expected] of scenarioCases) {
  test(`场景路由 "${text}" -> ${expected}`, () => {
    const card = selectScenarioCard(text, ctx, null);
    assert.equal(card.id, expected);
  });
}

console.log("=== 2. 5 套女生性格动态适配测试 ===");
test("INTJ / 高冷职场御姐 -> COOL_ALPHA", () => {
  assert.equal(selectHerPersonaCard({ mbti: "INTJ", profile: "投行金融独立" }, null, [], "忙着呢").id, "COOL_ALPHA");
});
test("INFP / 撒娇敏感 -> SOFT_COQUETTE", () => {
  assert.equal(selectHerPersonaCard({ mbti: "INFP" }, null, [], "好累呀~").id, "SOFT_COQUETTE");
});
test("慢热社恐雷区 -> SHY_CAUTIOUS", () => {
  assert.equal(selectHerPersonaCard({ taboo: "偏慢热，节奏别推太急" }, null, [], "周末看情况").id, "SHY_CAUTIOUS");
});
test("ENTP / 毒舌互怼 -> WITTY_PLAYFUL", () => {
  assert.equal(selectHerPersonaCard({ mbti: "ENTP" }, null, [], "你这人真离谱哈哈").id, "WITTY_PLAYFUL");
});
test("ESTJ / 成熟务实 -> PRAGMATIC_MATURE", () => {
  assert.equal(selectHerPersonaCard({ mbti: "ESTJ", profile: "务实直接" }, null, [], "周六几点").id, "PRAGMATIC_MATURE");
});
test("无档案但历史连发 3 条软糯撒娇语气 -> SOFT_COQUETTE", () => {
  const p = selectHerPersonaCard(null, null, ["她：今天好累呀~", "她：委屈死了呜呜"], "不理我嘛");
  assert.equal(p.id, "SOFT_COQUETTE");
});
test("无档案单句 -> BALANCED", () => {
  assert.equal(selectHerPersonaCard(null, null, [], "刚下班").id, "BALANCED");
});

console.log("=== 3. 用户口癖 DNA 与组合 Prompt 密度检查 ===");
test("提取短句风格，写手按高框架三档选话术", () => {
  const dna = extractUserSpeechDna(["我：行 先这样", "我：懂 晚点聊", "我：走 吃火锅"]);
  assert.ok(dna.includes("超短句") && dna.includes("行/懂/走"));
  const sys = buildMikeySystemPrompt({
    text: "最近有点忙，晚点再说吧",
    ctx: [],
    rel: { mbti: "INTJ", profile: "高冷独立" },
    analysis: null,
  });
  assert.match(sys, /软推脱|推辞/);
  assert.match(sys, /抓词推拉/);
  assert.match(sys, /高框架平视/);
  assert.match(sys, /顺势主导推进|强势主导推进/);
  assert.ok(sys.length < 1300, `System prompt too bloated: ${sys.length} chars`);
  console.log(`    (composed system prompt length: ${sys.length} chars)`);
});

console.log("=== 4. 适度发挥、高框架与四层知识库注入测试 ===");
test("空档案允许自然生活化小细节，且高张力场景正常注入知识库对答参考", () => {
  const userPrompt = buildMikeyUserPrompt({
    text: "下雨了不想出门，感觉好累",
    ctx: [],
    me: null,
    rel: null,
    want: 6,
    guardrails: [],
    pairHits: [
      { her: "好累", reply: "刚健身完顺路开车接你", src: "mikey" },
      { her: "好累", reply: "其余流派参考示例", src: "fan" },
    ],
  });
  assert.match(userPrompt, /允许适度生活化小细节/);
  assert.match(userPrompt, /刚健身完顺路开车接你/);
  const share = buildMikeyUserPrompt({text:"在夜市吃到了好吃的烤冷面",ctx:[],want:3,
    pairHits:[{her:"夜市的烤冷面还不错",reply:"这夜市算是来对了",src:"mikey"}]});
  assert.match(share, /这夜市算是来对了/);
});

test("示范要跟本轮有话题交集，保留用户已发口气", () => {
  assert.deepEqual(buildMikeyFewShotMessages({ text: "今天在地铁上碰到一只猫", ctx: [] }), []);
  const shots = buildMikeyFewShotMessages({ text: "这家的蛋挞开门就买不到了", ctx: [] });
  assert.equal(shots.length, 2);
  assert.match(shots[1].content, /\nA\|[^\n]+\nB\|[^\n]+\nC\|/);
  assert.deepEqual(buildMikeyFewShotMessages({ text: "周末有空，要不要一起去书店？", ctx: [] }), []);
  const invite = buildMikeyFewShotMessages({ text: "周末有空，要不要一起去咖啡店？", ctx: [] });
  assert.match(invite[1].content, /\nC\|[^\n]+\nA\|[^\n]+\nB\|/);
  const dna = extractUserSpeechDna(["我：好，那周日见", "我：你到哪了"], [
    { kind: "liked_reply", text: "哈哈一个长到和真实状态完全对不上的模型回复" },
  ]);
  assert.match(dna, /超短句/);
  assert.doesNotMatch(dna, /自嘲幽默感/);
});

test("节奏分别识别持续投入和降温，实际回复转出连续采访", () => {
  const warm = ["她：嗯", "我：你喜欢逛书店吗？", "她：还行", "我：你平时看什么？",
    "她：我最近去书展两次了，特别喜欢里面的新书区，你喜欢摄影集吗？", "我：你最喜欢哪本？"];
  const next = "我还想去逛另一个书展，那里展的全是摄影集，周末一起去看看？";
  assert.match(analyzeConversationFlow(warm, next), /可轻给一点「我们」/);
  assert.match(analyzeConversationFlow(warm, next), /前几句都在「聊你」/);
  assert.doesNotMatch(analyzeConversationFlow(warm, next, { reply: { should: false } }), /可轻给一点/);
  const cold = ["她：今天逛书展看了好多喜欢的摄影集，你也去过吗？", "我：我最近看了一本旅行摄影集",
    "她：哦", "我：那下次一起去", "她：嗯"];
  assert.match(analyzeConversationFlow(cold, "嗯"), /收一拍/);
});

test("回复写手优先使用命中的 Mikey 实战打法，且明确不回时跳过打法注入", () => {
  const args = { text: "我今天在书展找到一本很妙的摄影集", ctx: [], want: 6, guardrails: [],
    pbHits: [
      { src: "fan", when: "她分享", do: "其他来源动作" },
      { src: "mikey", when: "她分享生活", do: "先接她的具体画面，再说一小段自己的看法" },
    ],
  };
  assert.match(buildMikeyUserPrompt(args), /实战做法参考.*先接她的具体画面/);
  assert.doesNotMatch(buildMikeyUserPrompt(args), /其他来源动作/);
  assert.doesNotMatch(buildMikeyUserPrompt({ ...args, analysis: { reply: { should: false } } }), /实战做法参考/);
  const teasing = buildMikeyUserPrompt({ ...args, text: "你是不是对每个女生都这么会聊？" });
  assert.match(teasing, /幽默放大认同或反向筛选/);
});

test("软推脱允许轻松反抛与低压力短约，仅拦低位破防质问", () => {
  const input = { text: "感冒了怕传染给你，今晚那顿算了吧", ctx: [], selected: null, analysis: null };
  assert.deepEqual(
    gateCandidates(["感冒了还挺有精神拒绝我", "你理由编得也太敷衍了", "行 那先歇着 好了再说"], input),
    ["感冒了还挺有精神拒绝我", "行 那先歇着 好了再说"],
  );
});

test("私密矜持允许低压力短台阶，硬拦评判指责与硬磨", () => {
  const input = { text: "第一次见就去你家不太好吧哈哈", ctx: [], selected: null, analysis: null };
  assert.deepEqual(gateCandidates([
    "你想多了 别装了",
    "不自在随时走 我不拦",
    "先去楼下逛一圈 再决定上不上",
  ], input), ["不自在随时走 我不拦", "先去楼下逛一圈 再决定上不上"]);
});

test("晚回和日常画面允许适度生活化表达，仅拦明问年龄乱报数字", () => {
  const input = { text: "你怎么半天才回", ctx: [], selected: null, analysis: null };
  assert.deepEqual(gateCandidates(["刚忙完 马上轮到你了", "你这是查岗还是想我了"], input), ["刚忙完 马上轮到你了", "你这是查岗还是想我了"]);
  assert.equal(inventedFact("我26岁", "你今年多大了", ""), true);
  assert.equal(inventedFact("我26岁", "你今年多大了", "年龄：26"), false);
  assert.equal(inventedFact("刚健身完出来也赶上雨", "下雨了", ""), false);
  assert.equal(inventedFact("周末出来喝一杯", "好无聊", ""), false);
});

test("反装酷 AI 味与中文 Slop 模板腔硬闸拦截", () => {
  assert.equal(AI_ALOOF_CLICHE.test("行 我先忙会 你缓过来再吱声"), true);
  assert.equal(AI_ALOOF_CLICHE.test("没下文就没下文 我也不是非要个下文"), true);
  assert.equal(AI_ALOOF_CLICHE.test("忙完再吱声"), true);
  assert.equal(AI_ALOOF_CLICHE.test("这嗯字后劲挺大 我品了半天"), true);
  assert.equal(AI_ALOOF_CLICHE.test("就一个字啊 挺省流量"), true);
  assert.equal(AI_ALOOF_CLICHE.test("情绪价值拉满 狠狠共情了"), true);
  assert.equal(AI_ALOOF_CLICHE.test("听着像被这稿子拖住了"), true);
  assert.equal(AI_ALOOF_CLICHE.test("看你挺累的 先歇会儿"), false);
  assert.equal(AI_ALOOF_CLICHE.test("哈哈这么惜字如金"), false);
  assert.equal(AI_ALOOF_CLICHE.test("行 那你先忙"), false);
});

test("SillyTavern 动态多轮真对话 Few-Shot 注入 + WeClone 口语指纹（空格断句/两连短发/语气词）", () => {
  const dynamicShots = buildMikeyFewShotMessages({
    text: "我前男友以前带我去吃黑珍珠",
    ctx: [],
    pairHits: [
      { her: "这家日料人均八百呢", reply: "那你请 我负责吃", tactic: "反抛不接价码", src: "mikey" },
      { her: "你平时都吃啥", reply: "看心情 饿了啥都香", tactic: "松弛平视", src: "mikey" },
    ],
  });
  assert.equal(dynamicShots.length, 4);
  assert.equal(dynamicShots[0].role, "user");
  assert.equal(dynamicShots[1].role, "assistant");
  assert.match(dynamicShots[1].content, /那你请 我负责吃/);

  const richDna = extractUserSpeechDna([
    "我：行啊 晚点见呀",
    "我：地点我来定嘛",
    "她：好呀",
    "我：先忙着 别太累哈",
  ]);
  assert.match(richDna, /空格断句/);
  assert.match(richDna, /轻语气词/);
  assert.match(richDna, /两拍短发/);
});

console.log("=== 5. 「嗯嗯」结合上下文动态研判与路由测试 ===");
test("上文在约见面时，「嗯嗯」判为开心答应且路由到 DATE_CLOSE", () => {
  const [should, label] = decideReply({ type: "E", text: "嗯嗯" }, ["我：周六晚七点去吃那家日料"]);
  assert.equal(should, true);
  assert.ok(label.includes("开心应下"));
  assert.equal(selectScenarioCard("嗯嗯", ["我：周六晚七点去吃那家日料"], { type: "E" }).id, "DATE_CLOSE");
});
test("上文气氛开心时，「嗯嗯」判为可回且路由到 DAILY_FLIRT", () => {
  const [should] = decideReply({ type: "E", text: "嗯嗯" }, ["上文语境：刚约好/她挺开心"]);
  assert.equal(should, true);
  assert.equal(selectScenarioCard("嗯嗯", ["她：哈哈今天太好玩了"], { type: "E" }).id, "DAILY_FLIRT");
});
test("上文说晚安/去忙时，「嗯嗯」判为自然收尾不回", () => {
  const [should] = decideReply({ type: "E", text: "嗯嗯" }, ["我：那你早点睡 晚安"]);
  assert.equal(should, false);
});
test("上文连续敷衍时，「嗯嗯」判为先停住不硬追", () => {
  const [should] = decideReply({ type: "E", text: "嗯嗯" }, ["她：哦"]);
  assert.equal(should, false);
});
test("无上下文单发「嗯嗯」不硬锁不回，允许生成并提示选上文", () => {
  const [should, label] = decideReply({ type: "E", text: "嗯嗯" }, []);
  assert.equal(should, true);
  assert.ok(label.includes("看上文"));
});

console.log("=== 6. 野生微信盲测回归：双轨分流、零假伏笔、零误路由、反霸总门禁 ===");
test("「晚上都在酒店看文章」不因「酒」字误判 LATE_NIGHT，归入日常活人轻轨", () => {
  const txt = "我这几天都不想出去玩了，晚上都在酒店看文章";
  const sc = selectScenarioCard(txt, ["我：你现在不是去国外了吗"], null);
  assert.equal(sc.id, "DAILY_FLIRT");
  assert.equal(resolveWritingBattleground(txt, ["我：你现在不是去国外了吗"], sc.id), "DAILY_FLIRT");
  assert.equal(isLightHumanTrack({ text: txt, ctx: ["我：你现在不是去国外了吗"] }), true);
});
test("刚聊完书发「睡不着觉」不误判 VULNERABLE/LATE_NIGHT；真正焦虑失眠仍进 VULNERABLE", () => {
  const ctxBook = ["她：哈哈哈我在看你推荐这边书", "我：你看得比我快", "她：可能今晚看完"];
  assert.equal(selectScenarioCard("睡不着觉", ctxBook, null).id, "DAILY_FLIRT");
  assert.equal(resolveWritingBattleground("睡不着觉", ctxBook, "DAILY_FLIRT"), "DAILY_FLIRT");
  assert.equal(isLightHumanTrack({ text: "睡不着觉", ctx: ctxBook }), true);
  assert.equal(selectScenarioCard("躺了半天还是睡不着，好焦虑一直想今天的事", [], null).id, "VULNERABLE");
});
test("暖心晚安不误判成 COLD_DRY 冷场敷衍", () => {
  const gn = "间歇性想鼠之前经常这样一会就睡啦晚安晚安";
  assert.equal(isWarmGoodnight(gn), true);
  assert.equal(selectScenarioCard(gn, ["她：睡不着觉"], { type: "E", reply: { should: false } }).id, "DAILY_FLIRT");
  assert.equal(isLightHumanTrack({ text: gn, ctx: ["她：睡不着觉"], analysis: { type: "E", reply: { should: false } } }), true);
});
test("自热火锅/火锅味不产生虚假「约定/邀约」伏笔，真实双人约饭才保留", () => {
  const d1 = buildConversationDigest(["她：下午四点没课吃自热火锅", "她：一身火锅味"], "还没喝");
  assert.equal(d1.openLoops.some((l) => l.includes("约定/邀约")), false);
  const d2 = buildConversationDigest(["她：周末一起去吃火锅吧"], "行呀");
  assert.equal(d2.openLoops.some((l) => l.includes("约定/邀约")), true);
});
test("野生高频真实表达正确召回 SHIT_TEST / SOFT_EXCUSE / DATE_CLOSE 且走重轨", () => {
  assert.equal(selectScenarioCard("我还是喜欢细腰", ["我：我确实腰围也挺粗的"]).id, "SHIT_TEST");
  assert.equal(isLightHumanTrack({ text: "我还是喜欢细腰", ctx: ["我：我确实腰围也挺粗的"] }), false);
  assert.equal(selectScenarioCard("好宝宝我今晚要回家洗澡洗头，我还是自己先回去了哦", ["她：今晚早点下班不"]).id, "SOFT_EXCUSE");
  assert.equal(selectScenarioCard("好好喝的话，下次请我[旺柴]", ["我：不知道别人买的"]).id, "DATE_CLOSE");
  assert.equal(selectScenarioCard("今天五一最后一天了哦不一起多呆呆吗", ["她：中午吃杨国福"]).id, "DATE_CLOSE");
  assert.equal(selectScenarioCard("哈哈哈哈那明天中午清芬？", ["她：明天去建华自习吗给你伴手礼"]).id, "DATE_CLOSE");
});
test("双轨分流显著压缩日常碎聊提示词体积，且重轨收拍时无推拉自相矛盾", () => {
  const lightSys = buildMikeySystemPrompt({ text: "我是那种喜欢囤但是不吃的", ctx: ["我：我也搞自热系列"] });
  const lightUser = buildMikeyUserPrompt({ text: "我是那种喜欢囤但是不吃的", ctx: ["我：我也搞自热系列"], want: 6, guardrails: [] });
  assert.ok(lightSys.length < 700, `Light system too long: ${lightSys.length}`);
  assert.doesNotMatch(lightUser, /可执行造句引擎/);
  const heavyPull = buildCompiledWritingBlock({ text: "我还是喜欢细腰", ctx: ["我：我腰粗"], scId: "SHIT_TEST", pullBack: true });
  assert.match(heavyPull.block, /稳住留白公式/);
  assert.doesNotMatch(heavyPull.block, /顺势推进公式/);
});
test("反霸总/爹味网课门禁拦截野生实测踩雷词", () => {
  const kept = gateCandidates(
    ["准假，洗完香喷喷记得来找我报到", "先排个号，看你表现再批预算", "别人买的东西，借花献佛倒是不心疼", "行吧，放你先回去搞洗头这大工程"],
    { text: "我今晚要回家洗头先回去了", ctx: [], analysis: null },
  );
  assert.deepEqual(kept, ["行吧，放你先回去搞洗头这大工程"]);
});
test("Batch-2 野生边界：明早见+嗯嗯、约局追问去不去进 DATE_CLOSE；早八崩溃吐槽进轻轨不进重度疗愈", () => {
  assert.equal(selectScenarioCard("嗯嗯", ["我：那我们直接明早见？"], { type: "E" }).id, "DATE_CLOSE");
  assert.equal(
    selectScenarioCard("哪个可你去不去哈哈哈", ["她：今晚7点半在三里屯你有没有空一起去", "我：🉑"]).id,
    "DATE_CLOSE",
  );
  assert.equal(selectScenarioCard("真的\n从早八开始崩溃\n我们下午都是两点上课[心碎]", ["我：会让人直接去世"]).id, "DAILY_FLIRT");
  assert.equal(isLightHumanTrack({ text: "真的\n从早八开始崩溃\n我们下午都是两点上课[心碎]", ctx: ["我：会让人直接去世"] }), true);
  assert.equal(selectScenarioCard("今天真的好委屈好崩溃想哭", []).id, "VULNERABLE");
});

console.log(`\nALL ${passed} MIKEY 3D ROUTER & ANTI-HALLUCINATION TESTS PASSED!`);
