import type { Hit } from "../../web/src/core/knowledge";
import { meBlock, type MeProfile } from "../../web/src/core/me";
import { relBlock } from "../../web/src/core/relation";
import type { WritingVerdict } from "../../web/src/types";
import { cadenceOf, type CadenceTurn } from "../../web/src/core/cadence";
import { bucketsOf } from "../../web/src/core/vertical";
import type { CaseHit, PairHit, PlaybookHit } from "./knowledgeCloud";
import { buildConversationDigest } from "./conversationDigest";
import { matchDecisionCards } from "./decisionCards";
import { confirmedTime, distressed, lateQuip, otherPlans, privateHesitation, replyFocus } from "./replyQuality.mjs";
import { CADENCE, voiceDirection, voiceContext } from "./mikeyVoice";
import {
  CROSS_TOPIC_RHYTHM_WARMUP,
  MIKEY_CRITIC_CORE,
  MIKEY_EXEC_CORE,
  MIKEY_LIGHT_CORE,
  MIKEY_VOICE_LAW,
  SCENARIO_SOP_BLUEPRINTS,
  SHIT_TEST_CALLBACK_WARMUP,
  type PromptScenarioBlueprint,
  type PromptScenarioId,
} from "./promptOS";
import { buildCompiledWritingBlock, resolveWritingBattleground } from "./writingCompiler";

export type ToneMode = "default" | "playful" | "steady" | "direct" | "aggressive";

export type ScenarioId = PromptScenarioId;

export type HerPersonaId =
  | "COOL_ALPHA"
  | "SOFT_COQUETTE"
  | "SHY_CAUTIOUS"
  | "WITTY_PLAYFUL"
  | "PRAGMATIC_MATURE"
  | "BALANCED";

export type L2VerdictHint = WritingVerdict;

export interface MikeyVerdictLike {
  type?: string | null;
  temp?: string | null;
  attract?: string | null;
  attract_evidence?: string | null;
  tier?: string | null;
  tension?: string | null;
  fast_track?: boolean | null;
  interval_hours?: number | null;
  stop_contact?: boolean | null;
  shit_test?: { label?: string | null; tip?: string | null } | null;
  cautions?: string[] | null;
  reply?: { should?: boolean; label?: string | null; reason?: string | null } | null;
  stage?: { stage?: string | null; hint?: string | null } | string | null;
  gate_text?: string | null;
  asd?: string | null;
  persona?: { tags?: string[] | null } | null;
}

export interface UserMemItem {
  kind: "her_said" | "fact" | "liked_reply";
  text: string;
  her?: string;
}

export interface MikeyPromptArgs {
  text: string;
  ctx: string[];
  me?: Record<string, unknown> | null;
  rel?: Record<string, unknown> | null;
  userMem?: UserMemItem[];
  analysis?: MikeyVerdictLike | null;
  verdict?: string;
  kHits?: Hit[];
  pbHits?: PlaybookHit[];
  pairHits?: PairHit[];
  caseHits?: CaseHit[];
  example?: string | null;
  draft?: string;
  avoid?: string[];
  want: number;
  tone?: ToneMode;
  guardrails: string[];
}

/* ============================================================================
 * 1. 半句 Prompt OS 单一真理源注入（活人写手总纲 + 11 套正交场景具体作战蓝图）
 *    定义集中在 worker/src/promptOS.ts（与 docs/BANJU_PROMPT_OS.md 严格 1:1 映射）
 * ============================================================================ */

const VOICE = MIKEY_VOICE_LAW;
const EXEC_CORE = MIKEY_EXEC_CORE;

export type ScenarioBlueprint = PromptScenarioBlueprint;
const SCENARIO_BLUEPRINTS: Record<ScenarioId, ScenarioBlueprint> = SCENARIO_SOP_BLUEPRINTS;

const WARM_GOODNIGHT_RE = /(晚安|先睡啦|一会就睡|去睡啦|睡吧睡吧|明早聊|明天聊|明早再聊|睡醒再聊)/;
const COLD_DISMISS_RE = /(别烦|懒得|算了吧|不聊了|别联系|拉黑|删了|滚)/;

/** 识别「带情绪或暖意的自然晚安收尾」，避免被 L1 的 E 型硬归成「冷淡敷衍 / 断联破冰」。 */
export function isWarmGoodnight(text: string): boolean {
  const t = String(text || "").trim();
  const coreLen = t.replace(/[\s\p{P}\p{S}]/gu, "").length;
  return coreLen >= 4 && WARM_GOODNIGHT_RE.test(t) && !COLD_DISMISS_RE.test(t);
}

