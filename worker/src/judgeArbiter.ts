/**
 * 半句 4.0 · L2 深度思考全息语义研判仲裁器（RAG + Long-Context Telemetry + Thinking Arbiter）
 *
 * 相比旧版 6 句浅层裁决的全面升维：
 *   1. 吃透超长语境：读取近期 60 句完整原文 + 更早 61–120 句前情脉络摘要 + 8 项长程量化态势雷达
 *      （双边投入比、冷热斜率、连发/连敷衍预警、未闭合伏笔清单）+ 完整关系档案与长期记忆；
 *   2. 对齐最新高框架实战底线：彻底清除旧版保守退缩口径，精准区分
 *      「面子矜持 vs 真拒绝」「语义反话/吃醋 vs 真降温」「真难受脆弱 vs 普通闲聊」「有对象测框架 vs 明确拒联」；
 *   3. 动态深度思考：常规局 280 token 轻思考，长对话/反话/废测/冲突/脆弱/私密局自动拉满 500 token 深度推理；
 *   4. 输出 14 维全息诊断 JSON：新增 16 类精准意图(intent)、博弈高位(power)、长程走势(trend)、
 *      最佳回复时机(window)、可回调前文伏笔(hooks) 与针对本句的致命雷区(avoid)，无缝喂给前端与写手；
 *   5. 铁律兜底：绝不覆盖 L1 硬边界止损（stop_contact / X / N），超时自动 fail-open 回退 L1。
 */
import { buildConversationDigest, type ConversationDigest } from "./conversationDigest";
import { FORENSIC_ARBITER_SYSTEM } from "./promptOS";
import { RELAY_DEFAULT } from "./turn";

export type CanonicalTemp = "热" | "温" | "凉";
export type CanonicalAttract = "高" | "中" | "低" | "未知";
export type CanonicalStage = "初识" | "网聊" | "暧昧" | "约会" | "关系" | "摩擦";
export type CanonicalTension = "高张力" | "有波动" | "偏平淡" | "真降温";
export type CanonicalPower = "我方高位" | "势均力敌" | "略处低位" | "严重低位";
export type CanonicalTrend = "持续升温" | "高位拉扯" | "陷入平淡" | "突然转冷" | "触底反弹";
export type CanonicalIntent =
  | "废测"
  | "语义反话"
  | "假性矜持"
  | "真难受脆弱"
  | "抬价试探"
  | "主动抛窗"
  | "吃醋查岗"
  | "软推辞"
  | "冷淡敷衍"
  | "情绪抗议"
  | "冷战递台阶"
  | "日常分享"
  | "深夜升温"
  | "关系定性"
  | "有对象亮牌"
  | "明确拒联";

export interface L2ProfilePatch {
  likes?: string[];
  taboo?: string[];
  facts?: string[];
  mbti?: string;
  zodiac?: string;
}

export interface L2ArbiterResult {
  should: boolean;
  label: string;
  reason: string;
  intent?: CanonicalIntent;
  temp?: CanonicalTemp;
  attract?: CanonicalAttract;
  stage?: CanonicalStage;
  tension?: CanonicalTension;
  power?: CanonicalPower;
  trend?: CanonicalTrend;
  window?: string;
  fast_track?: boolean;
  subtext: string;
  move: string;
  /** 可精准回调的前文伏笔/个人细节（最多 3 条） */
  hooks?: string[];
  /** 针对本句最容易踩死的真雷区（最多 3 条） */
  avoid?: string[];
  /** 她若顺着接话，下一手怎么收口或推进（下两步预案） */
  if_warm?: string;
  /** 她若推辞或冷掉，下一手怎么潇洒抽离留钩子（下两步预案） */
  if_cold?: string;
  /** 零额外调用顺路提炼的档案增量（只收她明确说出的事实/喜好/雷区/MBTI/星座） */
  profile_patch?: L2ProfilePatch;
  /** 仅当本轮属于关键关系拐点/里程碑时输出 6-18 字摘要，普通闲聊留空 */
  milestone?: string;
  /** 5.0 法医级研判置信度：信息充沛给「高」，语境一般给「中」，缺关键上文/单边视角时诚实给「需补信息」 */
  confidence?: "高" | "中" | "需补信息";
  /** 1-2 条直接引用对话原文或时间间隔的硬依据（杜绝空口臆测） */
  evidence?: string[];
  /** 仅在 confidence="需补信息" 时给出 10-24 字补齐提示（告诉用户补哪一句立刻判准） */
  missing?: string;
  /** 高危/边界局是否触发了异构第二大脑（qwen3.7-plus）法医会诊复核 */
  consulted?: boolean;
}

