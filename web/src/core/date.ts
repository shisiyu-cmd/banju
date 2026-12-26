/**
 * 线下判断（来自 Mikey《为什么约会不要试图牵手》r7rpeVQxTis）。
 *
 * 视频里的结论不是「别碰她」，而是三件更硬的事：
 *   1. 肢体接触不能拿来「测试她喜不喜欢我」——那是下位者向上位者试探，掉的是自己的位置；
 *   2. 肢体接触也不能拿来「升级关系」——在户外这么做，你当场就从平等变成追求者；
 *   3. 可得性是另一回事，可以给，但要吸引在前、按她的状态酌情给：
 *      她自信 → 不给；她需要被确认 → 只降半格，让她踮脚够得到。
 *
 * 这个模块不碰生成，只做确定性判断：她说的话透露多少自信、你这句话是不是在测她、
 * 你是不是想用身体推进、以及三条不靠肢体的替代动作。
 */

export type HerConfidence = "自信" | "中性" | "需确认";
export type AvailLevel = "不给" | "给一点" | "照常";

export interface DateRead {
  /** 她的状态：从她最近几句里看，她是「自己有底」还是「等你给个确认」 */
  herConfidence: { level: HerConfidence; evidence: string[] };
  /** 这一口可得性给不给 */
  availability: { level: AvailLevel; why: string; move: string };
  /** 你在测她喜不喜欢你（问式索取认可） */
  testing: { on: boolean; hit?: string; fix: string };
  /** 你想用身体接触推进 */
  touchUpgrade: { on: boolean; hit?: string; fix: string };
  /** 三条不靠肢体的推进 */
  moves: Array<{ key: "switch" | "task" | "anchor"; title: string; line: string }>;
  headline: string;
}

export interface DateInput {
  /** 她当前这句 */
  her?: string;
  /** 她最近说过的话，从旧到新 */
  hers?: string[];
  /** 你打算发 / 刚发出去的那句 */
  mine?: string;
  /** 关系档案里的阶段：初识 / 网聊 / 暧昧 / 约会 / 关系 / 摩擦 */
  stage?: string;
}

/** 需要别人给确认的说法：自我否定、道歉、求评价 */
const NEEDS_CONFIRM = [
  "我是不是",
  "我这种人",
  "我不行",
  "我好笨",
  "我太笨",
  "我配不上",
  "没人要",
  "我不好",
  "对不起",
  "别嫌我",
  "你会不会嫌",
  "我是不是很烦",
  "我好失败",
  "我又搞砸",
];

/** 自己有底的说法：主观判断、划边界、评价别人 */
const SELF_ASSURED = [
  "我觉得",
  "我就是",
  "我不想",
  "我不喜欢",
  "我不在乎",
  "随便你",
  "我自己",
  "我决定",
  "没必要",
  "无所谓",
  "我一般",
];

/** 在测她喜不喜欢我：问式索取认可 */
const TESTING = [
  "你喜欢我吗",
  "你喜不喜欢我",
  "你对我有没有感觉",
  "你觉得我怎么样",
  "我是不是你的类型",
  "你喜欢我什么",
  "要不要在一起",
  "我们算什么",
  "你心里有我吗",
];

/** 想用身体推进 */
const TOUCH = ["牵手", "牵你", "抱你", "抱抱", "亲你", "亲一下", "摸头", "搂", "靠过来", "手给我"];