/** 优先级瀑布路由：把任意真实对话精准归到 11 套正交场景蓝图之一。 */
export function selectScenarioCard(
  text: string,
  ctx: string[],
  analysis?: MikeyVerdictLike | null,
): ScenarioBlueprint {
  const t = String(text || "").trim();
  const coreLen = t.replace(/[\s\p{P}\p{S}]/gu, "").length;
  const recentCtx = (ctx ?? []).slice(-3).join(" ");

  if (
    analysis?.stop_contact ||
    analysis?.type === "X" ||
    /(别联系|别再联系|别再找|不要联系|不要再联系|删了吧|拉黑|别来烦|不想聊了|报警|别骚扰|别碰我)/.test(t)
  ) {
    return SCENARIO_BLUEPRINTS.BOUNDARY_STOP;
  }
  if (
    privateHesitation(t, ctx) || analysis?.asd ||
    /(去家里|来我家|去你家|来你家|回我那|回你那|去酒店|开房|过夜|留宿|不想回宿舍|不想回家|睡你那|来陪我|想抱你|现在过来|太快了|进展太快|不太好吧|纯喝酒|纯聊天|还没准备好|孤男寡女)/.test(t)
  ) {
    return SCENARIO_BLUEPRINTS.PRIVATE_ASD;
  }
  const casualScheduleRant =
    /(早八|排课|上课|满课|早读|晚自习|体测|走方阵)/.test(t) &&
    !/(想哭|哭了|委屈|难受|焦虑|生病|发烧|被.{0,4}骂|落选|没通过|撑不住|抑郁|绝望)/.test(t);
  if (distressed.test(t) && !casualScheduleRant) return SCENARIO_BLUEPRINTS.VULNERABLE;
  if (lateQuip.test(t)) return SCENARIO_BLUEPRINTS.PLAYFUL_BLAME;
  if (/(很贵|米其林|黑珍珠|前男友|前任|条件一般|比我小|有钱|送我|买包|转账|几万)/.test(t)) {
    return SCENARIO_BLUEPRINTS.VALUE_FLEX;
  }
  if (
    analysis?.shit_test?.label ||
    /(有男朋友|有对象|有老公|每个女生|这么会聊|海王|套路|很会撩|花心|是不是对所有|嘴这么甜|没结果|浪费时间|什么关系|给个说法|你图我什么)/.test(t) ||
    (/(我还是喜欢|我更喜欢|不够高|细腰|腹肌|不如.{0,4}帅|配不上)/.test(t) && (ctx?.length ?? 0) > 0)
  ) {
    return SCENARIO_BLUEPRINTS.SHIT_TEST;
  }
  if (/(害怕|不安|孤独|孤单|崩溃|委屈|难受|想哭|好丧|压力大|想辞职|没人懂)/.test(t) && !casualScheduleRant) {
    return SCENARIO_BLUEPRINTS.VULNERABLE;
  }
  // 「睡不着 / 失眠」只有伴随真实低落焦虑线索时才进 VULNERABLE；若刚轻松聊完书/剧/日常则留给日常轻轨紧扣上文
  if (/(失眠|睡不着)/.test(t) && /(难受|烦|焦虑|痛苦|累|哭|孤单|压力|崩溃|头疼|想太多|一直想|烦躁|撑不住)/.test(`${recentCtx} ${t}`)) {
    return SCENARIO_BLUEPRINTS.VULNERABLE;
  }
  if (/(不回我|不回消息|晚回|回得?这么慢|这么晚才?回|半天才回|才回我|你都不|又不理|把我忘了|陪别的女生|哼|讨厌你)/.test(t)) {
    return SCENARIO_BLUEPRINTS.PLAYFUL_BLAME;
  }
  if (/(感冒|传染|太晚了|有点累|好累|不想出门|不想动|懒得出门|改天|下次吧|晚点再说|最近有点忙|卸妆了|自己先回|先回去了|回家洗头|回家洗澡|今晚要回家|下次再约|改天再约)/.test(t)) {
    return SCENARIO_BLUEPRINTS.SOFT_EXCUSE;
  }
  if (isWarmGoodnight(t)) {
    return SCENARIO_BLUEPRINTS.DAILY_FLIRT;
  }
  const cleanShort = t.replace(/[\s\p{P}]/gu, "");
  const isShortAck =
    analysis?.type === "E" ||
    (coreLen > 0 && coreLen <= 3 && /^(嗯+|哦+|噢+|好的|好哒|好呀|好吧|行吧|可以|哈哈|呵呵|忙去了|刚看到|收到|睡了)$/.test(cleanShort));
  if (isShortAck) {
    // 结合上文区分「嗯嗯」：上文刚在约见面 -> 顺势定局；上文开心热络 -> 日常拉扯；否则才按冷场/短回处理
    if (/^(嗯嗯+|好的|好哒|好呀|好|行|可以)$/.test(cleanShort)) {
      if (/(?:周末|周[一二三四五六日天]|今晚|明晚|明天|明早|早上|中午|下午|几点|[一二三四五六七八九十两\d]+点|出来|见面|一起|吃|喝|约好|接你|发位置|见[？?]?$)/.test(recentCtx)) {
        return SCENARIO_BLUEPRINTS.DATE_CLOSE;
      }
      if (/(?:挺开心|开心|哈哈|喜欢|期待|想你|好玩|太好了)/.test(recentCtx)) {
        return SCENARIO_BLUEPRINTS.DAILY_FLIRT;
      }
    }
    return SCENARIO_BLUEPRINTS.COLD_DRY;
  }
  if (otherPlans.test(t) && !/你.{0,4}(来|去|一起)|要不要一起/.test(t)) {
    return SCENARIO_BLUEPRINTS.DAILY_FLIRT;
  }
  if (
    confirmedTime(t, ctx) ||
    /(出来玩|有空吗|见面|见一面|一起去|一起吃|一起多呆|多呆呆|一起待|一块吃|一块去|喝一杯|看电影|约饭|下次请我|请我喝|请我吃|带我去吃|带我去喝|周末.{0,5}(?:有空|想出去玩))/.test(t) ||
    (/(?:明天|明晚|明早|今晚|后天|周[末六日])(?:中午|晚上|下午)?.{0,6}[？?]$/.test(t) && /(见|吃|喝|自习|伴手礼|逛|约|位置|一起)/.test(recentCtx)) ||
    (/(?:去不去|来不来|要不要去|几点见|几点碰头)/.test(t) && /(今晚|明[天晚早]|周末|周[一二三四五六日天]|一起|几点|约|吃|喝|逛|电影|见面|三里屯|碰头)/.test(recentCtx))
  ) {
    return SCENARIO_BLUEPRINTS.DATE_CLOSE;
  }
  if (
    (!ctx || ctx.length === 0) &&
    /(刚通过|通过了|你好|哈喽|hello|hi|很高兴认识|朋友介绍|加个微信|我通过了)/i.test(t)
  ) {
    return SCENARIO_BLUEPRINTS.FIRST_OPEN;
  }
  return SCENARIO_BLUEPRINTS.DAILY_FLIRT;
}

/**
 * 双轨分流判定（Prompt OS v6.1）：
 * - 日常碎聊、短笑、暖心晚安、普通闲聊 -> 日常活人轻轨（~380–800 字高信噪比，去网课表演欲、省 70% token）；
 * - 废测、抬价、有对象、私密矜持、撤约拉扯、约会定局、真难受、冷场破冰、深夜升温或显式强势/直约/更坏调档 -> 重装 v6.1 高框架引擎。
 */
export function isLightHumanTrack(args: {
  text: string;
  ctx: string[];
  analysis?: MikeyVerdictLike | null;
  tone?: ToneMode;
}): boolean {
  if (args.tone === "aggressive" || args.tone === "direct" || args.tone === "playful") return false;
  const sc = selectScenarioCard(args.text, args.ctx, args.analysis);
  if (sc.id !== "DAILY_FLIRT") return false;
  const bg = resolveWritingBattleground(args.text, args.ctx, sc.id);
  if (bg !== "DAILY_FLIRT") return false;
  if (args.analysis?.reply?.should === false && !isWarmGoodnight(args.text)) return false;
  return true;
}

