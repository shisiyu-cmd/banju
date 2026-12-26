// Worker 侧的引擎外壳：判断 → 门槛 → 路由 → 检索 → 渲染，全部在服务端跑。
//
// 复用的是浏览器里那份 `web/src/core/*`（46 个模块，与 Python 内核
// 51259 字段对拍、0 失败）。同一份代码换个运行环境，不重写判断链 ——
// 这是这次前后端拆分的全部底气。
import { knowledgeQuery, prepare } from "../../web/src/core/prepare";
import { buildConversationDigest } from "./conversationDigest";
import { privateHesitation } from "./replyQuality.mjs";
import { search as knowledgeSearch, type Hit } from "../../web/src/core/knowledge";
import { assemble } from "../../web/src/core/render";

export interface AnalyzeInput {
  text: string;
  /** 她最近 12 条上下文（「她：」「我：」前缀） */
  ctx?: string[];
  /** 档案：stage / channel / mine_streak / inside / taboo / her_msgs / me_msgs */
  profile?: Record<string, unknown> | null;
  /** 这一轮的时间（毫秒或 ISO 字符串）；不传就用服务端当前时间 */
  now?: number | string | null;
  /** 检索两路融合（只给写话术那条路用，判断接口不开） */
  hybrid?: boolean;
  /** 外部重排好的命中（worker 层 bge-reranker）；不传就是老的 sparse 检索 */
  hits?: Hit[] | null;
}

export interface AnalyzeOutput {
  analysis: Record<string, unknown>;
  blocks: { name: string; body: string }[];
  output: string;
  selected: Record<string, unknown>;
  forModel: Record<string, unknown>;
  routed: Record<string, unknown>;
}

function toMs(x: number | string | null | undefined): number | undefined {
  if (x === null || x === undefined || x === "") return undefined;
  if (typeof x === "number") return x > 1e12 ? x : x * 1000;
  const t = Date.parse(String(x).replace(" ", "T"));
  return Number.isFinite(t) ? t : undefined;
}

/** 她这条之前最近一次活动时间：取 ctx 里带的时间戳，没有就交给渲染层的时机判断。 */
function lastActivityOf(ctx: string[]): number | null {
  for (let i = ctx.length - 1; i >= 0; i--) {
    const m = /@\s*(\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2})/.exec(ctx[i] ?? "");
    if (m) {
      const t = Date.parse(m[1].replace(" ", "T"));
      if (Number.isFinite(t)) return t;
    }
  }
  return null;
}

/** 重排用的候选池：融合检索取一大把，交给 bge-reranker 再挑。 */
export function retrieve(input: { text: string; ctx?: string[] | null; k?: number }): Hit[] {
  const ctx = (input.ctx ?? []).map(String).filter((x) => x.trim());
  return knowledgeSearch(knowledgeQuery(input.text, ctx), { k: input.k ?? 14, fuse: true }).hits;
}

export { knowledgeQuery };

function buildPrepArgs(input: AnalyzeInput) {
  const ctx = (input.ctx ?? []).map(String).slice(-120);
  const nowMs = toMs(input.now);
  // 内核（web/src/core）里的时间一律是 **unix 秒**：scoring 里 `now ?? Date.now()/1000`、
  // when 里 `new Date(now * 1000)`。这里解析出来的是毫秒，必须换算，否则
  // 「现在几点」会读成公元五万年，时机一段整段跑偏。
  const nowSec = nowMs === undefined ? undefined : nowMs / 1000;
  const lastMs = lastActivityOf(ctx);
  const profile = (input.profile ?? {}) as Record<string, unknown>;

  // 本地引擎读的是 memory（档案）而不是「给她看的那段话」：
  // stage / inside / mine_streak 全都从这里进判断。
  const memory = Object.keys(profile).length ? profile : null;

  // 对齐 Python 的 `last_ts or ts`：她上一条带时间就用它，否则把「这一轮的时间」
  // 当成她刚说完 —— 否则间隔会拿服务端墙钟去减一个历史时间，算出负数。
  return {
    text: input.text,
    context: ctx,
    lastActivity: (lastMs ?? nowMs) === undefined ? null : (lastMs ?? nowMs)! / 1000,
    now: nowSec,
    memory,
    facts: (profile.facts as never) ?? null,
    conv: typeof profile.conv === "string" ? (profile.conv as string) : undefined,
    hybrid: input.hybrid === true,
    hits: input.hits ?? null,
  };
}