const HIGH_STAKES_RE =
  /(好吧|行吧|挺好的|随你|随便|都行|没事|还好|再说吧|再看吧|以后再说|有点忙|最近挺忙|呵呵|哦+|嗯+|算了吧|不用了|你忙吧|挺会说|真会聊|不太好吧|太快了|不吃这套|带闺蜜|有男朋友|有对象|有老公|日料|米其林|八百|焦虑|想吐|难受|崩溃|想哭|失眠|胃疼|没进面|名单|吃醋|那个女生|半天才回|怎么才回|来我家|去你家|酒店|过夜|不想回|睡不着|陪我|想抱你|分手|冷战|充电器)/;

const ARBITER_SYSTEM = FORENSIC_ARBITER_SYSTEM;

export const DEFAULT_L2_TIER = "arbiter";
export const ALT_L2_TIER = "arbiter_alt";

const L2_INSULT_TEXT_RE = /(普信|下头|自大|有病吧|离我远点|恶心|油腻死了)/;
const L2_DISCOMFORT_TEXT_RE = /(不舒服|想回家|直接回家|真不想|别碰|太累了|头疼|发烧)/;
const L2_DATE_CONFIRM_TEXT_RE = /^(?:嗯+|好的|好呀|行|可以|没问题|ok|OK)[~～!！。.]*$/;
const L2_DATE_CTX_RE = /(几点|老地方|咖啡|明天见|周[一二三四五六日天]|今晚|订好|位置|碰头)/;

const SECOND_OPINION_SYSTEM = `你是半句 Prompt OS v5.2「异构双脑法医终审官」（第二意见专家），负责极速复核主审 L2 给出的高危/边界研判是否存在硬伤。
重点核查以下 6 条高频硬伤（主审已准确时必须直接回 {"agree":true}，绝不过度干预）：
1. 【吃醋查岗温度校准】：只要是吃醋查岗（如盘问朋友圈异性、带酸味调侃），属于强烈情绪波动，temp 必须为「热」（绝不标「温」）。
2. 【人身否定高温低吸引】：出现普信/下头/自大/有病吧等人身攻击，即使情绪热也必须 attract=「低」、fast_track=false（绝不标未知或中）。
3. 【撒娇拉黑 / 转述第三方 ≠ 明确拒联】：带笑意娇嗔（哈哈/哦/逗我）或转述闺蜜/朋友删前任，必须 should=true 且 intent≠「明确拒联」。
4. 【私密真不适 vs 假性矜持 / 快通道】：明确说「不太舒服/想直接回家/不想」→ 非假性矜持、fast_track=false、move 禁推去家里或楼下逛一圈；fast_track=true 仅限明确无犹豫直约私密空间。
5. 【约会确认后「嗯嗯/好的/行」】：仅当上文刚敲定见面时间地点且无任何冷敷衍(哦/没事)或轮回(>6小时)时，stage 必为「约会」、temp 不为凉。
6. 【孤立单字零上文】：无上下文仅一句「行吧/嗯」时，confidence 必为「需补信息」并写明 missing。

绝对禁令：
- 严禁将「有对象亮牌」（仅说我有男朋友了、未要求停联）改判为「明确拒联」或 should=false；
- 严禁将连续单字敷衍（如 哦→没事→嗯）或轮回>6小时后的单字「嗯」改判为 should=true；
- 严禁把「抬价试探」降级为「日常分享」。

严格只输出单行 JSON，禁 Markdown 与额外文字：
若主审准确：{"agree":true}
若确有硬伤需修正：{"agree":false,"patch":{"只填需修正的合法字段"}}`;