/* ============================================================================
 * 3. 5 套正交女生性格火候校准卡（把抽象性格翻译成具体的「减什么 / 加什么」）
 * ============================================================================ */

interface PersonaCard {
  id: HerPersonaId;
  name: string;
  directive: string;
}

const PERSONA_CARDS: Record<HerPersonaId, PersonaCard> = {
  COOL_ALPHA: {
    id: "COOL_ALPHA",
    name: "高冷慕强 / 独立理智型",
    directive: "减掉幼稚贫嘴与浮夸玩笑；多用极短克制、平等干练、留白多的措辞。",
  },
  SOFT_COQUETTE: {
    id: "SOFT_COQUETTE",
    name: "感性粘人 / 情绪敏感型",
    directive: "她在表达感受时认真接一句，保持温和。",
  },
  SHY_CAUTIOUS: {
    id: "SHY_CAUTIOUS",
    name: "慢热防备 / 高矜持社恐型",
    directive: "减掉猛推与尖锐试探；多用低压力、随时可退的极轻台阶，让她毫无负担。",
  },
  WITTY_PLAYFUL: {
    id: "WITTY_PLAYFUL",
    name: "鬼马爱玩 / 毒舌互怼型",
    directive: "如果她这轮已经在玩梗，可顺着接一句。",
  },
  PRAGMATIC_MATURE: {
    id: "PRAGMATIC_MATURE",
    name: "成熟务实 / 高价值筛选型",
    directive: "减掉空画大饼与油滑调情；多给确定清晰的行动落点与不卑不亢的标准。",
  },
  BALANCED: {
    id: "BALANCED",
    name: "均衡探测态",
    directive: "按眼前这段话说，语气和上文一致。",
  },
};

export function selectHerPersonaCard(
  rel: Record<string, unknown> | null | undefined,
  analysis: MikeyVerdictLike | null | undefined,
  ctx: string[],
  currentHer: string,
): PersonaCard {
  const mbti = String(rel?.mbti ?? "").trim().toUpperCase();
  const profBlob = [
    rel?.profile,
    rel?.taboo,
    rel?.likes,
    rel?.stage,
    ...(analysis?.persona?.tags ?? []),
  ]
    .filter(Boolean)
    .join(" ");

  const herLines = [
    ...(ctx ?? [])
      .filter((l) => !/^(我|me|自己)[:：]/.test(String(l).trim()))
      .map((l) => String(l).replace(/^(她|对方)[:：]\s*/, "")),
    String(currentHer || ""),
  ].filter(Boolean);
  const herSample = herLines.join(" ");

  if (/(慢热|社恐|怕生|内向|害羞|高矜持|不太习惯|别推太急)/.test(profBlob)) {
    return PERSONA_CARDS.SHY_CAUTIOUS;
  }
  if (/(高冷|御姐|强势|慕强|独立|女强人|金融|投行|律师|高管|理智冷淡)/.test(profBlob)) {
    return PERSONA_CARDS.COOL_ALPHA;
  }
  if (/(粘人|敏感|爱撒娇|情绪化|小女生|脆弱|玻璃心|缺安全感)/.test(profBlob)) {
    return PERSONA_CARDS.SOFT_COQUETTE;
  }
  if (/(鬼马|爱玩|毒舌|互怼|话痨|外向|戏精|爱开玩笑|蹦迪|音乐节)/.test(profBlob)) {
    return PERSONA_CARDS.WITTY_PLAYFUL;
  }
  if (/(务实|成熟|直接|看条件|筛选|相亲|反感油腻)/.test(profBlob)) {
    return PERSONA_CARDS.PRAGMATIC_MATURE;
  }
  if (mbti) {
    if (["INTJ", "ENTJ", "ISTP", "INTP"].includes(mbti)) return PERSONA_CARDS.COOL_ALPHA;
    if (["INFP", "ENFP", "ESFP"].includes(mbti)) return PERSONA_CARDS.SOFT_COQUETTE;
    if (["ISFJ", "ISTJ", "INFJ", "ISFP"].includes(mbti)) return PERSONA_CARDS.SHY_CAUTIOUS;
    if (["ENTP", "ESTP", "ENFJ"].includes(mbti)) return PERSONA_CARDS.WITTY_PLAYFUL;
    if (["ESTJ", "ESFJ"].includes(mbti)) return PERSONA_CARDS.PRAGMATIC_MATURE;
  }
  if (herLines.length >= 3) {
    const softMarks = (herSample.match(/(呀|嘛|啦|呢|呜|委屈|哼|抱抱|~|～)/g) || []).length;
    const playfulMarks = (herSample.match(/(哈哈|笑死|离谱|狗头|你个|臭|哼|切|啥呀)/g) || []).length;
    const avgLen = herLines.reduce((acc, s) => acc + [...s].length, 0) / herLines.length;
    if (softMarks >= 3) return PERSONA_CARDS.SOFT_COQUETTE;
    if (playfulMarks >= 3) return PERSONA_CARDS.WITTY_PLAYFUL;
    if (avgLen <= 5.5 && softMarks === 0) return PERSONA_CARDS.COOL_ALPHA;
  }
  return PERSONA_CARDS.BALANCED;
}

/* ============================================================================
 * 4. 用户原生口癖 DNA 提炼
 * ============================================================================ */