const STAGE_TO_K: Record<string, string[]> = {
  初识: ["approach", "connect"],
  网聊: ["online"],
  暧昧: ["online", "offline", "td"],
  约会: ["offline", "td", "close"],
  关系: ["longterm"],
  摩擦: ["conflict", "recover"],
};

const INTENT_ZH: Record<string, string> = {
  reject_hard: "明确拒绝",
  reject_soft: "委婉推辞或延期",
  shit_test: "情绪试探",
  invite_open: "主动邀约或窗口打开",
  low_mood: "情绪低落需要安抚",
  jealousy: "吃醋或提及他人",
  praise_ask: "寻求肯定或夸奖",
  small_talk: "日常闲聊建立连接",
  close_chat: "收尾告别",
};

export interface KnowledgeQueryCtx {
  enabled: boolean;
  query: string;
  stages: string[];
  scenes: string[];
  fastTrack?: boolean;
  inRoom?: boolean;
}

/** 双方高意愿 / 私密空间直约 / 深夜留宿信号：满足自愿前提时允许跳过中间流程直达 td/close 检索。 */
export const FAST_TRACK_TD_RE =
  /(去家里|来我家|去你家|来你家|回我那|回你那|来我这|去你那|酒店|开房|过夜|留宿|不想回宿舍|不想回家|今晚别回|睡你那|来陪我|陪我睡|想抱你|抱抱睡|喝完酒.*去|喝点酒.*回家|去你那看电影|来我家看电影|去你那看猫|来我家看猫|就咱俩|孤男寡女|一个人睡不着|挺晚了.*不回|不太好吧|太快了|孤单.*陪我|想你了.*今晚|今晚见|现在过来|过来找我|不想回去了|下来接我)/;

/** 明确的私密边界拒绝词：命中时严守自愿底线，绝不进入快通道。 */
export const FAST_TRACK_REFUSE_RE =
  /(真不想|不想去(酒店|你家|家里)|今天先回家|先回家吧|别这样|不太习惯|慢慢了解|别碰|不舒服|别提这个|改天再聊)/;

/** 已进入私密空间内的现场信号（区别于还在微信上邀约）。 */
export const IN_ROOM_RE = /(已经到了|刚进门|在你家|到你家了|到酒店了|刚洗完澡|洗完澡了|坐在沙发|躺床上了|刚到房间)/;

/**
 * 问教练全链路 10 阶段意图路由（对齐 stages.md）：
 * 保留全部 10 个阶段（approach / connect / online / offline / close / td / conflict / recover / longterm / base），
 * 按用户问题精准路由到最对口的阶段组合，不再把搭讪/约会/自愿 TD 当杂音过滤。
 */
