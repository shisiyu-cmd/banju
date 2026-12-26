// 上下文信号：从「这段聊天」里读情绪和吸引，而不是只看最后一句。
// 对应 `server/fusion_signals.py`，逐字同构，改动必须两边一起改。

import { AFFIRM_WORDS } from "./lexicon";

export const POSITIVE = [
  "开心", "高兴", "超爽", "太好了", "期待", "好耶", "愉快", "幸福",
  "哈哈", "嘿嘿", "嘻嘻", "笑死", "好玩", "有意思", "喜欢",
  // 语料里高频但原来漏掉的（见 experiments/labeling/mine_phrases.py）
  "好棒", "厉害", "绝了", "完美", "舒服", "可爱", "优秀", "爱了",
];

export const NEGATIVE = [
  "烦", "累", "难受", "生气", "失望", "难过", "委屈", "崩溃", "emo",
  "不想", "算了", "没意思", "心累",
  "服了", "裂开", "无语", "离谱", "破防", "救命", "累死", "讨厌",
];

export const WITHDRAW = [
  "随便", "都行", "算了", "再说吧", "改天", "不想说", "没什么",
  "没事", "你去忙", "先这样", "不聊了",
];

// 无论多长都算撤退的硬词
export const HARD_WITHDRAW = ["不想说", "不聊了", "先这样", "你去忙", "不想聊"];

export const CRITICISM = ["你总是", "你每次都", "你从来", "你就是", "你怎么老是"];
export const CONTEMPT = ["呵", "切", "啧", "就你", "你也配", "笑死我了你"];
export const DEFENSIVE = ["不是我的错", "我又没", "你怎么不说", "凭什么", "我哪有"];
export const STONEWALL = ["随便", "不想说", "没什么好说的", "你爱怎样"];

export const QUESTION = /[?？]|吗|呢|怎么|为什么|要不要|几点|哪里/;

/** 两三个字也是真的在问你：「咋了」「在吗」「真的吗」。 */
export const SOFT_Q = [
  "咋了", "咋回事", "怎么了", "为什么", "为啥", "真的吗", "你说呢",
  "然后呢", "后来呢", "啥意思", "什么情况", "在吗", "人呢",
];

/** 这条算不算问句：命中问句正则、以「?」结尾，或命中 SOFT_Q。 */
export function isQuestion(text: string | null | undefined): boolean {
  const raw = String(text ?? "");
  const c = core(raw);
  if (!c) return false;
  if (QUESTION.test(raw) || raw.trimEnd().endsWith("?")) return true;
  return SOFT_Q.some((w) => c.includes(w));
}

export const PLANS = [
  "下次", "改天一起", "一起", "约", "见面", "见个面", "周末", "哪天",
  "什么时候", "请你", "带你", "订了", "订好", "见吧", "老地方",
  "周六", "周日", "地址", "我请",
];

export const DISCLOSE = [
  "我最近", "我今天", "我妈", "我爸", "我朋友", "我家", "我同事",
  "我小时候", "我其实", "说实话", "我害怕", "我担心", "我想",
  "我昨天", "我刚才", "我刚刚", "我准备", "我打算", "我发现",
  "我室友", "我闺蜜", "我同学", "我对象", "我家里",
];

// 注意：不要把「hhh」算进来 —— 笑不等于亲密，语料里它会误触发一整族证据
export const INTIMATE = ["宝", "亲爱的", "想你", "喜欢你", "好想你"];

// 冲突后软化（回应度的强信号：她愿意把话拉回来）
export const REPAIR = ["刚刚", "我也有点", "别生气", "好啦", "对不起", "我错了", "消消气", "是我不对"];

