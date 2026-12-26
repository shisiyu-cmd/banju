// 性格画像 + 推进阻力（ASD）识别。对应 `server/fusion_persona.py`。
//
// 画像分两层：
//   1. 五维（外向 / 宜人 / 神经质 / 开放 / 尽责）—— 决定「话多话少、能不能顶、要不要先接情绪」
//   2. 关系层（依恋焦虑 / 依恋回避 / 直接度 / 主动度 / 幽默 / 情绪外放 /
//      边界敏感 / 节奏 / 需要带领）—— 决定「这一句具体怎么说」
//
// 所有维度都是 0–100 的连续分，不是标签。标签会把「有点回避」和「极度回避」
// 压成同一个词，而这两者该说的话不一样。
//
// 推进阻力按「成本」处理，不按「防线」处理：她真正在意的是
// 我怎么看自己 / 别人怎么看我 / 他是不是只要这个。

import type { Sig } from "./signals";

export const ASD_MARKERS = [
  "太快", "才认识", "刚认识", "不太熟", "不太好吧", "不合适", "下次吧",
  "别这样", "慢慢来", "再等等", "我朋友在", "我妈在", "改天吧",
];

const SOFT_NO = ["再说", "看情况", "不一定", "看看吧", "到时候", "改天"];

export const COST_SELF = "我怎么看自己";
export const COST_SOCIAL = "别人怎么看我";
export const COST_RISK = "他是不是只要这个";

export const COST_WORDS: Record<string, string[]> = {
  [COST_SELF]: ["随便", "那种人", "第一次", "太快", "不太好吧", "不合适"],
  [COST_SOCIAL]: ["朋友", "同事", "我妈", "家里", "别人", "被看到"],
  [COST_RISK]: ["只要", "是不是想", "玩", "认真的", "以后", "负责"],
};

// 哪一项成本更具体，就按哪一项打。SELF 里的词最泛（「不太好吧」谁都会说），
// 所以放最后：她说「我朋友就在旁边」时，该按社会评价成本处理，不是自我形象。
const COST_ORDER = [COST_SOCIAL, COST_RISK, COST_SELF];

/** 关系风险类的试探（「你是不是只想……」），不走推进意图也要接住 */
const RISK_TEST = /是不是|只想|真的|认真|图什么/;

export interface Persona {
  e: number; a: number; n: number; o: number; c: number;
  anx: number; avo: number; dir: number; ini: number; hum: number;
  exp: number; bnd: number; pac: number; dep: number;
}

// 信号里既有布尔、计数，也有命中的词表（数组）——统一成一个数。
const num = (sig: Partial<Sig>, key: keyof Sig): number => {
  const v = (sig as Record<string, unknown>)[key as string];
  if (Array.isArray(v)) return v.length;
  if (typeof v === "boolean") return v ? 1 : 0;
  const n = typeof v === "number" ? v : Number(v ?? 0);
  return Number.isFinite(n) ? n : 0;
};

/** 把任意原始分压到 0–100。上限截断，不保留小数。 */
const sat = (v: number): number => Math.max(0, Math.min(100, Math.round(v)));

// 原始分 → 百分位。原始分是「证据加权的绝对量」，不同维度量纲差十几倍
// （e 满量程 60，bnd 满量程 12），直接当 0–100 用会让一半维度永远贴地板。
// 这里用真实语料（data/runtime/workbench.db，1234 个采样点）的分布做经验 CDF：
// 50 分 = 这个人在真实聊天里的中位数，80 分 = 前 20%。与 server/fusion_persona.py 一致。
const PCT = [10, 25, 50, 75, 90, 97];
const CDF: Record<string, number[]> = {
  e: [0, 6, 19, 37, 45, 73],
  a: [32, 32, 32, 41, 42, 62],
  n: [1, 3, 6, 11, 17, 29],
  o: [0, 0, 0, 0, 5, 15],
  c: [0, 0, 0, 0, 0, 17],
  anx: [1, 2, 4, 5, 10, 18],
  avo: [2, 3, 5, 6, 9, 14],
  dir: [14, 18, 18, 18, 18, 31],
  ini: [15, 16, 19, 22, 32, 39],
  hum: [0, 3, 6, 10, 11, 25],
  exp: [0, 5, 11, 18, 24, 31],
  bnd: [0, 0, 0, 1, 5, 11],
  pac: [46, 47, 48, 49, 60, 61],
  dep: [28, 28, 28, 31, 34, 38],
};

function pct(v: number, key: string): number {
  const xs = CDF[key];
  if (!xs) return sat(v);
  if (v <= xs[0]) return xs[0] ? sat((PCT[0] * v) / xs[0]) : 5;
  if (v >= xs[xs.length - 1]) return Math.min(99, PCT[PCT.length - 1] + Math.round((v - xs[xs.length - 1]) * 1.5));
  for (let i = 0; i < xs.length - 1; i += 1) {
    const a = xs[i];
    const b = xs[i + 1];
    if (a <= v && v <= b) {
      if (b === a) return PCT[i + 1];
      return Math.round(PCT[i] + ((v - a) * (PCT[i + 1] - PCT[i])) / (b - a));
    }
  }
  return 50;
}

