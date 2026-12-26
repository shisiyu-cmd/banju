import { readiness } from "./meet";
// 质量闸门与提示词出口。
// 规则原文在 ./rulebook（远程构建换成空壳，由服务端下发），这里原样转出去，
// 老的 `import { SYSTEM_RULES } from "./prompts"` 调用点都不用改。

export * from "./rulebook";

export const SYSTEM_STREAM_SUFFIX =
  "\n\n这次只输出那一句话本身：不要 JSON、不要「方法：」「话术：」前缀、不要解释、不要引号。";

export const BANNED_SCRIPTS = [
  "好的呢", "好哒", "有道理", "你说得对", "哈哈是吗",
  "那你觉得呢", "你怎么看", "要不要一起", "有空吗",
];
export const GENERIC = [
  "挺好的", "不错", "加油", "你可以的", "会好的", "没事的",
  "别难过", "我懂你", "抱抱", "理解你",
  // 3.44.13：评测台判为套路的这几句，闸门以前根本没拦（「多喝热水」能一路出到线上）
  "多喝热水", "早点休息", "早点睡", "注意身体", "好好休息", "照顾好自己",
  "别想太多", "想开点", "开心点", "顺其自然", "心疼你", "我理解你", "辛苦了", "你猜",
  "打工人", "搬砖", "社畜", "牛马",
];
export const WRITTEN = ["首先", "其次", "总之", "综上所述", "总而言之", "需要指出"];
// 空附和：接话但不推进，是「像客服」的第一特征
export const ECHO = /^(确实|也是|都这样|很正常|没办法|不容易|辛苦了|慢慢来|别想太多|理解理解)/;
// 客服腔：拖长的语气词、复读确认
export const KEFU = /的呢$|哦哦|嗯嗯|好哒|收到啦|哈尼/;

export const QUESTION = /[？?]$|吗[？?]?$|难道|不是.{0,6}吗|好不好|行不行|要不要|是不是|能不能|可不可以|怎么样|如何/;
export const APOLOGY = /我错|对不起|抱歉|原谅我|是我不对|我的错/;
export const TEMPLATE = /(你|你自己)?(挑|选|定)一个|哪个都行|看你(想|喜欢)|还是.{0,12}(定|挑|选)/;
export const BAD_PUNCT = /[。~～]|[！!].+[！!]/;
export const SELF_DOUBT = /我是不是|别嫌|嫌弃我/;

// 收场句：她只是答了个短句，不是要结束。除非判了凉，否则不许主动撤退。
export function wechatAdded(analysis: unknown): boolean {
  const ctx = (analysis as { context?: string[] | null } | null | undefined)?.context ?? [];
  return ctx.some((c) => String(c).includes("微信"));
}

// 「我过去找你」这类：还没加微信/还没见过面时属于抢跑。城市不在正则里写死——
// 以前这里带了一个具体城市，换个用户就判不出来。
export const TO_HER_RE = /我(现在|这就|马上|明天|周末)?(过去|过去找你|去找你|飞过去|到你那|去你那儿|去你那边|奔你)/;

export const MEET_RE = /见面|几点见|几点到|几点来|见一面|见个面|见你|出来坐坐|约你|约个|一起吃|碰个面|来玩|带你|接你|来找我|我去找你|过去找你|来我这|来我这边|过来玩|往你那边|去找你|到你那|奔你|飞过去|明天见|后天见|周末见|见吧|碰头/;

export function stageName(analysis: unknown): string | null {
  const st = (analysis as { stage?: { stage?: string; name?: string } | string | null } | null | undefined)?.stage;
  return (typeof st === "string" ? st : st?.stage ?? st?.name) ?? null;
}

function readinessOf(analysis: unknown): number {
  const a = (analysis ?? {}) as { text?: string | null; temp?: string | null; attract?: string | null; personaSig?: Record<string, unknown> | null; sig?: Record<string, unknown> | null };
  return readiness(a.text, a.personaSig ?? a.sig ?? {}, a.temp, a.attract);
}

export function sheAskedMeet(analysis: unknown): boolean {
  const text = (analysis as { text?: string | null } | null | undefined)?.text ?? "";
  return MEET_RE.test(text);
}

export function recentMeet(context: string[] | null | undefined, n = 6): boolean {
  const mine = (context ?? []).filter((c) => String(c).startsWith("我"));
  return mine.slice(-n).some((c) => MEET_RE.test(String(c)));
}