// ---- 语用层（v3 新增）----
export const HEDGE = ["可能", "也许", "大概", "应该", "好像", "感觉", "似乎", "不一定", "应该吧"];
export const INTENSIFY = ["真的", "超级", "特别", "非常", "巨", "贼", "太", "超", "极其"];
export const TIME_FUTURE = [
  "明天", "后天", "下周", "周末", "以后", "下次", "等会", "今晚",
  "晚上", "周六", "周日", "改天", "过两天",
];
export const TIME_PAST = ["昨天", "前天", "上周", "刚才", "刚刚", "上次", "之前", "前几天", "那天"];
export const PLAN_ACTION = ["吃", "看", "去", "来", "见", "玩", "逛", "喝", "订", "约", "电影", "展", "饭", "咖啡", "散步"];
export const STRONG_PLAN = ["订了", "订好", "我订", "见吧", "老地方", "我请", "请你", "说定了", "定了"];
export const INVITE = ["一起", "出来", "见面", "见个面", "约", "请你", "带你", "我请", "聚"];
export const TEASE = ["笑死", "你行", "切", "哼", "嘚瑟", "牛啊", "厉害啊", "就你"];
export const LAUGH = ["哈哈", "嘿嘿", "嘻嘻", "233", "hhh", "笑死"];
export const EMOJI_POS = [
  "😀", "😁", "😂", "🤣", "😊", "😍", "🥰", "😘", "😄", "😆",
  "😉", "🙂", "😋", "🤗", "😌",
];
export const EMOJI_NEG = ["😭", "😢", "😞", "😔", "😩", "😫", "😤", "😡", "🤬", "😰", "😥", "🙃"];
export const CURIOSITY = ["你呢", "你怎么样", "你那边", "你今天", "你最近", "你还好吗", "你还好吧"];
export const COMPLY = ["可以", "行", "好", "没问题", "听你的", "都听你的", "ok", "OK", "嗯嗯"];
export const REFUSAL = ["不去", "不要", "没空", "算了", "下次吧", "不想去", "改天吧", "不去了"];
export const MAYBE = ["看情况", "再说", "到时候", "不一定", "看看吧", "再说吧"];
export const APOLOGY_HER = ["对不起", "抱歉", "我错了", "是我不好", "不好意思"];
export const PRAISE = ["厉害", "牛", "棒", "优秀", "好强", "佩服", "羡慕", "强"];

// 复述时忽略的高频虚字：只有实词重合才算「接住了关键词」
export const STOPCHARS = "我你他她它的了是吗呢啊吧呀哦嗯好就都还也这那有个一不没很太";

// 回答是非/时间类问题时的肯定词（没有实词重合也能看出「她答了」）
export const AFFIRM = ["可以", "行", "好", "有", "没", "是", "对", "能", "去", "来", "嗯"];

export const YESNO_RE = /是不是|要不要|有没有|好不好|行不行|对不对|可以吗|行吗|是吗/;
export const WH_RE = /什么|怎么|为什么|哪|几点|多少|谁|多久/;

export interface HistItem {
  role: string;
  text?: string | null;
  ts?: number | null;
}

export interface Sig {
  her_count: number;
  my_count: number;
  double_text: number;
  latency_median_h: number | null;
  latency_last_h: number | null;
  positive: string[];
  negative: string[];
  plans: string[];
  disclose: string[];
  intimate: string[];
  withdraw: string[];
  withdraw_cur: boolean;
  questions: number;
  short_replies: number;
  horsemen: string[];
  has_history: boolean;
  my_last: string;
  responded: boolean;
  answered: boolean;
  quoted: boolean;
  asked_back: boolean;
  elaborated: boolean;
  repair: boolean;
  latency_ratio: number | null;
  cur_emoji: boolean;
  cur_exclaim: number;
  cur_core_len: number;
  // v3 语用层
  pos_cur: boolean;
  neg_cur: boolean;
  disclose_cur: boolean;
  intimate_cur: boolean;
  hedge: string[];
  intens: string[];
  time_future: string[];
  time_past: string[];
  plan_specific: boolean;
  plan_strong: boolean;
  invite: string[];
  tease: string[];
  laugh: string[];
  curiosity: string[];
  comply: boolean;
  refusal: string[];
  maybe: string[];
  apology_her: string[];
  praise: string[];
  yesno_q: boolean;
  wh_q: boolean;
  negation: number;
  self_focus: number;
  you_focus: number;
  emoji_pos: boolean;
  emoji_neg: boolean;
  ellipsis: boolean;
  topic_overlap: boolean;
  her_len_mean: number;
  lat_bucket: number;
}

function hits(text: string, words: string[]): string[] {
  return words.filter((w) => text.includes(w));
}

