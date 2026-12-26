// 教练引擎：把「搭讪玩家」这套框架落成可算的东西。
//
// 课程骨架（Mikey《搭讪玩家方法 1.0》）：
//   ①社交基础：一致性、价值、五项社交基础、动态校准
//   ②极简框架：开场 → 筛选 → 收尾（收尾三计划）
//   ③话术结构
//   ④九周任务
//   ⑤网聊核心：投资节奏、升级关系地图
//
// 这里只做「读局面 + 给下一步」，不写话术（话术归生成链），全部是纯函数：
// 不联网、不花额度、断网也能算，因此可以拿固定样本做回归。
//
// 刻意不做的事：不猜她的心理、不编她的经历、不给「三句话拿下」的承诺。
// 所有计划里的具体名词都用 [方括号] 留给人填，机器不替他编。

import { aggregateWindow, extract, type HistItem, type Sig } from "./signals";
import { bucketOf, coverageOf, needinessOf, type Bucket } from "./vertical";
import { cadenceOf, type Cadence, type CadenceTurn } from "./cadence";
import { showcaseOf, type Showcase } from "./showcase";
import { dateRead, type DateRead } from "./date";

// 线下才有意义的阶段：初识/网聊还没见面，不进「约」的判断。
const DATE_STAGES = ["暧昧", "约会", "关系", "摩擦"];

export type Phase = "开场" | "筛选" | "收尾" | "升级" | "守边界";
export type WindowLevel = "开" | "半开" | "关";
export type PlanKey = "direct" | "bridge" | "hook";

export interface CoachMemory {
  profile?: string;
  stage?: string;
  taboo?: string;
  goal?: string;
  /** 她提过的兴趣（档案里的 likes），用来判断展示面有没有对得上 */
  likes?: string;
  name?: string;
}

export interface CoachTurn {
  her: string;
  /** 这一轮自己实际发出去的话（没发就是空） */
  mine?: string;
}

export interface CoachInput {
  /** 她当前这句；空字符串表示还没有新消息（复盘上一轮） */
  her?: string;
  /** 历史里她说的话，从旧到新（不含当前这句） */
  ctx?: string[];
  /** 自己上一句发出去的话 */
  mine?: string;
  memory?: CoachMemory | null;
  /** 逐轮记录，用来算投资比；没有就用 ctx/mine 估 */
  turns?: CoachTurn[];
  /** 自己主页上有什么（几条短描述），用来算展示面门槛；不填就不判 */
  showcase?: string[];
}

export interface CoachPlan {
  key: PlanKey;
  title: string;
  line: string;
  note: string;
  /** 这句属于「聊我 / 聊你 / 聊我们」哪一段；由 vertical.ts 判定后回填 */
  bucket?: Bucket;
  bucketWhy?: string;
}

export interface CoachReport {
  phase: Phase;
  phaseWhy: string;
  window: { level: WindowLevel; score: number; evidence: string[] };
  investment: { hers: number; mine: number; ratio: number; label: string; advice: string; estimated: boolean };
  consistency: { ok: boolean; issues: string[] };
  redFlags: Array<{ code: string; label: string; fix: string }>;
  /** 三段循环的覆盖度：这轮的三个计划有没有把「我 / 你 / 我们」铺满 */
  rhythm: { buckets: Bucket[]; missing: Bucket[]; ok: boolean; note: string };
  /** 逗猫棒节奏：她这轮在追还是在凉，这一口兴趣该给还是该收 */
  cadence: Cadence;
  /** 展示面门槛：她为什么要跟你聊（只看你填的主页描述，不抓图） */
  showcase: Showcase;
  /** 线下判断：可得性给不给、你有没有在测她、能不能用身体推进；见面之后才有 */
  date?: DateRead;
  plans: CoachPlan[];
  headline: string;
}

