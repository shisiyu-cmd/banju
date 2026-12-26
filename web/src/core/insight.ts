// 洞察层（L2 + L6）：把判断结果翻成两句人话 ——
//   「她其实在说什么」（subtext）和「你这一步该干什么」（move），
//   再加 1–2 条「千万别这么回」（avoid）。
//
// 为什么不直接塞进 analyze()：那份输出和 Python 内核逐字段对拍（parity 51260 字段），
// 改结构就过不了对拍。所以这层是新增的派生层：纯规则、确定性、只读判断结果。
//
// 底线：宁可少说，不要瞎说。潜台词只在 subtext.detect 命中时才写，
// 没命中就只给「按阶段该干什么」，不硬编一个揣测。

import { detect, MOVES } from "./subtext";
import { clarifyAsk, Q_CTX, Q_MET, Q_TIME, Q_TABOO } from "./clarify";

export interface AvoidItem {
  /** 反面示例（真的会被这么回） */
  text: string;
  /** 为什么不行 */
  why: string;
}

export interface Insight {
  /** 她真正在说什么，≤20 字；判不出来就是空串 */
  subtext: string;
  /** 潜台词类型（protest / fake_ok / indiff / bait / soft_no），没有就空 */
  kind: string;
  /** 16 类精准细分意图（L2 全息诊断输出） */
  intent?: string;
  /** 博弈高位 */
  power?: string;
  /** 长程走势 */
  trend?: string;
  /** 回复时机 */
  window?: string;
  /** 5.0 法医级研判置信度（高 / 中 / 需补信息） */
  confidence?: "高" | "中" | "需补信息";
  /** 1-2 条直接引用原文或时间间隔的硬依据 */
  evidence?: string[];
  /** 信息不足时的 1 句补齐提示 */
  missing?: string;
  /** 单边视角标记（仅记录了她方发言、缺我方上文） */
  unilateral?: boolean;
  /** 回复间隔标签（如 秒回(1分钟内) / 轮回(14小时)） */
  reply_gap?: string;
  /** 这一步该干什么（一句） */
  move: string;
  /** 可精准回调的前文伏笔/个人线索 */
  hooks?: string[];
  /** 已读上下文句数与召回记忆数 */
  context_depth?: number;
  memory_depth?: number;
  /** 下两步预案：她若顺接 / 她若冷掉 */
  if_warm?: string;
  if_cold?: string;
  /** 千万别这么回 */
  avoid: AvoidItem[];
  /** 信息不够时该问的那一句（L5），没有就 null */
  ask: string | null;
  /** ask 对应的选项（点了就把答案当成事实记下来） */
  askOptions: string[];
}

interface AnalysisLike {
  text?: string | null;
  type?: string | null;
  temp?: string | null;
  attract?: string | null;
  stop_contact?: boolean;
  reply?: { should?: boolean; label?: string; reason?: string } | null;
  stage?: { stage?: string } | string | null;
  context?: string[] | null;
  cautions?: string[] | null;
  early?: boolean;
}

function stageOf(a: AnalysisLike): string {
  const st = a.stage;
  if (typeof st === "string") return st;
  const o = st as { stage?: string } | null | undefined;
  return String(o?.stage ?? "");
}

function coldOf(a: AnalysisLike): boolean {
  const t = String(a.temp ?? "");
  return t === "冷" || t === "降温" || a.stop_contact === true;
}

function warmOf(a: AnalysisLike): boolean {
  const t = String(a.temp ?? "");
  return t === "热" || t === "升温";
}

/**
 * 字面信号：她说的这几句本身就带意思，不用靠模型猜（确定性规则）。
 * 只放「几乎不会误判」的收尾/推让/短答/抛球，命中就优先于兜底句。
 */