// 「已经约过一次了」的判据要比 MEET_RE 宽：MEET_RE 抓的是「见面 / 来找我」这类词，
// 漏掉了「那明晚食堂门口碰」这种最常见的约法（碰 单独不在表里，门口也不在）。
export const INVITE_PLAN =
  /(明晚|明天|后天|周末|今晚|待会|下班).{0,10}(见|碰|吃|来|去|门口|等你)|食堂门口|楼下等你|门口碰|见面|出来坐/;

export function recentInvite(context: string[] | null | undefined, n = 8): boolean {
  const mine = (context ?? []).filter((c) => String(c).startsWith("我"));
  return mine.slice(-n).some((c) => INVITE_PLAN.test(String(c)));
}

// 比 INVITE_PLAN 更宽：只要话里有「碰 / 等你 / 别迟到 / 我先到」就算在推约。
export const INVITE_CUE =
  /明晚|后天|周末|食堂门口|门口|碰头|碰|见面|见你|等你|别迟到|我先到|我提前|提前十分钟|到时候我找|我过去|我来了/;

// 她说过「我不敢 / 先不见」——这是硬约束，不是欲擒故纵。
// 陌陌上第一次见面，女生说「我不敢」是常态，再追问只会把人推走。
export const REFUSE_MEET =
  /我不敢|不太敢|不敢见|不敢去|有点怕|我害怕|害怕|不想见|先不见|别约|见面就算|不见了吧|再说吧.{0,4}见|缓一缓|还没准备好/;

export function herRefusedMeet(
  context: string[] | null | undefined,
  her?: string | null,
): boolean {
  if (REFUSE_MEET.test(String(her ?? ""))) return true;
  const hers = (context ?? []).filter((c) => String(c).startsWith("她"));
  return hers.slice(-10).some((c) => REFUSE_MEET.test(String(c)));
}

// 她拒绝见面之后，这一轮连「见面这件事」都不许再碰：地点、时间、等位、先到都算。
// 实测只拦 INVITE_CUE 不够——模型会写「我坐靠门那桌」「那我自己吃 你看着来」，
// 一个字都没提「见」，但整句还是把她按在食堂里。
export const MEET_TOPIC =
  /食堂|门口|桌|先到|提前|等你|等我|等着|接你|几点|六点|明晚|明天|后天|周末|过来|我过去|我坐|别迟到|约|吃饭|吃啥|吃点|外卖|尝|碗|饭点/;

/** 她说了不敢见之后，把我方约见面的旧计划从上下文里拿掉，否则模型顺着旧计划编。 */
export function stripInvites(context: string[] | null | undefined): string[] {
  return (context ?? []).filter(
    (c) => !(String(c).startsWith("我") && INVITE_CUE.test(String(c))),
  );
}

export function beforeWechat(analysis: unknown): boolean {
  const st = (analysis as { stage?: { stage?: string; name?: string } | string | null } | null | undefined)?.stage;
  const name = typeof st === "string" ? st : st?.stage ?? st?.name;
  return name === "初识" || name === "网聊" || name === "暧昧";
}

export const DETAIL_RE = /校区|学院|大学城|宿舍楼|宿舍|几号楼|具体地址|专业|学号/;

export function earlyDetail(analysis: unknown): boolean {
  const st = (analysis as { stage?: { stage?: string; name?: string } | string | null } | null | undefined)?.stage;
  const name = typeof st === "string" ? st : st?.stage ?? st?.name;
  return name === "初识" || name === "网聊";
}

export const WITHDRAW_SCRIPT = /那(我)?(也)?(就)?不(多说|打扰|聊了|烦)|行吧那|那算了|随你吧|你忙吧|我先不打扰/;
export const EMOJI = /[\u{1F300}-\u{1FAFF}\u2600-\u27BF]/u;

// 邀约动作。初识/网聊阶段出现这些词，就是抢跑——提示词写了也不管用，
// 模型照样会把「一起吃饭」写进第一句，所以在这里做硬拦截。
export const INVITE_RE =
  /一起|约你|约个|见面|见个面|见一面|出来|吃饭|喝杯|喝点|喝酒|咖啡|电影|有空|周末|明天见|后天见|来接你|带你|订了|订好/;

/**
 * 称呼越界：还没到能叫「宝贝 / 老婆」的阶段就别叫。
 * 初识 / 网聊 / 热络 都算早 —— 这三段里叫一声，对方只会觉得轻浮。
 */
const PET_NAME = /(宝贝|宝宝|亲爱的|老婆|媳妇|小可爱|心肝|乖乖)/;
export function petTooEarly(analysis?: { stage?: { stage?: string } | string | null } | null): boolean {
  const st = analysis?.stage;
  const name = typeof st === "string" ? st : st?.stage;
  return name === "初识" || name === "网聊" || name === "热络";
}

