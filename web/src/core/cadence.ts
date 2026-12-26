// 逗猫棒节奏：什么时候给兴趣，什么时候收回来。
//
// 出处（Mikey 网聊核心）：给兴趣要像逗猫棒 —— 她追到一点就给一口「我们」，
// 快凉了再给一口，她才会持续追；一次给完，她就没得追了。
//
// 纯函数：只看「她这轮给了多少」和「你上一口兴趣是什么时候给的」，
// 不猜心理、不算命，全部可回归。

export interface CadenceTurn {
  her: string;
  mine?: string;
}

export type GiveNow = "给" | "收" | "持平";

export interface Cadence {
  /** 最近 6 轮她的投入分（0–100），左旧右新 */
  spark: number[];
  trend: "升" | "平" | "降";
  /** 她最近是否在追（投入在升且给过真东西） */
  chased: boolean;
  /** 她最近是否在凉（投入在降或连着两句敷衍） */
  cooling: boolean;
  /** 距上次你给「我们 / 邀约 / 兴趣」过了几轮 */
  sinceGive: number;
  giveNow: GiveNow;
  advice: string;
}

const GIVE_WORDS = [
  "我们",
  "咱俩",
  "一起",
  "见面",
  "有空",
  "约",
  "下次",
  "改天",
  "我请你",
  "带你",
  "喜欢你",
  "想你",
  "你很",
];

function hasGive(text: string): boolean {
  return GIVE_WORDS.some((w) => text.includes(w));
}

function clip(n: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, n));
}

/** 一轮里她给了多少（0–100）。字数给一半分，问句/邀约/正向情绪各加一点。 */
export function herInvestmentOf(her: string): number {
  const t = String(her ?? "").replace(/\s/g, "");
  if (!t) return 0;
  let s = clip(Math.round((t.length / 24) * 50), 0, 50);
  if (/[？?]/.test(her)) s += 15;
  if (["我们", "一起", "见面", "有空", "约", "下次", "周末", "明天"].some((w) => her.includes(w))) s += 15;
  if (/[哈哈|嘿嘿|开心|喜欢|好玩|不错]/.test(her)) s += 10;
  if (t.length <= 3) s = Math.min(s, 12);
  return clip(s, 0, 100);
}

function mean(xs: number[]): number {
  if (!xs.length) return 0;
  return xs.reduce((a, b) => a + b, 0) / xs.length;
}

export function cadenceOf(turns: CadenceTurn[]): Cadence {
  const last = turns.slice(-6);
  const spark = last.map((t) => herInvestmentOf(t.her));
  const recent = spark.slice(-2);
  const before = spark.slice(-4, -2);
  const d = mean(recent) - mean(before.length ? before : [0]);
  const trend: Cadence["trend"] = d > 8 ? "升" : d < -8 ? "降" : "平";
  const chased = trend === "升" && mean(recent) >= 35;
  const cooling = trend === "降" || (recent.length === 2 && recent.every((x) => x < 15));

  // 从最后往前数：多少轮之前你给过「我们 / 邀约 / 兴趣」
  let sinceGive = 0;
  for (let i = turns.length - 1; i >= 0; i -= 1) {
    const mine = String(turns[i]?.mine ?? "");
    if (mine && hasGive(mine)) break;
    sinceGive += 1;
  }

  let giveNow: GiveNow = "持平";
  let advice = "她走一步你走一步：这轮回同样长度，不加码也不装冷。";
  if (cooling) {
    giveNow = "收";
    advice = "她在凉：这轮只回一句短的陈述，别再给「我们」，也别追问为什么。";
  } else if (chased && sinceGive >= 3) {
    giveNow = "给";
    advice = `她在追（连着给了东西）：给一口「我们」——具体哪天、去哪，一次只给一口。`;
  } else if (chased && sinceGive >= 1) {
    giveNow = "持平";
    advice = "她在追，但你刚给过：再等一两轮，让她继续走过来。";
  } else if (!chased && sinceGive === 0) {
    giveNow = "收";
    advice = "你刚给过兴趣、她还没接：收回来，等她动；这时候补第二条最掉价。";
  }
  return { spark, trend, chased, cooling, sinceGive, giveNow, advice };
}