export function extractUserSpeechDna(ctx: string[], userMem?: UserMemItem[]): string {
  const rawCtx = (ctx ?? []).map((l) => String(l).trim()).filter(Boolean);
  const myLines = rawCtx
    .filter((l) => /^(我|me|自己)[:：]/.test(l))
    .map((l) => l.replace(/^(我|me|自己)[:：]\s*/, "").trim())
    .filter(Boolean);
  const liked = (userMem ?? [])
    .filter((m) => m.kind === "liked_reply" && m.text)
    .map((m) => m.text.trim());
  const pool = myLines.length >= 2 ? myLines.slice(-6) : [...myLines, ...liked.slice(-3)];
  if (pool.length < 2) return "";

  const avgLen = pool.reduce((a, s) => a + [...s].length, 0) / pool.length;
  const cues: string[] = [];
  if (avgLen <= 9) cues.push("他本人习惯 5～10 字超短句");
  else if (avgLen >= 15) cues.push("他本人习惯 12～18 字自然口语");
  if (pool.some((s) => /^(?:行|嗯|懂|成|走)(?:[\s，,]|$)/.test(s))) {
    cues.push("他偏爱干脆短起手（行/懂/走）");
  }
  if (pool.some((s) => /(哈哈|笑死|离谱|搞笑)/.test(s))) {
    cues.push("他带一点轻松自嘲幽默感");
  }
  // WeClone 风格迁移：捕捉微信空格断句 / 语气助词 / 两连短发习惯
  const spaceSplitHits = pool.filter((s) => /[\u4e00-\u9fff]\s+[\u4e00-\u9fff]/.test(s) && !/[，,]/.test(s)).length;
  if (spaceSplitHits >= 2) {
    cues.push("他习惯用空格断句、少用逗号");
  }
  const softParticles = pool.join("").match(/[呀嘛呢咯吧哈]/g) ?? [];
  if (softParticles.length >= 3) {
    const topP = [...new Set(softParticles)].slice(0, 3).join("/");
    cues.push(`常带轻语气词（${topP}）`);
  }
  let consecutiveMyBursts = 0;
  for (let i = 1; i < rawCtx.length; i++) {
    if (/^(我|me|自己)[:：]/.test(rawCtx[i]) && /^(我|me|自己)[:：]/.test(rawCtx[i - 1])) {
      consecutiveMyBursts++;
    }
  }
  if (consecutiveMyBursts >= 1) {
    cues.push("他微信常把一句话拆成两拍短发（可用空格拆两拍）");
  }
  return cues.length ? `用户口癖：${cues.join("；")}` : "";
}

/* ============================================================================
 * 5. 编译式 System Prompt（极简人设 + 1段本轮局面与火候，控制在 ~520 字内）
 *    + 多轮 user/assistant 对话 Few-Shot（让模型靠真实对话流进入微信口语分布）
 * ============================================================================ */

export interface ChatMsg {
  role: "user" | "assistant";
  content: string;
}

/** 用一组同类场景示范口气和格式，避免通用示范把每一轮都带到同一种语气。 */
export function buildMikeyFewShotMessages(args: {
  text: string;
  ctx: string[];
  analysis?: MikeyVerdictLike | null;
  pairHits?: PairHit[];
}): ChatMsg[] {
  const sc = selectScenarioCard(args.text, args.ctx, args.analysis);
  if (args.analysis?.reply?.should === false && sc.id !== "BOUNDARY_STOP") return [];
  const rhythm = voiceContext(args.text, args.ctx);
  if (rhythm.hint && sc.id === "SHIT_TEST" && !rhythm.back && !rhythm.care) {
    // 经消融验证（E05 稳定 +4~+17 分）：废测带调侃时用异题材「上文接梗反抛」热身，教会模型自然拎上文独有词。
    return [
      { role: "user", content: SHIT_TEST_CALLBACK_WARMUP.user },
      {
        role: "assistant",
        content: [
          `读心| ${SHIT_TEST_CALLBACK_WARMUP.mind}`,
          `A| ${SHIT_TEST_CALLBACK_WARMUP.A}`,
          `B| ${SHIT_TEST_CALLBACK_WARMUP.B}`,
          `C| ${SHIT_TEST_CALLBACK_WARMUP.C}`,
        ].join("\n"),
      },
    ];
  }
  if (rhythm.self) return [];
  if (sc.id === "BOUNDARY_STOP") {
    return [
      { role: "user", content: "她刚发：以后别再给我发消息了" },
      {
        role: "assistant",
        content: [
          "读心| 她明确要求停止联系",
          "B| 好，我知道了",
          "A| 明白，我会停下",
          "C| 那就不打扰了",
        ].join("\n"),
      },
    ];
  }
  const scenarioCue: Record<Exclude<ScenarioId, "BOUNDARY_STOP">, string> = {
    PRIVATE_ASD: "她刚发：第一次见就去家里不太好吧哈哈",
    VALUE_FLEX: "她刚发：上次吃了家八百一位的日料，现在还惦记",
    SHIT_TEST: "我：我夸人一般不超过五个字。你这身挺好看。\n她刚发：呀，六个字。你平时没少哄女生吧",
    VULNERABLE: "她刚发：躺了半天还是睡不着，今天那事一直在想",
    PLAYFUL_BLAME: "她刚发：你怎么半天才回我消息啊",
    SOFT_EXCUSE: "我：晚上还去吃那家吗？\n她刚发：这两天咳嗽得厉害，今晚那顿算了吧",
    COLD_DRY: "我：你可以先看看第二集结尾\n她刚发：哦",
    DATE_CLOSE: "她刚发：我周日下午有空，上次说的那家咖啡店可以去",
    FIRST_OPEN: "她刚发：刚通过 很高兴认识你",
    DAILY_FLIRT: "她刚发：楼下那家蛋挞开门三分钟就卖完了",
  };
  const cue = scenarioCue[sc.id];
  const { tease, steady, push } = sc.shots;
  const lines = { A: tease[0], B: steady[0], C: push[0] };
  const order: (keyof typeof lines)[] = sc.id === "DATE_CLOSE" ? ["C", "A", "B"]
    : ["DAILY_FLIRT", "VALUE_FLEX", "SHIT_TEST"].includes(sc.id) ? ["A", "B", "C"] : ["B", "A", "C"];

  // 动态真人口语热身（彻底拔掉静态 shots 背台词污染！）：
  // 1) 命中 Vectorize 真人 Mikey 对答时，只放真实对答（绝不拿当前场景的静态 steady[0]/push[0] 硬拼进去让模型抄）；
  // 2) 未命中时，故意选一个【跨话题】的活人 Mikey 节奏热身，让模型只学「松弛呼吸感」，绝不照抄同场景台词。
  const normText = String(args.text || "").replace(/[\s\p{P}\p{S}]/gu, "");
  const trackKeyOf = (angle?: string): "A" | "B" | "C" => {
    if (angle === "高框架松弛" || angle === "高框架平视") return "B";
    if (angle === "顺势推进" || angle === "顺势主导推进") return "C";
    return "A";
  };
  const livePairs = (args.pairHits ?? [])
    .filter((p) => p && p.her && p.reply && p.src === "mikey")
    .filter((p) => !DIRTY_SKEL_OR_EX_RE.test(`${p.her} ${p.reply}`))
    .filter((p) => {
      const h = p.her.replace(/[\s\p{P}\p{S}]/gu, "");
      const rLen = [...p.reply.replace(/[\s\p{P}]/gu, "")].length;
      return h.length >= 2 && h !== normText && rLen >= 4 && rLen <= 28;
    })
    .slice(0, 4);

  if (livePairs.length > 0) {
    // 同一句「她刚发」若命中多个不同角度的高纯度蒸馏对答，合成为完整多轨（A|/B|/C|）真人口语热身；
    // 否则按单对流式组装（最多 2 轮），避免不同对话强行拼轨导致语境错位。
    const groups: { her: string; items: PairHit[] }[] = [];
    for (const p of livePairs) {
      const hNorm = p.her.replace(/[\s\p{P}\p{S}]/gu, "");
      const found = groups.find((g) => g.her.replace(/[\s\p{P}\p{S}]/gu, "") === hNorm);
      if (found) found.items.push(p);
      else groups.push({ her: p.her, items: [p] });
    }
    const msgs: ChatMsg[] = [];
    for (const g of groups.slice(0, 2)) {
      const byTrack = new Map<"A" | "B" | "C", PairHit>();
      for (const item of g.items) {
        const tk = trackKeyOf(item.angle);
        if (!byTrack.has(tk)) byTrack.set(tk, item);
      }
      const trackLines = (["A", "B", "C"] as const)
        .filter((tk) => byTrack.has(tk))
        .map((tk) => `${tk}| ${byTrack.get(tk)!.reply}`);
      const lead = g.items[0];
      msgs.push(
        { role: "user", content: `【真人口语语感热身，与本轮人无关】她刚发：${g.her}` },
        {
          role: "assistant",
          content: [
            `读心| ${(lead.tactic || sc.subtextHint).slice(0, 22)}，自然活人接招`,
            ...trackLines,
          ].join("\n"),
        },
      );
    }
    return msgs;
  }

  // 日常/邀约/倾诉需与 cue 有明确话题交集才注入格式示范，防止带入无关道具或模板化真难受局；
  // 其余高难博弈场景注入跨场景自然口语节奏热身，只学呼吸感、绝不泄漏同场景静态台词。
  const source = [...args.ctx, args.text].join(" ");
  if (sc.id === "DAILY_FLIRT" || sc.id === "DATE_CLOSE" || sc.id === "VULNERABLE") {
    if (![...cue.slice(4).matchAll(/(?=([\u4e00-\u9fff]{3}))/g)].some((m) => source.includes(m[1]))) return [];
    if (cue.includes(args.text.trim())) return [];
    return [
      { role: "user", content: "【另一个人的格式示范，与本轮无关】" + cue },
      {
        role: "assistant",
        content: [`读心| ${sc.subtextHint}`, ...order.map((key) => `${key}| ${lines[key]}`)].join("\n"),
      },
    ];
  }
  if (cue.includes(args.text.trim()) || (sc.id === "COLD_DRY" && !args.ctx.length)) return [];
  const shot = CROSS_TOPIC_RHYTHM_WARMUP;
  const shotMap = { A: shot.A, B: shot.B, C: shot.C };
  return [
    { role: "user", content: shot.user },
    {
      role: "assistant",
      content: [
        `读心| ${shot.mind}`,
        ...order.map((key) => `${key}| ${shotMap[key]}`),
      ].join("\n"),
    },
  ];
}