function core(text: string | null | undefined): string {
  return String(text ?? "").replace(/[\s，。！？!?~～,、…：:；;"'“”‘’()（）[\]【】]/g, "");
}

function hitOf(text: string, words: string[]): string | null {
  const t = core(text);
  if (!t) return null;
  for (const w of words) if (t.includes(core(w))) return w;
  return null;
}

function confidenceOf(lines: string[]): DateRead["herConfidence"] {
  const evidence: string[] = [];
  let need = 0;
  let sure = 0;
  for (const line of lines) {
    const n = hitOf(line, NEEDS_CONFIRM);
    const s = hitOf(line, SELF_ASSURED);
    if (n) {
      need += 1;
      evidence.push(`她在自我否定：「${n}」`);
    }
    if (s) {
      sure += 1;
      evidence.push(`她自己拿主意：「${s}」`);
    }
  }
  // 一次自我否定就够说明她在等一句确认；自信要两次以上才算站得住。
  if (need > 0) return { level: "需确认", evidence: evidence.slice(0, 3) };
  if (sure >= 2) return { level: "自信", evidence: evidence.slice(0, 3) };
  return { level: "中性", evidence: evidence.slice(0, 3) };
}

function availabilityOf(c: HerConfidence): DateRead["availability"] {
  if (c === "自信") {
    return {
      level: "不给",
      why: "她本来就不缺确认：再往下给，你是在自己拆天花板。",
      move: "这轮不夸、不表态，只给内容和一个具体安排。",
    };
  }
  if (c === "需确认") {
    return {
      level: "给一点",
      why: "她在等一句「你没问题」：给多了她会觉得你在讨好，给少了她会退。",
      move: "只降半格——让她踮脚够得到，不要伸手就有（一句肯定就停，别追问）。",
    };
  }
  return {
    level: "照常",
    why: "她没在等你确认，也没在挑你：照常走内容就行。",
    move: "不用刻意给或收，把话题落到具体的下一次。",
  };
}

function testingOf(mine: string): DateRead["testing"] {
  const hit = hitOf(mine, TESTING);
  return {
    on: !!hit,
    hit: hit ?? undefined,
    fix: "别测：你一问「你喜不喜欢我」就从上位变下位，还把自己的自信外包给她一句认可。改成陈述 + 一个具体动作（哪天、去哪）。",
  };
}

function touchOf(mine: string, stage: string): DateRead["touchUpgrade"] {
  const hit = hitOf(mine, TOUCH);
  const early = stage === "初识" || stage === "网聊" || stage === "暧昧";
  return {
    on: !!hit && early,
    hit: hit ?? undefined,
    fix: "肢体接触不能升级关系：在户外做这个动作，你当场就变成追求者，她随即开始审视你。要推进就换场景（转场）+ 共同任务；私密空间的推进，等关系已经成立再说。",
  };
}

const MOVES: DateRead["moves"] = [
  {
    key: "switch",
    title: "换场景",
    line: "「这杯喝完换个地方走两步？」——转场是推进，不是表白；有吸引的时候转场几乎必成。",
  },
  {
    key: "task",
    title: "共同任务",
    line: "「帮我挑一个，我拿不定主意。」——让她参与一件具体的小事，比夸她十句都近。",
  },
  {
    key: "anchor",
    title: "时间边界",
    line: "「我九点得走，八点前都在这一带。」——先给自己一个边界，她才需要决定要不要追。",
  },
];

export function dateRead(input: DateInput): DateRead {
  const hers = [...(input.hers ?? []), String(input.her ?? "")].map((s) => String(s ?? "")).filter(Boolean);
  const recent = hers.slice(-6);
  const herConfidence = confidenceOf(recent);
  const availability = availabilityOf(herConfidence.level);
  const mine = String(input.mine ?? "");
  const stage = String(input.stage ?? "");
  const testing = testingOf(mine);
  const touchUpgrade = touchOf(mine, stage);

  let headline = "线下只有三件事：换场景、共同任务、时间边界——都不是身体动作。";
  if (testing.on) headline = "你在测她喜不喜欢你：这一测就从上位变下位。";
  else if (touchUpgrade.on) headline = "别用身体推进：那是追求者的动作，不是强者的。";
  else if (herConfidence.level === "需确认") headline = "她在等你一句确认：给半格就够，别追问。";
  else if (herConfidence.level === "自信") headline = "她有底：可得性收着，别把天花板拆了。";

  return { herConfidence, availability, testing, touchUpgrade, moves: MOVES, headline };
}