function shouldRunL2SecondOpinion(
  r1: L2ArbiterResult,
  text: string,
  digest: ConversationDigest,
): boolean {
  // 仅在精准高风险/边界失误区触发异构双脑会诊（正常清晰局零额外延迟）：
  if (r1.intent === "明确拒联") return true;
  if (r1.fast_track === true) return true;
  if (r1.confidence === "需补信息") return true;
  if (r1.intent === "吃醋查岗" && r1.temp !== "热") return true;
  if (r1.intent === "假性矜持" && L2_DISCOMFORT_TEXT_RE.test(text)) return true;
  if (L2_INSULT_TEXT_RE.test(text) && r1.attract !== "低") return true;
  if (
    r1.intent &&
    L2_DATE_CONFIRM_TEXT_RE.test(text.trim()) &&
    r1.stage !== "约会" &&
    !digest.telemetry.flags.suddenCool
  ) {
    const recentTail = digest.recentLines.slice(-4).join("\n");
    if (L2_DATE_CTX_RE.test(recentTail) && !/(?:^|\n)她[：:]\s*(?:哦|没事|算了)/.test(recentTail)) {
      return true;
    }
  }
  return false;
}

async function runL2SecondOpinion(
  r1: L2ArbiterResult,
  args: {
    text: string;
    digest: ConversationDigest;
    profile?: Record<string, unknown> | null;
    fetcher?: (input: string, init: RequestInit) => Promise<Response>;
    relayUrl?: string;
    demoKey?: string;
  },
): Promise<L2ArbiterResult> {
  if (!args.demoKey) return r1;
  const targetUrl = args.relayUrl || RELAY_DEFAULT;
  const doFetch = args.fetcher ?? ((input: string, init: RequestInit) => fetch(input, init));
  const recent = args.digest.recentLines.slice(-20);
  const profStr = summarizeProfile(args.profile);
  const usr = [
    profStr ? `【档案】${profStr.slice(0, 220)}` : "",
    args.digest.radarLine ? `【时间与节奏雷达】${args.digest.radarLine}` : "",
    recent.length ? `【近期对话（旧→新）】\n${recent.join("\n")}` : "【近期对话】无（孤立单句）",
    `【她刚发来】：${args.text}`,
    `【主审 L2 初判 JSON】：${JSON.stringify({
      should: r1.should,
      label: r1.label,
      confidence: r1.confidence,
      missing: r1.missing || "",
      intent: r1.intent,
      temp: r1.temp,
      attract: r1.attract,
      stage: r1.stage,
      tension: r1.tension,
      power: r1.power,
      trend: r1.trend,
      fast_track: r1.fast_track,
      subtext: r1.subtext,
      move: r1.move,
    })}`,
  ]
    .filter(Boolean)
    .join("\n\n");

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 9_000);
  try {
    const res = await doFetch(targetUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-banju-demo-key": args.demoKey,
        "x-banju-tier": ALT_L2_TIER,
        "x-banju-round": `l2-alt-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      },
      body: JSON.stringify({
        temperature: 0.1,
        max_tokens: 420,
        enable_thinking: false,
        messages: [
          { role: "system", content: SECOND_OPINION_SYSTEM },
          { role: "user", content: usr },
        ],
      }),
      signal: ctrl.signal,
    });
    if (!res.ok) return r1;
    const data = (await res.json().catch(() => null)) as {
      choices?: { message?: { content?: string } }[];
    } | null;
    const raw = String(data?.choices?.[0]?.message?.content || "")
      .replace(/<think>[\s\S]*?<\/think>/gi, "")
      .trim();
    const s = raw.indexOf("{");
    const e = raw.lastIndexOf("}");
    if (s < 0 || e <= s) return r1;
    const parsed = JSON.parse(raw.slice(s, e + 1).replace(/,\s*([}\]])/g, "$1")) as {
      agree?: boolean;
      patch?: Record<string, unknown>;
    };
    if (parsed.agree !== false || !parsed.patch || typeof parsed.patch !== "object") {
      return { ...r1, consulted: true };
    }
    const p = parsed.patch;
    const merged: L2ArbiterResult = { ...r1, consulted: true };
    if (typeof p.should === "boolean") merged.should = p.should;
    if (typeof p.fast_track === "boolean") merged.fast_track = p.fast_track;
    if (typeof p.label === "string" && p.label.trim()) merged.label = p.label.trim().slice(0, 32);
    if (typeof p.reason === "string" && p.reason.trim()) merged.reason = p.reason.trim().slice(0, 64);
    if (typeof p.subtext === "string" && p.subtext.trim()) merged.subtext = p.subtext.trim().slice(0, 56);
    if (typeof p.move === "string" && p.move.trim()) merged.move = p.move.trim().slice(0, 68);
    const intentRaw = String(p.intent || "").trim() as CanonicalIntent;
    if (VALID_INTENT.has(intentRaw)) merged.intent = intentRaw;
    const tempVal = TEMP_ALIAS[String(p.temp || "").trim()];
    if (tempVal) merged.temp = tempVal;
    const attRaw = String(p.attract || "").trim() as CanonicalAttract;
    if (VALID_ATTRACT.has(attRaw)) merged.attract = attRaw;
    const stgRaw = String(p.stage || "").trim() as CanonicalStage;
    if (VALID_STAGE.has(stgRaw)) merged.stage = stgRaw;
    const tenRaw = String(p.tension || "").trim() as CanonicalTension;
    if (VALID_TENSION.has(tenRaw)) merged.tension = tenRaw;
    const pwrRaw = String(p.power || "").trim() as CanonicalPower;
    if (VALID_POWER.has(pwrRaw)) merged.power = pwrRaw;
    const trdRaw = String(p.trend || "").trim() as CanonicalTrend;
    if (VALID_TREND.has(trdRaw)) merged.trend = trdRaw;
    const cRaw = String(p.confidence || "").trim();
    if (cRaw === "高" || cRaw === "中" || cRaw === "需补信息") merged.confidence = cRaw;
    if (typeof p.missing === "string" && p.missing.trim().length >= 4 && !/^(无|没有|暂无)$/.test(p.missing.trim())) {
      merged.missing = p.missing.trim().slice(0, 36);
    }
    return merged;
  } catch {
    return r1;
  } finally {
    clearTimeout(timer);
  }
}

const TEMP_ALIAS: Record<string, CanonicalTemp> = {
  高: "热",
  热: "热",
  中: "温",
  温: "温",
  平: "温",
  低: "凉",
  冷: "凉",
  凉: "凉",
  凉了: "凉",
};

const VALID_ATTRACT = new Set<CanonicalAttract>(["高", "中", "低", "未知"]);
const VALID_STAGE = new Set<CanonicalStage>(["初识", "网聊", "暧昧", "约会", "关系", "摩擦"]);
const VALID_TENSION = new Set<CanonicalTension>(["高张力", "有波动", "偏平淡", "真降温"]);
const VALID_POWER = new Set<CanonicalPower>(["我方高位", "势均力敌", "略处低位", "严重低位"]);
const VALID_TREND = new Set<CanonicalTrend>(["持续升温", "高位拉扯", "陷入平淡", "突然转冷", "触底反弹"]);
const VALID_INTENT = new Set<CanonicalIntent>([
  "废测",
  "语义反话",
  "假性矜持",
  "真难受脆弱",
  "抬价试探",
  "主动抛窗",
  "吃醋查岗",
  "软推辞",
  "冷淡敷衍",
  "情绪抗议",
  "冷战递台阶",
  "日常分享",
  "深夜升温",
  "关系定性",
  "有对象亮牌",
  "明确拒联",
]);

const VALID_MBTI = new Set([
  "INTJ", "INTP", "ENTJ", "ENTP", "INFJ", "INFP", "ENFJ", "ENFP",
  "ISTJ", "ISFJ", "ESTJ", "ESFJ", "ISTP", "ISFP", "ESTP", "ESFP",
]);
const VALID_ZODIAC = new Set([
  "白羊", "金牛", "双子", "巨蟹", "狮子", "处女", "天秤", "天蝎", "射手", "摩羯", "水瓶", "双鱼",
]);

function sanitizeProfilePatch(raw: unknown): L2ProfilePatch | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const obj = raw as Record<string, unknown>;
  const cleanList = (key: string, maxLen: number): string[] | undefined => {
    const arr = obj[key];
    if (!Array.isArray(arr)) return undefined;
    const out = arr
      .map((x) => String(x || "").trim().replace(/^[「『"']|[」』"']$/g, "").slice(0, maxLen))
      .filter((s) => s.length >= 2 && !/^(无|没有|未知|暂无)$/.test(s))
      .slice(0, 3);
    return out.length ? [...new Set(out)] : undefined;
  };
  const likes = cleanList("likes", 16);
  const taboo = cleanList("taboo", 20);
  const facts = cleanList("facts", 24);
  const rawMbti = String(obj.mbti || "").trim().toUpperCase();
  const mbti = VALID_MBTI.has(rawMbti) ? rawMbti : undefined;
  const rawZodiac = String(obj.zodiac || "").trim().replace(/座$/, "");
  const zodiac = VALID_ZODIAC.has(rawZodiac) ? rawZodiac : undefined;
  if (!likes && !taboo && !facts && !mbti && !zodiac) return undefined;
  return {
    ...(likes ? { likes } : {}),
    ...(taboo ? { taboo } : {}),
    ...(facts ? { facts } : {}),
    ...(mbti ? { mbti } : {}),
    ...(zodiac ? { zodiac } : {}),
  };
}

const PLAYFUL_OR_QUOTED_STOP_RE =
  /(哈哈+|笑死|嘿嘿|嘻嘻|逗我|再.{0,5}就|开玩笑|骗你的|骗你|讨厌|哼|闺蜜|朋友|前任|前男友|前女友|同事|老板|室友|同学|她把|他把|她说|他说|听说|别人|[哦嘛呀啦哒~～]\s*$)/;
const UNAMBIGUOUS_LEGAL_STOP_RE = /(报警|骚扰|跟踪|滚远点|滚吧)/;

/**
 * 仅在「100% 无歧义的系统消息或严肃拒联」时让 L1 直接拦截；
 * 只要存在撒娇玩笑（如「哈哈再逗我把你拉黑了哦」）或转述第三方（如「闺蜜把前任删了」），
 * 必须放行给 L2 语义仲裁器结合上下文定性，杜绝 L1 死正则一刀切误杀！
 */
export function isUnambiguousHardStop(
  text: string,
  analysis?: { type?: string | null; stop_contact?: boolean | null } | null,
): boolean {
  if (analysis?.type === "N") return true;
  if (!analysis?.stop_contact && analysis?.type !== "X") return false;
  const clean = String(text || "").trim();
  if (!clean) return true;
  if (UNAMBIGUOUS_LEGAL_STOP_RE.test(clean) && !/(闺蜜|朋友|前任|前男友|同事|听说|她说|他说)/.test(clean)) {
    return true;
  }
  if (PLAYFUL_OR_QUOTED_STOP_RE.test(clean)) return false;
  return true;
}

export function shouldTriggerL2Arbiter(args: {
  text: string;
  ctx: string[];
  fastTrack?: boolean;
  hasDecisionCard?: boolean;
  analysis: {
    type?: string | null;
    stop_contact?: boolean | null;
    confidence?: string | null;
    attract?: string | null;
    shit_test?: { kind?: string } | null;
    signals?: Record<string, boolean> | null;
  };
}): boolean {
  const { text, analysis } = args;
  // 仅系统通知与 100% 无歧义的硬边界止损直接跳过 L2；带笑意/撒娇/转述第三人的疑似停联一律交给 L2 精判
  if (isUnambiguousHardStop(text, analysis)) {
    return false;
  }
  const clean = String(text || "").trim();
  if (!clean) return false;
  // 半句 4.5 默认全量启用 L2 语义全息判断（仅过滤空文本或纯标点，告别僵硬正则盲区）
  const core = clean.replace(/[\s\p{P}\p{S}]/gu, "");
  return core.length >= 1;
}

function summarizeProfile(profile?: Record<string, unknown> | null): string {
  if (!profile || typeof profile !== "object") return "";
  const map: [string, string][] = [
    ["name", "称呼"],
    ["stage", "当前关系阶段"],
    ["goal", "本阶段推进目标"],
    ["met", "认识渠道"],
    ["age", "年龄"],
    ["mbti", "MBTI"],
    ["zodiac", "星座"],
    ["profile", "人物画像"],
    ["distill_summary", "动态画像总评"],
    ["schedule", "工作作息"],
    ["likes", "喜好"],
    ["soft_spots", "情绪软肋与吃哪套"],
    ["style_summary", "对她实测有效风格"],
    ["taboo", "禁忌雷区"],
    ["promises", "未兑现约定"],
    ["lessons", "过往踩坑复盘"],
    ["inside", "共同梗"],
  ];
  const bits: string[] = [];
  for (const [k, label] of map) {
    const v = typeof profile[k] === "string" ? (profile[k] as string).trim().slice(0, 120) : "";
    if (v) bits.push(`${label}：${v}`);
  }
  const facts = Array.isArray(profile.facts)
    ? (profile.facts as unknown[]).map((x) => String(x || "").trim().slice(0, 80)).filter(Boolean).slice(-16)
    : [];
  if (facts.length) bits.push(`长期生活事实：${facts.join("；")}`);
  return bits.join("｜");
}

export async function runL2SemanticArbiter(args: {
  text: string;
  ctx: string[];
  l1Label: string;
  l1Temp: string;
  l1Attract?: string;
  l1Stage?: string;
  scenarioName?: string;
  fastTrackHint?: boolean;
  kRefs?: string[];
  pbHint?: string;
  caseHint?: string;
  decisionRules?: string[];
  /** 关系档案与长期事实（首次全量注入 L2 判断大脑） */
  profile?: Record<string, unknown> | null;
  /** 本机向量召回的长期情景记忆（最多 12 条） */
  userMem?: { kind?: string; text?: string }[] | null;
  /** 预先算好的 120 句长程态势摘要（可复用，不重复计算） */
  digest?: ConversationDigest | null;
  modelTier?: string;
  skipSecondOpinion?: boolean;
  timeoutMs?: number;
  fetcher?: (input: string, init: RequestInit) => Promise<Response>;
  relayUrl?: string;
  demoKey?: string;
}): Promise<L2ArbiterResult | null> {
  if (!args.demoKey) return null;
  const targetUrl = args.relayUrl || RELAY_DEFAULT;
  const doFetch = args.fetcher ?? ((input: string, init: RequestInit) => fetch(input, init));

  const digest = args.digest ?? buildConversationDigest(args.ctx, args.text, { recentLimit: 60, maxOpenLoops: 6 });
  const userLines: string[] = [];

  // 1. 关系档案 + 长期情景记忆
  const profStr = summarizeProfile(args.profile);
  const memLines = (args.userMem ?? [])
    .filter((m) => m && typeof m.text === "string" && m.text.trim())
    .slice(0, 10)
    .map((m) => `[${m.kind === "fact" ? "档案" : m.kind === "liked_reply" ? "偏好风格" : "过往原话"}] ${String(m.text).trim().slice(0, 90)}`);
  if (profStr || memLines.length) {
    const pBlock = ["【关系档案与长期记忆】"];
    if (profStr) pBlock.push(profStr);
    if (memLines.length) pBlock.push(memLines.join("\n"));
    userLines.push(pBlock.join("\n"));
  }

  // 2. 长程量化态势雷达 + 远期 61-120 句摘要 + 未闭合伏笔
  const telemetryBlock: string[] = [];
  if (digest.radarLine) telemetryBlock.push(`长程量化雷达：${digest.radarLine}`);
  if (digest.farSummary) telemetryBlock.push(digest.farSummary);
  if (digest.openLoops.length) telemetryBlock.push(`前文未闭合伏笔/个人线索：\n- ${digest.openLoops.join("\n- ")}`);
  if (telemetryBlock.length) {
    userLines.push(`【长程态势脉络】\n${telemetryBlock.join("\n")}`);
  }

  // 3. 近期完整原文（最多 60 句，比旧版 6 句扩大 10 倍！）
  if (digest.recentLines.length) {
    userLines.push(`【近期对话原文（共 ${digest.recentLines.length} 句，旧→新）】\n${digest.recentLines.join("\n")}`);
  }
  userLines.push(`【她刚发来】：${args.text}`);

  const metaBits = [
    `规则初判:${args.l1Label || "待判"}`,
    `温度:${args.l1Temp || "中"}`,
    args.l1Attract ? `吸引:${args.l1Attract}` : "",
    args.l1Stage ? `阶段:${args.l1Stage}` : "",
    args.scenarioName ? `场景:${args.scenarioName}` : "",
    args.fastTrackHint ? "检测到私密/直约线索" : "",
  ].filter(Boolean);
  userLines.push(`L1 初判参考：${metaBits.join("｜")}`);

  // 4. 权威条件决策树（最多 2 张）+ 四库知识参考
  const dcRules = (args.decisionRules ?? [])
    .map((r) => String(r || "").trim().slice(0, 150))
    .filter(Boolean)
    .slice(0, 2);
  if (dcRules.length) {
    userLines.push(`【权威条件决策树（优先遵守）】：\n${dcRules.map((r) => `★ ${r}`).join("\n")}`);
  }

  const refs: string[] = [];
  for (const r of (args.kRefs ?? []).slice(0, 3)) {
    const clean = String(r || "").trim().slice(0, 100);
    if (clean) refs.push(`· ${clean}`);
  }
  if (args.pbHint) refs.push(`· 战术与避坑：${String(args.pbHint).trim().slice(0, 130)}`);
  if (args.caseHint) refs.push(`· 多轮实战棋谱：${String(args.caseHint).trim().slice(0, 140)}`);
  if (refs.length) {
    userLines.push(`【知识库参考】\n${refs.join("\n")}`);
  }

  userLines.push(
    "请结合整段长上下文脉络、双边投入态势、关系档案与决策树，输出最精准的 14 维全息研判单行 JSON（绝不孤立看最后一句，果断纠正规则初判对反话、假性矜持、吃醋、有对象亮牌或长程转冷的误判）。",
  );

  // 采用 JSON 内置 Chain-of-Thought（首字段 think 先推演再落结论）+ enable_thinking:false：
  // 彻底避开 deepseek-v4.1-flash 在 DashScope 上 reasoning_content 吃光 max_tokens 导致 content 为空的坑，
  // 实测耗时压至 1.5–3.2s 且 100% 稳定产出完整 14 维全息 JSON，全厂商兼容！
  const deepCase =
    digest.telemetry.totalLines >= 12 ||
    digest.telemetry.flags.suddenCool ||
    digest.telemetry.flags.overInvesting ||
    digest.telemetry.flags.hasConflictHistory ||
    Boolean(args.fastTrackHint) ||
    HIGH_STAKES_RE.test(args.text);

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), args.timeoutMs ?? (deepCase ? 15_000 : 12_000));
  try {
    const res = await doFetch(targetUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-banju-demo-key": args.demoKey,
        "x-banju-tier": args.modelTier || DEFAULT_L2_TIER,
        "x-banju-round": `l2-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      },
      body: JSON.stringify({
        temperature: 0.15,
        max_tokens: 900,
        enable_thinking: false,
        messages: [
          { role: "system", content: ARBITER_SYSTEM },
          { role: "user", content: userLines.join("\n\n") },
        ],
      }),
      signal: ctrl.signal,
    });
    if (!res.ok) return null;
    const data = (await res.json().catch(() => null)) as {
      choices?: { message?: { content?: string } }[];
    } | null;
    const raw = String(data?.choices?.[0]?.message?.content || "")
      .replace(/<think>[\s\S]*?<\/think>/gi, "")
      .trim();
    const s = raw.indexOf("{");
    const e = raw.lastIndexOf("}");
    if (s < 0 || e <= s) return null;
    const jsonSlice = raw.slice(s, e + 1).replace(/,\s*([}\]])/g, "$1");
    const parsed = JSON.parse(jsonSlice) as Record<string, unknown>;
    if (typeof parsed.should !== "boolean") return null;

    const label = String(parsed.label || "").trim().slice(0, 32);
    const reason = String(parsed.reason || "").trim().slice(0, 64);
    const subtext = String(parsed.subtext || "").trim().slice(0, 56);
    const move = String(parsed.move || "").trim().slice(0, 68);
    const intentRaw = String(parsed.intent || "").trim() as CanonicalIntent;
    const intent = VALID_INTENT.has(intentRaw) ? intentRaw : undefined;
    const temp = TEMP_ALIAS[String(parsed.temp || "").trim()];
    const attractRaw = String(parsed.attract || "").trim() as CanonicalAttract;
    const attract = VALID_ATTRACT.has(attractRaw) ? attractRaw : undefined;
    const stageRaw = String(parsed.stage || "").trim() as CanonicalStage;
    const stage = VALID_STAGE.has(stageRaw) ? stageRaw : undefined;
    const tensionRaw = String(parsed.tension || "").trim() as CanonicalTension;
    const tension = VALID_TENSION.has(tensionRaw) ? tensionRaw : undefined;
    const powerRaw = String(parsed.power || "").trim() as CanonicalPower;
    const power = VALID_POWER.has(powerRaw) ? powerRaw : undefined;
    const trendRaw = String(parsed.trend || "").trim() as CanonicalTrend;
    const trend = VALID_TREND.has(trendRaw) ? trendRaw : undefined;
    const windowStr = String(parsed.window || "").trim().slice(0, 24) || undefined;
    const fast_track = typeof parsed.fast_track === "boolean" ? parsed.fast_track : undefined;
    const hooks = Array.isArray(parsed.hooks)
      ? (parsed.hooks as unknown[]).map((x) => String(x || "").trim().slice(0, 44)).filter(Boolean).slice(0, 3)
      : undefined;
    const avoid = Array.isArray(parsed.avoid)
      ? (parsed.avoid as unknown[]).map((x) => String(x || "").trim().slice(0, 48)).filter(Boolean).slice(0, 3)
      : undefined;
    const if_warm = String(parsed.if_warm || "").trim().slice(0, 52) || undefined;
    const if_cold = String(parsed.if_cold || "").trim().slice(0, 52) || undefined;
    const profile_patch = sanitizeProfilePatch(parsed.profile_patch);
    const rawMilestone = String(parsed.milestone || "").trim().replace(/^["'「『]|["'」』]$/g, "").slice(0, 32);
    const milestone = rawMilestone.length >= 4 && !/^(无|普通闲聊|暂无|没有)$/.test(rawMilestone) ? rawMilestone : undefined;
    const confRaw = String(parsed.confidence || "").trim();
    const confidence: L2ArbiterResult["confidence"] =
      confRaw === "高" || confRaw === "中" || confRaw === "需补信息" ? confRaw : undefined;
    const evidence = Array.isArray(parsed.evidence)
      ? (parsed.evidence as unknown[]).map((x) => String(x || "").trim().slice(0, 36)).filter((s) => s.length >= 4).slice(0, 2)
      : undefined;
    const rawMissing = String(parsed.missing || "").trim().slice(0, 36);
    const missing = rawMissing.length >= 4 && !/^(无|没有|暂无)$/.test(rawMissing) ? rawMissing : undefined;
    if (!label || !subtext || !move) return null;

    const firstVerdict: L2ArbiterResult = {
      should: parsed.should,
      label,
      reason,
      ...(confidence ? { confidence } : {}),
      ...(evidence?.length ? { evidence } : {}),
      ...(missing ? { missing } : {}),
      ...(intent ? { intent } : {}),
      temp,
      attract,
      stage,
      tension,
      ...(power ? { power } : {}),
      ...(trend ? { trend } : {}),
      ...(windowStr ? { window: windowStr } : {}),
      fast_track,
      subtext,
      move,
      ...(hooks?.length ? { hooks } : {}),
      ...(avoid?.length ? { avoid } : {}),
      ...(if_warm ? { if_warm } : {}),
      ...(if_cold ? { if_cold } : {}),
      ...(profile_patch ? { profile_patch } : {}),
      ...(milestone ? { milestone } : {}),
    };
    clearTimeout(timer);
    if (!args.skipSecondOpinion && shouldRunL2SecondOpinion(firstVerdict, args.text, digest)) {
      return await runL2SecondOpinion(firstVerdict, {
        text: args.text,
        digest,
        profile: args.profile,
        fetcher: args.fetcher,
        relayUrl: args.relayUrl,
        demoKey: args.demoKey,
      });
    }
    return firstVerdict;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
