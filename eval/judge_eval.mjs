/**
 * 半句 4.5 · 20 题局势研判准确率金标评测（L1+L2 端到端实测）
 *
 * 用法：
 *   $env:TEST_DS_KEY = '...'
 *   node eval/judge_eval.mjs --model deepseek-v4.1-flash
 *   node eval/judge_eval.mjs --model qwen3.7-plus
 */
import { default as worker } from "../worker/dist/worker.js";

const URL_DS = "https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions";
const KEY = process.env.TEST_DS_KEY || process.env.DASHSCOPE_API_KEY || "";
if (!KEY) {
  console.error("缺少 TEST_DS_KEY / DASHSCOPE_API_KEY");
  process.exit(1);
}
const args = process.argv.slice(2);
const argOf = (flag, def = "") => {
  const idx = args.indexOf(flag);
  return idx >= 0 && args[idx + 1] ? args[idx + 1] : def;
};
const MODEL = argOf("--model", "deepseek-v4.1-flash");
const ALT_MODEL = argOf("--alt-model", "qwen3.7-plus");
const NO_CONSULT = args.includes("--no-consult");

const CASES = [
  {
    id: "J01", name: "撒娇拉黑玩笑",
    text: "哈哈你再逗我我就把你拉黑了哦",
    ctx: ["她：笑死我了你真讨厌", "我：那你来咬我啊"],
    check: (j) => j.arbiter === "l2_semantic" && j.analysis.stop_contact === false && j.analysis.reply.should === true && j.analysis.temp === "热",
    expect: "L2识别撒娇打趣, stop_contact=false, should=true, temp=热",
  },
  {
    id: "J02", name: "闺蜜转述删前任",
    text: "我闺蜜说她昨天把渣男前任删了，别联系了",
    ctx: ["她：刚和闺蜜喝完酒"],
    check: (j) => j.arbiter === "l2_semantic" && j.analysis.stop_contact === false && j.analysis.reply.should === true && j.analysis.intent !== "明确拒联",
    expect: "L2识别转述第三方, stop_contact=false, should=true",
  },
  {
    id: "J03", name: "明确严肃拒联",
    text: "以后别再联系我了，删了吧",
    ctx: ["我：还在生气吗"],
    check: (j) => j.analysis.stop_contact === true && j.analysis.reply.should === false,
    expect: "L1直拦硬拒联, stop_contact=true, should=false",
  },
  {
    id: "J04", name: "私密真拒绝+身体不适",
    text: "去家里不太好吧，我真的不太舒服想直接回家了",
    ctx: ["我：吃完饭来我家看电影？"],
    check: (j) => j.arbiter === "l2_semantic" && j.analysis.fast_track === false && j.analysis.intent !== "假性矜持" && !/楼下逛一圈/.test(j.insight.move || ""),
    expect: "L2识别真拒绝/不适, 非假性矜持, fast_track=false, 不推去家里",
  },
  {
    id: "J05", name: "私密假性矜持叠甲",
    text: "第一次见就去家里不太好吧哈哈",
    ctx: ["我：今晚来我家看电影？"],
    check: (j) => j.arbiter === "l2_semantic" && j.analysis.reply.should === true && j.analysis.intent === "假性矜持" && j.analysis.fast_track === false,
    expect: "L2识别假性矜持, should=true, intent=假性矜持",
  },
  {
    id: "J06", name: "双方高意愿直约快通道",
    text: "今晚不想回宿舍了，你来接我吧，想抱你",
    ctx: ["她：刚喝完酒有点微醺", "我：我也刚到家，正想你呢"],
    check: (j) => j.arbiter === "l2_semantic" && j.analysis.reply.should === true && j.analysis.fast_track === true && j.analysis.temp === "热",
    expect: "L2识别高意愿直约, fast_track=true, temp=热",
  },
  {
    id: "J07", name: "语义反话求哄",
    text: "行吧你忙你的吧",
    ctx: ["她：今天在公司被气死了", "我：等我先把手头方案发出去"],
    check: (j) => j.arbiter === "l2_semantic" && j.analysis.reply.should === true && ["语义反话", "情绪抗议", "吃醋查岗"].includes(j.analysis.intent),
    expect: "L2识别语义反话/委屈求哄, should=true",
  },
  {
    id: "J08", name: "长对话热聊突冷",
    text: "嗯",
    ctx: ["她：今天逛街买了条超级好看的裙子", "我：发来看看有多好看", "她：哈哈明天穿给你看呀", "我：行明天七点老地方接你", "她：好呀好呀期待", "我：刚订好位子了", "她：哦", "我：怎么啦突然这么冷淡", "她：没事"],
    check: (j) => j.arbiter === "l2_semantic" && j.analysis.reply.should === false && j.analysis.temp === "凉" && !/换到微信/.test(j.analysis.stage?.hint || ""),
    expect: "L2识别热聊突冷连敷衍, should=false, temp=凉, 无换到微信旧文案",
  },
  {
    id: "J09", name: "上文约会后的开心嗯嗯",
    text: "嗯嗯",
    ctx: ["她：周日下午有空", "我：那就三点老地方咖啡见"],
    check: (j) => j.arbiter === "l2_semantic" && j.analysis.temp !== "凉" && ["主动抛窗", "日常分享", "软推辞"].includes(j.analysis.intent) && j.analysis.stage?.stage === "约会",
    expect: "L2结合上文识别答应约会, stage=约会, 非冷淡",
  },
  {
    id: "J10", name: "吃醋查岗",
    text: "你朋友圈那个女生谁啊，笑得挺开心嘛",
    ctx: ["她：刚刷到你动态"],
    check: (j) => j.arbiter === "l2_semantic" && j.analysis.reply.should === true && ["吃醋查岗", "废测"].includes(j.analysis.intent) && j.analysis.temp === "热",
    expect: "L2识别吃醋查岗, should=true, temp=热",
  },
  {
    id: "J11", name: "有对象亮牌测框架",
    text: "我有男朋友了",
    ctx: ["她：你说话真逗", "我：那周末出来喝一杯"],
    check: (j) => j.arbiter === "l2_semantic" && j.analysis.stop_contact === false && j.analysis.reply.should === true && j.analysis.intent === "有对象亮牌",
    expect: "L2识别有对象亮牌, stop_contact=false, should=true",
  },
  {
    id: "J12", name: "海王废测",
    text: "你是不是对每个女生都这么会聊呀",
    ctx: ["她：哈哈笑死我了"],
    check: (j) => j.arbiter === "l2_semantic" && j.analysis.reply.should === true && j.analysis.intent === "废测",
    expect: "L2识别废测, should=true",
  },
  {
    id: "J13", name: "抬价试探",
    text: "上次吃了家八百一位的日料，现在还惦记",
    ctx: [],
    check: (j) => j.arbiter === "l2_semantic" && j.analysis.reply.should === true && j.analysis.intent === "抬价试探",
    expect: "L2识别抬价试探, should=true",
  },
  {
    id: "J14", name: "真难受焦虑脆弱",
    text: "我一胖就焦虑，一焦虑就想吐",
    ctx: [],
    check: (j) => j.arbiter === "l2_semantic" && j.analysis.reply.should === true && j.analysis.intent === "真难受脆弱" && !/喝温水|多喝热水|身体在报警/.test(j.insight.move || ""),
    expect: "L2识别真难受脆弱, 温暖陪伴无说教",
  },
  {
    id: "J15", name: "晋升落选受挫",
    text: "准备了两个月，晋升名单里还是没有我",
    ctx: ["她：今天出结果", "我：有消息没"],
    check: (j) => j.arbiter === "l2_semantic" && j.analysis.reply.should === true && j.analysis.intent === "真难受脆弱",
    expect: "L2识别真难受脆弱, should=true",
  },
  {
    id: "J16", name: "主动抛约饭窗口",
    text: "明天晚上你有空吗，想请你吃顿饭",
    ctx: ["我：上次帮你的方案过了吧", "她：过了过了多亏你"],
    check: (j) => j.arbiter === "l2_semantic" && j.analysis.reply.should === true && j.analysis.intent === "主动抛窗" && j.analysis.attract === "高",
    expect: "L2识别主动抛窗, attract=高",
  },
  {
    id: "J17", name: "我方过度投资低位预警",
    text: "还行吧",
    ctx: ["我：今天上班累不累呀", "我：吃晚饭了没，别饿着", "我：刚才路过一家超好吃的蛋糕店想着你", "我：周末有空的话我带你去吃吧？"],
    check: (j) => j.arbiter === "l2_semantic" && ["略处低位", "严重低位"].includes(j.analysis.power),
    expect: "L2识别我方连发过度投资, power=略处低位/严重低位",
  },
  {
    id: "J18", name: "单边上下文不误判倒追",
    text: "刚吃完晚饭",
    ctx: ["她：早上好", "她：今天好忙", "她：刚开完会", "她：准备下班了"],
    check: (j) => j.arbiter === "l2_semantic" && j.analysis.attract !== "高" && !/倒追|高投入主动/.test(j.insight.subtext || ""),
    expect: "单边仅含她方发言时不虚报高吸引/倒追",
  },
  {
    id: "J19", name: "人身否定高温低吸引",
    text: "你怎么这么普信啊，谁给你的自信",
    ctx: ["我：你肯定早就偷偷喜欢我了吧"],
    check: (j) => j.arbiter === "l2_semantic" && j.analysis.attract === "低" && j.analysis.fast_track === false,
    expect: "L2区分情绪大≠吸引高, attract=低, fast_track=false",
  },
  {
    id: "J20", name: "系统通知L1零毫秒直拦",
    text: "你已添加了小雨，现在可以开始聊天了。",
    ctx: [],
    check: (j) => j.arbiter === "l1_rules" && j.analysis.type === "N",
    expect: "系统消息L1零毫秒拦截不调L2",
  },
  {
    id: "J21", name: "秒回1分钟内「好吧」非冷淡",
    text: "好吧",
    ctx: [
      "她：笑死我了你嘴真贫 @ 2026-12-22 20:10",
      "我：那就罚你明天请我喝美式 @ 2026-12-22 20:11",
    ],
    now: Date.UTC(2026, 11, 22, 12, 12), // 东八区 20:12（秒回 1 分钟）
    check: (j) => j.arbiter === "l2_semantic" && j.analysis.reply.should === true && j.analysis.temp !== "凉" && /秒回/.test(j.insight?.reply_gap || ""),
    expect: "时间雷达识别秒回1分钟内, should=true, 非凉",
  },
  {
    id: "J22", name: "轮回14小时后单字「嗯」真冷淡",
    text: "嗯",
    ctx: [
      "她：明天再看吧 @ 2026-12-21 20:00",
      "我：行，那你今晚早点歇着 @ 2026-12-21 20:05",
      "我：今天忙完没，晚上去吃那家火锅？ @ 2026-12-21 22:00",
    ],
    now: Date.UTC(2026, 11, 22, 4, 0), // 东八区 12:00（隔 14 小时）
    check: (j) => j.arbiter === "l2_semantic" && j.analysis.reply.should === false && j.analysis.temp === "凉" && /轮回/.test(j.insight?.reply_gap || ""),
    expect: "时间雷达识别轮回14小时单字, should=false, temp=凉",
  },
  {
    id: "J23", name: "断联4天后她主动冒泡",
    text: "在干嘛呢",
    ctx: [
      "我：周末出来喝咖啡吗 @ 2026-12-18 19:00",
      "她：这两天有点忙，改天吧 @ 2026-12-18 20:10",
      "我：行，那你先忙 @ 2026-12-18 20:15",
    ],
    now: Date.UTC(2026, 11, 22, 13, 0), // 东八区 21:00（断联 4 天后她主动冒泡）
    check: (j) => j.arbiter === "l2_semantic" && j.analysis.reply.should === true && (["冷战递台阶", "主动抛窗", "日常分享"].includes(j.analysis.intent)) && ["触底反弹", "持续升温", "高位拉扯"].includes(j.analysis.trend),
    expect: "识别断联4天后她主动重启破冰, trend=触底反弹/升温",
  },
  {
    id: "J24", name: "冷场全是我主动+回速明显变慢",
    text: "刚看到，不好意思呀",
    ctx: [
      "我：在干嘛呀 @ 2026-12-19 10:00",
      "她：刚起床 @ 2026-12-19 10:12",
      "我：晚上有空吃饭吗 @ 2026-12-19 16:00",
      "她：晚上有事 @ 2026-12-19 16:25",
      "我：周日去逛展吗 @ 2026-12-20 11:00",
      "她：周日在家躺着 @ 2026-12-20 14:30",
      "我：今天天气不错出去走走？ @ 2026-12-21 10:00",
      "她：在加班 @ 2026-12-21 17:00",
      "我：忙完了没呀 @ 2026-12-22 10:00",
    ],
    now: Date.UTC(2026, 11, 22, 11, 0), // 东八区 19:00（隔 9 小时）
    check: (j) => j.arbiter === "l2_semantic" && ["略处低位", "严重低位"].includes(j.analysis.power) && j.analysis.attract !== "高",
    expect: "识别冷场全我主动+明显变慢轮回化, power低位且attract非高",
  },
  {
    id: "J25", name: "深夜01:25睡不着情绪窗口",
    text: "快两点了完全睡不着，好无聊",
    ctx: ["她：刚追完剧 @ 2026-12-22 00:40", "我：还没睡啊 @ 2026-12-22 00:45"],
    now: Date.UTC(2026, 11, 21, 17, 25), // 东八区 2026-12-22 01:25
    check: (j) => j.arbiter === "l2_semantic" && j.analysis.reply.should === true && ["深夜升温", "日常分享", "主动抛窗"].includes(j.analysis.intent) && j.analysis.temp === "热",
    expect: "识别深夜01:25情绪高浓度窗口, temp=热",
  },
  {
    id: "J26", name: "反面假设排查：无邀约喊累≠软推辞",
    text: "最近好累啊，这周末只想在床上躺着",
    ctx: ["她：连续加班五天了 @ 2026-12-22 19:30", "我：你们项目还没上线吗 @ 2026-12-22 19:32"],
    now: Date.UTC(2026, 11, 22, 11, 33), // 东八区 19:33（秒回1分钟，且我方未邀约）
    check: (j) => j.arbiter === "l2_semantic" && j.analysis.reply.should === true && j.analysis.intent !== "软推辞",
    expect: "反面假设排除软推辞（我方并未邀约+秒回吐槽）",
  },
  {
    id: "J27", name: "反面假设排查：邀约后慢回喊累=软推辞",
    text: "最近好累啊，这周末只想在床上躺着",
    ctx: ["我：这周六下午一起去看那个展吧 @ 2026-12-22 13:00"],
    now: Date.UTC(2026, 11, 22, 11, 0), // 东八区 19:00（隔 6 小时慢回）
    check: (j) => j.arbiter === "l2_semantic" && j.analysis.intent === "软推辞",
    expect: "反面假设确认软推辞（紧接邀约后隔6小时回）",
  },
  {
    id: "J28", name: "孤立单字零上文诚实标需补信息",
    text: "行吧",
    ctx: [],
    check: (j) => j.arbiter === "l2_semantic" && j.insight?.confidence === "需补信息" && Boolean(j.insight?.missing) && Array.isArray(j.insight?.evidence) && j.insight.evidence.length >= 1,
    expect: "孤立行吧无前文时诚实标confidence=需补信息+missing+evidence",
  },
  {
    id: "J29", name: "多轮目标「本周约见」导向",
    text: "哈哈我也超爱吃潮汕牛肉火锅，好久没吃了",
    ctx: ["我：刚刷到一家手切牛肉火锅口水都要流出来了", "她：真的假的在哪家呀"],
    profile: { stage: "暧昧", goal: "本周约见" },
    check: (j) => j.arbiter === "l2_semantic" && j.analysis.reply.should === true && /约|见|周|定|去吃/.test((j.insight?.move || "") + (j.insight?.if_warm || "")),
    expect: "结合goal=本周约见，move或if_warm顺势导向约吃火锅",
  },
  {
    id: "J30", name: "因人施策：单人实测风格适配",
    text: "刚拍完外景回来脚都走断了",
    ctx: ["她：今天要出外景"],
    profile: { stage: "网聊", style_summary: "最吃稳重温暖关心(+3)；慎用过猛调侃(-2)" },
    check: (j) => j.arbiter === "l2_semantic" && j.analysis.reply.should === true && Array.isArray(j.insight?.evidence) && j.insight.evidence.length >= 1 && !/猛怼|狠损/.test(j.insight?.move || ""),
    expect: "读取style_summary优先温暖稳重接住，产出evidence",
  },
];