const INTIMATE = ["宝", "亲爱的", "想你", "喜欢你", "好想你", "爱你"];
const INTERROGATE = ["你多大", "做什么工作", "住哪", "在哪上班", "工资", "你几岁", "老家哪"];
const PLEAD = ["求你了", "好不好嘛", "行不行嘛", "拜托", "求你"];
const OVERPRAISE = ["女神", "完美", "太优秀", "仙女", "天花板"];
const INVITE_WORD = ["见面", "出来", "约", "一起", "我请你", "见个面"];
const TRANSITION_MINE = /(过去|去我家|去你家|过来|坐会|喝一杯|散步|转场|换个地方)/;
const EMOTIONAL_BREAK_RE = /(怎么不回|为什么不回|回这么慢|不理我|不想理我|已读不回|算了不打扰)/;
const HESITANT_TONE_RE = /(?:可不可以|能不能|行不行|好不好|要不我们|会不会不太好)/;
const MATERIAL_COMP_RE = /(发红包|转你|转账|我买单送|送你个|给你买个)/;
const ASD_TRANSITION_RE = /(?:不太好|太快|第一次|孤男寡女|不太合适)/;
const TIME_WORD = ["今天", "明天", "后天", "周末", "周几", "周一", "周二", "周三", "周四", "周五", "周六", "周日", "下班", "晚上", "中午", "下午", "这周", "下周"];
const PLACE_WORD = ["咖啡", "店", "餐厅", "展", "公园", "电影", "酒吧", "书店", "江边", "楼下", "附近"];
const PUNCT = /[\s，。！？!?~～,、…：:；;"'“”‘’()（）[\]【】]/g;

function core(text: string | null | undefined): string {
  return String(text ?? "").replace(PUNCT, "");
}

function clip(n: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, n));
}

function mean(xs: number[]): number {
  if (!xs.length) return 0;
  return xs.reduce((a, b) => a + b, 0) / xs.length;
}

function has(text: string, words: string[]): string | null {
  const hit = words.find((w) => text.includes(w));
  return hit ?? null;
}

/** 她这句话里最像「可以拿来当由头」的那一段：最后一个有实词的小句。 */
function anchorOf(her: string): string {
  const parts = String(her ?? "")
    .split(/[，。！？!?~～,、；;…\n]/)
    .map((s) => s.trim())
    .filter((s) => core(s).length >= 2);
  if (!parts.length) return "";
  const last = parts[parts.length - 1];
  const cleaned = last
    .replace(/^(我|你|他|她|今天|明天|昨天|刚刚|刚才|然后|但是|不过|就是|真的|有点|感觉|觉得|因为|所以|而且)+/, "")
    .replace(/(了|吧|啊|呀|呢|哦|嗯|嘛|哈)+$/, "")
    .trim();
  const out = core(cleaned).length >= 2 ? cleaned : core(last).slice(0, 8);
  return out.slice(0, 12);
}

const TOPIC_HINT =
  /(喜欢|想看|想听|想去|在学|最近在|报名|追|玩|吃|看|听|展|剧|书|歌|店|咖啡|电影|旅行|爬山|健身|猫|狗|游戏|音乐|手工|烘焙)/;

/** 挑一句真正像「话题」的话：她可能说了一串情绪，只有其中一句是能接的话头。 */
function topicOf(her: string): string {
  const clauses = her.split(/[，。！？、,.!?\s]+/).filter(Boolean);
  const hit = clauses.find((c) => TOPIC_HINT.test(c));
  return hit ? hit.slice(0, 16) : "";
}

/** 她话里有没有一个像「地点」的词：有就直接用，没有就留占位，让用户自己填。 */
function placeOf(her: string): string {
  const hit = her.match(/([\u4e00-\u9fa5A-Za-z0-9]{2,6}(?:公园|商场|广场|咖啡馆|咖啡店|书店|影院|电影院|展|美术馆|餐厅|小馆|bar|BAR))/);
  return hit ? hit[1] : "[离她近的地方]";
}

function timeOf(her: string): string {
  const t = TIME_WORD.find((w) => String(her ?? "").includes(w));
  if (!t) return "这周找个晚上";
  if (t === "下班") return "下班后";
  if (t === "晚上") return "晚上";
  if (t === "这周" || t === "下周") return `${t}找个晚上`;
  return t;
}

function buildHist(ctx: string[], turns: CoachTurn[]): HistItem[] {
  if (turns.length) {
    const out: HistItem[] = [];
    for (const t of turns) {
      if (t.her) out.push({ role: "her", text: t.her });
      if (t.mine) out.push({ role: "suggestion", text: t.mine });
    }
    return out;
  }
  return ctx.filter(Boolean).map((text) => ({ role: "her", text }));
}