export function buildMikeySystemPrompt(args: {
  text: string;
  ctx: string[];
  rel?: Record<string, unknown> | null;
  analysis?: MikeyVerdictLike | null;
  tone?: ToneMode;
}): string {
  const sc = selectScenarioCard(args.text, args.ctx, args.analysis);
  const ps = selectHerPersonaCard(args.rel, args.analysis, args.ctx, args.text);
  if (isLightHumanTrack(args)) {
    const warmNight = isWarmGoodnight(args.text);
    const modeNote = warmNight
      ? "【本轮场景】她在自然道晚安收尾（可能带一点深夜吐槽或微脆弱）：先轻柔接住她的话，再自然暖心道晚安，绝不追问、不拖长聊、也不把她当冷淡敷衍。"
      : `【语气参考】${ps.directive}`;
    return [MIKEY_LIGHT_CORE, modeNote].join("\n\n");
  }
  const isAggressive = args.tone === "aggressive" && sc.id !== "BOUNDARY_STOP" && sc.id !== "VULNERABLE";
  const trackBlock = sc.id === "VULNERABLE"
    ? `【本轮局面（纯温暖共情三轨）】${sc.reads}\n- A（温暖共情）：先接住她此刻的难受或委屈，用熟人暖心短句，零调侃零说教。\n- B（稳稳陪伴）：表达站在她这边、愿意听她说或安静陪着的踏实感，低能量不施压。\n- C（轻柔松绑）：帮她卸下眼前压力先缓一缓，自然走心，不给建议不命令。`
    : isAggressive
      ? `【本轮局面（强势进攻三轨）】${sc.reads}\n- A（锋芒反咬）：抓上文或她原话 1 个具体词幽默反抛，带坏笑与拉扯感，不油腻不压迫。\n- B（暧昧升温）：从容有风度的偏爱或具体画面感，拉近心理距离。\n- C（果断定局）：干脆主导具体下一步时间、地点或轻松互动，陈述句牵引，不请示。`
      : `【本轮局面】${sc.reads}\n- A：${sc.tracks.tease}\n- B：${sc.tracks.steady}\n- C：${sc.tracks.push}`;
  return [
    EXEC_CORE,
    trackBlock,
    `【语气参考】${ps.directive}`,
    "【这一轮】" + voiceDirection(args.text, args.ctx, sc.id),
  ].join("\n\n");
}

export const MIKEY_SYSTEM = EXEC_CORE;

/* ============================================================================
 * 6. 二审「精挑 + 事实核查」System Prompt（同样使用零 JSON 税的 A|/B|/C| 3行输出）
 * ============================================================================ */

export const MIKEY_CRITIC_SYSTEM = MIKEY_CRITIC_CORE;

const DIRTY_SKEL_OR_EX_RE = /(辛苦啦|早点睡吧|早点休息|喝热水|多喝水|不急，慢慢来|我不是对谁都这样|到家说一声|穿衣服走|吃麦当劳|身体在报警|胖瘦先不评价|保持朋友吧|别的我不强求|我只想和你聊聊|很高兴认识你|谢谢你的夸奖|祝你们幸福)/;
const RULE_SAMPLE_RE = /（[^（）]*「[^」]*」[^（）]*）/g;