const LITERAL_CUES: Array<{ re: RegExp; kind: string; subtext: string; move: string }> = [
  {
    re: /你忙吧|你忙你的|你先忙|先忙你的|不打扰|那算了|我先睡|我睡了|先睡啦/,
    kind: "protest",
    subtext: "嘴上让你忙，其实在看你留不留",
    move: "别真走：接一句具体的，让她知道你还在",
  },
  {
    // 「算了 / 不说了 / 说了也没用」不是收尾，是说到一半收回去。
    // 不加锚点：整句里出现就算（单纯「算了」已经被 subtext 的 FAKE_OK 认走）。
    re: /不说了|说了也没用|说了也白说|懒得说|不想说|算了不说/,
    kind: "protest",
    subtext: "她说到一半收回去了，是觉得说了也没用",
    move: "别追问，先把那句「没用」接过来，说你在听",
  },
  {
    re: /随便|都行|看你|随你|无所谓/,
    kind: "indiff",
    subtext: "她把选择推给你了",
    move: "你直接给一个决定，别反问她想要什么",
  },
  {
    re: /^(哦|嗯|嗯嗯|好吧|行吧|呵呵|哈哈|是嘛)[。.!！~]*$/,
    kind: "short",
    subtext: "话一下变短了，她在收",
    move: "别追问为什么，换一件有画面的小事说",
  },
  {
    re: /真的假的|你猜|你信不信|你说呢|是吗[？?]?$/,
    kind: "bait",
    subtext: "她在抛球，想听你多说两句",
    move: "接住球，给一个有画面的小答案",
  },
];

function literalCue(text: string) {
  const t = String(text ?? "").trim().replace(/^她[：:]\s*/, "");
  for (const c of LITERAL_CUES) if (c.re.test(t)) return c;
  return null;
}

/** 没命中潜台词时的兜底：从温度/阶段/语气里找一句最贴的。只写有把握的。 */
function fallbackSubtext(a: AnalysisLike): string {
  if (a.reply?.should === false) return "她这轮不想聊，别硬接";
  if (coldOf(a)) return "她在往外退，追上去只会更冷";
  if (warmOf(a) && String(a.attract ?? "") === "高") return "她在等你说点具体的";
  const st = stageOf(a);
  if (st === "暧昧" || st === "约会") return "她在看你会不会把话落到地上";
  if (st === "初识") return "她在掂量要不要继续聊";
  if (st === "网聊") return "她在看你有没有在听她说的事";
  if (st === "关系") return "她在确认你还在不在";
  // 阶段说不清的时候也得给一句：卡片上留白，比说错更像出了 bug
  if (String(a.temp ?? "") === "冷") return "她回得慢，不是在忙，是在等你说点她愿意接的";
  return "她在分享，不是在跟你要建议";
}

function fallbackMove(a: AnalysisLike): string {
  const st = stageOf(a);
  if (a.reply?.should === false) return "这一步先不回，等她再开口";
  if (coldOf(a)) return "把话变短、变轻，只接她最后半句，别推进";
  if (st === "暧昧" || st === "约会") return "往前推半步：定一件具体的事（什么时候、做什么）";
  if (st === "初识") return "把话题落在她刚说的那件具体的事上，别打听她";
  return "先接住她这句话里的情绪，再给一个具体细节";
}

/** 按类型/阶段给 1–2 条「千万别这么回」。挑的是真会出现、且会掉分的那几句。 */
function avoidOf(a: AnalysisLike, kind: string, refused: boolean, herText = ""): AvoidItem[] {
  const out: AvoidItem[] = [];
  if (refused) {
    out.push({
      text: "那明天我先过去，到了给你发消息",
      why: "她说过不敢见面，再提时间地点等于继续逼",
    });
  }
  if (kind === "protest") {
    out.push({ text: "好，那你先忙", why: "她嘴上放你走，这句等于真的走了" });
    out.push({ text: "你是不是生气了", why: "把她的台阶拆了，还要她解释情绪" });
  } else if (kind === "fake_ok") {
    out.push({ text: "那你到底怎么了", why: "她说没事是有事，追问等于承认没听懂" });
  } else if (kind === "indiff") {
    out.push({ text: "你想吃什么呀，都行", why: "她说随便是在看你有没有主意" });
  } else if (kind === "bait") {
    out.push({ text: "在忙", why: "她在找由头开始聊，这两个字把天聊死" });
  } else if (kind === "soft_no") {
    out.push({ text: "那什么时候有空呀", why: "她已经把见面推走了，再问就是追着要答案" });
  } else if (/见面|出来|一起|吃个饭|吃顿饭|约|见一面/.test(herText)) {
    // 反例要贴着她提的那件事：她说看电影，反面就该是「看什么」；她说吃饭，就是「吃什么」。
    const what = /电影|看|票/.test(herText) ? "看什么" : /吃|饭|餐厅/.test(herText) ? "吃什么" : "去哪儿";
    out.push({ text: `那你想${what}？我都行`, why: "她已经把话说到见面，你反手把决定权推回去" });
    out.push({ text: "最近有点忙，改天吧", why: "她主动开口，这一推她基本不会再提第二次" });
  } else if (kind === "short") {
    out.push({ text: "你怎么了？是不是我说错话了", why: "她只是答得短，这一问就把气氛压住了" });
    out.push({ text: "那我不打扰你了", why: "她没说要走，你先把话说死" });
  } else if (coldOf(a)) {
    out.push({ text: "你怎么了？是不是我说错话了", why: "冷的时候追问，只会更冷" });
    out.push({ text: "那我不打扰你了", why: "看着体贴，其实是在收场" });
  } else if (String(a.early ? "early" : "") || stageOf(a) === "初识") {
    out.push({ text: "你哪个学校的呀，住几号楼", why: "刚认识就问这些，像查户口" });
  } else {
    out.push({ text: "那你早点休息吧", why: "她只是答了句短的，这句像在收场" });
  }
  return out.slice(0, 2);
}

