// 网聊垂直度：Mikey「聊你 → 聊我 → 聊我们」三段循环的确定性判定。
// 纯函数、无依赖、可离线，供教练面板与回归脚本共用。
//
// 判定口径（来自课程与视频正文，见 docs/MIKEY-WANGLIAO.md）：
//   你   = 把注意力放在她身上（问她的情况、追问她的情绪）
//   我   = 讲你自己（状态、经历、感受、正在做的事）
//   我们 = 把两个人放进同一个场景（共同活动、邀约、共同体验）
// 男生最常见的病是「永远在聊对方」：全是「你」，没有「我」，更没有「我们」。

export type Bucket = "你" | "我" | "我们";

export interface BucketHit {
  bucket: Bucket;
  why: string;
}

export interface Coverage {
  buckets: Bucket[];
  missing: Bucket[];
  ok: boolean;
  note: string;
}

export interface Neediness {
  score: number;
  flags: { code: string; label: string; fix: string }[];
}

const PUNCT = /[\s，。！？、…~～,.!?;；:："'“”‘’（）()【】\[\]—\-]/g;

function norm(text: string): string {
  return (text || "").replace(PUNCT, "");
}

/** 我们：两个人进同一个场景。判得最严 —— 这是全站最容易缺的一段。 */
const TOGETHER = [
  "我们",
  "咱俩",
  "咱们",
  "一起",
  "一块",
  "带你",
  "请你",
  "陪你",
  "见个面",
  "见面",
  "出来",
  "约",
  "有空",
  "哪天",
  "下次",
  "改天",
  "喝一杯",
  "吃个饭",
  "逛逛",
  "去一趟",
  "凑个",
];

/** 场景词只有在配上社交动作时才算「我们」：「明天」不是邀约，「明天去喝一杯」才是。 */
const SCENE = ["明天", "后天", "周末", "这周末", "今晚", "下班后", "这周", "下周", "中午", "晚上"];
const SOCIAL = ["喝", "吃", "逛", "去", "来", "见", "聊", "玩", "看", "坐", "走两步"];

/** 你：注意力全在她身上（提问句式、追问她的状态）。 */
const YOU_ASK = [
  "你呢",
  "你怎么样",
  "你在干嘛",
  "你在干什么",
  "你在忙什么",
  "你在做什么",
  "你最近",
  "你平时",
  "你喜欢",
  "你觉得",
  "你怎么",
  "你几点",
  "你住",
  "你那边",
  "你是做什么",
  "你工作",
  "你吃饭",
  "你还好吗",
  "你是不是",
  "你要不要",
  "你能",
  "你会不会",
  "为什么这么",
  "怎么了",
  "还好吗",
  "累不累",
  "忙吗",
  "在吗",
];

/** 我：讲自己。命中这些才是「我」，光有个「我」字不算。 */
const SELF = [
  "我刚",
  "我最近",
  "我今天",
  "我昨天",
  "我平时",
  "我一般",
  "我现在",
  "我那会儿",
  "我今年",
  "我住",
  "我在",
  "我会",
  "我打算",
  "我准备",
  "我特别",
  "我挺",
  "我也",
  "我记下",
  "换我",
  "我这人",
  "我这边",
  "我觉得",
  "对我来说",
  "我这周",
  "我上个月",
];

function hitOf(text: string, words: string[]): string | null {
  const s = norm(text);
  for (const w of words) {
    if (s.includes(norm(w))) return w;
  }
  return null;
}

/**
 * 一句话命中了哪几段（可能有多个：「我明天去喝一杯，你呢？」同时是我/我们/你）。
 * 覆盖度要的是并集，所以这里不做单选。
 */
export function bucketsOf(line: string): BucketHit[] {
  const s = norm(line);
  if (!s) return [{ bucket: "你", why: "空的：什么都没给出去" }];
  const out: BucketHit[] = [];
  const t = hitOf(line, TOGETHER);
  const scene = hitOf(line, SCENE);
  const social = hitOf(line, SOCIAL);
  if (t) {
    out.push({ bucket: "我们", why: `「${t}」把两个人放进同一个场景` });
  } else if (scene && social) {
    out.push({ bucket: "我们", why: `「${scene}+${social}」是一个具体的共同场景` });
  }
  const y = hitOf(line, YOU_ASK);
  if (y) out.push({ bucket: "你", why: `「${y}」是在问她` });
  const me = hitOf(line, SELF);
  if (me) out.push({ bucket: "我", why: `「${me}」是在讲你自己` });
  if (out.length === 0) {
    if (/[？?]/.test(line) || s.length <= 4) {
      out.push({ bucket: "你", why: "短问句/无信息回应：等于把球又踢回给她" });
    } else {
      out.push({ bucket: "我", why: "叙述句，默认按讲自己算" });
    }
  }
  return out;
}

/**
 * 主段位（面板上给一句话打标签用）：我们 > 你 > 我。
 * 「我们」最强、最容易被忽略，所以排第一。
 */
export function bucketOf(line: string): BucketHit {
  const all = bucketsOf(line);
  return all.find((h) => h.bucket === "我们") ?? all.find((h) => h.bucket === "你") ?? all[0];
}

/** 三条话术的覆盖度：缺哪一段，就是哪一段永远推进不下去。 */
export function coverageOf(lines: string[], expect: Bucket[] = ["我", "你", "我们"]): Coverage {
  const buckets: Bucket[] = [];
  for (const line of lines) {
    for (const hit of bucketsOf(line)) {
      if (!buckets.includes(hit.bucket)) buckets.push(hit.bucket);
    }
  }
  const ordered: Bucket[] = (["我", "你", "我们"] as Bucket[]).filter((b) => buckets.includes(b));
  const missing: Bucket[] = expect.filter((b) => !buckets.includes(b));
  let note = "三段齐了：她在听你说，也在说她自己，还有下一步。";
  if (missing.length === 0 && expect.length < 3) {
    note = "这轮该覆盖的都覆盖了；局面再往前走一步，就把「我们」加进来。";
  } else if (missing.length === 0 && !buckets.includes("我们")) {
    note = "这轮先不推：只有「我」和「你」，符合现在的局面；等窗口开了再补「我们」。";
  } else if (missing.includes("我们") && !missing.includes("我") && !missing.includes("你")) {
    note = "全是「我」和「你」：聊得再热也停在网上，没人提下一步。";
  } else if (missing.includes("我们") && missing.includes("我")) {
    note = "只有「你」：你在采访她，她看不到你这个人，也看不到下一步。";
  } else if (missing.includes("我们")) {
    note = "只有「我」：你在自说自话，她只能当观众。补一句关于她的，再给一句「我们」。";
  } else if (missing.includes("我")) {
    note = "没有「我」：她不知道你是谁，吸引建立不起来。";
  } else if (missing.includes("你")) {
    note = "没有「你」：全程在展示，她会觉得你只是在表演。";
  }
  return { buckets: ordered, missing, ok: missing.length === 0, note };
}

/** 需求感 / 过度热情 / 装逼 —— 课程里的三条线，能落到词上就先落到词上。 */
const NEED = [
  { code: "double-text", label: "在吗 / 怎么不回：追着要回应", fix: "停手，等她自己回来；再追一句掉一格。", words: ["在吗", "在干嘛呢", "怎么不回", "还在吗", "回我", "理我", "生气了吗", "我错了"] },
  { code: "over-eager", label: "过度热情：连发、夸到失重", fix: "一次只发一句，去掉「超级」「太」「真的真的」。", words: ["超级", "真的好想你", "太喜欢你了", "爱你", "宝", "女神"] },
  { code: "dirty-joke", label: "开黄腔：本质是需求感", fix: "删掉。想推进用「我们」的场景语言，不用身体语言。", words: ["睡你", "上床", "约炮", "身材", "胸", "腿"] },
  { code: "interview", label: "查户口：连着问、不给信息", fix: "问一句，先说一句自己。", words: ["做什么工作", "多大了", "哪里人", "住哪", "工资"] },
];

export function needinessOf(line: string): Neediness {
  const s = norm(line);
  const flags: Neediness["flags"] = [];
  for (const rule of NEED) {
    if (rule.words.some((w) => s.includes(norm(w)))) {
      flags.push({ code: rule.code, label: rule.label, fix: rule.fix });
    }
  }
  const q = (line.match(/[？?]/g) || []).length;
  if (q >= 2) flags.push({ code: "chained-q", label: "一句话里两个问号：审问感", fix: "拆开，只留一个问句，另一个换成你自己的事。" });
  const score = Math.min(100, flags.length * 30 + (q >= 2 ? 10 : 0));
  return { score, flags };
}

/** 面板与测试用的短标签。 */
export const BUCKET_LABEL: Record<Bucket, string> = {
  你: "聊你",
  我: "聊我",
  我们: "聊我们",
};