export function detectCoachStages(question: string, context: string[] = []): string[] {
  const q = String(question || "").trim();
  const full = `${q} ${context.slice(-24).join(" ")}`;
  const scores: Record<string, number> = {
    approach: 0,
    connect: 0,
    online: 0,
    offline: 0,
    close: 0,
    td: 0,
    conflict: 0,
    recover: 0,
    longterm: 0,
    base: 0,
  };
  const hit = (stage: string, re: RegExp, weight = 1) => {
    if (re.test(q)) scores[stage] += weight * 2;
    else if (re.test(full)) scores[stage] += weight;
  };

  hit("approach", /(搭讪|街头|开场白|拦停|路上看到|大街上|收号|要微信|搭话|现场认识)/, 2);
  hit("connect", /(刚加上|刚加|刚认识|破冰|话痨|聊不起来|没话聊|尴尬|不熟|聊开|展开话题|开场聊)/, 2.2);
  hit("online", /(微信|聊天|网聊|回消息|怎么回|已读不回|不回|敷衍|朋友圈|推拉|废物测试|服从性|表情包|对话框|窗口)/, 1.5);
  hit("offline", /(约会|见面|线下|吃饭|餐厅|清吧|酒吧|咖啡|电影|逛街|约出来|转场|现场|第一次见|带她去)/, 2);
  hit("close", /(收尾|离场|要联系方式|收号|邀约|定时间|定地点|约到|跳过.*步骤|直接约)/, 1.8);
  hit("td", /(td|TD|带回家|回我家|去她家|去你家|酒店|开房|过夜|留宿|私密|进挪|升高|亲吻|接吻|肢体接触|牵手|抱|上床|发生关系|性关系|临门一脚|asd|ASD|矜持)/, 2.5);
  hit("conflict", /(吵架|冷战|生气|闹矛盾|误会|哄|道歉|不理我了|发脾气|作|吃醋|情绪爆发)/, 2);
  hit("recover", /(分手|挽回|复合|拉黑|删除|断联|冷掉|冷淡了|凉了|没戏|救回来)/, 2);
  hit("longterm", /(长期关系|女朋友|谈恋爱后|确定关系|恋爱后|相处|维护关系|光环|框架维持|同居|粘人|平淡期)/, 2);
  hit("base", /(穿搭|展示面|拍照|发型|外形|形象|心态|底层|框架|自信|高价值|自我建设|健身)/, 2);

  const ranked = Object.entries(scores)
    .filter(([, v]) => v > 0)
    .sort((a, b) => b[1] - a[1])
    .map(([k]) => k);

  if (!ranked.length) return ["online", "base"];
  const picked = ranked.slice(0, 3);
  // 若命中 td 或快通道直约，自动带上 close + offline 协同召回
  if (picked.includes("td") && !picked.includes("close")) picked.push("close");
  if (!picked.includes("base")) picked.push("base");
  return picked;
}