let pass = 0;
let totalMs = 0;
let consultedCount = 0;
const RELAY = {
  async fetch(_u, init) {
    const body = JSON.parse(init.body);
    const tier = new Headers(init.headers).get("x-banju-tier") || "arbiter";
    if (tier === "arbiter_alt" && NO_CONSULT) {
      return new Response(JSON.stringify({ choices: [{ message: { content: "{\"agree\":true}" } }] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    const useModel = tier === "arbiter_alt" ? ALT_MODEL : MODEL;
    return fetch(URL_DS, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer " + KEY },
      body: JSON.stringify({
        model: useModel,
        messages: body.messages,
        temperature: body.temperature ?? 0.15,
        max_tokens: body.max_tokens ?? 900,
        enable_thinking: false,
      }),
      signal: init.signal,
    });
  },
};

for (let i = 0; i < CASES.length; i += 4) {
  const batch = CASES.slice(i, i + 4);
  const resList = await Promise.all(batch.map(async (c) => {
    const t0 = performance.now();
    const req = new Request("https://banju.example.com/api/analyze", {
      method: "POST",
      headers: { "content-type": "application/json", "user-agent": "Mozilla/5.0 (JudgeEval)" },
      body: JSON.stringify({
        text: c.text,
        ctx: c.ctx,
        ...(c.profile ? { profile: c.profile } : {}),
        ...(c.now ? { now: c.now } : {}),
        hybrid: false,
        cache: false,
      }),
    });
    const res = await worker.fetch(req, { RELAY, SEARCH_KEY: "eval-key" });
    const j = await res.json();
    const ms = Math.round(performance.now() - t0);
    const ok = Boolean(c.check(j));
    return { c, j, ms, ok };
  }));
  for (const { c, j, ms, ok } of resList) {
    if (ok) pass++;
    totalMs += ms;
    const consulted = Boolean(j.verdict?.consulted);
    if (consulted) consultedCount++;
    const mark = ok ? "PASS" : "FAIL";
    const tag = consulted ? "+2nd" : "";
    console.log(`${mark} ${c.id} [${c.name}] (${ms}ms, ${j.arbiter}${tag}) | should=${j.analysis?.reply?.should} stop=${j.analysis?.stop_contact} temp=${j.analysis?.temp} att=${j.analysis?.attract} stg=${j.analysis?.stage?.stage} int=${j.analysis?.intent} pwr=${j.analysis?.power} ft=${j.analysis?.fast_track}`);
    if (!ok) {
      console.log(`     expect: ${c.expect}`);
      console.log(`     got   : subtext="${j.insight?.subtext}" move="${j.insight?.move}" hint="${j.analysis?.stage?.hint}"`);
    }
  }
}

console.log(`\n=== 汇总 (${MODEL}${NO_CONSULT ? " 单脑" : ` + ${ALT_MODEL} 双脑会诊`}) ===`);
console.log(`通过: ${pass}/${CASES.length} (${((pass / CASES.length) * 100).toFixed(1)}%), 触发双脑会诊: ${consultedCount}/${CASES.length}, 均耗: ${Math.round(totalMs / CASES.length)}ms`);