export function earlyStage(
  analysis?: { stage?: { stage?: string } | string | null } | null,
): boolean {
  const st = analysis?.stage;
  const name = typeof st === "string" ? st : st?.stage;
  return name === "初识" || name === "网聊";
}

export const EXAMPLE_SCRIPTS = [
  "笑成这样 捡到钱了",
  "刚忙完 手机一直响没顾上看",
  "十点老地方 我提前到",
  "知道个大概 具体没跟他们讲",
];

/** 字符集合 Jaccard 与最长公共子串，取大。 */
export function similar(a: string, b: string): number {
  const sa = new Set(a);
  const sb = new Set(b);
  let inter = 0;
  for (const c of sa) if (sb.has(c)) inter += 1;
  const jac = inter / Math.max(1, sa.size + sb.size - inter);

  let best = 0;
  let prev = new Array(b.length + 1).fill(0);
  for (let i = 1; i <= a.length; i++) {
    const cur = new Array(b.length + 1).fill(0);
    for (let j = 1; j <= b.length; j++) {
      if (a[i - 1] === b[j - 1]) {
        cur[j] = prev[j - 1] + 1;
        if (cur[j] > best) best = cur[j];
      }
    }
    prev = cur;
  }
  return Math.max(jac, best / Math.max(1, Math.min(a.length, b.length)));
}

/** 返回不合格的理由，null 表示通过。 */
/**
 * 把人话「洗」一遍再送闸门。
 *
 * 为什么需要：模型（尤其 OpenCode 那类编码模型）经常在句尾补个句号，
 * 或者写「真的吗！！」。这些一字之差会让闸门的「标点」规则直接毙掉
 * 一条本来能用的话 —— 该修的是标点，不是把话扔掉。
 *
 * 只在**不影响语气**的范围内动：去句尾标点、多个感叹号并成一个、
 * 去掉包裹的引号。语义一个字不改。
 */
/** 话术长度硬上限（字）：提示词按她的字数算 cap，但任何情况下都不越过它。 */
export const SCRIPT_MAX = 30;

/** 反问型窄门的字数上限：多给 5 个字，够说完「想让我改天，还是现在过去」。 */
export const ASK_CAP = 30;

/**
 * 允许「给两个选项」的问句的那几个阶段：网聊（约时间）、线下、收尾、亲密升级、冲突。
 * 初识/搭讪不在此列——那时候抛二选一就是抢跑。
 */
export const ASK_STAGES = ["online", "offline", "close", "td", "conflict"];

/** 骨架本身就是二选一/反问（带问号或「还是/要不」）才走窄门。 */
export const ASK_SKELETON = /[？?]|还是|要不|行不行|好不好/;

/** 窄门只认「给两个选项」：句子里必须有 还是/要不。 */
export const ASK_OK = /还是|要不/;

/** 问感受、求认同、开放式提问：窄门也不放。 */
export const ASK_BAN = /吗[？?]?$|难道|怎么样|如何|为什么|是不是|能不能|好不好|行不行|可不可以/;

/**
 * 这一轮要不要开反问窄门。
 *
 * 导师最有效的几句都是「给两个选项」：「那你是想让我改天，还是想让我现在过去」。
 * 一句问号都没有的规则会把这类话全部毙掉，但放开又会满地问句。
 * 所以只在阶段够近（线下/亲密升级/冲突）、且命中的骨架本来就是二选一时放一个问号。
 */
export function askable(
  hits: { stage?: string | null; skeletons?: (string | null | undefined)[] | null }[] | null | undefined,
): boolean {
  return (hits ?? []).some(
    (h) =>
      ASK_STAGES.includes(String(h?.stage ?? "").trim()) &&
      (h?.skeletons ?? []).some((x) => ASK_SKELETON.test(String(x ?? ""))),
  );
}

/**
 * 极短消息（她只回「嗯」「在呢」）的字数下限。
 * 原来压到 8 字，模型写到一半就被切断（实测「顺路带杯咖啡你方」）；
 * 抬到 14 之后又反过来：两字的「小心」也给 14 字额度，写出来像解释。
 * 陌陌 112 轮真实语料：她 1–3 字 → 我 9 字、5 字 → 9 字、8 字 → 11 字。
 * 所以下限收到 12，短的一侧用 n+6 封顶（见 scriptCap）。
 */
export const CAP_FLOOR = 12;

/** 反问（给两个选项）的下限：16 字刚够写「那A还是B 你挑一个」。 */
export const ASK_FLOOR = 16;