function toneDirective(tone?: ToneMode): string {
  if (tone === "aggressive") {
    return "【强势进攻模式】：主动控场、拉升暧昧张力与情绪波动，敢于先手挑逗或果断定局（时间/地点/动作由你主导牵引），不跪舔、不请示「行吗/方便吗」、不退缩自证；哪怕她提顾虑或有对象也稳住高框架自信推进（仅她明确叫停拒联时才收住）。";
  }
  if (tone === "playful") {
    return "【更坏一点】：加强抓词反咬、幽默反差与轻挑衅，带明显坏笑和情绪拉扯，绝不平淡客套。";
  }
  if (tone === "steady") {
    return "【更稳一点】：极简高框架平视短接，克制干脆、有底气，略掉多余铺垫。";
  }
  if (tone === "direct") {
    return "【直接约】：直接笃定给出具体时间、地点或低压力短约台阶，陈述句牵引，绝不问「方便吗/行吗/要不要」。";
  }
  return "";
}

/** 计算本轮精确字数建议与连续走势提示（已编译，不再给模型原始引擎黑话） */
export function analyzeConversationFlow(ctx: string[], currentHer: string, analysis?: MikeyVerdictLike | null): string {
  const recent = ctx.map((x) => x.trim()).filter((x) => /^(她|我|me|自己)[:：]/.test(x)).slice(-12);
  const notes: string[] = [];
  const turns: CadenceTurn[] = [];
  for (const line of recent) {
    const body = line.replace(/^(她|我|me|自己)[:：]\s*/, "");
    if (line.startsWith("她")) turns.push({ her: body });
    else if (turns.length) {
      const last = turns[turns.length - 1];
      last.mine = [last.mine, body].filter(Boolean).join(" ");
    }
  }
  if (turns.length >= 2 && turns.some((turn) => turn.mine)) {
    const cadence = cadenceOf([...turns, { her: currentHer }]);
    const scene = selectScenarioCard(currentHer, ctx, analysis).id;
    const pause = analysis?.reply?.should === false ||
      ["BOUNDARY_STOP", "SOFT_EXCUSE", "PRIVATE_ASD", "VULNERABLE", "COLD_DRY"].includes(scene);
    if (cadence.giveNow === "收") {
      notes.push("网聊节奏：投入往下，收一拍，暂时不补给「我们」。她明确答应了安排就照常接细节。");
    } else if (cadence.giveNow === "给" && !pause) {
      notes.push("网聊节奏：她连续给了内容，你隔了几轮没给兴趣，可轻给一点「我们」。先用已有的共同话题，有明确邀约窗口再落时间地点。");
    } else if (cadence.chased && cadence.sinceGive <= 2 && !pause) {
      notes.push("网聊节奏：她在接话，你刚给过兴趣。回到「聊你 / 聊我」等她接，已约好的事照常确认。");
    }
  }
  const herCoreLen = String(currentHer || "").replace(/[\s\p{P}\p{S}]/gu, "").length;
  if (herCoreLen > 0 && herCoreLen <= 4) {
    notes.push(`她只发了 ${herCoreLen} 字：篇幅跟着上下文，简单应答可以很短。`);
  }
  if (recent.length >= 2) {
    let meCount = 0;
    let herCount = 0;
    let lastMe = "";
    const mine: string[] = [];
    for (const line of recent) {
      const isMe = /^(我|me|自己)[:：]/.test(line);
      const body = line.replace(/^(?:她|我|me|自己)[:：]\s*/, "");
      if (isMe) {
        meCount++;
        lastMe = body;
        mine.push(body);
      } else {
        herCount++;
      }
    }
    if (meCount >= herCount + 2) notes.push("我方近期发得偏多：本轮务必精简、不追问");
    if (mine.length >= 2 && mine.slice(-3).every((line) => bucketsOf(line).every(({ bucket }) => bucket === "你"))) {
      notes.push("三段循环：前几句都在「聊你」。接她一个细节，再给一点自己的真实看法或状态，避免连着采访。");
    }
    if (lastMe && /[？?]$/.test(lastMe)) notes.push("我上一句已经问过她：本轮用陈述句或调侃，别连问");
    if (lastMe && bucketsOf(lastMe).some(({ bucket }) => bucket === "我们")) {
      notes.push("我上一句已带过共同安排。她还没接时别催，她接了就回应实际细节。");
    }
  }
  return notes.length ? notes.join("；") : "";
}