/** 去掉标点空白，只留「说了什么」。长度和复述都按这个算。 */
function core(text: string): string {
  return String(text ?? "").replace(/[\s，。！？!?~～,、…：:；;"'“”‘’()（）\[\]【】]/g, "");
}

function herLatencyHours(hist: HistItem[]): number[] {
  const out: number[] = [];
  let prev: HistItem | null = null;
  for (const h of hist) {
    const ts = h.ts;
    if (!ts) continue;
    if (prev && prev.role === "suggestion" && h.role === "her") {
      const gap = (ts - (prev.ts as number)) / 3600.0;
      if (gap >= 0) out.push(Math.round(gap * 100) / 100);
    }
    prev = { role: h.role, ts };
  }
  return out;
}

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

function countOf(text: string, ch: string): number {
  return text.split(ch).length - 1;
}

export function extract(hist: HistItem[] | null | undefined, current = ""): Sig {
  const h = [...(hist ?? [])];
  const hers = h.filter((x) => x.role === "her");
  const mine = h.filter((x) => x.role === "suggestion");

  const texts = hers.map((x) => String(x.text ?? ""));
  const joined = texts.join(" ");
  const cur = String(current ?? "");
  const curCore = core(cur);

  let doubleText = 0;
  let run = 0;
  for (const x of h) {
    if (x.role === "her") {
      run += 1;
      if (run === 2) doubleText += 1;
    } else {
      run = 0;
    }
  }

  const lat = herLatencyHours(h);
  const latMedian = lat.length ? Math.round(median(lat) * 100) / 100 : null;
  const latLast = lat.length ? lat[lat.length - 1] : null;

  const posHer = hits(joined + " " + cur, POSITIVE);
  const negHer = hits(joined + " " + cur, NEGATIVE);
  const plansHer = hits(joined + " " + cur, PLANS);
  const discloseHer = hits(joined + " " + cur, DISCLOSE);
  const intimateHer = hits(joined + " " + cur, INTIMATE);
  const withdrawHer = hits(joined, WITHDRAW);
  const questionsHer = [...texts, cur].filter((t) => QUESTION.test(t ?? ""));

  const horsemen: string[] = [];
  const groups: [string, string[] | null, string[]][] = [
    ["批评", CRITICISM, CRITICISM],
    ["轻蔑", null, CONTEMPT],
    ["防御", null, DEFENSIVE],
    ["冷战", null, STONEWALL],
  ];
  const target = joined + " " + cur;
  for (const [name, regexes, words] of groups) {
    const hit = regexes
      ? regexes.filter((p) => new RegExp(p).test(target))
      : hits(target, words);
    if (hit.length) horsemen.push(name);
  }

  // 短问句不算敷衍：「咋了」「在吗」两个字，但她是在问你，不是在冷淡
  const short = [...texts, cur].filter((t) => t && core(t).length <= 2 && !isQuestion(t));

  // ---- 回应度：她这条有没有「接住」你的话 ----
  const mineTexts = mine.map((x) => String(x.text ?? ""));
  const myLast = mineTexts.length ? mineTexts[mineTexts.length - 1] : "";
  const myCore = core(myLast);
  // 「都行」「随便」只有在短回复里才是撤退；「周六下午都行」是配合
  const withdrawCur =
    hits(cur, HARD_WITHDRAW).length > 0 ||
    (curCore.length <= 5 && hits(cur, WITHDRAW).length > 0);
  const withdrawAll = [...withdrawHer];
  if (withdrawCur) {
    for (const w of hits(cur, WITHDRAW)) {
      if (!withdrawAll.includes(w)) withdrawAll.push(w);
    }
  }

  const responded = Boolean(myLast) && curCore.length >= 2 && !withdrawCur;
  let shared = 0;
  for (const ch of new Set(curCore)) {
    if (myCore.includes(ch) && !STOPCHARS.includes(ch)) shared += 1;
  }
  const quoted = shared >= 2;
  const answered =
    responded && QUESTION.test(myLast) && (quoted || hits(curCore, AFFIRM).length > 0);
  const askedBack =
    isQuestion(cur) && (curCore.length >= 3 || hits(curCore, SOFT_Q).length > 0);
  const elaborated = curCore.length >= 10;
  const repair =
    hits(cur, REPAIR).length > 0 && (horsemen.length > 0 || withdrawHer.length > 0);

  const latRatio =
    latMedian && latLast !== null && latMedian > 0
      ? Math.round((latLast / latMedian) * 100) / 100
      : null;

  const curEmoji = /[\u{1F300}-\u{1FAFF}\u2600-\u27BF]|\[[^\]]{1,4}\]/u.test(cur);
  const curExclaim = (cur.match(/！/g)?.length ?? 0) + (cur.match(/!/g)?.length ?? 0);

  // ---- 语用层（v3）：她这句话的「形状」，不是字面内容 ----
  const posCur = hits(cur, POSITIVE).length > 0;
  const negCur = hits(cur, NEGATIVE).length > 0;
  const discloseCur = hits(cur, DISCLOSE).length > 0;
  const intimateCur = hits(cur, INTIMATE).length > 0;
  const hedge = hits(cur, HEDGE);
  const intens = hits(cur, INTENSIFY);
  const timeFuture = hits(cur, TIME_FUTURE);
  const timePast = hits(cur, TIME_PAST);
  const planSpecific = timeFuture.length > 0 && hits(cur, PLAN_ACTION).length > 0;
  // 「周六见吧，我订了位置」= 已定；「明天几点见？」= 还在问，强度不同
  const planStrong = hits(cur, STRONG_PLAN).length > 0;
  const invite = hits(cur, INVITE);
  const tease = hits(cur, TEASE);
  const laugh = hits(cur, LAUGH);
  const curiosity = hits(cur, CURIOSITY);
  const comply = curCore.length <= 6 && hits(curCore, COMPLY).length > 0;
  const refusal = hits(cur, REFUSAL);
  const maybe = hits(cur, MAYBE);
  const apologyHer = hits(cur, APOLOGY_HER);
  const praise = hits(cur, PRAISE);
  const yesnoQ = YESNO_RE.test(cur);
  const whQ = WH_RE.test(cur);
  const negation = (curCore.match(/[不没别未]/g) ?? []).length;
  const selfFocus = countOf(curCore, "我");
  const youFocus = countOf(curCore, "你");
  const emojiPos = EMOJI_POS.some((e) => cur.includes(e));
  const emojiNeg = EMOJI_NEG.some((e) => cur.includes(e));
  const ellipsis = cur.includes("……") || cur.includes("...") || cur.includes("。。");

  // 她还在讲同一件事：和她上一条共享 ≥2 个实词
  const herPrevCore = texts.length ? core(texts[texts.length - 1]) : "";
  let sharedHer = 0;
  for (const ch of new Set(curCore)) {
    if (herPrevCore.includes(ch) && !STOPCHARS.includes(ch)) sharedHer += 1;
  }
  const topicOverlap = sharedHer >= 2;

  const herLens = texts.map((t) => core(t).length);
  const herLenMean = herLens.length
    ? Math.floor(herLens.reduce((a, b) => a + b, 0) / herLens.length)
    : 0;

  let latBucket = 0;
  if (latRatio !== null) {
    if (latRatio >= 1.5) latBucket = 1;
    else if (latRatio <= 0.75) latBucket = -1;
  }

  return {
    her_count: hers.length,
    my_count: mine.length,
    double_text: doubleText,
    latency_median_h: latMedian,
    latency_last_h: latLast,
    positive: posHer,
    negative: negHer,
    plans: plansHer,
    disclose: discloseHer,
    intimate: intimateHer,
    withdraw: withdrawAll,
    withdraw_cur: withdrawCur,
    questions: questionsHer.length,
    short_replies: short.length,
    horsemen,
    has_history: h.length > 0,
    my_last: myLast,
    responded,
    answered,
    quoted,
    asked_back: askedBack,
    elaborated,
    repair,
    latency_ratio: latRatio,
    cur_emoji: curEmoji,
    cur_exclaim: curExclaim,
    cur_core_len: curCore.length,
    pos_cur: posCur,
    neg_cur: negCur,
    disclose_cur: discloseCur,
    intimate_cur: intimateCur,
    hedge,
    intens,
    time_future: timeFuture,
    time_past: timePast,
    plan_specific: planSpecific,
    plan_strong: planStrong,
    invite,
    tease,
    laugh,
    curiosity,
    comply,
    refusal,
    maybe,
    apology_her: apologyHer,
    praise,
    yesno_q: yesnoQ,
    wh_q: whQ,
    negation,
    self_focus: selfFocus,
    you_focus: youFocus,
    emoji_pos: emojiPos,
    emoji_neg: emojiNeg,
    ellipsis,
    topic_overlap: topicOverlap,
    her_len_mean: herLenMean,
    lat_bucket: latBucket,
  };
}

/** 把信号折成「证据族」。一族只投一次票。返回 [families, why]。 */
export function attractionVotes(sig: Sig, msgType: string): [Record<string, number>, string[]] {
  const fam: Record<string, number> = {};
  const why: string[] = [];
  const q = sig.latency_ratio;

  if (sig.plans.length || sig.plan_specific) {
    // 已经定下来的安排是强证据；只问「几点见」只是行程确认
    fam.plan = sig.plan_strong ? 6 : 4;
    const list = sig.plans.length ? sig.plans : sig.time_future;
    why.push(`她提到具体安排（${list.slice(0, 2).join("、")}）`);
  }
  const invest = sig.double_text >= 2 || sig.questions >= 2;
  if (invest) {
    fam.invest = 4;
    why.push("她在主动投入（连发/追问）");
  }
  if (sig.responded) {
    fam.replied = 2;
    why.push("她回话了");
  }
  if (sig.disclose.length || sig.intimate.length || sig.disclose_cur || sig.intimate_cur) {
    fam.disclose = 4;
    why.push("她讲了私事或用了亲昵说法");
  }
  if (sig.answered || sig.quoted || (q !== null && q <= 0.75)) {
    fam.quality = 3;
    why.push("她认真接住了你的话（答了问题/复述关键词/回得比平时快）");
  }
  if (sig.comply) {
    fam.comply = 4;
    why.push("她答应了（短句里的肯定）");
  }
  if (sig.curiosity.length) {
    fam.curiosity = 2;
    why.push("她反过来问你的情况");
  }
  if (sig.praise.length) {
    fam.praise = 2;
    why.push("她在夸你");
  }
  if (sig.apology_her.length) {
    fam.apology = 2;
    why.push("她在认错/道歉（愿意修复）");
  }

  if (sig.withdraw.length || sig.horsemen.length || sig.refusal.length) {
    fam.negative = -4;
    why.push("她关了话题、推掉了，或出现四骑士表达");
  }
  if (sig.short_replies >= 2 || (q !== null && q >= 1.5)) {
    fam.cold = -2;
    why.push("回应变短或变慢");
  }
  if (sig.maybe.length) {
    fam.maybe = -2;
    why.push("她在拖（看情况/再说）");
  }
  if (msgType === "E") {
    fam.closing = -2;
    why.push("这一条是收尾（E 型）");
  }

  return [fam, why];
}

/**
 * 她现在的温度：先看回应度，再看情绪浓度，最后扣冷淡分。
 * 返回 [等级, 理由, 回应分, 情绪分]。
 */
export function temperature(
  sig: Sig,
  msgType: string,
  currentText: string,
): [string, string[], number, number] {
  if (msgType === "N") return ["—", ["系统消息，不判温度"], 0, 0];

  const reasons: string[] = [];
  let resp = 0;
  let arousal = 0;
  let cool = 0;
  let warm = 0;

  if (sig.responded) {
    resp += 2;
    reasons.push("她接住了你的话");
  }
  if (sig.answered) {
    resp += 3;
    reasons.push("她答了你的问题");
  }
  if (sig.quoted) {
    resp += 3;
    reasons.push("她复述了你的关键词");
  }
  if (sig.asked_back) {
    resp += 2;
    reasons.push("她反问你");
  }
  if (sig.repair) {
    resp += 5;
    reasons.push("她在缓和刚才的冲突");
  }

  if (sig.comply) {
    warm += 3;
    reasons.push("她答应了");
  }
  if (sig.apology_her.length) {
    warm += 3;
    reasons.push("她在认错");
  }
  if (sig.praise.length) {
    warm += 2;
    reasons.push("她在夸你");
  }
  if (sig.curiosity.length) {
    warm += 2;
    reasons.push("她反过来问你的情况");
  }
  if (sig.disclose_cur) {
    warm += 2;
    reasons.push("她讲了点自己的事");
  }
  if (sig.intimate_cur) {
    warm += 3;
    reasons.push("她用了亲昵的说法");
  }

  if (sig.elaborated) {
    arousal += 2;
    reasons.push("这条说得比较长");
  }
  if (sig.pos_cur || sig.positive.length) {
    arousal += 3;
    reasons.push("有正向情绪");
  }
  if (sig.neg_cur) {
    arousal += 3;
    reasons.push("在表达负面情绪，倾向倾诉");
  }
  if (sig.cur_emoji) {
    arousal += 2;
    reasons.push("用了表情");
  }
  if (sig.cur_exclaim) {
    arousal += 2;
    reasons.push("有感叹号");
  }
  if (sig.intens.length) {
    arousal += 2;
    reasons.push(`有程度加强词（${sig.intens.slice(0, 2).join("、")}）`);
  }
  if (sig.laugh.length) {
    arousal += 2;
    reasons.push("在笑");
  }
  if (sig.tease.length) {
    arousal += 2;
    reasons.push("在调侃你");
  }

  if (sig.withdraw.length) {
    cool += 4;
    reasons.push("她在关话题");
  }
  // 冷淡：短回复扣分。但「是的 / 对啊 / 是」只有两个字，是**回答**不是冷淡。
  // 以前一刀切按长度扣 3 分（2*cool=6 → score 掉到 -6 → 凉），
  // 于是她答一句「是的」被显示成「凉」。
  const coreCur = (currentText ?? "").replace(/[，。！？、,.!?~～\s]/g, "");
  if (AFFIRM_WORDS.has(coreCur)) {
    if (sig.short_replies >= 2) {
      cool += 3;
      reasons.push("最近一直回得很短");
    } else {
      reasons.push("她在确认/回答，不算冷淡");
    }
  } else if (sig.short_replies >= 2 || sig.cur_core_len <= 2) {
    cool += 3;
    reasons.push("回复很短");
  }
  if ((sig.latency_ratio ?? 0) >= 2) {
    cool += 2;
    reasons.push("比她平时慢很多");
  }
  if (sig.refusal.length) {
    cool += 3;
    reasons.push("她推掉了");
  }
  if (sig.maybe.length) {
    cool += 1;
    reasons.push("她在拖（看情况/再说）");
  }
  if (sig.ellipsis) {
    cool += 1;
    reasons.push("用省略号收尾");
  }
  if (sig.negation >= 3) {
    cool += 2;
    reasons.push("否定词很密");
  }

  const score = resp + warm + arousal - 2 * cool;

  if ((cool >= 4 && resp <= 1) || score <= -6) return ["凉", reasons, resp, arousal];
  if (score >= 6 && cool <= 2) return ["热", reasons, resp, arousal];
  if (!reasons.length) reasons.push("信号中性");
  return ["温", reasons, resp, arousal];
}


// ---------------------------------------------------------------- 窗口聚合
// 画像要的是「她这个人」，不是「她这一句」。单条消息能看到的证据太少：
// 一条「我昨天去看展了」只能说明这一次她愿意暴露，说明不了她外向不外向。
// 这里把最近 n 条她的消息里的**词法证据**加总，历史级字段（延迟、连发、
// 撤退次数）仍用整段对话的统计。对应 server/fusion_signals.py。
export const CUR_KEYS = [
  "pos_cur", "neg_cur", "disclose_cur", "intimate_cur", "hedge", "intens",
  "time_future", "time_past", "plan_specific", "plan_strong", "invite",
  "tease", "laugh", "curiosity", "comply", "refusal", "maybe",
  "apology_her", "praise", "yesno_q", "wh_q", "negation",
  "emoji_pos", "emoji_neg", "ellipsis", "topic_overlap",
  "cur_emoji", "cur_exclaim", "cur_core_len",
] as const;

/** 把信号值折成一个数：命中的词表取条数，布尔取 0/1，其余按原值。 */
function foldValue(v: unknown): number {
  if (Array.isArray(v)) return v.length;
  if (typeof v === "boolean") return v ? 1 : 0;
  const n = typeof v === "number" ? v : Number(v ?? 0);
  return Number.isFinite(n) ? n : 0;
}

/** 把最近 n 条「她」的消息加当前这条的词法证据合起来。 */
export function aggregateWindow(
  hist: HistItem[] | null | undefined,
  sig: Sig,
  n = 6,
): Sig {
  const out = { ...sig } as Record<string, unknown>;
  for (const k of CUR_KEYS) out[k] = 0;
  const hers = (hist ?? []).filter((h) => h.role === "her").slice(-n);
  for (const h of hers) {
    const e = extract([], String(h.text ?? "")) as unknown as Record<string, unknown>;
    for (const k of CUR_KEYS) out[k] = (out[k] as number) + foldValue(e[k]);
  }
  const src = sig as unknown as Record<string, unknown>;
  for (const k of CUR_KEYS) out[k] = (out[k] as number) + foldValue(src[k]);
  if (!hers.length) return out as unknown as Sig;
  // 折算成「出现率 × 2」并封顶 3：profile() 的权重是按「单条消息命中 1–3 次」
  // 标定的，直接求和会让聊得越久分越满（实测中位数就顶到 100）。
  // ×2 的含义：这个特征在最近一半的消息里出现过，就当作她现在也带着。
  const denom = hers.length + 1;
  for (const k of CUR_KEYS) out[k] = Math.min(3, (2 * (out[k] as number)) / denom);
  return out as unknown as Sig;
}