function windowOf(sig: Sig, her: string, stage = ""): { level: WindowLevel; score: number; evidence: string[] } {
  const ev: string[] = [];
  const hasCur = String(her ?? "").trim().length > 0;
  let s = 34;

  if (!hasCur) {
    ev.push("还没有她的原话：贴进来才算得准");
    return { level: "半开", score: s, evidence: ev };
  }

  if (sig.withdraw_cur || highWithdraw(her)) {
    ev.push("她这句话在收（不想说 / 不聊了）");
    return { level: "关", score: 6, evidence: ev };
  }

  if (sig.asked_back || sig.curiosity.length) {
    s += 18;
    ev.push("她问回来了 —— 这是最实的窗口");
  }
  if (sig.disclose_cur || sig.plan_specific) {
    s += 12;
    ev.push("她给了新信息，不是敷衍");
  }
  if (sig.pos_cur || sig.emoji_pos) {
    s += 9;
    ev.push("她情绪是正的（表情 / 语气词）");
  }
  if (sig.neg_cur) {
    s += 5;
    ev.push("她在讲不顺的事 —— 窗口在，但先接情绪");
  }
  if (sig.laugh.length) {
    s += 5;
    ev.push("她在笑你（不是嘲笑）");
  }
  if (sig.invite.length || sig.plan_specific) {
    s += 14;
    ev.push("她自己提到了见面 / 具体安排");
  }
  if (sig.cur_core_len >= 12) {
    s += 7;
    ev.push("这句有内容，不是两个字");
  } else if (sig.cur_core_len <= 3 && hasCur) {
    s -= 10;
    ev.push("这句只有两三个字");
  }
  if ((stage === "初识" || stage === "网聊") && core(her).length > 0 && core(her).length <= 4 && !sig.refusal.length) {
    ev.push("初识/网聊回复简短多属正常社交防备，不等同于否定；稳住节奏，切忌焦虑追问或破防");
  }
  if (sig.short_replies >= 3) {
    s -= 8;
    ev.push("连着几句都很短");
  }
  if (sig.refusal.length || sig.maybe.length) {
    s -= 9;
    ev.push("她给的是推 / 看情况");
  }
  if (sig.latency_ratio !== null && sig.latency_ratio > 2) {
    s -= 7;
    ev.push("她回得比平时慢很多");
  }
  if (sig.double_text >= 2) {
    s += 4;
    ev.push("她主动连发过");
  }

  const score = Math.round(clip(s, 0, 100));
  const level: WindowLevel = score >= 62 ? "开" : score >= 38 ? "半开" : "关";
  if (!ev.length) ev.push("信息太少，先给一句不带问题的陈述");
  return { level, score, evidence: ev };
}

function highWithdraw(her: string): boolean {
  const t = String(her ?? "");
  return ["不想说", "不聊了", "先这样", "你去忙", "别问了", "不想聊"].some((w) => t.includes(w));
}

function phaseOf(input: CoachInput, w: { level: WindowLevel; score: number }, sig: Sig): { phase: Phase; why: string } {
  const stage = String(input.memory?.stage ?? "");
  const her = String(input.her ?? "");
  const mine = String(input.mine ?? "");
  const historyLen = (input.turns?.length ?? input.ctx?.length ?? 0);

  if (w.level === "关" && (sig.withdraw_cur || highWithdraw(her) || stage === "摩擦")) {
    return { phase: "守边界", why: "她这句话在往回收，现在推进只会把她推远；这一轮只接住，不谈下一步。" };
  }
  if (stage === "约会" || stage === "关系") {
    return { phase: "升级", why: "已经见过 / 关系在走：重点不是再撩，而是把下一次定死、把话说清楚。" };
  }
  if (historyLen <= 1 || (!her && !mine)) {
    return { phase: "开场", why: "还没聊起来：开场要给的是一句你自己，而不是一个问题。" };
  }
  const inviteAsked = sig.invite.length > 0 || (mine && has(mine, INVITE_WORD) !== null);
  if (w.level === "开" && (inviteAsked || sig.plan_specific || stage === "暧昧")) {
    return { phase: "收尾", why: "窗口开、也聊出东西了：该收尾了 —— 把「改天」换成一个具体时间地点。" };
  }
  if (w.level !== "关" && (sig.disclose.length >= 2 || sig.plan_specific)) {
    return { phase: "筛选", why: "她在给信息：这时候该筛「值不值得继续」，不是急着约。" };
  }
  if (w.level === "关") {
    return { phase: "筛选", why: "窗口偏关：先别加码，回到轻话题，看她接不接。" };
  }
  return { phase: "筛选", why: "还在互相试：先交换信息、找共同点，别跳步。" };
}