const Q_ACK_CTX = "前面刚聊到哪一步？（点一下按语境重判）";
const AMBIG_ACK_RE = /^(?:嗯嗯+|恩恩+|好的|好哒|好呀|好滴|嗯哼|嗯|哦哦|好|行)[。.!！~～\s]*$/;
const WARM_CTX_RE = /(?:周末|今晚|明晚|几点|出来|见面|一起|吃|喝|约好|挺开心|开心|哈哈|期待|喜欢|想你|？|\?)/;

function optionsFor(ask: string | null): string[] {
  if (!ask) return [];
  if (ask === Q_ACK_CTX) return ["刚约好/她挺开心", "刚说晚安/去忙了", "她一直很敷衍", "刚聊日常气氛一般"];
  if (ask === Q_MET) return ["我们见过面了", "我们还没见过"];
  if (ask === Q_TIME) return ["刚认识没几天", "聊了一两个月", "认识很久了"];
  if (ask === Q_TABOO) return ["没什么忌口", "她不吃辣"];
  if (ask === Q_CTX) return [];
  return [];
}

export interface InsightInput {
  text: string;
  analysis: AnalysisLike;
  context?: string[] | null;
  routed?: { intent?: string | null } | null;
  /** 关系档案里的阶段/雷区（clarify 用） */
  mem?: { stage?: string | null; taboo?: string | null; count?: number } | null;
  refused?: boolean;
}

export function insightOf(input: InsightInput): Insight {
  const a = input.analysis ?? {};
  const history = (input.context ?? []).slice(-6);
  const herText = String(a.text ?? input.text ?? "").trim();
  const realHistory = history.filter((h) => h.trim() && h.trim() !== herText && h.trim() !== `她：${herText}`);
  const isAmbigAck = AMBIG_ACK_RE.test(herText.replace(/^她[：:]\s*/, ""));

  const hit = detect(herText, history, { temp: a.temp ?? null });
  // 判断已经说「这轮不该回」时，以那个结论为准：别再拿字面信号编潜台词。
  const cue = hit || a.reply?.should === false ? null : literalCue(herText);
  const kind = hit?.kind ?? cue?.kind ?? "";
  const mv = hit && kind ? MOVES[kind] : null;

  let subtext = (hit ? hit.label : cue ? cue.subtext : fallbackSubtext(a)).slice(0, 24);
  let move = mv ? mv.do : cue ? cue.move : fallbackMove(a);
  const avoid = avoidOf(a, kind, input.refused === true, herText);

  const mem = input.mem ?? {};
  const ctxLen = Math.max(realHistory.length, Math.max(0, (Number(mem.count ?? 0) || 0) - 1));
  let ask = clarifyAsk(
    { reply: a.reply ?? null, temp: a.temp ?? null, attract: a.attract ?? null, text: String(a.text ?? "") },
    input.routed ?? null,
    mem,
    ctxLen,
  );

  if (isAmbigAck && a.reply?.should !== false) {
    if (realHistory.length === 0) {
      subtext = "这句看上文：可能是开心答应，也可能是收尾";
      move = "先点下方选一下上文语境，判准了再决定回不回";
      ask = Q_ACK_CTX;
    } else if (WARM_CTX_RE.test(realHistory.join(" "))) {
      subtext = "结合上文她在开心顺着你，不是冷场";
      move = "趁气氛好直接落一个小细节或自然接下去";
    }
  }

  return { subtext, kind, move, avoid, ask, askOptions: optionsFor(ask) };
}
