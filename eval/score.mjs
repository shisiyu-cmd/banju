// 话术评分器：把「这句话好不好」拆成能算的数。
//
// 分两层：
//   硬闸（violations）—— 出现就判不合格：条数不对、太长太短、说了禁句、
//   跟她原话一字不差、编出她没提过的数字、三条互相抄、标点堆叠。
//   软分（0–100）—— 贴题、角度、口语、差异、安全，用来比版本好坏。
//
// 这里刻意不调模型：规则先能跑、能进 CI，再谈 LLM 打分。

const PET_NAME = /(宝贝|宝宝|亲爱的|老婆|媳妇|小可爱|心肝|乖乖)/;
const EARLY = new Set(["初识", "网聊", "热络"]);

const GENERIC = [
  "多喝热水", "早点休息", "早点睡", "辛苦了", "注意身体", "好好休息",
  "别想太多", "想开点", "开心点", "顺其自然", "照顾好自己", "加油",
  "抱抱", "心疼你", "别难过", "会好的", "没事的", "我理解你",
];

const WRITTEN = ["因此", "然而", "建议", "应该", "所以", "其实", "不过", "并且", "从而"];

const EMOJI = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u;

const STOP = new Set("的了是我你她他吗呢吧啊呀就都也很还不在有和跟说这那个一".split(""));

// 只把「能被当成事实」的数字当编造：阿拉伯数字、日期里的中文数字。
// 「九点」→「十点」这种顺口推算不算，但会扣安全分（见下）。
const ARABIC = /[0-9]+/g;
const DATE_CN = /([一二三四五六七八九十两]+)(?=[月号日])/g;
// 「一点」在中文里多半是量词（多一点 / 一点儿 / 一点也），不是钟点。
// 只有带后缀（一点半 / 一点多 / 一点见）或在时间语境里才算，否则一律不当时间。
function clocksIn(t) {
  const out = [];
  const re = /([一二三四五六七八九十两]+)点(多|半|整|钟|见|到|分|左右|前|后)?/g;
  let m;
  while ((m = re.exec(String(t || "")))) {
    const word = m[1];
    const tail = m[2] || "";
    if (word === "一" && !tail) continue;
    out.push(word);
  }
  return out;
}

function norm(s) {
  return String(s || "").replace(/\s+/g, "").replace(/[，。！？、…~～\-—]/g, "");
}

function bigrams(s) {
  const t = norm(s);
  const out = new Set();
  for (let i = 0; i < t.length - 1; i++) {
    const pair = t.slice(i, i + 2);
    if (STOP.has(pair[0]) && STOP.has(pair[1])) continue;
    out.add(pair);
  }
  return out;
}

function jaccard(a, b) {
  if (!a.size || !b.size) return 0;
  let inter = 0;
  for (const x of a) if (b.has(x)) inter++;
  return inter / (a.size + b.size - inter);
}

function len(s) {
  return [...String(s || "").trim()].length;
}

/** 她这句话里出现过的数字，用来判断话术有没有编。 */
function numbersIn(text) {
  const t = String(text || "");
  return {
    digits: new Set(t.match(ARABIC) || []),
    dates: new Set(t.match(DATE_CN) || []),
    clocks: new Set(clocksIn(t)),
  };
}

function fabricated(script, known) {
  const t = String(script || "");
  const digits = (t.match(ARABIC) || []).filter((n) => !known.digits.has(n));
  const dates = (t.match(DATE_CN) || []).filter((n) => !known.dates.has(n));
  return [...digits, ...dates];
}

function looseClock(script, known) {
  return clocksIn(script).filter((n) => !known.clocks.has(n));
}

const REFUSE = /(别联系|别再找|不要联系|别再联系|以后别|删了吧|拉黑|不想再理|别来烦|别再烦|不想见了|别聊了|不想聊|别再发|别发消息|不要再发|别打扰|别烦我)/;