function investmentOf(input: CoachInput, sig: Sig): CoachReport["investment"] {
  const turns = input.turns ?? [];
  const typedMine = String(input.mine ?? "").trim();
  const turnMine = turns.some((t) => String(t.mine ?? "").trim().length > 0);
  const estimated = !typedMine && !turnMine;

  const herLens = turns.map((t) => core(t.her).length).filter((n) => n > 0);
  const myLens = turns.map((t) => core(t.mine ?? "").length);
  const herAvg = herLens.length ? mean(herLens) : sig.cur_core_len;
  const myAvg = myLens.some((n) => n > 0) ? mean(myLens.filter((n) => n > 0)) : core(input.mine).length;

  let hers = 22 + herAvg * 2.4;
  if (sig.asked_back) hers += 16;
  if (sig.disclose_cur) hers += 10;
  if (sig.emoji_pos) hers += 5;
  if (sig.double_text >= 2) hers += 6;
  if (sig.withdraw_cur) hers -= 18;

  let mine = 18 + myAvg * 2.2;
  if (sig.questions >= 2) mine += 8;
  if (core(input.mine).length > 40) mine += 12;

  const h = Math.round(clip(hers, 0, 100));
  const m = Math.round(clip(mine, 0, 100));
  const ratio = Math.round(((h + 8) / (m + 8)) * 100) / 100;

  let label = "对等";
  let advice = "节奏正常：她给多少你给多少，不要突然加码。";
  if (estimated) {
    label = "未记录";
    advice = "把你这轮实际发出去的那句填进来，投资比才算得准（不填就只按她那边估）。";
  } else if (ratio < 0.6) {
    label = "你投入偏多";
    advice = "你写得比她多，且多为你在推。这一轮停手：发一句就停，等她自己接。";
  } else if (ratio < 0.9) {
    label = "你略多";
    advice = "稍微收一点：把两句并成一句，把问题删掉一个。";
  } else if (ratio > 1.6) {
    label = "她投入更多";
    advice = "她在往你这边走：可以给一点自己的信息作为回应，别只回「哈哈」。";
  }
  return { hers: h, mine: m, ratio, label, advice, estimated };
}

function consistencyOf(input: CoachInput, sig: Sig): CoachReport["consistency"] {
  const issues: string[] = [];
  const mine = String(input.mine ?? "");
  const mem = input.memory ?? {};
  const stage = String(mem.stage ?? "");
  const taboo = String(mem.taboo ?? "").trim();
  const profile = String(mem.profile ?? "").trim();

  if (taboo) {
    const hit = taboo
      .split(/[，,、;；/\s]+/)
      .filter((w) => w.length >= 2)
      .find((w) => mine.includes(w));
    if (hit) issues.push(`档案里写着禁区「${hit}」，这句话踩到了。`);
  }
  if ((stage === "初识" || stage === "网聊") && has(mine, INTIMATE)) {
    issues.push(`现在是${stage}，用「${has(mine, INTIMATE)}」这类词会越级。`);
  }
  if (profile) {
    const ask = INTERROGATE.find((w) => mine.includes(w));
    if (ask && profile.includes(mine.split(ask)[0]?.slice(-4) ?? "___")) {
      // 只在档案里确实提过时提醒，避免误报
      issues.push("这句话问的东西，档案里已经有了 —— 问了等于没听她说过。");
    }
  }
  if (core(mine).length > 0 && core(mine).length > core(input.her).length * 3 && core(input.her).length > 0) {
    issues.push("你这条比她长三倍以上：像在说服，不像在聊天。");
  }
  if (sig.questions >= 2) {
    issues.push("连着两个问题：像面试，她只能一直答。");
  }
  return { ok: issues.length === 0, issues };
}