/** 先跑纯规则路由并提取阶段/场景/潜台词增强上下文；判断为不回时跳过云端检索。 */
export function knowledgeQueryContext(input: AnalyzeInput): KnowledgeQueryCtx {
  const ctx = (input.ctx ?? []).map(String).filter((x) => x.trim());
  const prep = prepare({ ...buildPrepArgs(input), withKnowledge: false, hits: null });
  const routed = prep.routed as unknown as {
    systems?: { knowledge?: { enabled?: boolean } };
    stage?: { stage?: string };
    scenes?: string[];
    intent?: string | null;
    subtext?: { kind?: string; label?: string } | null;
    asd?: string | null;
  };
  const enabled = Boolean(routed?.systems?.knowledge?.enabled);
  if (!enabled) return { enabled: false, query: "", stages: [], scenes: [], fastTrack: false, inRoom: false };

  const stName = routed?.stage?.stage || prep.analysis.stage?.stage || "";
  const stages = [...(STAGE_TO_K[stName] ?? ["online"])];
  const addStage = (s: string) => {
    if (!stages.includes(s)) stages.push(s);
  };
  const sig = (prep.analysis.signals ?? {}) as Record<string, boolean>;
  if (prep.analysis.temp === "凉" || sig.protest) {
    addStage("conflict");
    addStage("recover");
  }
  if (sig.closing) addStage("close");
  if (routed?.asd) {
    addStage("td");
    addStage("close");
    addStage("offline");
  }

  const recentBlob = `${ctx.slice(-12).join(" ")} ${input.text}`;
  const digest = buildConversationDigest(ctx, input.text, { recentLimit: 24 });
  if (digest.telemetry.flags.suddenCool || digest.telemetry.flags.dryStreak) {
    addStage("recover");
    addStage("conflict");
  }
  if (digest.telemetry.flags.hasConflictHistory) addStage("conflict");
  if (digest.telemetry.flags.hasOpenInvite) addStage("close");
  const isHardStop =
    Boolean((prep.analysis as { stop_contact?: boolean })?.stop_contact) ||
    routed?.intent === "reject_hard" ||
    FAST_TRACK_REFUSE_RE.test(input.text) || privateHesitation(input.text, ctx);
  const fastTrack = !isHardStop && (FAST_TRACK_TD_RE.test(input.text) || (FAST_TRACK_TD_RE.test(recentBlob) && prep.analysis.temp !== "凉"));
  const inRoom = IN_ROOM_RE.test(recentBlob);

  const scenes = [...(routed?.scenes ?? [])].slice(0, 2);
  const base = knowledgeQuery(input.text, ctx);
  const cues: string[] = [];
  if (stName && [...input.text].length <= 14) cues.push(`${stName}阶段`);
  if (routed?.subtext?.label) cues.push(routed.subtext.label);
  if (routed?.intent && INTENT_ZH[routed.intent]) cues.push(INTENT_ZH[routed.intent]);
  if (prep.analysis.shit_test?.kind) cues.push(`试探(${prep.analysis.shit_test.kind})`);
  if (routed?.asd) cues.push("初次矜持顾虑或转场台阶");
  if (digest.telemetry.flags.suddenCool) cues.push("长对话热聊突冷拐点");
  if (digest.telemetry.flags.overInvesting) cues.push("我方过度投资需降压拉回框架");
  if (digest.telemetry.flags.dryStreak) cues.push("连续单字敷衍破冰或撤步");
  if (fastTrack) {
    addStage("td");
    addStage("close");
    addStage("offline");
    cues.push("双方高意愿直约私密空间/破除初次矜持ASD与自然降压转场");
  } else if (/(见面|约会|出来吃|喝一杯|喝点|看电影|周末.*安排|晚上.*干嘛)/.test(input.text)) {
    addStage("offline");
    addStage("close");
  }
  if (/(累|不想出门|不想动|太晚|懒得|改天|下次|再说)/.test(input.text)) {
    addStage("online");
    addStage("offline");
    cues.push("女生委婉推辞或懒得出门时的低压力化解与松弛推拉");
  }
  if (/(好饿|刚下班|刚忙完|在加班|在吃饭|干嘛呢)/.test(input.text)) {
    addStage("online");
    addStage("connect");
    cues.push("女生日常分享时的调侃拉扯、展示高价值生活与顺势制造画面");
  }

  const prevTurn = ctx.length ? String(ctx[ctx.length - 1] ?? "").trim().slice(0, 40) : "";
  const speakerBase =
    prevTurn && prevTurn !== input.text.trim()
      ? `上文(${prevTurn}) -> 女生发来：${base}`
      : `女生发来：${base}`;
  const query = cues.length ? `${speakerBase} [${cues.join("；")}]` : speakerBase;
  return { enabled: true, query, stages, scenes, fastTrack, inRoom };
}

/** 先用纯规则跑一遍路由：判断为不回时跳过云端向量检索，节省延迟与额度。 */
export function needsKnowledge(input: AnalyzeInput): boolean {
  return knowledgeQueryContext(input).enabled;
}

export function analyze(input: AnalyzeInput): AnalyzeOutput {
  const prep = prepare(buildPrepArgs(input));

  // 生成在 Worker 里做（配了 key）或交回客户端（没配 key）。
  // 这里先按空话术渲染 —— 调用方拿到 scripts 之后再调 assemble 一次即可。
  const gate = prep.analysis.gate as never;
  const { output, blocks } = assemble(prep.analysis, prep.routed, prep.selected as never, {
    scripts: [],
    error: null,
    usage: null,
  }, gate);

  return {
    analysis: prep.analysis as unknown as Record<string, unknown>,
    blocks,
    output,
    selected: prep.selected as unknown as Record<string, unknown>,
    forModel: prep.forModel,
    routed: prep.routed as unknown as Record<string, unknown>,
  };
}

/** 有了话术之后再渲染一次：同一个 gate / analysis，只把 scripts 换掉。 */
export function renderWith(
  out: AnalyzeOutput,
  scripts: string[],
  error: string | null = null,
): { blocks: { name: string; body: string }[]; output: string } {
  const prep = { analysis: out.analysis, routed: out.routed, selected: out.selected };
  const gate = (out.analysis as { gate?: unknown }).gate;
  return assemble(
    prep.analysis as never,
    prep.routed as never,
    prep.selected as never,
    { scripts, error, usage: null },
    gate as never,
  );
}