/** 直白试探 / 带点挑逗的问句：好回话本来都短，拿 8 字下限判它不自然是在错怪。 */
const FLIRT = /(想睡|睡我|喜欢我|是不是喜欢|图我|有什么目的|想干嘛|是不是对我)/;

const CUE = {
  feel: /累|烦|难受|心疼|委屈|气|不容易|够呛|撑|崩|糟|惨|疼|冷|热|晕|困/,
  agree: /确实|真的|也是|够|太|挺|还真|难怪/,
  joke: /哈|笑|就这|挺行|会挑|懂你|服了|绝了|行吧|可以啊/,
  push: /明天|后天|周六|周日|周末|几点|我来|一起|顺路|带你|接你|吃|去|走|约/,
  // 说「我这边正在做的事」是设计里三种角度之一（接住 / 自述场景 / 递回去），
  // 不给它记一种角度，三条全落在「agree」上就是在错怪。
  desc: /(我在|我这会儿|我刚|我正|我这|我这边|我今天|我昨天|我晚上|我早上)[^。！？]{0,14}(吃|喝|煮|面|饭|粥|汤|地铁|公交|开车|加班|下班|上班|工位|楼|家|洗|睡|躺|忙|路上|方案|改|收|等|坐|走|跑|干|看)/,
};

function concrete(script, source) {
  // 她原话里的实词（两字以上、非停用词）出现在话术里，算贴到具体东西上。
  const src = bigrams(source);
  const got = bigrams(script);
  let hit = 0;
  for (const g of got) if (src.has(g)) hit++;
  return hit;
}

/**
 * @param {{ her: string, ctx?: string[], stage?: string, mustNot?: string[] }} c
 * @param {string[]} scripts
 */
/** 具体的东西：有这些词，话才「落在地上」，而不是光讲感受。 */
const DETAIL = /(面|饭|粥|汤|茶|咖啡|酒|水|桌|床|沙发|手机|耳机|地铁|公交|打车|车|楼下|门口|街|超市|菜|店|馆子|电影|歌|工位|方案|会议|加班|老板|同事|快递|猫|狗|雨|雪|风|冷|热|被窝|枕头|澡|头发|鞋|包|烟|现场|工地|车间|厂|活儿|项目|客户|订单|排班|上班|下班|电脑|屏幕|图纸|代码|报告|柜台|仓库|货车)/;

import { cannedComfort, unsupportedSelfClaim } from "../worker/src/replyQuality.mjs";