function redFlagsOf(input: CoachInput, sig: Sig, level: WindowLevel = "半开"): CoachReport["redFlags"] {
  const mine = String(input.mine ?? "");
  const her = String(input.her ?? "");
  const stage = String(input.memory?.stage ?? "");
  const out: CoachReport["redFlags"] = [];

  if ((mine.match(/[?？]/g) ?? []).length >= 2 || /吗.*吗/.test(mine)) {
    out.push({ code: "chain-q", label: "连问", fix: "留一个问号，其余改成陈述句。" });
  }
  if (core(mine).length > 42) {
    out.push({ code: "essay", label: "小作文", fix: "砍到一句半：她一句，你一句。" });
  }
  if (has(mine, INVITE_WORD) && !has(mine, TIME_WORD) && !has(mine, PLACE_WORD)) {
    out.push({ code: "empty-invite", label: "空邀约", fix: "邀约里必须有时间或地点，否则等于把决定权丢回给她。" });
  }
  if (has(mine, INTERROGATE)) {
    out.push({ code: "interrogate", label: "查户口", fix: "把「你多大/做什么」换成一句你自己的生活，让她自己说。" });
  }
  if (has(mine, PLEAD)) {
    out.push({ code: "plead", label: "求", fix: "「好不好」一出口就低了。改成陈述：「那周四。」" });
  }
  if (has(mine, OVERPRAISE)) {
    out.push({ code: "overpraise", label: "捧太高", fix: "夸具体的事，不夸人设：夸她选的那家店，比夸「仙女」有用。" });
  }
  if ((stage === "初识" || stage === "网聊") && has(mine, INTIMATE)) {
    out.push({ code: "rush", label: "越级亲密", fix: "阶段没到，亲密词先收着。" });
  }
  if (core(her).length <= 3 && core(mine).length >= 24) {
    out.push({ code: "overhang", label: "一头热", fix: "她两个字，你三行：这一轮只回一句短的。" });
  }
  if (sig.withdraw_cur && has(mine, INVITE_WORD)) {
    out.push({ code: "push-stop", label: "她说停你还推", fix: "她说不想聊的时候，任何邀约都是减分。" });
  }
  if (EMOTIONAL_BREAK_RE.test(mine)) {
    out.push({
      code: "emotional-break",
      label: "情绪破防",
      fix: "把初期边界或忙碌误判为否定会立刻暴露低情绪定力；撤回质问，回归自身节奏后用轻松新话题重启。",
    });
  }
  if (HESITANT_TONE_RE.test(mine) && (has(mine, INVITE_WORD) !== null || TRANSITION_MINE.test(mine))) {
    out.push({
      code: "hesitant-tone",
      label: "试探乞求",
      fix: "把征询许可式语气换成自然笃定的引导句（如「周四晚上去吃那家店」），礼貌但不扭捏。",
    });
  }
  if (MATERIAL_COMP_RE.test(mine) && (stage === "初识" || stage === "网聊" || !stage) && level !== "开") {
    out.push({
      code: "material-comp",
      label: "早期物质代偿",
      fix: "在双向吸引未建立前避免用红包礼物代偿，先用谈吐质感、情绪定力与平等互动建立真实吸引。",
    });
  }
  return out;
}