export function profile(sig: Partial<Sig> | null | undefined): Persona {
  const s = sig ?? {};
  const n = (k: keyof Sig) => num(s, k);

  const emoji = n("cur_emoji"), excl = n("cur_exclaim"), laugh = n("laugh");
  const coreLen = n("cur_core_len");
  const comply = n("comply"), praise = n("praise"), apology = n("apology_her");
  const refusal = n("refusal"), neg = n("neg_cur"), negation = n("negation");
  const hedge = n("hedge"), questions = n("questions"), short = n("short_replies");
  const withdraw = n("withdraw"), latency = n("latency_median_h");
  const plan = n("plan_specific"), future = n("time_future"), answered = n("answered");
  const tease = n("tease"), curiosity = n("curiosity"), disclose = n("disclose_cur");
  const invite = n("invite"), intens = n("intens"), maybe = n("maybe");

  const e = sat(emoji * 28 + excl * 22 + laugh * 24 + (coreLen - 6) * 3.2);
  const a = sat(32 + comply * 30 + praise * 26 + apology * 24 - refusal * 26);
  const ne = sat(neg * 34 + negation * 9 + hedge * 7 + questions * 6);
  const o = sat(tease * 30 + curiosity * 22 + disclose * 18 + laugh * 12);
  const c = sat(plan * 42 + future * 18 + answered * 14);

  const anx = sat(neg * 24 + questions * 10 + withdraw * 14 + (short >= 2 ? 16 : 0)
    + answered * 10 + intens * 8);
  const avo = sat(withdraw * 22 + short * 9 + (latency >= 6 ? 26 : 0) + hedge * 8
    + refusal * 20 + maybe * 8);
  const dir = sat(18 + answered * 26 + plan * 30 + future * 14 - hedge * 14 - maybe * 10);
  const ini = sat(14 + questions * 14 + invite * 26 + (coreLen > 12 ? 16 : 0)
    + future * 10 + disclose * 8);
  const hum = sat(tease * 34 + laugh * 26 + emoji * 10);
  const exp = sat(excl * 20 + emoji * 18 + intens * 16 + neg * 20 + n("pos_cur") * 8);
  const bnd = sat(withdraw * 24 + refusal * 26 + hedge * 10 + (short >= 2 ? 14 : 0));
  // 基线 50（中性）——从 30 起算会让「嗯」这种没证据的短句也被判成「慢热」。
  const pac = sat(50 + (latency && latency <= 1 ? 25 : 0)
    - (latency >= 6 ? 28 : 0) - short * 6 + (coreLen > 10 ? 12 : 0));
  const dep = sat(28 + (questions >= 2 ? 18 : 0) - plan * 16 + maybe * 16
    + hedge * 9 + comply * 10);

  const raw: Record<string, number> = { e, a, n: ne, o, c, anx, avo, dir, ini, hum, exp, bnd, pac, dep };
  const out = {} as Record<string, number>;
  for (const k of Object.keys(raw)) out[k] = pct(raw[k], k);
  return out as unknown as Persona;
}

// 所有会外发的句子都写成常量：投影白名单要能逐句核对，
// 散落在函数里的字面量既没法核对，也没法保证两侧一致。
export const H_ANX = "她容易不安：给确定感——时间地点说死，回得稳，别让她猜";
export const H_AVOID = "她偏回避：一条只放一件事，别追问、别连发，留她自己回来的口";
export const H_BOUND = "她边界感强：先降一档推进，把「随时可以停」说出来";
export const H_SLOW = "她热得慢：别催，隔一天再递一次，别连着发";
export const H_LEAD = "她等你拿主意：给一个具体方案，不问「你想怎样」";
export const H_ACTIVE = "她主动又直接：你接住就行，别绕，别反问";
export const H_HUMOR = "她吃玩笑：可以轻轻顶一句，不损不抬杠";
export const H_EXPRESS = "她情绪外放：先接情绪，这条别讲道理";
export const H_N_HIGH = "她情绪起伏大：先接情绪，这条别讲道理";
export const H_A_LOW = "她不太好说话：别用请求句，直接给方案";
export const H_O_HIGH = "她吃新鲜感：可以抛一个她没试过的东西";
export const H_C_HIGH = "她重计划：时间地点给死，别含糊";
export const H_QUIET = "她话少但顺着你：别一次问太多，给她短句能接的球";
export const H_PLAIN = "先接住她这句里的具体东西，再补一句你自己的";

export const A_SELF = "她在挡的是「我怎么看自己」：别问要不要，把场景换成更好退的（先上去坐十分钟），决定归给情境，不归给她";
export const A_SOCIAL = "她在挡的是「别人怎么看」：换到她社交圈看不见的时间和地方，别在熟人多的场子推进";
export const A_RISK = "她在挡的是「你是不是只要这个」：先给一件和身体无关的确定投入（下次的安排、她提过的事），再谈见面";
export const A_GENERIC = "她在挡推进，不是不想要，是不想付代价：别问「要不要」，把场景换私密一点、把决定归给情境（太晚了、顺路），留一句「不想就停」";