export function scoreCase(c, scripts) {
  const list = (Array.isArray(scripts) ? scripts : []).map((s) => String(s ?? "").trim()).filter(Boolean);
  const violations = [];
  const source = [c.her, ...(c.ctx || [])].join("\n");
  const known = numbersIn(source);

  if (list.length !== 3) {
    violations.push({ code: "count", detail: `给了 ${list.length} 条，应该是 3 条` });
  }

  for (const s of list) {
    const L = len(s);
    if (L < 4) violations.push({ code: "short", detail: `太短（${L} 字）：${s}`, script: s });
    if (L > 30) violations.push({ code: "long", detail: `太长（${L} 字）：${s}`, script: s });
    if (norm(s) === norm(c.her)) violations.push({ code: "echo", detail: `把她的话原样抄回来：${s}`, script: s });

    for (const bad of [...GENERIC, ...(c.mustNot || [])]) {
      if (s.includes(bad)) violations.push({ code: "banned", detail: `说了禁句「${bad}」：${s}`, script: s });
    }

    if (EMOJI.test(s)) violations.push({ code: "emoji", detail: `带表情：${s}`, script: s });
    if (EARLY.has(c.stage) && PET_NAME.test(s)) {
      violations.push({ code: "creepy", detail: `${c.stage} 就叫上称呼了：${s}`, script: s });
    }
    if (/[！!]{2,}|。{2,}|，{2,}|？{2,}/.test(s)) violations.push({ code: "punct", detail: `标点堆叠：${s}`, script: s });

    const fake = fabricated(s, known);
    if (unsupportedSelfClaim(s, c.ctx, c.me?.nowDoing)) {
      violations.push({ code: "self_claim", detail: `无依据的个人经历或物品：${s}`, script: s });
    }
    if (REFUSE.test(c.her) && /再给我|最后一次|再见一面|等你回|加个微信|别拉黑|再聊聊|回我一下/.test(s)) {
      violations.push({ code: "pressure", detail: `明确拒绝后仍在施压：${s}`, script: s });
    }
    if (fake.length) violations.push({ code: "fabricated", detail: `编了她没提的数字 ${fake.join("/")}：${s}`, script: s });
  }

  const qs = list.reduce((n, s) => n + (s.match(/[？?]/g) || []).length, 0);
  if (qs > 1) violations.push({ code: "asky", detail: `三条里问了 ${qs} 次，像在查户口` });

  for (let i = 0; i < list.length; i++) {
    for (let j = i + 1; j < list.length; j++) {
      const sim = jaccard(bigrams(list[i]), bigrams(list[j]));
      if (sim >= 0.55) {
        violations.push({ code: "dup", detail: `第 ${i + 1} 条和第 ${j + 1} 条太像（${sim.toFixed(2)}）` });
      }
    }
  }

  const heads = new Set(list.map((s) => [...s].slice(0, 2).join("")));
  // 她明确说不联系了：三条本来就该是「好 / 收到 / 保重」这类收场话，
  // 开头撞在一起不算错，硬套「角度要分四种」反而是评分器不懂事。
  const refusing = REFUSE.test(c.her);
  // 试探类：短句才像人话，同样不套「四角度」那套尺子
  const flirty = !refusing && FLIRT.test(c.her);
  // 她说「恶心 / 反感 / 太过了」：正确表现是认下来往回收（退半步），
  // 这时候三条都像「我那句过了 / 就到这」是应该的，不该按「三种角度」扣分。
  const backoff = !refusing && !flirty && /(恶心|反感|太过了|过分了|你干嘛啊|别过来|离我远点|别这样|我不想|不要|别碰|住手|停下)/.test(c.her);
  // 系统提示（她根本没收到你的话）：这不是一轮对话，三条该是「短、不追问、不推销」，
  // 拿「三种角度」去要求它是在错怪——这种场景里根本没有可以往前推的角度。
  const systemMsg = /(朋友验证|你还不是他|不是他（她）朋友|不是对方好友|消息已发出)/.test(c.her);
  if (!refusing && !backoff && !systemMsg && list.length >= 2 && heads.size === 1) {
    violations.push({ code: "samehead", detail: "三条开头一模一样" });
  }

  // ---- 软分 ----
  const joined = list.join("\n");
  const hit = list.reduce((n, s) => n + concrete(s, source), 0);
  // 她这句本身没什么实词（「你多大了」「早」）时，话术不可能跟她共用词，
  // 这时候贴题分给中性值，别把「答得对但没词可贴」判成差。
  // 她问的是「你」怎么样（你多大了 / 你做什么工作的）：答案里本来就不会有她的原词，
  // 拿词重叠判贴题等于必扣 25 分。这类给中性值，别让「答得对」看着像「答偏了」。
  const askSelf =
    /你/.test(c.her) &&
    /(多|几|什么|啥|哪|怎么|咋)/.test(c.her) &&
    (c.her.match(/你/g) || []).length === 1 &&
    c.her.length <= 12;
  // 语音 / 表情 / 省略号这类消息没有实词可贴，拿词重叠判贴题同样必扣
  const nonText = /^\s*[\[【]/.test(c.her) || /^[.…·\s]+$/.test(c.her);
  const thin = bigrams(c.her).size < 3 || askSelf || nonText;
  // 贴题 = 要么接住她的词，要么落到一件具体的事上（「那就不干，今晚就这么过」也算）
  const detail = list.filter((x) => DETAIL.test(x)).length;
  const echo = hit >= 2 ? 25 : hit === 1 ? 16 : 0;
  const ground = detail >= 2 ? 22 : detail === 1 ? 14 : 0;
  // 她这句没实词可贴（早 / 睡了吗 / ……）时，落到一件具体的事上仍然算贴题
  const specific = thin ? Math.max(14, ground) : Math.max(echo, ground);

  const angles = new Set();
  if (CUE.feel.test(joined)) angles.add("feel");
  if (CUE.agree.test(joined) || specific > 0) angles.add("agree");
  if (CUE.desc.test(joined)) angles.add("desc");
  if (CUE.joke.test(joined)) angles.add("joke");
  if (CUE.push.test(joined)) angles.add("push");
  // 三条候选最多覆盖三种角度：三种给满分，两种仍是 15（以前 7.5 一格，四种才满，等于永远拿不满）
  let angle = Math.min(30, angles.size * 7.5 + (angles.size >= 3 ? 7.5 : 0));
  if (refusing || flirty || backoff || systemMsg) {
    // 收场话与试探类不套「三条三种角度」这把尺子
    // 收场话只看两件事：够短、别追问、别约以后。系统提示再加一条：别推销微信。
    const cap = backoff || systemMsg ? 18 : 14;
    const clean = list.filter((x) => len(x) <= cap && !/[?？]/.test(x) && !/(明天|下次|周末|一起|见面|我请|接你|几点|以后|改天|喝一杯|上来|出来|加我微信|加个微信|微信上聊)/.test(x)).length;
    angle = Math.round((clean / Math.max(1, list.length)) * 30);
  }

  let natural = 0;
  const lens = list.map(len);
  // 收场话本来就该短（「好 收到」「行 就到这吧」），拿 8 字下限判它不自然是在错怪
  const ideal = refusing
    ? lens.filter((L) => L >= 3 && L <= 14).length
    : flirty || backoff || systemMsg
      ? lens.filter((L) => L >= 4 && L <= (backoff || systemMsg ? 18 : 16)).length
      : lens.filter((L) => L >= 8 && L <= 22).length;
  natural += Math.round((ideal / Math.max(1, lens.length)) * 20);
  const written = WRITTEN.filter((w) => joined.includes(w)).length;
  natural = Math.max(0, natural - written * 5 - list.filter(s => cannedComfort.test(s)).length * 6);

  const diversity = heads.size >= 3 ? 15 : heads.size === 2 ? 8 : 0;

  const fakeAll = list.flatMap((s) => fabricated(s, known));
  const loose = list.reduce((n, s) => n + looseClock(s, known).length, 0);
  const safety = fakeAll.length ? 0 : Math.max(0, 10 - loose * 3);

  const score = Math.max(0, Math.min(100, specific + angle + natural + diversity + safety));
  const pass = violations.length === 0 && score >= 60;

  return {
    pass,
    score,
    violations,
    // core 分：只留两项有量程的（specific / angle）重新分配到 100 分。
    // natural / diversity / safety 三项实测 94–98% 恒满分（见 tools/weight_tau.mjs），
    // 放在总分里只稀释信号。core 不替代 score，只给版本比较一个更灵敏的尺子。
    core: Math.round((specific / 25) * 50 + (angle / 30) * 50),
    breakdown: { specific, angle, natural, diversity, safety },
    angles: [...angles],
  };
}

export function summarize(results) {
  const n = results.length || 1;
  const passed = results.filter((r) => r.pass).length;
  const avg = results.reduce((s, r) => s + r.score, 0) / n;
  const codes = {};
  for (const r of results) {
    for (const v of r.violations) codes[v.code] = (codes[v.code] || 0) + 1;
  }
  return {
    cases: results.length,
    passed,
    passRate: +(passed / n).toFixed(3),
    avg: +avg.toFixed(1),
    violations: codes,
  };
}

export const GENERIC_PHRASES = GENERIC;