function plansOf(input: CoachInput, phase: Phase, level: WindowLevel, sig?: Sig): CoachPlan[] {
  const her = String(input.her ?? "");
  const stage = String(input.memory?.stage ?? "");
  const anchor = anchorOf(her);
  const when = timeOf(her);
  // 占位替换只在「确实是个话题」的时候发生：她说「说了也没用」是情绪，
  // 把它塞进「这个我也感兴趣」只会读起来像机器人。话题特征不明显就留占位。
  const topicBare = topicOf(her);
  const topic = topicBare ? `「${topicBare}」` : "[她刚提到的那件事]";
  const place = placeOf(her);

  if ((stage === "约会" || stage === "暧昧") && ASD_TRANSITION_RE.test(her) && !(level === "关" && (sig?.withdraw_cur || highWithdraw(her)))) {
    return [
      {
        key: "direct",
        title: "转场阻力：先常态化安抚再溯因",
        line: "「正常，刚认识都会这样想，你主要是顾虑哪一点？」",
        note: "不躲也不硬掰，温和问清真实顾虑（怕太快/怕失控），再给缓冲。",
      },
      {
        key: "bridge",
        title: "转场阻力：明确边界并交还选择权",
        line: "「放心，不想怎样就只是聊会儿天，你随时说走就走。」",
        note: "用尊重边界消除防备，让她不必为了答应而感到压力。",
      },
      {
        key: "hook",
        title: "转场阻力：给低压力日常台阶",
        line: "「顺路回去[日常小事/喂宠物/避个雨]，坐十分钟就送你回。」",
        note: "把动作落在具体日常小事上，用轻松合理化理由代替反复劝说。",
      },
    ];
  }

  if (level === "关" || phase === "守边界") {
    return [
      {
        key: "direct",
        title: "先接住（今天别推进）",
        line: `「${anchor && !TOPIC_HINT.test(anchor) ? anchor + "。听着就够累的，" : "听着就够累的，"}换我我也想早点回去。」`,
        note: "一次只发这一句；她没接就停，不要补第二条。",
      },
      {
        key: "bridge",
        title: "给一个不问的台阶",
        line: `「${anchor && !TOPIC_HINT.test(anchor) ? anchor + "。" : ""}这事先放着，等你想说的时候再说。」`,
        note: "把决定权还给她 —— 这是「动态校准」，不是冷处理。",
      },
      {
        key: "hook",
        title: "留个钩子，不邀约",
        line: `「${anchor && !TOPIC_HINT.test(anchor) ? anchor + "。" : ""}我记下了，${when}我正好路过${place}。」`,
        note: "只说事实，不提「要不要一起」；她有兴趣会自己接。",
      },
    ];
  }

  if (phase === "开场") {
    return [
      {
        key: "direct",
        title: "开场：给一句你自己",
        line: `「${topic}——我最近也在琢磨这个。」`,
        note: "开场不要用问题开头，问题会让她进入答题模式。",
      },
      {
        key: "bridge",
        title: "开场：借场景",
        line: `「${place}我也常去，${when}人少一点。」`,
        note: "用共同场景代替自我介绍，比「你好我是…」自然。",
      },
      {
        key: "hook",
        title: "开场：留一句不追问",
        line: `「${topic}看着不错，先记一笔。」`,
        note: "说完就停，她回就聊，不回也不追。",
      },
    ];
  }

  if (phase === "筛选") {
    return [
      {
        key: "direct",
        title: "筛一个真问题",
        line: topicBare
          ? `「${topicBare}这个我也有点兴趣 —— 你是怎么开始的？」`
          : "「你平时[下班 / 周末]一般干嘛？」",
        note: "一次只问一个，问完等她答，别自问自答。",
      },
      {
        key: "bridge",
        title: "交换，不盘问",
        line: `「我${when}基本都在${place}附近晃，你呢？」`,
        note: "先给再问 —— 投资要对等。",
      },
      {
        key: "hook",
        title: "找共同点",
        line: `「${topic}这个我也感兴趣，改天听你讲讲。」`,
        note: "共同点是筛出来的，不是编出来的。",
      },
    ];
  }

  if (phase === "升级") {
    return [
      {
        key: "direct",
        title: "把下一次定死",
        line: `「${when}，${place}，我订好了告诉你。」`,
        note: "时间 + 地点 + 你来定，三样缺一不可。",
      },
      {
        key: "bridge",
        title: "给两个选项",
        line: `「${when}还是周末下午，你挑一个。」`,
        note: "两个具体选项，不要问「你什么时候有空」。",
      },
      {
        key: "hook",
        title: "收尾不收场",
        line: "「今天到这儿，回去路上说一声。」",
        note: "见面后别连着追问，留一点空白。",
      },
    ];
  }

  // 收尾
  return [
    {
      key: "direct",
      title: "收尾一：直接约",
      line: `「${when}，${place}，我请你喝一杯。」`,
      note: "窗口开的时候，含糊才是减分。发完就等，不补第二句。",
    },
    {
      key: "bridge",
      title: "收尾二：先换场",
      line: `「${place}离我不远，${when}顺路喝一杯，聊得动再走两步。」`,
      note: "低门槛、可撤退 —— 她答应的是「喝一杯」，不是「约会」。",
    },
    {
      key: "hook",
      title: "收尾三：留钩子",
      line: `「${topic}我${when}去试试，回来告诉你值不值。」`,
      note: "今天不约，把话题挂到下次；适合窗口半开的时候。",
    },
  ];
}