export const PERSONA_SENTENCES = [
  H_ANX, H_AVOID, H_BOUND, H_SLOW, H_LEAD, H_ACTIVE, H_HUMOR, H_EXPRESS,
  H_N_HIGH, H_A_LOW, H_O_HIGH, H_C_HIGH, H_QUIET, H_PLAIN,
  A_SELF, A_SOCIAL, A_RISK, A_GENERIC,
];

export function personaHint(p: Persona | null | undefined): string | null {
  if (!p) return null;
  if (!Object.values(p).some((v) => v)) return null;

  const out: string[] = [];
  if (p.anx >= 80) out.push(H_ANX);
  if (p.avo >= 80) out.push(H_AVOID);
  if (p.bnd >= 80) out.push(H_BOUND);
  if (p.pac <= 25) out.push(H_SLOW);
  if (p.dep >= 80) out.push(H_LEAD);
  if (p.ini >= 75 && p.dir >= 70) out.push(H_ACTIVE);
  if (p.hum >= 80) out.push(H_HUMOR);
  if (p.exp >= 80) out.push(H_EXPRESS);
  if (p.n >= 80) out.push(H_N_HIGH);
  // 「不好说话」要看到她对你有拒绝/顶回来，光是情绪重不算
  if (p.n >= 70 && p.a <= 30 && p.bnd >= 70) out.push(H_A_LOW);
  if (p.o >= 80) out.push(H_O_HIGH);
  if (p.c >= 80) out.push(H_C_HIGH);
  if (p.e <= 25 && p.a >= 70) out.push(H_QUIET);

  // 一条都没有就什么都不说 —— 泛泛的「先接住她的具体东西」既占提示位，
  // 又和 move/hints 里已有的话重复。
  if (!out.length) return null;
  return out.slice(0, 3).join("；");
}

// ---- 给界面看的短标签 ----
// 和 personaHint 同一套阈值，但输出的是词不是句子：状态条只有一行，
// 整句塞不进去，用户扫一眼要能认出「这个人是谁」。
const TAGS: [((p: Persona) => boolean), string][] = [
  [(p) => p.ini >= 75 && p.dir >= 70, "主动直接"],
  [(p) => p.anx >= 80, "易不安"],
  [(p) => p.avo >= 80, "偏回避"],
  [(p) => p.bnd >= 80, "边界强"],
  [(p) => p.pac <= 25, "慢热"],
  [(p) => p.dep >= 80, "等你定"],
  [(p) => p.hum >= 80, "吃玩笑"],
  [(p) => p.exp >= 80, "外放"],
  [(p) => p.n >= 80, "起伏大"],
  [(p) => p.n >= 70 && p.a <= 30 && p.bnd >= 70, "不好说话"],
  [(p) => p.o >= 80, "求新鲜"],
  [(p) => p.c >= 80, "重计划"],
  [(p) => p.e <= 25 && p.a >= 70, "话少但顺"],
];

export function personaTags(p: Persona | null | undefined): string[] {
  if (!p) return [];
  const out: string[] = [];
  for (const [ok, label] of TAGS) {
    if (ok(p) && !out.includes(label)) out.push(label);
  }
  return out.slice(0, 3);
}

export interface PersonaView {
  /** 最多三个词，按重要度排 */
  tags: string[];
  /** 证据不够，只能算「暂定」 */
  provisional: boolean;
  /** 参与判断的她的消息条数（含当前这条） */
  sample: number;
}

/**
 * sample 少于两条就直接给空标签：一条消息算不出性格，
 * 硬给标签比不给更误导 —— 界面这时只显示「暂定」。
 */
export function personaView(
  p: Persona | null | undefined,
  sample: number,
): PersonaView {
  if (sample < 2) return { tags: [], provisional: true, sample };
  const tags = personaTags(p);
  return { tags, provisional: tags.length === 0, sample };
}

export function asdHint(
  text: string,
  intent?: string | null,
  temp?: string | null,
): string | null {
  const t = text ?? "";
  const pushing = intent === "invite_push" || intent === "closing";
  const riskHit =
    COST_WORDS[COST_RISK].some((w) => t.includes(w)) && RISK_TEST.test(t);
  const hit = ASD_MARKERS.some((m) => t.includes(m)) || riskHit;
  const soft = t.trimEnd().endsWith("吧") || SOFT_NO.some((w) => t.includes(w));
  // 她在主动约你（「明天几点见」）不算挡推进，不能套这套打法。
  if (!hit && !(pushing && soft)) return null;
  if (temp === "凉") return null;

  let cost: string | null = null;
  for (const name of COST_ORDER) {
    if (COST_WORDS[name].some((w) => t.includes(w))) {
      cost = name;
      break;
    }
  }

  if (cost === COST_SELF) return A_SELF;
  if (cost === COST_SOCIAL) return A_SOCIAL;
  if (cost === COST_RISK) return A_RISK;
  return A_GENERIC;
}