/**
 * 按她这条的字数算上限；allowAsk 时下限 ASK_FLOOR、上限 40。
 * 短消息不翻倍：min(n*2, n+6) —— 两字给 12、八字给 14、十三字给 19。
 */
export function scriptCap(herChars: number, allowAsk = false): number {
  const n = Number.isFinite(herChars) ? Math.max(0, herChars) : 0;
  if (allowAsk) return Math.min(ASK_CAP, Math.max(ASK_FLOOR, n * 2));
  return Math.min(SCRIPT_MAX, Math.max(CAP_FLOOR, Math.min(n * 2, n + 6)));
}

/** 超长时尽量在标点处收尾，避免切出半个词。 */
function cutToLimit(s: string, max: number): string {
  const chars = [...s];
  if (chars.length <= max) return s;
  const head = chars.slice(0, max).join("");
  const m = head.match(/^[\s\S]*[，,、；;：:。！!？?… ]/u);
  const body = m && [...m[0]].length >= 6 ? m[0] : head;
  return body.replace(/[，,、；;：:。！!？?…\s]+$/u, "");
}

export function sanitizeScript(script: string, max = SCRIPT_MAX): string {
  let s = cutToLimit((script ?? "").trim(), max);
  // 整句被引号包起来：去掉
  s = s.replace(/^[「『"'“”']+/, "").replace(/[」』"'“”']+$/, "").trim();
  // 多个感叹号并成一个
  s = s.replace(/[！!]{2,}/g, "！");
  // 句尾的中英文句号、逗号、顿号、波浪号：微信里没人这么写
  s = s.replace(/[。．.，,、~～]+$/g, "").trim();
  // 结尾的感叹号超过一个也收掉（上面已合并，这里兜底空格分隔的情况）
  s = s.replace(/\s+$/g, "");
  return s;
}

export interface GateOptions {
  /** 反问窄门：允许一个问号（只放二选一，问感受/把球踢回去的照样拦）。 */
  allowAsk?: boolean;
  /** 这一轮的字数上限；默认 SCRIPT_MAX。 */
  cap?: number;
}

export function isBad(
  script: string,
  analysis?: { message_function?: string | null; temp?: string | null; stage?: { stage?: string } | string | null } | null,
  allowApology = false,
  opts: GateOptions = {},
): string | null {
  const s = (script ?? "").trim();
  const cap = opts.cap ?? SCRIPT_MAX;
  if (!s) return "空";
  if (s.length > cap) return "太长";
  if (QUESTION.test(s)) {
    if (!opts.allowAsk) return "问句";
    const marks = (s.match(/[？?]/g) ?? []).length;
    // 窄门只放「给两个选项」：必须带 还是/要不，且只有一个问号、不问感受
    if (marks > 1 || !ASK_OK.test(s) || ASK_BAN.test(s)) return "问句";
  }
  if (BAD_PUNCT.test(s)) return "标点";
  if (EMOJI.test(s)) return "emoji";
  if (GENERIC.some((w) => s.includes(w))) return "空泛评价";
  if (ECHO.test(s)) return "空附和";
  if (KEFU.test(s)) return "客服腔";
  if (WRITTEN.some((w) => s.includes(w))) return "书面语";
  if (BANNED_SCRIPTS.some((w) => s.includes(w))) return "套话";
  if (TEMPLATE.test(s)) return "模板句";
  if (SELF_DOUBT.test(s)) return "贬低自己";
  if (WITHDRAW_SCRIPT.test(s) && analysis?.temp !== "凉") return "像在收场";
  if (earlyDetail(analysis) && DETAIL_RE.test(s)) return "阶段太早，别报太细";
  if (petTooEarly(analysis as never) && PET_NAME.test(s)) return "称呼太早";
  if (earlyStage(analysis) && !wechatAdded(analysis) && !sheAskedMeet(analysis) && readinessOf(analysis) < 2 && INVITE_RE.test(s)) return "阶段太早，别邀约";

  const correcting = analysis?.message_function === "correction" || allowApology;
  if (!correcting && APOLOGY.test(s)) return "道歉";
  if (EXAMPLE_SCRIPTS.some((ex) => similar(s, ex) >= 0.85)) return "抄例子";
  return null;
}

// ---- 「别做」硬闸 ---------------------------------------------------------
/**
 * 导师规则的 avoid 原本只是提示词里的一行软约束，模型照样会踩。
 * 这里把 avoid 里能判定的部分做成硬闸：命中就退回重写（复用 generate 的三轮重试）。
 *
 * 判定来源只有两种，宁缺毋滥：
 *  1) avoid 里用「」/引号括起来的原话 —— 直接看输出里有没有这句；
 *  2) 几条高频语义（问什么时候/追问理由/表白/道歉/收场），avoid 提到这条才启用。
 * 判不出来的（「别显得太急」这种）不拦，只靠提示词。
 */