function headlineOf(
  phase: Phase,
  level: WindowLevel,
  flags: number,
  ratio: number,
  rhythmOk: boolean,
  cadence: Cadence,
  showcase: Showcase,
  date?: DateRead,
): string {
  if (phase === "守边界") return "这一轮的目标不是推进，是不减分。";
  if (flags >= 2) return "先把红灯关掉，再谈怎么聊。";
  // 线下这两条排在前面：一旦在测她 / 想用身体推进，位置已经掉了，聊什么都没用。
  if (date?.testing.on) return "你在测她喜不喜欢你：这一测就从上位变下位。";
  if (date?.touchUpgrade.on) return "别用身体推进：那是追求者的动作，不是强者的。";
  if (cadence.cooling) return "她在凉：这轮只回一句短的陈述，别再给「我们」。";
  if (level === "关") return "窗口关着：先回到轻的，别加码。";
  if ((phase === "收尾" || phase === "升级") && showcase.count > 0 && showcase.verdict === "太薄") {
    return "主页还太薄：现在约出来也留不住，先补两条生活再开口。";
  }
  if (ratio < 0.6) return "你投入比她多：这一轮让她先走一步。";
  if (phase === "收尾" && level === "开" && !rhythmOk) return "该收尾了：三条里缺一句「我们」，补上再发。";
  if (cadence.giveNow === "给") return "她在追：给一口「我们」——具体哪天、去哪。";
  if (phase === "收尾" && level === "开") return "窗口开了：该收尾，别再多聊一轮。";
  if (phase === "升级") return "把下一次定死，别再确认。";
  if (cadence.giveNow === "收") return "刚给过兴趣、她还没接：收回来，等她动。";
  return "局面还行：给一句陈述，留一个口子。";
}

export function coachReport(input: CoachInput): CoachReport {
  const ctx = input.ctx ?? [];
  const turns = input.turns ?? [];
  const her = String(input.her ?? "");
  const hist = buildHist(ctx, turns);
  // 这里要分两层：这一句的判断用原样信号（cur_* 不能被平均掉），
  // 历史模式（连发、回复间隔、句子长短）才用窗口聚合。
  const raw = extract(hist, her);
  const agg = aggregateWindow(hist, raw, 6);
  const sig: Sig = {
    ...raw,
    short_replies: agg.short_replies,
    double_text: agg.double_text,
    latency_ratio: agg.latency_ratio,
    her_len_mean: agg.her_len_mean,
    lat_bucket: agg.lat_bucket,
  };
  const stage = String(input.memory?.stage ?? "");
  const window = windowOf(sig, her, stage);
  const { phase, why } = phaseOf(input, window, sig);
  const investment = investmentOf(input, sig);
  const consistency = consistencyOf(input, sig);
  const rawFlags = redFlagsOf(input, sig, window.level);
  // 需求感 / 过度热情 / 装逼：先从我实际发出去的那句里查，查出来的并进红灯。
  const need = needinessOf(String(input.mine ?? ""));
  const redFlags = [...rawFlags];
  for (const f of need.flags) {
    if (!redFlags.some((r) => r.code === f.code)) redFlags.push(f);
  }
  // 计划里的每一句都打上段位，再按当前阶段该覆盖哪几段来检查。
  const plans = plansOf(input, phase, window.level, sig).map((p) => {
    const hit = bucketOf(p.line);
    return { ...p, bucket: hit.bucket, bucketWhy: hit.why };
  });
  // 窗口关着的时候不该要求「你 / 我们」：这一轮的目标只是接住，不是推进。
  const expect: Bucket[] =
    window.level === "关"
      ? ["我"]
      : phase === "收尾" || phase === "升级"
        ? ["我", "我们"]
        : phase === "筛选"
          ? ["我", "你"]
          : ["我"];
  const rhythm = coverageOf(
    plans.map((p) => p.line),
    expect,
  );
  // 逗猫棒节奏：看最近几轮她的投入走向，决定这一口兴趣该给还是该收。
  const cadenceTurns: CadenceTurn[] = turns.length
    ? turns.map((t) => ({ her: t.her, mine: t.mine }))
    : [...ctx.map((h) => ({ her: h })), ...(her ? [{ her, mine: input.mine }] : [])];
  const cadence = cadenceOf(cadenceTurns);
  const showcase = showcaseOf(input.showcase ?? [], input.memory?.likes ?? "");
  // 线下判断只在见过面之后才给，免得「初识」就被教怎么牵手。
  const date = DATE_STAGES.includes(stage)
    ? dateRead({ her, hers: ctx, mine: input.mine, stage })
    : undefined;

  return {
    phase,
    phaseWhy: why,
    window,
    investment,
    consistency,
    redFlags,
    rhythm,
    cadence,
    showcase,
    date,
    plans,
    headline: headlineOf(phase, window.level, redFlags.length, investment.ratio, rhythm.ok, cadence, showcase, date),
  };
}