/** 构造【事实白名单 + 编译蓝图】User Prompt（彻底去除抽象大杂烩与假活动污染）。 */
export function buildMikeyUserPrompt(args: MikeyPromptArgs): string {
  const parts: string[] = [];

  const scene = selectScenarioCard(args.text, args.ctx, args.analysis).id;
  const lightMode = isLightHumanTrack({ text: args.text, ctx: args.ctx, analysis: args.analysis, tone: args.tone });
  const warmNight = isWarmGoodnight(args.text);
  const hardStop = !warmNight && (args.analysis?.reply?.should === false || scene === "BOUNDARY_STOP");

  // 1. 显式「可用事实白名单」（轻轨空档案时省去冗长废话，只在有真实信息或重轨时保留完整提示）
  const nowDoing = String((args.me as Record<string, unknown> | null)?.nowDoing ?? "").trim();
  const meStr = (meBlock((args.me ?? null) as MeProfile | null) ?? "").trim();
  let relStr = "";
  try {
    relStr = (relBlock((args.rel ?? null) as never) ?? "").trim();
  } catch {
    relStr = "";
  }
  const myFacts: string[] = [];
  if (meStr) myFacts.push(meStr.replace(/\n+/g, "｜"));
  if (nowDoing) myFacts.push(`此刻正在：${nowDoing}`);

  const whitelistLines: string[] = [];
  if (!lightMode) {
    whitelistLines.push("【双方背景参考（有档案时优先贴合真实信息；允许适度生活化小细节和幽默发挥，不与已知档案矛盾即可）】");
    whitelistLines.push(
      myFacts.length
        ? `- 关于我：${myFacts.join("｜")}`
        : "- 关于我：未填固定档案，可结合当下语境自然使用贴近生活的日常口语和轻松画面。",
    );
  } else if (myFacts.length) {
    whitelistLines.push("【背景参考】");
    whitelistLines.push(`- 关于我：${myFacts.join("｜")}`);
  }
  if (relStr) {
    if (!whitelistLines.length) whitelistLines.push("【背景参考】");
    whitelistLines.push(`- 关于她：${relStr.replace(/\n+/g, "｜")}`);
  }
  const relObj = (args.rel && typeof args.rel === "object" ? args.rel : null) as Record<string, unknown> | null;
  if (relObj) {
    const dynBits = [
      typeof relObj.goal === "string" && relObj.goal.trim() && relObj.goal.trim() !== "自动推进" ? `本阶段目标：${relObj.goal.trim().slice(0, 32)}` : "",
      typeof relObj.style_summary === "string" && relObj.style_summary.trim() ? `对她实测有效风格：${relObj.style_summary.trim().slice(0, 64)}` : "",
      typeof relObj.distill_summary === "string" && relObj.distill_summary.trim() ? `动态画像：${relObj.distill_summary.trim().slice(0, 72)}` : "",
      typeof relObj.schedule === "string" && relObj.schedule.trim() ? `作息：${relObj.schedule.trim().slice(0, 48)}` : "",
      typeof relObj.soft_spots === "string" && relObj.soft_spots.trim() ? `她最吃：${relObj.soft_spots.trim().slice(0, 56)}` : "",
      typeof relObj.promises === "string" && relObj.promises.trim() ? `未兑现约定（可自然回调）：${relObj.promises.trim().slice(0, 60)}` : "",
      typeof relObj.lessons === "string" && relObj.lessons.trim() ? `避坑教训：${relObj.lessons.trim().slice(0, 64)}` : "",
    ].filter(Boolean);
    if (dynBits.length) {
      if (!whitelistLines.length) whitelistLines.push("【背景参考】");
      whitelistLines.push(`- 动态人物卡：${dynBits.join("｜")}`);
    }
  }
  if (args.userMem?.length) {
    const memFacts = args.userMem.filter((m) => m.kind === "her_said" || m.kind === "fact").slice(0, 8);
    if (memFacts.length) {
      if (!whitelistLines.length) whitelistLines.push("【背景参考】");
      whitelistLines.push(`- 她过往提过的细节（可自然回调）：${memFacts.map((m) => m.text).join("；")}`);
    }
  }
  if (whitelistLines.length) parts.push(whitelistLines.join("\n"));

  // 2. 长程态势脉络 + 近期对话原文（轻轨跳过噪声量化雷达，专注近期真实上下文与真伏笔）
  const digest = buildConversationDigest(args.ctx, args.text, { recentLimit: 24, maxOpenLoops: 4 });
  const arcLines: string[] = [];
  if (!lightMode && digest.radarLine) arcLines.push(`长程量化雷达：${digest.radarLine}`);
  if (digest.farSummary) arcLines.push(digest.farSummary);
  if (digest.openLoops.length) arcLines.push(`前文未闭合伏笔（优先自然回调）：${digest.openLoops.join("；")}`);
  if (arcLines.length) parts.push(`【长程语境脉络】\n${arcLines.join("\n")}`);

  const convLines: string[] = [`【近期对话原文（共 ${digest.recentLines.length} 句，旧→新）】`];
  const myRecent: string[] = [];
  for (const raw of digest.recentLines) {
    const c = String(raw).trim();
    if (!c) continue;
    convLines.push(c);
    if (/^我[：:]/.test(c)) {
      myRecent.push(c.replace(/^我[：:]\s*/, "").replace(/\s*@\s*\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}\s*$/, "").trim());
    }
  }
  convLines.push(`她（刚发来）：${args.text}`);
  parts.push(convLines.join("\n"));

  const focus = replyFocus(args.text, args.ctx);
  if (args.verdict) parts.push(args.verdict);
  if (focus && !hardStop) parts.push("【当前动作，优先于推测，三档都遵守】" + focus);

  // 2.5 双轨分流：仅在真正高张力战局注入 12 战局编译造句引擎；日常碎聊走轻轨（不灌 1,100 字恋爱情景公式，避免小模型油腻过载）
  const flowNote = analyzeConversationFlow(args.ctx, args.text, args.analysis);
  const pullBack =
    digest.telemetry.flags.overInvesting ||
    /收一拍|暂时不补给/.test(flowNote);
  if (!hardStop && !lightMode) {
    const compiled = buildCompiledWritingBlock({
      text: args.text,
      ctx: args.ctx,
      scId: scene,
      maxDerivs: 2,
      pullBack,
    });
    if (compiled?.block) parts.push(compiled.block);
  }

  // 3. 精简执行校准
  const cal: string[] = [];
  if (flowNote) cal.push(flowNote);
  const dna = extractUserSpeechDna(args.ctx, args.userMem);
  if (dna) cal.push(dna);
  if (myRecent.length) {
    cal.push(`近几轮我已发过「${myRecent.slice(-4).join(" / ")}」，勿重复`);
  }
  if (digest.telemetry.flags.overInvesting) {
    cal.push("长程投资预警：我方近期字数/连发偏多，本轮务必极简短句（6-12字）、零提问零解释，立刻拉回高位框架。");
  }
  if (digest.telemetry.flags.suddenCool) {
    cal.push("长程拐点预警：她从热聊突然变冷，别追问「怎么了」，轻幽默或借前文伏笔试探一步即可。");
  }
  const topDc = matchDecisionCards(args.text, args.ctx, 2, digest.telemetry)[0];
  if (/(有男朋友|有对象|有老公)/.test(args.text) && !hardStop) {
    cal.push("她提到有对象：保持从容高价值风度，用轻松幽默接住并留出吸引钩子，严禁写「先聊着/真到那天再说/先当朋友」等低位备胎让步，也禁提抢人/不是终身制。");
  }
  if (/(你都不说自己|老问我|不说自己|轮到你了)/.test(args.text) && !hardStop) {
    cal.push("她提醒多说说自己：停止反问；三轨各自给不同角度的真实生活感或轻松反抛，若有「此刻正在」细节最多 1 轨使用，绝不三条反复嚼同一个道具。");
  }
  if (/(闺蜜|朋友).{0,6}(逛街|拍照|出去玩|玩)/.test(args.text) && !hardStop) {
    cal.push("她在说闺蜜安排：松弛幽默接画面，零需求感，绝不硬插「拍完一起吃饭」也绝不爹味说「拍完发我看看/点评一下」。");
  }
  if (topDc && !args.verdict && !hardStop) {
    cal.push(`本轮分寸参考：${topDc.rule.replace(RULE_SAMPLE_RE, "").slice(0, 95)}`);
  }
  const hasL2Verdict = Boolean(args.verdict && args.verdict.includes("当前动作："));
  const playbook = args.pbHits?.find((p) => p.src === "mikey" && p.do) || args.pbHits?.find((p) => p.do);
  if (playbook && !hardStop) {
    // 已有 L2 消化后的唯一核心动作时，大幅压瘦重复打法说明，重点保留专属雷区，防止写手指令过载变呆板
    cal.push(`实战做法参考：${playbook.when.slice(0, 32)} → ${playbook.do.replace(RULE_SAMPLE_RE, "").slice(0, hasL2Verdict ? 72 : 100)}`);
    if (playbook.avoid) {
      cal.push(`本轮专属雷区（绝对别踩）：${playbook.avoid.replace(RULE_SAMPLE_RE, "").slice(0, 72)}`);
    }
  }
  const topCase = !hasL2Verdict ? args.caseHits?.find((c) => c.takeaway) : undefined;
  if (topCase && !hardStop) {
    cal.push(`多轮战役走势参考：${topCase.takeaway.replace(RULE_SAMPLE_RE, "").slice(0, 84)}`);
  }
  if (!hardStop) {
    // 信噪比减肥：写手只拿最命中的 1-2 条精炼原则（完整 3-4 条已由 L2 判断大脑消化），避免教科书讲义塞满上下文
    const kLimit = hasL2Verdict ? 1 : 2;
    const principles = (args.kHits ?? []).filter((hit) => hit.text).slice(0, kLimit);
    if (principles.length) {
      cal.push("本轮命中的知识库实战原则："
        + principles.map((hit) => hit.text.replace(RULE_SAMPLE_RE, "").slice(0, 120)).join("；"));
    }
  }
  const td = toneDirective(args.tone);
  if (td && !hardStop) cal.push(td);
  if (args.draft) cal.push(`用户草稿：${args.draft}（保留原意升级为自然口语）`);
  for (const s of (args.avoid ?? []).slice(0, 4)) cal.push(`禁重复：${s}`);
  for (const g of (args.guardrails ?? []).slice(0, 2)) cal.push(g);
  if (cal.length) parts.push(`【注意】\n- ${cal.join("\n- ")}`);

  // 4. 无污染真人参考对答（放行最贴合的 3 组高纯度 Mikey 对答，学接法与口语节奏，不稀释她刚发来的那句话）
  const safePairs = (hardStop ? [] : args.pairHits ?? [])
    .filter((p) => p && p.her && p.reply)
    .filter((p) => !DIRTY_SKEL_OR_EX_RE.test(`${p.her} ${p.reply}`))
    .slice(0, 3);
  if (safePairs.length) {
    parts.push(
      `【真人对答语感参考（学接法和口语停顿，不照抄正文）】\n${safePairs
        .map((p) => `- 她「${p.her}」→ 回「${p.reply}」${p.tactic ? `（${p.tactic.slice(0, 28)}）` : ""}`)
        .join("\n")}`,
    );
  } else if (!hardStop && args.example && !DIRTY_SKEL_OR_EX_RE.test(args.example)) {
    parts.push(`【近似场景的口语参考】${args.example}（只学自然停顿，内容以这段对话为准。）`);
  }

  const want = Math.max(1, Math.round(args.want ?? 8));
  if (want >= 3) {
    const a = Math.ceil(want / 3);
    const b = Math.ceil((want - a) / 2);
    const c = want - a - b;
    parts.push(`先写 1 行「读心|」，再输出 ${want} 行（A| ${a}行、B| ${b}行、C| ${c}行）。按当前这一步，把最适合直接发的一档放最前。不要其他文字。`);
  } else {
    parts.push(`直接输出 ${want} 行（用 A|/B|/C| 开头，不要和上面重复），不要其他文字。`);
  }

  return parts.join("\n\n");
}