const QUOTED_AVOID = /[「『“"]([^」』”"]{2,20})[」』”"]/g;

const AVOID_RULES: { label: string; needs: RegExp; hit: RegExp }[] = [
  { label: "问什么时候", needs: /什么时候|哪天|几号/, hit: /什么时候|哪天|几号|哪一天/ },
  { label: "追问理由", needs: /理由|原因|追问/, hit: /为什么|怎么了|究竟|到底/ },
  { label: "表白", needs: /表白|说清楚|算什么|关系/, hit: /我喜欢你|做我女朋友|算什么|我们是什么关系/ },
  { label: "道歉", needs: /道歉|认错|服软/, hit: /对不起|抱歉|我错了/ },
  { label: "收场", needs: /收场|算了|不打扰|撤/, hit: /那算了|行吧那|随你吧|不打扰你?了|我先不聊了/ },
];

export function avoidHit(
  script: string,
  avoids: (string | null | undefined)[] | null | undefined,
): string {
  const s = (script ?? "").trim();
  if (!s) return "";
  for (const raw of avoids ?? []) {
    const a = String(raw ?? "").trim();
    if (!a) continue;
    // 1) 引号里的原话
    const re = new RegExp(QUOTED_AVOID.source, "g");
    let m: RegExpExecArray | null;
    while ((m = re.exec(a))) {
      const lit = (m[1] ?? "").trim();
      if (lit.length >= 2 && s.includes(lit)) return lit;
    }
    // 2) 语义规则：avoid 提到了这一类，才启用对应判定
    for (const r of AVOID_RULES) {
      if (r.needs.test(a) && r.hit.test(s)) return r.label;
    }
  }
  return "";
}

/** 这一轮的 avoid 全集：先看本轮动作，再看命中的导师规则。 */
export function collectAvoids(
  selected:
    | {
        move?: { avoid?: string | null } | null;
        mentor?: { avoid?: string | null }[] | null;
      }
    | null
    | undefined,
): string[] {
  const out: string[] = [];
  const mv = (selected?.move?.avoid ?? "").trim();
  if (mv) out.push(mv);
  for (const m of selected?.mentor ?? []) {
    const no = String(m?.avoid ?? "").trim();
    if (no) out.push(no);
  }
  return out;
}

// ---- 时间感知 -------------------------------------------------------------
// 模型不知道现在几点：晚上十点让它写「刚下课」，用户一眼就看出是机器。
const PERIODS: [number, number, string, string, string[]][] = [
  [0, 6, "凌晨", "这个点她基本睡了，别发消息也别提白天的事", ["上课", "下课", "上班", "开会", "早八", "放学", "午饭"]],
  [6, 9, "早上", "刚醒不久，别提晚安", ["晚安", "睡了", "熬夜", "夜宵"]],
  [9, 12, "上午", "正常白天节奏", ["晚安", "睡了", "夜宵"]],
  [12, 14, "中午", "饭点前后", ["晚安", "睡了", "早八"]],
  [14, 18, "下午", "下午的节奏", ["晚安", "睡了", "早八", "早饭"]],
  [18, 21, "晚上", "下班后的时间", ["早八", "刚起床", "早饭"]],
  [21, 23, "夜里", "这个点已经在家了，别提上课下班这类白天的事", ["上课", "下课", "上班", "开会", "早八", "放学", "课", "刚散", "上完"]],
  [23, 24, "深夜", "这个点她大概率在家或准备睡，说话要短要轻", ["上课", "下课", "上班", "开会", "早八", "放学", "课", "刚散", "上完"]],
];

function periodOf(now = new Date()) {
  const h = now.getHours();
  for (const row of PERIODS) if (h >= row[0] && h < row[1]) return row;
  return null;
}

/** 「现在几点 + 这个点不该说什么」 */
export function timeBlock(now = new Date()): string {
  const p = periodOf(now);
  if (!p) return "";
  const hh = String(now.getHours()).padStart(2, "0");
  const mm = String(now.getMinutes()).padStart(2, "0");
  return `现在 ${hh}:${mm}（${p[2]}）。${p[3]}。`;
}

/** 这句话和当前钟点打架吗？打架返回那个词。 */
export function timeConflict(script: string, now = new Date()): string {
  const p = periodOf(now);
  if (!p) return "";
  for (const w of p[4]) if ((script || "").includes(w)) return w;
  return "";
}