/** 构建第二阶段「挑刺 + 事实核查」精修提示词 */
export function buildMikeyCriticPrompt(
  her: string,
  ctx: string[],
  candidates: { text: string; angle?: string; move?: string; subtext?: string }[],
  tone?: ToneMode,
  nowDoing?: string,
  rel?: Record<string, unknown> | null,
  analysis?: MikeyVerdictLike | null,
  me?: Record<string, unknown> | null,
  verdict?: string,
): string {
  const sc = selectScenarioCard(her, ctx, analysis);
  const ps = selectHerPersonaCard(rel, analysis, ctx, her);
  const meStr = (meBlock((me ?? null) as MeProfile | null) ?? "").trim();
  const knownMe = [meStr.replace(/\n+/g, "｜"), nowDoing ? `此刻：${nowDoing.trim()}` : ""]
    .filter(Boolean)
    .join("｜");

  const lines: string[] = [];
  const criticDigest = buildConversationDigest(ctx, her, { recentLimit: 20, maxOpenLoops: 4 });
  if (criticDigest.radarLine) lines.push(`长程态势：${criticDigest.radarLine}`);
  if (criticDigest.openLoops.length) lines.push(`前文可保留伏笔：${criticDigest.openLoops.join("；")}`);
  const tailCtx = criticDigest.recentLines;
  if (tailCtx.length) lines.push(`近期上文（共 ${tailCtx.length} 句）：\n${tailCtx.join("\n")}`);
  lines.push(`她刚发的这句：${her}`);
  lines.push(`本轮局面：${sc.reads} ${ps.directive}`);
  lines.push(voiceDirection(her, ctx, sc.id));
  const focus = replyFocus(her, ctx);
  if (verdict) lines.push(verdict);
  if (focus && analysis?.reply?.should !== false) lines.push("优先于推测，三档都遵守：" + focus);
  lines.push(
    knownMe
      ? `【我方档案参考】：${knownMe}（优先贴合真实信息不矛盾；允许适度生活化幽默和顺口画面）`
      : `【我方档案参考】：无固定档案（允许适度生活化细节和幽默画面，避免离谱夸大即可）`,
  );
  const td = toneDirective(tone);
  if (td && sc.id !== "BOUNDARY_STOP") lines.push(`档位：${td}`);
  lines.push("候选列表：");
  candidates.forEach((c, idx) => {
    const tag = [c.angle, c.move, c.subtext ? `潜台词:${c.subtext}` : ""].filter(Boolean).join(" · ");
    lines.push(`${idx + 1}. ${c.text}${tag ? `（${tag}）` : ""}`);
  });
  lines.push("A| / B| / C| 各输出 1 行，先出最符合本轮节奏的那一档。");
  return lines.join("\n\n");
}
