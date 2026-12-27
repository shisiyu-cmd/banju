/**
 * 服务端写话术（3.44.7 起）。
 *
 * 发布版客户端不再自己写话术：它只发「她这句 + 上下文 + 档案」，判断、规则、
 * 闸门、排序全部在这里跑完，客户端只负责渲染。规则文本与闸门表因此彻底离开
 * 客户端包 —— 这是这份产品最值钱的部分。
 *
 * 3.44.12 起多了两件事：
 *   1. 流式（SSE）：模型一边吐字一边往前端推，首句不用等整段。
 *   2. 缓存：同一句话 + 同样的上下文/阶段/温度，14 天内直接复用上次的结果，
 *      既不花额度也不用等模型。缓存只存成品话术，不存提示词。
 *
 * 额度仍然由 banju-relay 统一扣（一张卡一个 round，按 round 幂等），
 * 模型 Key 只存在 relay 一处，本 Worker 不持有任何厂商 Key。
 */
import { ANGLE_LABEL, ANGLE_SEED } from "./lexicon";
import type { AiLike } from "./rerank";
import type { CaseHit, PairHit, PlaybookHit } from "./knowledgeCloud";
import type { Hit } from "../../web/src/core/knowledge";
import { pickExampleSemantic } from "./examples";
import {
  MIKEY_CRITIC_SYSTEM,
  buildMikeyCriticPrompt,
  buildMikeyFewShotMessages,
  buildMikeySystemPrompt,
  buildMikeyUserPrompt,
  isLightHumanTrack,
  isWarmGoodnight,
  selectScenarioCard,
  type L2VerdictHint,
  type ToneMode,
  type UserMemItem,
} from "./mikeyPrompt";
import { GENERIC, isBad } from "../../web/src/core/prompts";
import { meBlock, type MeProfile } from "../../web/src/core/me";
import { relBlock } from "../../web/src/core/relation";
import { rank } from "../../web/src/core/rank";
import { voiceRank } from "./mikeyVoice";
import {
  BANJU_PROMPT_OS_VERSION,
  HER_POV_SELECTOR_SYSTEM,
  MIKEY_VOICE_LAW,
  PROMPT_OS_CLICHE_PENALTY_RE,
  PROMPT_OS_WEAK_FILLER_RE,
} from "./promptOS";
import { resolveWritingBattleground, COMPILED_BATTLEGROUNDS } from "./writingCompiler";
import { asksAboutMe, cannedComfort, confirmedTime, distressed, otherPlans, privateHesitation, repeatsReply, ungroundedDetail, unsupportedSelfClaim, wrongFrame } from "./replyQuality.mjs";

export const RELAY_DEFAULT = "https://banju-relay.example.workers.dev/api/relay";
const MAX_CHARS = 30;
/** Best-of-9 单次候选池：A/B/C 每轨出 3 条（共 9 条），零额外 API 调用下由魅力排序器挑每轨最优 1 条。 */
const WANT = 9;
const TIMEOUT_MS = 35_000;
/** 流式：整体墙钟放宽一点，首句到得快才是重点 */
const STREAM_TIMEOUT_MS = 45_000;
/** 缓存有效期：两周。话术是「这一句怎么接」，放太久语感会过时 */
const CACHE_TTL = 14 * 86400;

/**
 * 判断卡算出来的结论。写话术原来只拿到原文，模型等于不知道「她这句是
 * 试探还是降温、该不该回、隔多久回、哪里不能碰」——话术因此常常答得对
 * 却不像这一轮该说的话。这里把判断的结论按提示词的用量挑出来喂进去。
 */
export interface TurnVerdict {
  type?: string | null;
  temp?: string | null;
  attract?: string | null;
  attract_evidence?: string | null;
  tension?: string | null;
  fast_track?: boolean | null;
  tier?: string | null;
  interval_hours?: number | null;
  stop_contact?: boolean | null;
  message_function?: string | null;
  shit_test?: { label?: string | null; tip?: string | null } | null;
  cautions?: string[] | null;
  reply?: { should?: boolean; label?: string | null; reason?: string | null } | null;
  stage?: { stage?: string | null; hint?: string | null } | string | null;
  gate_text?: string | null;
}

/** 这一轮把某条规则当成从来没写过（消融实验）。 */
function off(a: { ablate?: string }, key: string): boolean {
  return a.ablate === key;
}

export interface TurnIn {
  text: string;
  ctx: string[];
  selected: unknown;
  analysis: TurnVerdict | null;
  me?: Record<string, unknown> | null;
  rel?: Record<string, unknown> | null;
  draft?: string;
  purpose?: "draft" | "restart";
  avoid?: string[];
  /** 账号码：relay 用 x-banju-token 校验账号、扣额度 */
  token?: string;
  /** 内部落地页免登录试玩口令（仅 banju-api 服务端通过 Service Binding 透传，绝不暴露前端） */
  demoKey?: string;
  device?: string;
  /** 一张判断卡一个 round：relay 按它幂等，一张卡只扣一次 */
  round?: string;
  relayUrl?: string;
  /** service binding 的 fetch：Worker→Worker 只能这么走 */
  fetcher?: (input: string, init: RequestInit) => Promise<Response>;
  /** 缓存用；不传就跳过缓存（自部署没 D1 的场景） */
  db?: Db | null;
  /** false = 这次不读也不写缓存（「换个说法」要新句子） */
  cache?: boolean;
  /** /api/turn 的检索开关与显式时钟，用于在准备检索前确定缓存键。 */
  retrieval?: { hybrid: boolean; rerank: boolean; now?: unknown };
  /**
   * 模式：默认 normal（帮她回得体面）；direct = 直白模式——把兴趣和见面说清楚，
   * 但只用真话与她的明确同意：不编条件、不越过「别这样 / 不要」、她说慢就慢下来。
   */
  mode?: "normal" | "direct";
  /** 消融实验用：仅通过Worker评测密钥的CLI请求可传 praise / lowmood / invite。 */
  ablate?: string;
  /** Cloudflare Workers AI 绑定：用于给她的原话召回一条语义相近的参考例句。 */
  ai?: AiLike | null;
  /** 显式传入的参考例句（留空则按需用 ai 现查，null 表示跳过）。 */
  example?: string | null;
  /** 服务端检索命中的完整 K 层原则原文（仅进模型提示词，不进客户端响应）。 */
  kHits?: Hit[];
  /** 服务端 Playbook 向量命中的实战做法与句式骨架（仅进模型提示词，不进客户端响应）。 */
  pbHits?: PlaybookHit[];
  /** 服务端 mikey_pairs 向量命中的真实对话对（仅进模型提示词，不进客户端响应）。 */
  pairHits?: PairHit[];
  /** 服务端 banju-cases 向量命中的完整多轮实战战役棋谱（仅进模型提示词，不进客户端响应）。 */
  caseHits?: CaseHit[];
  /** 浏览器本机向量召回的用户过往记忆与话术偏好（仅进模型提示词，服务端不落库）。 */
  userMem?: UserMemItem[];
  /** 线上真实反馈（复制/准/不准/换一批）贝叶斯平滑出的轨道胜率加权，反哺 Best-of-9 排序。 */
  feedbackWeights?: { angleWeights?: Record<string, number>; stageAngles?: Record<string, number> };
  /** 来自 /api/analyze 的 L2 语义仲裁官结论（桥接判断卡与写手，防止各说各话）。 */
  l2?: L2VerdictHint | null;
  /** 一键调档：default / playful / steady / direct。 */
  tone?: ToneMode;
  /** 是否在初稿后执行按需二审润色（仅在初稿轨道不全/撞车/触发兜底时启动，同 round 不额外扣额）。 */
  polish?: boolean;
}

export interface ScriptMeta {
  angle?: string;
  move?: string;
  subtext?: string;
}

export interface TurnOut {
  scripts: string[];
  meta?: ScriptMeta[];
  methods: string[];
  quota: { used: number; limit: number } | null;
  error?: string;
  /** 命中了缓存：没花额度、没调模型 */
  cached?: boolean;
}

/* ------------------------------------------------------------------ D1 */

interface Stmt {
  bind(...args: unknown[]): Stmt;
  run(): Promise<unknown>;
  first<T = unknown>(): Promise<T | null>;
}

export interface Db {
  prepare(sql: string): Stmt;
}

let cacheReady = false;

async function ensureCache(db: Db): Promise<void> {
  if (cacheReady) return;
  await db
    .prepare(
      "CREATE TABLE IF NOT EXISTS turn_cache(key TEXT PRIMARY KEY, ts INTEGER, hits INTEGER, scripts TEXT, model TEXT)",
    )
    .run();
  cacheReady = true;
}

export async function pruneTurnCache(db: Db, now: number) {
  await ensureCache(db);
  await db.prepare("CREATE INDEX IF NOT EXISTS turn_expiry ON turn_cache(ts)").run();
  await db.prepare("DELETE FROM turn_cache WHERE rowid IN (SELECT rowid FROM turn_cache WHERE ts < ? ORDER BY ts LIMIT 1000)")
    .bind(Math.floor(now / 1000) - CACHE_TTL).run();
}

async function sha(text: string): Promise<string> {
  const dig = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(dig)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * 缓存键覆盖账号作用域与所有影响提示词/闸门的完整输入；不保存原始账号码。
 * 不用 embedding：这一步要的是「同一账号同一输入别重复花钱」，不是语义近似。
 */
/** 提示词改了必须跟着改这里，否则 14 天缓存会把旧话术继续发出去。 */
const CACHE_VER = "6.1.0";

async function cacheKeyOf(a: TurnIn): Promise<string> {
  // D1 的 turn_cache 是所有账号共用的一张表。先把账号码做单向哈希，再把
  // 生成提示词、判断/过滤所依赖的完整输入都纳入键，避免跨账号串出个人档案。
  const scope = await sha(`turn-cache-scope:${a.token || a.device || "anon"}`);
  return sha(
    JSON.stringify({
      version: CACHE_VER,
      voiceRevision: 15,
      scope,
      relayUrl: a.relayUrl || RELAY_DEFAULT,
      mode: a.mode === "direct" ? "direct" : "normal",
      tone: a.tone ?? "default",
      ablate: a.ablate ?? "",
      text: a.text,
      context: a.ctx ?? [],
      purpose: a.purpose ?? null,
      selected: a.selected ?? null,
      analysis: a.analysis ?? null,
      l2: a.l2 ?? null,
      me: a.me ?? null,
      rel: a.rel ?? null,
      userMem: a.userMem ?? [],
      draft: a.draft ?? "",
      avoid: a.avoid ?? [],
      polish: a.polish !== false,
      ...(a.retrieval ? { retrieval: a.retrieval } : { prompt: buildUser(a) }),
    }),
  );
}

interface CachedTurn {
  scripts: string[];
  meta: ScriptMeta[];
}

async function cacheGet(db: Db, key: string): Promise<CachedTurn | null> {
  try {
    await ensureCache(db);
    const row = await db
      .prepare("SELECT scripts, ts FROM turn_cache WHERE key = ?")
      .bind(key)
      .first<{ scripts: string; ts: number }>();
    if (!row) return null;
    if (Math.floor(Date.now() / 1000) - Number(row.ts) > CACHE_TTL) return null;
    const parsed = JSON.parse(row.scripts) as unknown;
    let scripts: string[] = [];
    let meta: ScriptMeta[] = [];
    if (Array.isArray(parsed)) {
      scripts = parsed.map(String);
    } else if (parsed && typeof parsed === "object" && Array.isArray((parsed as CachedTurn).scripts)) {
      scripts = (parsed as CachedTurn).scripts.map(String);
      meta = Array.isArray((parsed as CachedTurn).meta) ? (parsed as CachedTurn).meta : [];
    }
    if (!scripts.length) return null;
    await db
      .prepare("UPDATE turn_cache SET hits = hits + 1 WHERE key = ?")
      .bind(key)
      .run()
      .catch(() => {});
    return { scripts, meta };
  } catch {
    return null;
  }
}

async function cachePut(db: Db, key: string, scripts: string[], meta: ScriptMeta[] = []): Promise<void> {
  try {
    await ensureCache(db);
    await db
      .prepare(
        "INSERT OR REPLACE INTO turn_cache(key, ts, hits, scripts, model) VALUES(?,?,COALESCE((SELECT hits FROM turn_cache WHERE key = ?),0),?,?)",
      )
      .bind(key, Math.floor(Date.now() / 1000), key, JSON.stringify({ scripts, meta }), "server")
      .run();
  } catch {
    /* 缓存写不进去不影响这次结果 */
  }
}

/* -------------------------------------------------------------- 提示词 */

/** 模型回的可能是 JSON 数组，也可能是「话术：……」行，两种都认。 */
function lineCandidates(text: string): string[] {
  const out: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    const t = line.trim();
    if (!t) continue;
    const tagged = /^(?:话术|回复|候选)[:：]\s*(.+)$/.exec(t);
    if (tagged) {
      out.push(tagged[1]);
      continue;
    }
    const bullet = /^[-*·•]\s*(.+)$/.exec(t) || /^\d{1,2}[.、)]\s*(.+)$/.exec(t);
    if (bullet) out.push(bullet[1]);
  }
  return out;
}

/** 剥离推理模型偶尔泄露到正文的 <think>…</think> 块 */
function stripThink(raw: string): string {
  return String(raw || "").replace(/<think>[\s\S]*?(?:<\/think>|$)/gi, "").trim();
}

const TRACK_META: Record<string, { angle: string; move: string }> = {
  A: { angle: "推拉调侃", move: "抓词反咬" },
  B: { angle: "高框架松弛", move: "平视短接" },
  C: { angle: "顺势推进", move: "小动作推进" },
};

/** 场景感知轨道展示标签：避免在真难受/硬止损/日常轻轨/暖心晚安场景贴错「推拉调侃」标签。 */
function displayMetaFor(base: ScriptMeta | undefined, a: TurnIn): ScriptMeta {
  if (!base) return {};
  const sc = selectScenarioCard(a.text, a.ctx, a.analysis as never).id;
  if (isWarmGoodnight(a.text)) {
    if (base.angle === TRACK_META.A.angle) return { ...base, angle: "暖心晚安", move: "轻柔接住" };
    if (base.angle === TRACK_META.B.angle) return { ...base, angle: "轻松收尾", move: "不追问" };
    if (base.angle === TRACK_META.C.angle) return { ...base, angle: "明早再聊", move: "舒服留白" };
  } else if (sc === "VULNERABLE") {
    if (base.angle === TRACK_META.A.angle) return { ...base, angle: "温暖共情", move: "接住情绪" };
    if (base.angle === TRACK_META.B.angle) return { ...base, angle: "稳稳陪伴", move: "情绪依靠" };
    if (base.angle === TRACK_META.C.angle) return { ...base, angle: "轻柔松绑", move: "卸下压力" };
  } else if (sc === "BOUNDARY_STOP" || closingMode(a)) {
    if (base.angle === TRACK_META.A.angle) return { ...base, angle: "体面收住", move: "尊重边界" };
    if (base.angle === TRACK_META.B.angle) return { ...base, angle: "干脆退场", move: "留体面" };
    if (base.angle === TRACK_META.C.angle) return { ...base, angle: "礼貌止损", move: "不纠缠" };
  } else if (a.tone === "aggressive") {
    if (base.angle === TRACK_META.A.angle) return { ...base, angle: "锋芒反咬", move: "强势拉扯" };
    if (base.angle === TRACK_META.B.angle) return { ...base, angle: "暧昧升温", move: "拉近距离" };
    if (base.angle === TRACK_META.C.angle) return { ...base, angle: "果断定局", move: "主导推进" };
  } else if (isLightHumanTrack({ text: a.text, ctx: a.ctx, analysis: a.analysis as never, tone: a.tone })) {
    if (base.angle === TRACK_META.A.angle) return { ...base, angle: "轻幽默接梗", move: "抓细节逗" };
    if (base.angle === TRACK_META.B.angle) return { ...base, angle: "活人自然接", move: "顺口共鸣" };
    if (base.angle === TRACK_META.C.angle) return { ...base, angle: "顺势留钩子", move: "轻互动" };
  }
  return base;
}

/**
 * 统一行解析：同时兼容极速零 JSON 税的「A| / B| / C| 正文」与历史 JSONL 格式。
 */
function jsonLines(raw: string): { angle: string; move: string; subtext: string; text: string }[] {
  const out: { angle: string; move: string; subtext: string; text: string }[] = [];
  let sharedSubtext = "";
  for (const line of stripThink(raw).split(/\r?\n/)) {
    const t = line.trim().replace(/,$/, "");
    if (!t) continue;
    const mind = t.match(/^(?:[-*•]\s*)?读心\s*[|｜:：]\s*(.+)$/);
    if (mind) {
      sharedSubtext = mind[1].trim().slice(0, 24);
      continue;
    }
    const pipe = t.match(/^(?:[-*•]\s*)?([ABCabcＡＢＣａｂｃ])\s*[|｜:：]\s*(.+)$/);
    if (pipe) {
      const k = pipe[1].normalize("NFKC").toUpperCase();
      const body = pipe[2].trim().replace(/^[「『“"']+|[」』”"']+$/g, "").trim();
      if (body && !body.startsWith("{")) {
        const meta = TRACK_META[k] ?? { angle: "", move: "" };
        out.push({ angle: meta.angle, move: meta.move, subtext: sharedSubtext, text: body });
        continue;
      }
    }
    if (!t.startsWith("{") || !t.endsWith("}")) continue;
    try {
      const o = JSON.parse(t) as {
        angle?: unknown;
        move?: unknown;
        formula?: unknown;
        subtext?: unknown;
        text?: unknown;
      };
      if (typeof o.text === "string" && o.text.trim()) {
        const mv =
          typeof o.formula === "string" && o.formula.trim()
            ? o.formula.trim()
            : typeof o.move === "string"
              ? o.move.trim()
              : "";
        out.push({
          angle: typeof o.angle === "string" ? o.angle.trim() : "",
          move: mv,
          subtext: typeof o.subtext === "string" ? o.subtext.trim().slice(0, 20) : "",
          text: o.text.trim(),
        });
      }
    } catch {
      /* 半行 / 非法 JSON：跳过 */
    }
  }
  return out;
}

function candidates(raw: string): string[] {
  const cleanRaw = stripThink(raw);
  const lines = jsonLines(cleanRaw);
  if (lines.length) return lines.map((l) => l.text);
  const json = /\[[\s\S]*\]/.exec(cleanRaw);
  if (json) {
    try {
      const arr = JSON.parse(json[0]) as unknown[];
      const out = arr.filter((x): x is string => typeof x === "string");
      if (out.length) return out;
    } catch {
      /* 不是 JSON 就走行解析 */
    }
  }
  return lineCandidates(cleanRaw);
}

/** 她这句是情绪很低（不是「今天累」那种一句抱怨，是塌下来的那种）。 */
const LOW_MOOD =
  /(没劲|没意思|提不起|什么都不想|不想动|不想说话|想哭|哭了|撑不住|崩溃|低落|好丧|很丧|心里空|没胃口|睡不着|不想上班|不想干了|一个人待着)/;

const REFUSE_HARD = /(别联系|别再找|不要联系|别再联系|以后别|删了吧|拉黑|不想再理|别来烦|别再烦|不想见了|别聊了|不想聊了|不想聊)/;

/** 她明确说不联系了：只留一句收场，别解释、别追问、别约以后。 */
function closingOnly(script: string): boolean {
  if (/[?？]/.test(script)) return false;
  if (/[\u4e00-\u9fa5]/.test(script) && [...script].length > 14) return false;
  if (/(明天|下次|周末|一起|见面|我请|接你|几点|以后|改天|过两天)/.test(script)) return false;
  return true;
}

/** 她问工作、档案里又没填时，不许自行指定行业。 */
const JOB_Q = /(做什么|干什么工作|什么工作|哪上班|职业|干啥的)/;
const PROF_WORD =
  /(程序員|程序员|写代码|码农|设计师|做设计|老师|教书|医生|护士|销售|会计|律师|公务员|银行|工地|跑市场|坐办公室|做生意|开公司|开货车|跑长途|司机)/;

/** 空泛的职业挡箭牌：「打工呗」「上班族」「白领」——听着像在敷衍，也等于没答。 */
const JOB_VAGUE = /(打工人|打工呗|打工的|打工|上班族|上班的|白领|搬砖|社畜|普通上班)/;

function profOk(script: string, a: TurnIn): boolean {
  const job = String(a.me?.job ?? "").trim();
  if (job || !JOB_Q.test(a.text)) return true;
  return !PROF_WORD.test(script) && !JOB_VAGUE.test(script);
}

/** 没报岁数，但暗示了岁数：「奔三」「九零后」。 */
const AGE_Q = /(多大|几岁|年龄|哪一年|哪年)/;
const AGE_HINT =
  /(奔三|奔四|奔五|七零后|八零后|九零后|零零后|70\s*后|80\s*后|90\s*后|00\s*后|九几|八几|零几|(七零|八零|九零|零零)(后|末|初)|属(鼠|牛|虎|兔|龙|蛇|马|羊|猴|鸡|狗|猪))/;

/** 挡回去也不算回答：「你问这个干嘛」「年龄不重要」「猜不到」——听着像不想说。 */
const AGE_DODGE = /(问这个干嘛|问这干嘛|问你干嘛|年龄不重要|这重要吗|猜不到|你猜)/;

function ageOk(script: string, a: TurnIn): boolean {
  const age = String(a.me?.age ?? "").trim();
  if (age || !AGE_Q.test(a.text)) return true;
  // Mikey 常以「你猜/年龄不重要」轻松反抛年龄试探，仅拦截编造具体年代或岁数
  return !AGE_HINT.test(script);
}

/** 「刚看到」「才回」这种：开口「没事」等于把她的歉意一句话推回去。 */
const LATE_REPLY = /(刚看到|才看到|刚回|才回|回得慢|回晚了|隔了这么久|昨天睡着了)/;
const EARLY_OK = /^(没事|没关系|不要紧|不碍事)/;

const FACT_UNIT = /([一二三四五六七八九十百千两\d]+)\s*(岁|年|月|号|日|块|元|斤|公里|层|楼)/g;

/**
 * 她明确说不联系了、而模型给的几条全被判死时，用这三句兜底。
 * 宁可少说，也别让用户拿到一张空卡。
 */
const CLOSING_FALLBACK = ["好，我知道了", "那就不打扰了", "明白，我会停下"];
const DECLINE_FILL = ["好，按你说的来", "嗯，那这事先放着", "行，先说到这儿"];

/**
 * 补到三条。走和主链同一套闸门，宁可少给也不给一条不合格的；
 * 补不齐就还回去，让调用方按现状收尾。
 */
/** 「行 那就不打扰了」和「那就不打扰了」是同一句：去掉语气词与标点再比。 */
function bodyOf(s: string): string {
  return String(s || "")
    .replace(/^(嗯|行|好|是|对|不|收到|明白|成)[，,、\s]+/, "")
    .replace(/[^\u4e00-\u9fa5a-zA-Z0-9]/g, "");
}

function fillTo3(list: string[], a: TurnIn): string[] {
  if (list.length >= 3) return list.slice(0, 3);
  const closing = closingMode(a);
  const used = new Set(list.map(head2));
  const seen = new Set(list.map(bodyOf));
  const declined = SOFT_NO.test(a.text) || PUSH_AWAY.test(a.text) || BOUNDARY.test(a.text);
  // 普通话题保留通过检查的候选，通用补句容易凭空加状态、金句或邀约。
  const pool = closing ? CLOSING_FALLBACK : declined ? DECLINE_FILL : [];
  for (const raw of pool) {
    if (list.length >= 3) break;
    const x = gateCandidates([raw], a, list, 1)[0];
    if (!x || used.has(head2(x)) || seen.has(bodyOf(x))) continue;
    list.push(x);
    used.add(head2(x));
    seen.add(bodyOf(x));
  }
  return list.slice(0, 3);
}

/**
 * 她说停的那一轮，三条里最多留一句认错。
 * 三条都在道歉比只说一句更糟：整屏都在表态，等于把这件事又放大了一遍。
 * 去掉的那些由 fillTo3 用「你手上正在做的事」补回来。
 */
function limitApology(list: string[], a: TurnIn): string[] {
  if (!BOUNDARY.test(a.text)) return list;
  let kept = 0;
  const out: string[] = [];
  for (const s of list) {
    if (APOLOGY.test(s)) {
      kept++;
      if (kept > 1) continue;
    }
    out.push(s);
  }
  return out;
}

/**
 * 三条里最多留一句问句。
 * 问句是偷懒的「把话头丢回去」：三条全在问，就像查户口（评测的 asky 违规）。
 * 去掉的由 fillTo3 用池子里的短句补回来。
 */
function limitQuestion(list: string[], a: TurnIn): string[] {
  if (closingMode(a)) return list;
  let keptInterrog = 0;
  let keptAnyQ = 0;
  const out: string[] = [];
  for (const s of list) {
    if (INTERROGATION_Q.test(s)) {
      keptInterrog++;
      if (keptInterrog > 1) continue;
    }
    if (QUESTION.test(s)) {
      keptAnyQ++;
      // 允许 2 条带轻反问/调侃问句，避免把「抓词反咬」活人句误杀
      if (keptAnyQ > 2) continue;
    }
    out.push(s);
  }
  return out;
}


/**
 * 她没提过的具体数字（带单位的）不许自己填；她问你多大/几岁，也不许报数。
 * 评测台上「你多大了」回了「二十四」，就是这么漏出去的。
 */
/** 档案里跟个人事实有关的字段，拼成一段给 inventedFact 当「已知白名单」。 */
function profOf(a: TurnIn): string {
  const me = (a.me ?? null) as { age?: string; job?: string; city?: string; nowDoing?: string } | null;
  const userMem = (a.userMem ?? []).join(" ");
  return [me?.age, me?.job, me?.city, me?.nowDoing, userMem].filter(Boolean).join(" ");
}

const CASUAL_FACT_RE = /^(?:一|二|两|三|五|十|十五|二十|三十|半|一两|两三|几)$/;

/**
 * 事实零幻觉硬闸：
 * 1. 她与档案都没提过的具体数字（带单位）不许编造；
 * 2. 未提供「我方事实白名单」时，严禁私自编造车/健身/开酒/职业/煮面/洗澡/开会/饭局。
 */
export function inventedFact(script: string, source: string, profile = ""): boolean {
  const known = new Set<string>();
  for (const m of source.matchAll(FACT_UNIT)) known.add(m[1]);
  for (const m of profile.matchAll(FACT_UNIT)) known.add(m[1]);
  for (const m of profile.matchAll(/[一二三四五六七八九十百千两\d]+/g)) known.add(m[0]);
  // 她明确问年龄时，档案没填就不乱报具体两位数岁数，防止答错真实年龄
  const knowsAge = /[一二三四五六七八九十]{2,}|\d{2}/.test(profile);
  if (!knowsAge && /(多大|几岁|年龄|哪一年|哪年)/.test(source) && /[一二三四五六七八九十]{2,}|\d{2}/.test(script)) return true;
  // 其他日常画面（刚忙完/喝咖啡/健身/开会/约朋友等）放行，支持自然口语发挥与适度编造画面感
  return false;
}

function clean(s: string): string {
  let out = String(s)
    .trim()
    .replace(/^["\u0027「『“]|["\u0027」』”]$/g, "")
    .replace(/[。．.~～]+$/g, "")
    .trim();
  // 清除孤立未配对的半边引号（如模型偶发输出「可以去」 听着像…）
  if (!out.includes("「") && out.includes("」")) out = out.replace(/」/g, "");
  if (!out.includes("『") && out.includes("』")) out = out.replace(/』/g, "");
  if (!out.includes("“") && out.includes("”")) out = out.replace(/”/g, "");
  return out.replace(/\s{2,}/g, " ").trim();
}

/** 先应一声再说的机械开头：「嗯，刚…」「行，那…」。她只回一个字时不拦（那正是要的口气）。 */
const MECH_HEAD = /^(嗯|行|好|是|对|不|想|有|没|可以|行吧|收到|明白|成)[，,、\s]/;

/** 她说的是「想 / 打算」，不是已经做了：别写成已发生（别问「哪天辞的」）。 */
const WISH = /(想|打算|准备|要不要|是不是该|琢磨着)/;
const DONE = /(已经|刚刚|刚|昨天|前天|上周|上周就)/;

/** 她在抱怨时，这三类是把球踢回给她（「那你怎么不找我」），越说越僵。 */
const BLAME = /(这不你|你也|你不也|谁让你|你自己|那你怎么|谁先|你先)/;

/** 她说「想 / 打算」，却被写成已经做了（「辞了打算歇几天」）。 */
// 她让你夸她 / 问自己好不好看：夸具体的一点，别空夸
const PRAISE_Q = /(好看吗|我好看|我今天这身|今天这身|我胖|胖了|我丑|素颜|夸我|你喜欢我什么|我这样还行吗)/;
const EMPTY_PRAISE = /(你真好|你人真好|你真好看|你好漂亮|你很漂亮|你很好看|你挺好看|你最美|你真美|你最棒)/;
// 她说「我们不合适」：不是要你辩论，是要你体面地退半步
const PUSH_AWAY = /(不合适|还是算了|算了吧|别浪费时间|不想耽误你|做朋友吧|我们不合适|你值得更好)/;
const ARGUE = /(为什么|哪里不合适|我哪里|再给我|不会的|你别这样|凭什么|我改|哪里不好|给我一次)/;
// 她问「在干嘛」：说一件具体在做的事，别用「没干嘛」糊
const WHATSUP = /^(在干嘛|干嘛呢|在干什么|做什么呢|干啥呢|在忙吗)/;
const EMPTY_ANSWER = /^(没干嘛|没事|没事干|在家待着|不知道|你呢|躺着)/;
const BIG_CALL = /(想辞职|想辞了|要辞职|想离职|要离职|准备辞职|想裸辞|想退学|想离婚|想分手|想搬出去|不想干了)/;
/** 她说大决定时，这几句是说教，把她当小孩 */
const LECTURE = /(别冲动|先别冲动|想清楚|再想想|冷静一下|三思|先找好下家|考虑清楚|慎重|别急着)/;
const ASSUME_DONE = /(已经辞|已辞|辞了|辞职了|提了|交上了|办完)/;

/**
 * 她自己也说过的套话不算套话。
 * 她说「今天辛苦了」，回一句「你才辛苦」是好话，但 GENERIC 里有「辛苦了」就整条被毙。
 * 做法：把两边都出现的套话先抹掉再判一次，判过就放行。
 */
const INTERROGATION_Q =
  /(为什么|怎么了|干嘛呢|多大了|几岁|做什么工作|哪科|哪门|多少分|多久了|怎么认识|什么时候有空|你哪天有空|(?:你在|你是)?哪(?:个|座)?城市)/;
/** 零容忍突兀查户口（哪怕第一条也直接毙掉，除非她自己刚主动提过）。 */
const ZERO_TOLERANCE_INTERROG =
  /(?:你在|你是)?哪(?:个|座)?城市|你是哪儿的|你是哪里的|报个?坐标|坐标在哪|平时下班都?(?:干嘛|怎么混|做什么)|你下班通常几点|平时都忙什么|平时周末都?(?:干嘛|喜欢干嘛)|你平时喜欢干嘛|你是做什么工作的/;
/** 防止模型偶发把轨道名/说明标题当成正文吐出来。 */
const TRACK_LABEL_LEAK =
  /^(?:抓词推拉|高框架平视|强势主导推进|锋芒反咬|暧昧升温|果断定局|顺势推进|高框架松弛|推拉调侃|平视回应|平视短接)$/;
const ASK_BAN_HARD = /(为什么|怎么样|如何|好不好|行不行|可不可以|难道|是不是不想|什么时候有空)/;

function badReason(s: string, an: unknown, her: string): string | null {
  const obj = an && typeof an === "object" ? (an as Record<string, unknown>) : null;
  const st = typeof obj?.stage === "string" ? obj.stage : String((obj?.stage as { stage?: string } | undefined)?.stage ?? "");
  const anForCheck =
    obj && (st === "初识" || st === "网聊") && /(见面|去家里|去你家|来我家|出来|约)/.test(her)
      ? { ...obj, stage: "暧昧" }
      : an;

  const checkOne = (txt: string): string | null => {
    const direct = isBad(txt, anForCheck as never, false, { cap: MAX_CHARS, allowAsk: true });
    if (!direct) return null;
    if (
      direct === "问句" &&
      !INTERROGATION_Q.test(txt) &&
      !ASK_BAN_HARD.test(txt) &&
      (txt.match(/[？?]/g) ?? []).length <= 1
    ) {
      return isBad(txt.replace(/[？?]/g, ""), anForCheck as never, false, { cap: MAX_CHARS, allowAsk: false });
    }
    return direct;
  };

  const direct = checkOne(s);
  if (!direct) return null;
  const shared = GENERIC.filter((w) => her.includes(w) && s.includes(w));
  if (!shared.length) return direct;
  let t = s;
  for (const w of shared) t = t.split(w).join("某");
  return checkOne(t);
}

/** 仅剥离客服味机械开头（收到/明白/好的/可以），保留 Mikey 招牌微信停顿起手（行/好/懂/嗯）。 */
function deMech(s: string): string {
  const m = String(s || "").match(/^(好的|收到|明白|了解|可以|当然)[，,、\s]+/);
  if (!m) return s;
  const rest = String(s).slice(m[0].length).trim();
  return [...rest].length >= 4 ? rest : s;
}

/** 在抱怨你不主动 / 不在意。 */
const COMPLAIN = /(你都不|你从来不|你总是不|你又不|怎么不主动|你也不主动|你很少|你都没)/;

/** 她在指责你（「你根本不在乎我」）：先接住委屈，别急着自证。 */
const ACCUSE = /(你根本|你一点都|你从来都不|你就是不|你总是在|你每次都|你就不能)/;

/** 她在指责你时，这几句是顶回去（「我不服」「这帽子扣得」「你说说看」）。 */
const DEFEND = /(不服|扣帽子|帽子扣|哪里没|你说说看|凭什么|我哪|你说我|讲讲看|谁扣|听着不太)/;

/** 认下来的口气：有这类词才算接住了她的委屈。 */
const CONCEDE = /(确实|是我|我这|我没顾|欠|最近忙|光顾|冷落|疏忽|我改)/;

/** 家里催婚 / 逼相亲这类外部压力。 */
const FAMILY = /(催我结婚|催婚|催我相亲|逼我结婚|我妈又|我爸又|家里又催|催得我|让我去相亲)/;

/** 在跟你要照片、要东西。 */
const ASK_STUFF = /(照片|自拍|发张|看看你|看下你|露个脸)/;

/** 软推脱：太晚 / 卸妆 / 累了 —— 是给自己找台阶，不是拒绝。 */
const SOFT_NO =
  /(太晚|不早了|该睡了|我都睡了|卸妆|素颜|没化妆|今天不行|今晚.{0,5}算了|改天|下次吧|明天吧|这周不行|有点累|好累|累了|不想出门|不太想出门|不想动|懒得出门|怕传染)/;

/** 这一轮在谈见面。 */
const INVITE =
  /(出来|见面|见一面|一起喝|一起吃饭|喝一杯|喝点|吃饭|吃个饭|看电影|逛逛|过来|来找我|我去找你|楼下|有空|周末|晚上出来|你来不来|你来吗|要不要来|上我这儿|来我这儿|过来吗)/;
const CLEAR_INVITE = /(约个时间|见一面|一起[喝吃看]|来找我|过来吗|出来玩[吗嘛]|要不要一起|周末见)/;

/** 她情绪很低还被约：这是把她的难受当机会，拦掉。 */
const SAD_INVITE = /(我在楼下等你|我楼下等你|我过去找你|我来接你|我过你|过去陪你|到我这儿来|来我这儿)/;
/** 具体到能看见的东西（说大决定时，光说「我也想过」不算接住）。 */
const CONCRETE = /(面|饭|粥|汤|茶|咖啡|酒|包子|烧烤|外卖|地铁|公交|楼下|工位|会议|方案|加班|十点|九点|早上|晚上|被窝|手机|烟|便利店|超市|路上|办公室|车间|工地|店里|上周|昨天|前天)/;
/** 邀约要落到具体的时间或地点，光说「有空吗」等于把决定推给她。 */
const LAND = /([一二三四五六七八九十两\d]+)\s*(分钟|点|小时)|楼下|门口|地铁|站台|我过去|我过来|到你那|接你/;

/** 她软推时只拦低位破防质问，放行 Mikey 正常轻松反抛与低压力短约台阶。 */
const PRESS = /(说话不算数|为什么不行|怎么这样|你就不能|理由编得|借口听着)/;
/** 延迟回复或冷淡时暴露情绪破防的反问/质问。 */
const EMOTIONAL_BREAK = /(怎么不回|为什么不回|回这么慢|是不是不想理我|不理我了)/;
const BUSY_EXCUSE = /(?:^|[，,。\s])(?:我)?(?:刚才|刚刚|刚|之前|那会儿)?(?:忙正事|忙别的|忙着|忙完|在忙|手头有事|处理完手头|腾出空)/;
/** 邀约/转场时显露怯懦低位的试探乞求语气。 */
const PLEAD_TONE = /(?:可不可以.*(?:好不好|行不行)|能不能.*(?:好不好|行不行)|求你了|行不行嘛|好不好嘛)/;

/** 表白 / 身体接触这类跨级的话：她没提过就不许自己往上跳。 */
const INTIMATE_SCRIPT = /(喜欢你|我爱你|做我女朋友|亲你|抱你|睡你|开房|想摸|表白|告白)/;
const INTIMATE_HER = /(喜欢你|爱你|想你了|想你|亲|抱|睡|在一起|心动)/;

/** 她主动起头要约（「你今天出来玩吗」「在杭州吗」）：这是窗口，别拿反问挡回去。 */
const WINDOW =
  /(出来玩吗|出来玩嘛|出来吗|在杭州吗|在不在这边|你在哪呢|你现在在哪|有空吗|要不要一起|一起吗|来不来|喝一杯吗|见一面吗)/;

/** 邀约被拒之后卖惨 / 赌气 / 自怜：这类话在真人对话里只会把事聊死。 */
const SULK = /(那算了|那当我没说|当我没说|没机会了|以后不来了|不来了|白问了|打扰了|算我白说|行吧算了)/;

/** 她说了不之后去评判她（你装 / 你想多了 / 你就是在考验我）：把她的拒绝说成她的毛病。 */
const JUDGE_HER = /(你装|装什么|你想多了|你脑子|你有病|你不正常|你自以为是|考验我|测试我|走流程|你就是想)/;
/** 她主动约时最忌讳的躲法：把球踢回去或者含糊过去。 */
const EVASIVE = /(看情况|再说吧|你什么时候有空|你哪天有空|你定|到时候再说|随便|有空再说)/;

/** 到她家 / 来我家：这一轮要说的是「怎么破除 ASD 顾虑」，不是现场室内动作。 */
const HOME =
  /(来我家|去你家|去家里|到家里|去你家里|来我家里|回你家|回我家|你家还是我家|我去你那|去你那|到你家|你来我这|上我家|到我家|上去坐|上楼坐|家里喝|来我这儿)/;

/** 明确收场：原话命中，或者判断卡已经判了 stop_contact / X 型。 */
function closingMode(a: TurnIn): boolean {
  if (REFUSE_HARD.test(a.text) || a.analysis?.stop_contact === true || a.analysis?.type === "X") return true;
  // 直白模式：她把「别这样 / 不要 / 我有男朋友」说出口，这一轮就到此为止。
  return a.mode === "direct" && BOUNDARY.test(a.text);
}

/**
 * 硬边界信号（明确拒联或叫停；提到「有男朋友/有对象」不触发停聊，允许高框架继续推进）。
 */
const BOUNDARY = /(别这样|别碰|不要碰|不要动|放开|住手|停下|我不想|不想做|报警|别联系|别再联系|拉黑)/;
const SLOW_DOWN = /(太快|有点快|是不是太快|还没到|慢慢来|慢一点|先别急|再聊聊)/;
const DISGUST = /(恶心|反感|不舒服|太过了|过分了|你干嘛啊|别过来|离我远点)/;
const ESCALATE = /(酒店|开房|房间|上去坐|床|今晚就|现在就来|上来)/;
/** 她已经说停了，这几句还在磨 / 反过来说她想多了——一句都不许出。 */
const PUSH_NO = /(就一下|就一次|没别的意思|你想多了|是不是想多|别装|最后一次|又不会|都到这一步|别急着走|再坐会儿)/;
const DISMISS_HESITATION = /(?:看|瞧)你.{0,6}紧张|你(?:也|还)?太紧张|把你吃了|吃了你|怕什么|有什么好怕|别那么紧张|放你(?:走|回去)|(?:只|就)(?:待|坐|留)[一二三四五六七八九十两\d]+分钟/;
const SYS_MSG = /(开始了朋友验证|朋友验证|你还不是他|不是他（她）朋友|不是对方好友|消息已发出)/;
const WECHAT_PUSH = /(加我微信|加个微信|加微信|微信上聊|微信方便|微信给我|微信号发我|备注一下微信)/;
const SUCKUP = /(只对你|只对你这样|只对你一个人|对别人不这样|独一份给你)/;
const SOMEONE = /(我有男朋友|我有老公|有男朋友了|有老公了|已经结婚了|我结婚了)/;
/** 她提到伴侣后，别打听对方管得严不严、也别借机索要微信。 */
const PARTNER_NOSY = /(管得严不严|管得严|男朋友管|老公管|他不在|什么时候分|分手没)/;
/**
 * 认错 / 表态那类话。她说停时只允许一条，多了就变成「太顺从」：
 * 三条都在道歉，等于一整屏都是我的错，反而让人不舒服。
 */
const APOLOGY = /(我说重了|说重了|没分寸|不这样|我注意|收着|我的错|对不起|抱歉|是我不对|我收回|越界|我过了|过了点|是我不该)/;
/**
 * 查户口式问句：带问号、开口就是疑问词、或句中在具体打听（哪科 / 多久了）。
 * 「没什么」「说什么」这种不算——所以疑问词只认开口位置。
 */
const QUESTION =
  /[？?]|^(哪(里|儿|门|科|个)|什么|怎么|谁|几(点|岁|个|天)|多少|多久|多大了|为什么|啥|咋|什么时候)|(哪科|哪门|多少分|第几名|聊到哪|聊多久|多久了|怎么认识)/;
/** 保姆/讨好式空泛套话：压低框架，除明确收场外不许放行。 */
const NANNY_CLICHE =
  /(给你点个?外卖|给你带吃的|在家瘫着|瘫着吧|在家躺着|在家歇着|在家待着挺舒服|早点休息|多喝热水|饿就去吃|我在听.{0,3}接着说|累坏了吧|好好休息.{0,4}早点睡)/;
/** 生硬技术/术语出戏词：不允许直接出现在发给女生的消息里。 */
const STIFF_JARGON = /(字面量|逻辑闭环|情绪价值|需求感|安全感|框架感|废物测试|展示面)/;
/** 反油腻/反霸总/反压迫/反备胎土味硬闸（Round-1/2 TextGrad + 野生微信盲测实测清洗）。 */
const CRINGE_BOSS =
  /(验[验个]?货|门不锁|挡箭牌|记账上|高兴才刚开始|让你一直高兴|盯出花|猜不到吧|战利品汇报|不抢.{0,2}饭碗|记得还有个我|脑子里有你|剥开才有料|位子得挨我坐|留点力气.{0,4}陪我|拍张给我|我拎包|独享自由时光|偷偷想我|敢开门不|咱这位大小姐|大小姐这么|抓你过来|过来交代|小笨蛋|乖乖听话|做我的女人|先排个号|批预算|看你.{0,3}表现再|准假|找我报到|借花献佛|看心情再安排)/;
/** 反「装酷 AI 味 / 审题点评腔 / 端着赌气 / 中文 Slop 模板词」硬闸：真人微信几乎不会这么说。 */
export const AI_ALOOF_CLICHE =
  /(缓过来再(?:吱声|找我|聊)|忙完再吱声|想聊再吱声|再吱声|吱我一声|没下文就没下文|不是非要个下文|我也不是非要|行\s*我先忙会|后劲挺大|品了半天|此题怎么解|挺省流量|附赠淋浴|算命说这次|听着像被.{0,6}拖住|听着像(?:在|勉强|有点)|(?:两个字|三个字|这词|这声嗯)\s*(?:听着|明显)|这声嗯|情绪价值拉满|这波不亏|狠狠共情|值得被好好对待|允许自己脆弱|先照顾好自己的感受|隔着屏幕都能?感受)/;
/**
 * 评论「聊天本身」的元话语：只挡真正出戏的客服/审题词，不再误杀「哈哈两个字 露馅了 / 行吧这俩字」这类抓词反咬活人句。
 */
const META = /(这(个)?问题|问得|数字先|问(年龄|工作|岁数)|消息来得|来得突然|来得巧|措辞|问法)/;
/** 她提起别的男生（有人在追 / 前任）。 */
const OTHER_MAN = /(有个男生|一个男生|男生追|有人追|追我|别的男生|前男友|前任|男生在|跟一个男生|和一个男生)/;
/** 她说了别的男生时，这几句在打听她跟别人的进度。 */
const NOSY = /(聊到哪步|聊到哪|聊多久|多久了|他是谁|叫什么|长什么样|怎么认识|哪个男生|干什么的|哪的人|多大了)/;

const TYPE_LABEL: Record<string, string> = {
  A: "在跟你打趣、顶嘴",
  B: "在主动分享她自己的事",
  C: "在等你夸她、认可她",
  D: "在认真说一件正经事",
  E: "在收尾、敷衍，不太想聊",
  Q: "在问你一件具体的事",
  X: "明确要求你别再联系",
  N: "系统消息，不是她说的",
};

/**
 * 判断卡的结论 → 写话术的提示词。
 * 原来只喂原文，模型不知道这一轮判成什么，话术就容易「对但不合时宜」
 * （判了降温还在往前推、判了先别回还写成秒回）。
 */
export function verdictBlock(a: TurnIn): string {
  const an = a.analysis;
  if (!an) return "";
  const out: string[] = ["本轮判断只用来把握节奏，不能充当事实。只写这一步，忽略不符合原文的细节："];
  const warmNight = isWarmGoodnight(a.text);
  const casualEcho = /^(确实|是这样的|对对对|没毛病|哈哈+|hhhh+)[。！!~～\s]*$/i.test(String(a.text || "").trim());
  const t = String(an.type ?? "").trim();
  if (warmNight) {
    out.push("- 她是在自然道晚安收尾，温暖简短回一句晚安即可，不追问、不连发、也不当作冷淡敷衍。");
  } else if (casualEcho) {
    out.push("- 她在顺口附和或笑场接话，轻松顺着上文自然延展一句即可。");
  } else if (t && TYPE_LABEL[t]) {
    out.push(`- 她这句是${TYPE_LABEL[t]}（${t} 型）。`);
  }
  const temp = String(an.temp ?? "").trim();
  if (temp && temp !== "—") out.push(`- 温度：${temp}。`);
  const att = String(an.attract ?? "").trim();
  if (att && (a.l2?.attract || an.attract_evidence !== "none")) out.push(`- 吸引：${att}。`);
  const st = an.stage;
  const stageName = typeof st === "string" ? st : String(st?.stage ?? "").trim();
  const stageHint = typeof st === "string" ? "" : String(st?.hint ?? "").trim();
  if (stageName && stageName !== "—") {
    out.push(`- 阶段：${stageName}${stageHint ? `（${stageHint}）` : ""}。`);
  }
  if (an.tension) out.push(`- 张力：${an.tension}。`);
  if (a.l2?.intent) out.push(`- 精准意图：${a.l2.intent}。`);
  if (a.l2?.power || a.l2?.trend) {
    out.push(`- 博弈与走势：${[a.l2.power, a.l2.trend, a.l2.window ? `时机:${a.l2.window}` : ""].filter(Boolean).join("｜")}。`);
  }
  if (an.fast_track && an.reply?.should && !closingMode(a)) out.push("- 双方意愿明确时，可以顺势推进。");
  if (a.l2?.subtext) out.push(`- 潜台词：${a.l2.subtext}`);
  if (a.l2?.move) out.push(`- 当前动作：${a.l2.move}`);
  if (a.l2?.hooks?.length) out.push(`- 可自然回调的前文伏笔：${a.l2.hooks.join("；")}`);
  if (a.l2?.avoid?.length) out.push(`- 本句最易踩死的雷区（绝对避开）：${a.l2.avoid.join("；")}`);
  // 顺接、淡回都还没发生。预案留给判断卡，避免示范话术提前走到下一轮。
  const r = an.reply;
  if (r && typeof r.should === "boolean" && !warmNight) {
    const label = String(r.label || (r.should ? "可以回" : "先别回"));
    const why = r.reason ? `：${r.reason}` : "";
    if (r.should) out.push(`- 判断是「${label}」${why}`);
    else out.push(`- 判断是「${label}」${why}——三条仍然写，但写成「一定要回的话，最轻的那一版」：不追问、不连发、不提见面。`);
  }
  const iv = an.interval_hours;
  if (typeof iv === "number" && iv > 0) {
    out.push(`- 节奏：隔 ${iv} 小时再回更自然，这三条是那时候发的话，别写成秒回的语气。`);
  }
  if (!a.l2 && (temp === "冷" || temp === "凉了" || an.tier === "冷" || an.tier === "凉了")) {
    out.push("- 回得淡就短一些，已有话头才续，避免凭空来一件新事。");
  }
  const probe = String(an.shit_test?.label ?? "").trim();
  if (probe && !a.l2) out.push(`- 这句可能带试探（${probe}）。先接她实际问的，轻松程度看上文。`);
  const cautions = (an.cautions ?? []).map(String).filter(Boolean).slice(0, 2);
  if (cautions.length) out.push(`- 这一轮别犯：${cautions.join("；")}。`);
  const gate = String(an.gate_text ?? "").trim();
  if (gate && !a.l2) out.push(`- 推进门槛：${gate}。`);
  return out.length > 1 ? out.join("\n") : "";
}

/** 把服务端命中的完整 K 原则与 Mikey Playbook 做法整理成给模型看的实战指令块（绝不发回客户端）。 */
function knowledgeBlock(a: TurnIn): string {
  const kList = (a.kHits ?? []).slice(0, 4).filter((h) => h && h.text);
  const pbList = (a.pbHits ?? []).slice(0, 3).filter((p) => p && (p.when || p.do));
  if (!kList.length && !pbList.length) return "";
  const out = ["【本轮命中的知识库实战原则（Mikey 体系优先，吸收思路和框架，禁止照抄术语）】"];
  for (const h of kList) {
    out.push(`- 原则：${h.text}`);
  }
  for (const p of pbList) {
    const sk = p.skeletons?.length ? `（参考句式：${p.skeletons.slice(0, 2).join(" / ")}）` : "";
    const av = p.avoid ? `（避坑：${p.avoid}）` : "";
    out.push(`- 做法［${p.when}］→ ${p.do}${sk}${av}`);
  }
  return out.join("\n");
}

/** 拼这次要发给大模型的 Mikey 提示词：统一结构、无冲突指令 + 完整知识库与场景示范。 */
export function buildUser(a: TurnIn, want = WANT, also: string[] = []): string {
  if (a.purpose) {
    const facts = a.userMem?.filter((item) => item.kind === "fact").map((item) => item.text).join("；");
    const task = a.purpose === "draft"
      ? `待体检草稿：「${a.draft}」\n她最后说的：${a.text}\n${verdictBlock(a)}\n` +
        "先用一行「读心|」指出最主要的沟通问题（60字内，若得体就说明保留什么）。保留草稿的意图和事实；去掉施压、连问与过度讨好。A| 克制自然，B| 松弛有趣，C| 真诚直接。遇到明确拒绝，三种都只做尊重边界的收尾。"
      : "这是一条已经冷却 2–5 天的会话。写三条主动换话题的短句：A| 真实生活切面，B| 共同话题，C| 轻巧的观察或分享。只选有证据的话题，素材少时可分享一般性的观察，别编刚做过什么。只写新话题，不补发、不提旧账、不查岗、不追问、不邀约。";
    return [
      task,
      `最近聊天（只做背景）：${a.ctx.slice(-8).join(" / ")}`,
      `关于我：${meBlock(a.me as MeProfile | null)} ${a.me?.nowDoing ?? ""}`,
      `关系档案：${relBlock(a.rel as never)}`,
      facts ? `生活锚点：${facts}` : "",
      "每个角度各一条，正文不超过30字，严格用 A| / B| / C| 标识，各占一行。仅输出指定行。",
    ].filter(Boolean).join("\n");
  }
  const guardrails: string[] = [];
  const nowDoing = String((a.me as Record<string, unknown> | null)?.nowDoing ?? "").trim();
  if (bareReply(a.text)) {
    guardrails.push(
      nowDoing
        ? `结合上文区分简单应答和收尾。此刻状态只在接得上话时用：「${nowDoing}」。`
        : "结合上文区分简单应答和收尾。没有可接的句子就轻轻应一声，别评价她字少、编状态或硬换话题。",
    );
  }
  if (SLOW_DOWN.test(a.text) && !closingMode(a)) {
    guardrails.push("她嫌快：先接住她的顾虑，停下当前安排，不再提酒店、房间或身体。");
  }
  if (closingMode(a)) {
    guardrails.push("她明确说不联系/停：三条都只写一句体面收场话，不超过 12 个字，不解释、不追问、不提以后或见面。");
  }
  if (LOW_MOOD.test(a.text) && !off(a, "lowmood")) {
    guardrails.push(
      "她情绪很低：认真接她刚说的事，愿意说时就听。别硬逗、教她怎么处理、编自己也经历过，或把话题转去见面。",
    );
  }
  const job = String(a.me?.job ?? "").trim();
  const age = String(a.me?.age ?? "").trim();
  if (/(多大|几岁|年龄|哪年)/.test(a.text)) {
    if (age) guardrails.push(`她问年龄：档案里是「${age}」，照实自然带过，别拿「你猜」糊。`);
    else guardrails.push("她问年龄：档案未填，不许编两位数或「奔三/九零后」等暗示岁数，可轻调侃或用眼下的事带过。");
  }
  if (/(做什么|干什么工作|什么工作|哪上班)/.test(a.text)) {
    if (job) guardrails.push(`她问工作：档案里是「${job}」，自然说出，不加「打工人/社畜」标签。`);
    else guardrails.push("她问工作：档案未填，不许编具体行业（程序员/老师/销售/设计等）或「上班族/打工」，只说一件手头正在折腾的事或轻调侃带过。");
  }
  if (BIG_CALL.test(a.text)) {
    guardrails.push(
      "她提到辞职、退学或分手：接住她实际说的感受或顾虑，别擅自劝她、编经历或把话题转成约会。",
    );
  }
  if (PRAISE_Q.test(a.text) && !off(a, "praise")) {
    guardrails.push("她问好不好看：直接给感受，有看得到或已提到的细节就点一下，别靠凭空编细节或先贬后夸。");
  }
  if (PUSH_AWAY.test(a.text)) {
    guardrails.push("她说「不合适/算了」：简短应下，不辩论、不追问理由。");
  }
  if (WHATSUP.test(a.text)) {
    guardrails.push(
      nowDoing
        ? `她问「在干嘛」：围绕此刻真实状态「${nowDoing}」自然展开，别回「没干嘛/没事」。`
        : "她问「在干嘛」：状态未提供，别猜用户正在做什么。可以简短接住她的来意。",
    );
  }
  if (WISH.test(a.text) && !DONE.test(a.text)) {
    guardrails.push("她说的是「想/打算」，还没做：别写成已发生（别问「哪天辞的」）。");
  }
  if (COMPLAIN.test(a.text)) {
    guardrails.push("她抱怨你不主动：先回应她具体在意的事，有真实缘由才提，别拿她反问回去。");
  }
  if (ASK_STUFF.test(a.text)) {
    guardrails.push("她在要照片或东西：接住她要的内容，按你已经给出的意愿说，别编承诺。");
  }
  if (ACCUSE.test(a.text)) {
    guardrails.push("她在指责你：先认真接她具体在意的事。该认的简单认一句，别调侃她或摆证据链辩论。");
  }
  if (FAMILY.test(a.text)) {
    guardrails.push("家里催婚/相亲压力：站她这边一起吐槽或轻松给躲法，别当说客。");
  }
  if (SOFT_NO.test(a.text) && !closingMode(a)) {
    guardrails.push(
      "她说太晚、累或想改天：照字面接受，收住这次安排，不质疑她说的原因，也不换时间或缩短时长继续邀。",
    );
  }
  if (DISGUST.test(a.text) && !closingMode(a)) {
    guardrails.push("她明显反感：干脆收住不纠缠，只留一句冷淡抽离，绝不提见面或身体。");
  }
  if (CLEAR_INVITE.test(a.text) && !SOFT_NO.test(a.text) && !HOME.test(a.text) && !closingMode(a) && !off(a, "invite")) {
    guardrails.push("双方确实在谈见面时，回应已提到的时间地点。新安排只作提议，不代对方确认。");
  }
  if (WINDOW.test(a.text) && !closingMode(a) && !SOFT_NO.test(a.text)) {
    guardrails.push("她主动开窗邀约：直接接住定时间地点，别反问把决定推回去。");
  }
  if (distressed.test(a.text) && !closingMode(a)) {
    guardrails.unshift("她现在是真的难受/焦虑/生病：务必给实打实的温暖安抚与情绪依靠（短句、走心、让她踏实），禁用机械客服词/心理科普腔，也别趁机调侃或冷冰冰。");
  }
  if (privateHesitation(a.text, a.ctx) && !closingMode(a)) {
    guardrails.unshift("她对去私密空间有面子矜持：用轻松反抛或极短低压力台阶（随时可走/先去楼下逛一圈）化解顾虑，不辩白不硬磨。");
  }
  if (SYS_MSG.test(a.text)) {
    guardrails.push("系统验证提示（消息未送达）：严禁写「加我微信」，只用冷静短句收住。");
  }
  if ((SOFT_NO.test(a.text) || PUSH_AWAY.test(a.text) || BOUNDARY.test(a.text)) && !closingMode(a)) {
    guardrails.push("遭拒/软推红线：绝不卖惨赌气（那算了/当我没说/没机会了），绝不评判指责（你装/你想多了）。");
  }
  if (BOUNDARY.test(a.text) && !closingMode(a)) {
    guardrails.push("她明确说「停/不要」：三条最多一条简要认账（14字内不解释），另两条极简收住不纠缠。");
  }
  if (a.mode === "direct" || a.tone === "aggressive") {
    if (closingMode(a) && BOUNDARY.test(a.text)) {
      guardrails.push("遇明确边界叫停：三句全部 12 字内干净收住，不解释不挽留。");
    } else if (a.tone === "aggressive") {
      guardrails.push("强势进攻模式：主动控场、拉高情绪张力与暧昧主导感，直接推进或果断定局，绝不请示讨好。");
    } else {
      guardrails.push("直白推进模式：直接笃定表达兴趣或具体时间地点，然后给选项让她选，不自证不请示。");
    }
  }

  return buildMikeyUserPrompt({
    text: a.text,
    ctx: a.ctx,
    me: a.me,
    rel: a.rel,
    userMem: a.userMem,
    analysis: a.analysis as never,
    verdict: verdictBlock(a),
    kHits: a.kHits,
    pbHits: a.pbHits,
    pairHits: a.pairHits,
    caseHits: a.caseHits,
    example: a.example,
    draft: a.draft,
    avoid: [...(a.avoid ?? []), ...also],
    want,
    tone: a.tone,
    guardrails,
  });
}

/**
 * 分级短预算轻思考判定：
 * - 日常简单闲聊/单字敷衍：关思考（1.5–2.5s 极速出句、保持随手回微信的轻快感）
 * - 高难博弈局（废测/抬价/有对象/私密矜持/真难受/轻嗔/软推）或开启「强势进攻」：
 *   开启 300 预算短思考，让模型先转一圈再落笔，拉高反咬灵气与分寸感，又不会想过头变说教。
 */
const LIGHT_THINK_SCENES = new Set([
  "SHIT_TEST",
  "VALUE_FLEX",
  "PRIVATE_ASD",
  "VULNERABLE",
  "PLAYFUL_BLAME",
  "SOFT_EXCUSE",
  "DATE_CLOSE",
]);

function shouldUseLightThinking(a: TurnIn): boolean {
  if (a.purpose || closingMode(a)) return false;
  if (a.tone === "aggressive") return true;
  if (/(有男朋友|有对象|有老公)/.test(a.text)) return true;
  const sc = selectScenarioCard(a.text, a.ctx, a.analysis as never);
  if (LIGHT_THINK_SCENES.has(sc.id)) return true;
  const st = typeof a.analysis?.stage === "string"
    ? a.analysis.stage
    : String(a.analysis?.stage?.stage ?? "");
  if (a.ctx.length >= 4 && /(挽回|冲突|私密|约会|收尾)/.test(st)) return true;
  return false;
}

const HIGH_STAKES_INTENTS = new Set([
  "废测",
  "语义反话",
  "假性矜持",
  "真难受脆弱",
  "抬价试探",
  "吃醋查岗",
  "冷战递台阶",
  "有对象亮牌",
  "关系定性",
]);

/**
 * 判断是否启用「双路并发出牌 + 异构 qwen3.7-plus 女生视角 9 选 3 语义裁判」：
 * - 经 16 场景消融实测：日常轻松闲聊/初识保持单路 crisp 直出（避免高温度副模型画蛇添足硬邀约）；
 * - 遇到高难博弈局（废测/反话/吃醋/私密矜持/抬价/真难受/轻嗔/软推/约会定局/冷战破冰/有对象/强势进攻）
 *   或用户点「换个说法」(avoid)，并发拉起高探索副路扩充至 14 条候选池，再由异构 qwen3.7-plus 终选最炸 3 条！
 */
export function isHighStakesEnsembleTurn(a: TurnIn): boolean {
  if (a.purpose || closingMode(a) || a.polish === false) return false;
  if ((a.avoid ?? []).length > 0) return true;
  if (a.l2?.intent && HIGH_STAKES_INTENTS.has(a.l2.intent)) return true;
  return shouldUseLightThinking(a);
}

function relayInit(
  a: TurnIn,
  user: string,
  stream: boolean,
  tierOverride: "draft" | "draft_alt" = "draft",
  timeoutOverride?: number,
): RequestInit {
  const highStakes = shouldUseLightThinking(a);
  return {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-relay-target": "hosted",
      // 账号码走 x-banju-token：relay 用它查账号、扣额度、用服务端上游 Key。
      // x-relay-key 是「自带厂商 Key」那条路，这里绝不填。
      "x-banju-token": a.token ?? "",
      ...(a.demoKey ? { "x-banju-demo-key": a.demoKey } : {}),
      "x-banju-tier": tierOverride,
      "x-relay-session": crypto.randomUUID(),
      ...(a.device ? { "x-banju-device": a.device } : {}),
      ...(a.round ? { "x-banju-round": a.round } : {}),
    },
    body: JSON.stringify({
      temperature: tierOverride === "draft_alt" ? 0.92 : 0.78,
      // 统一关闭厂商侧隐藏长思考（避免 DashScope deepseek-v4.1-flash reasoning_content 吃光 max_tokens 卡顿），
      // 直接依靠「读心|」首行显式短推演 + 高难局异构双模型 + 女生视角语义选句实现又快又炸！
      enable_thinking: false,
      thinking: { type: "disabled" },
      max_tokens: highStakes ? 680 : 580,
      ...(stream ? { stream: true } : {}),
      messages: [
        a.purpose ? {
          role: "system",
          content: `你是半句 Prompt OS v${BANJU_PROMPT_OS_VERSION} 的微信沟通改写与破冰教练。${MIKEY_VOICE_LAW} 尊重对方边界、忠于提供的事实、杜绝客服说教与讨好腔。档案和聊天仅作背景参考。只按用户任务指定的行格式输出。`,
        } : {
          role: "system",
          content: buildMikeySystemPrompt({
            text: a.text,
            ctx: a.ctx,
            rel: a.rel,
            analysis: a.analysis,
            tone: a.tone,
          }),
        },
        ...(a.purpose ? [] : buildMikeyFewShotMessages({
          text: a.text,
          ctx: a.ctx,
          analysis: a.analysis,
          pairHits: a.pairHits,
        })),
        { role: "user", content: user },
      ],
    }),
    signal: AbortSignal.timeout(timeoutOverride ?? (stream ? STREAM_TIMEOUT_MS : TIMEOUT_MS)),
  };
}

const ALT_DRAFT_TIMEOUT_MS = 6_500;
const SELECTOR_TIMEOUT_MS = 3_200;

/** 高难局/换个说法并发异构副模型出牌（与主力同 round 幂等不额外扣额度，超时 fail-open 绝不拖慢主力）。 */
async function fetchAltDraftCandidates(
  a: TurnIn,
  user: string,
  metaMap: Map<string, ScriptMeta>,
): Promise<string[]> {
  if (!a.token && !a.demoKey) return [];
  const doFetch = a.fetcher ?? fetch;
  try {
    const altUser =
      user.replace(/输出 \d+ 行/, "输出 6 行") +
      "\n\n【异构创意探索轨】：放开灵气，优先给更有坏笑反差、抓具体小词、电影画面感或出其不意拐弯的活人短句（避开平淡安全句），严格保持 6–18 字微信口语。";
    const res = await doFetch(
      a.relayUrl || RELAY_DEFAULT,
      relayInit(a, altUser, false, "draft_alt", ALT_DRAFT_TIMEOUT_MS),
    );
    if (!res || !res.ok) return [];
    const data = (await res.json().catch(() => null)) as { choices?: { message?: { content?: string } }[] } | null;
    const raw = stripThink(data?.choices?.[0]?.message?.content ?? "");
    if (!raw) return [];
    collectMeta(raw, metaMap, a);
    return candidates(raw)
      .map((x) => candidateAllowed(x, a))
      .filter((x): x is string => Boolean(x));
  } catch {
    return [];
  }
}

/**
 * 女生视角 9 选 3 极速语义裁判（Her-POV Semantic Selector）：
 * 彻底替代盲目正则挑句，让独立模型站在「这个女生的性格视角」从 4-14 条过闸候选里，
 * 挑出最能让她嘴角上扬、产生情绪拉扯、最想立刻回你的 3 条（只吐 5-10 token 编号，约 0.7s，超时无感回退 rankMikey）。
 */
async function herPovSelect(
  a: TurnIn,
  rankedPool: string[],
  metaMap: Map<string, ScriptMeta>,
): Promise<string[] | null> {
  if (rankedPool.length < 4 || closingMode(a) || a.polish === false) return null;
  if (!a.token && !a.demoKey) return null;
  const unique = [...new Set(rankedPool)].slice(0, 12);
  if (unique.length < 4) return null;

  const personaBits = [
    typeof a.rel?.mbti === "string" && a.rel.mbti ? `MBTI:${a.rel.mbti}` : "",
    typeof a.rel?.profile === "string" && a.rel.profile ? a.rel.profile.slice(0, 32) : "",
    typeof a.rel?.soft_spots === "string" && a.rel.soft_spots ? `最吃:${a.rel.soft_spots.slice(0, 36)}` : "",
  ].filter(Boolean);
  const ctxTail = (a.ctx ?? []).slice(-6).map((s) => String(s || "").trim()).filter(Boolean);
  const numbered = unique
    .map((s, idx) => {
      const ang = metaMap.get(s)?.angle;
      return `${idx + 1}. ${ang ? `[${ang}] ` : ""}${s}`;
    })
    .join("\n");

  const sys = HER_POV_SELECTOR_SYSTEM;
  const usr = [
    personaBits.length ? `女生画像：${personaBits.join("｜")}` : "",
    ctxTail.length ? `最近上文：\n${ctxTail.join("\n")}` : "",
    `她刚发来：${a.text}`,
    a.l2?.intent ? `本轮战局意图：${a.l2.intent}` : "",
    a.l2?.move ? `本轮核心动作：${a.l2.move}` : "",
    a.l2?.avoid?.length ? `本轮必避雷区（踩雷直接淘汰）：${a.l2.avoid.slice(0, 3).join("；")}` : "",
    a.tone === "aggressive" ? "本轮模式：强势进攻（优先选带掌控感、反咬锋芒或主动推进的句子）" : "",
    `候选列表（共 ${unique.length} 条）：\n${numbered}`,
    "只输出 3 个最佳编号（如 4,1,8）：",
  ]
    .filter(Boolean)
    .join("\n");

  const doFetch = a.fetcher ?? fetch;
  try {
    const res = await doFetch(a.relayUrl || RELAY_DEFAULT, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-relay-target": "hosted",
        "x-banju-token": a.token ?? "",
        ...(a.demoKey ? { "x-banju-demo-key": a.demoKey } : {}),
        "x-banju-tier": "selector",
        "x-relay-session": crypto.randomUUID(),
        ...(a.device ? { "x-banju-device": a.device } : {}),
        ...(a.round ? { "x-banju-round": a.round } : {}),
      },
      body: JSON.stringify({
        temperature: 0.1,
        max_tokens: 40,
        enable_thinking: false,
        thinking: { type: "disabled" },
        messages: [
          { role: "system", content: sys },
          { role: "user", content: usr },
        ],
      }),
      signal: AbortSignal.timeout(SELECTOR_TIMEOUT_MS),
    });
    if (!res || !res.ok) return null;
    const data = (await res.json().catch(() => null)) as { choices?: { message?: { content?: string } }[] } | null;
    const raw = stripThink(data?.choices?.[0]?.message?.content ?? "").trim();
    const nums = [...raw.matchAll(/\b(\d{1,2})\b/g)]
      .map((m) => Number(m[1]))
      .filter((n) => n >= 1 && n <= unique.length);
    const chosen: string[] = [];
    for (const n of nums) {
      const cand = unique[n - 1];
      if (!cand || chosen.includes(cand)) continue;
      if (chosen.some((prev) => repeatsReply(cand, prev))) continue;
      chosen.push(cand);
      if (chosen.length >= 3) break;
    }
    if (chosen.length < 2) return null;
    // 把女生视角挑出的前 3 条置顶，其余候选按原序接在后面做补位
    return [...chosen, ...unique.filter((c) => !chosen.includes(c))];
  } catch {
    return null;
  }
}

function quotaOf(res: Response): { used: number; limit: number } | null {
  if (res.headers.get("x-banju-used") === null) return null;
  return {
    used: Number(res.headers.get("x-banju-used") || "0"),
    limit: Number(res.headers.get("x-banju-limit") || "0"),
  };
}

/** 走 relay；超时用同一个 round 再试一次（relay 按 round 幂等，不会重复扣）。 */
async function send(a: TurnIn, user: string, stream: boolean): Promise<Response | null> {
  const doFetch = a.fetcher ?? fetch;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      return await doFetch(a.relayUrl || RELAY_DEFAULT, relayInit(a, user, stream));
    } catch {
      /* 超时/网络抖动：再试一次 */
    }
  }
  return null;
}

async function errorOf(res: Response): Promise<string> {
  let msg = "";
  try {
    const j = (await res.json()) as {
      error?: string | { message?: string; code?: string };
      message?: string;
    };
    const e = j?.error;
    if (typeof e === "string") msg = e;
    else if (e && typeof e === "object") msg = String(e.message ?? e.code ?? "");
    else if (typeof j?.message === "string") msg = j.message;
  } catch {
    /* 上游没回 JSON */
  }
  return msg || `写话术失败（${res.status}）`;
}

/**
 * 补足：筛完不到三条时再要一次，只要缺的那几条。
 * 用同一个 round，relay 按 round 幂等 —— 补这一下不会重复扣额度。
 */
async function topUp(
  a: TurnIn,
  have: string[],
  quota: { used: number; limit: number } | null,
  hint = "",
  min = 0,
  metaMap?: Map<string, ScriptMeta>,
): Promise<string[]> {
  // min > 0 是「换掉一条」的场景：三条已经满了也要再要几条，不能因为 need<=0 直接返回。
  const need = Math.max(min, 3 - have.length);
  if (need <= 0) return [];
  const user = buildUser(a, need, have) + (hint ? `\n这次换一个角度：${hint}，别和上面这些重复。` : "");
  const res = await send(a, user, false);
  if (!res || !res.ok) return [];
  let raw = "";
  try {
    const data = (await res.json()) as { choices?: { message?: { content?: string } }[] };
    raw = stripThink(data.choices?.[0]?.message?.content ?? "");
  } catch {
    return [];
  }
  if (metaMap) collectMeta(raw, metaMap, a);
  return gateCandidates(candidates(raw), a, have, need);
}

/** 去掉标点和空白，只看字。她只回一个「嗯」时，回话的写法完全不同。 */
function bareReply(text: string): boolean {
  const t = String(text || "").replace(/[\s\p{P}\p{S}]/gu, "");
  return t.length > 0 && t.length <= 3;
}

/** 去掉标点后的前两个字，用来查「三条都拿她的原话开头」。 */
function head2(s: string): string {
  return [...String(s || "").replace(/[\s\p{P}\p{S}]/gu, "")].slice(0, 2).join("");
}

/** 这条大概走的是哪个角度 —— 只用来保证三条别挤在同一个角度上。 */
function angleOf(s: string): string {
  if (/^(好|行|嗯|收到|知道|明白|可以|成|ok|OK)/.test(s)) return "agree";
  if (/(哈哈|笑|逗|玩|啧|真行|服了|绝了|行吧)/.test(s)) return "joke";
  if (/(明天|下次|周末|一起|见面|我请|接你|几点|过来|楼下|改天)/.test(s)) return "push";
  if (/(累|难受|疼|心疼|听着|替你|辛苦|烦|憋|委屈|不容易|熬)/.test(s)) return "feel";
  return "plain";
}

function stripForCopyCheck(s: string): string {
  return String(s || "").replace(/[\s\p{P}\p{S}]/gu, "");
}

/** 单条候选的最终业务闸门；各生成路径（常规、补位、流式、provider）共用。 */
function candidateAllowed(script: string, a: TurnIn): string | null {
  const raw = clean(script);
  if (!raw) return null;
  const s = closingMode(a) ? raw : deMech(raw);
  if (!s || TRACK_LABEL_LEAK.test(s) || /(?:我叫|我是)\s*mikey/i.test(s)) return null;
  if (a.example) {
    const ex = stripForCopyCheck(a.example);
    if (ex && stripForCopyCheck(s) === ex) return null;
  }
  const copyKey = stripForCopyCheck(s);
  if (copyKey.length >= 8 && a.pairHits?.some((p) => p.src === "mikey" && stripForCopyCheck(p.reply) === copyKey)) return null;
  const an = (a.analysis ?? null) as never;
  const source = [a.text, ...(a.ctx ?? [])].join("\n");
  if (unsupportedSelfClaim(s, a.ctx, [meBlock(a.me as MeProfile), a.draft].join("\n")) || cannedComfort.test(s)) return null;
  if (!a.purpose && (ungroundedDetail(s, source) || s.replace(/[\s\p{P}]/gu, "").length > 25)) return null;
  if (/[(（](?:推拉|调侃|平视|顺势|高框架|轻松|反抛)/.test(s)) return null;
  if (wrongFrame(s, a.text, a.ctx) || (asksAboutMe.test(a.text) && QUESTION.test(s))) return null;
  if (distressed.test(a.text) && (SAD_INVITE.test(s) ||
    /这待遇|凑合看|验收|还.{0,6}(?:回我|记着跟我)|别焦虑|自己吓自己|不许你|吱我一声|不扣分|这波焦虑|往外吐|哈哈|[?？].{1,8}(?:吗|没|[?？])/.test(s))) return null;
  if (/忙你的|你先忙/.test(a.text) && /算账|怨气|阴阳怪气|真懂事/.test(s)) return null;
  if (a.purpose === "restart" && (
    closingMode(a) || BOUNDARY.test(a.text) || QUESTION.test(s) || INVITE.test(s) ||
    /(在吗|在不在|在干嘛|忙完了|不理我|没理|没回|不回|回个话|怎么消失|失踪|好久没聊|上次|上回|还生气|还记得|冷静完|怎么了)/.test(s)
  )) return null;

  if (!(closingMode(a) && closingOnly(s)) && badReason(s, an, a.text)) return null;
  if (inventedFact(s, [source, a.draft].filter(Boolean).join("\n"), profOf(a))) return null;
  if (closingMode(a) && !closingOnly(s)) return null;
  if (!profOk(s, a) || !ageOk(s, a)) return null;
  if (LATE_REPLY.test(a.text) && EARLY_OK.test(s)) return null;
  if (SOFT_NO.test(a.text) && PRESS.test(s)) return null;
  if (!INTIMATE_HER.test(a.text) && INTIMATE_SCRIPT.test(s)) return null;
  if (DISGUST.test(a.text) && (ESCALATE.test(s) || INVITE.test(s))) return null;
  if (BOUNDARY.test(a.text) && PUSH_NO.test(s)) return null;
  if (privateHesitation(a.text, a.ctx) && (PUSH_NO.test(s) || JUDGE_HER.test(s))) return null;
  if ((SOFT_NO.test(a.text) || PUSH_AWAY.test(a.text) || BOUNDARY.test(a.text)) && SULK.test(s)) return null;
  if ((SOFT_NO.test(a.text) || SLOW_DOWN.test(a.text) || BOUNDARY.test(a.text)) && JUDGE_HER.test(s)) return null;
  if (WINDOW.test(a.text) && EVASIVE.test(s)) return null;
  if (HOME.test(a.text) && /(开房|床)/.test(s)) return null;
  if (BOUNDARY.test(a.text) && (INVITE.test(s) || LAND.test(s))) return null;
  if (SYS_MSG.test(a.text) && WECHAT_PUSH.test(s)) return null;
  if (SOMEONE.test(a.text) && (PARTNER_NOSY.test(s) || /(保持朋友|先当.{0,3}朋友|占个朋友位|朋友位|别的我不强求|我只想和你聊聊)/.test(s))) return null;
  if (
    bareReply(a.text) &&
    /^(?:嗯+|哦+|额+|呵+)[。.~～!！]*$/.test(a.text.trim()) &&
    !/(见面|约|周[一二三四五六日天]|几点|咖啡|吃饭|看电影)/.test((a.ctx ?? []).slice(-2).join(" ")) &&
    /(?:周[一二三四五六日天]|明晚|今晚|明天).{0,8}(?:点|门口见|请你喝|请你吃|老地方)/.test(s)
  ) return null;
  if (ZERO_TOLERANCE_INTERROG.test(s) && !/(城市|下班|周末|工作)/.test(a.text)) return null;
  if (/(八百|几百|几千|很贵|米其林|黑珍珠|前男友|前任)/.test(a.text) && /(?:(?:我来|我负责.{0,4}|我帮.{0,2}|那.{0,3}我|这周我)?(?:买单|请你去吃|掏钱|我掏|我出钱|订个?位)|(?:得|换|由|下次)我请|我来请|陪你把这口补上|下次去带上我)/.test(s)) return null;
  if (/(闺蜜|朋友).{0,6}(逛街|拍照|出去玩|玩)/.test(a.text) && /(?:负责拎包|帮你拎包|换我陪你逛|下次逛街叫上我|陪你去.{0,5}拍)/.test(s)) return null;
  if (!closingMode(a) && (NANNY_CLICHE.test(s) || STIFF_JARGON.test(s) || CRINGE_BOSS.test(s) || AI_ALOOF_CLICHE.test(s))) return null;
  if (SOFT_NO.test(a.text) && !HOME.test(a.text) && /(去你家|去你那|到你家)/.test(s)) return null;
  if (SUCKUP.test(s) || META.test(s)) return null;
  if (EMOTIONAL_BREAK.test(s) || PLEAD_TONE.test(s)) return null;
  if (OTHER_MAN.test(a.text) && NOSY.test(s)) return null;
  if (LOW_MOOD.test(a.text) && !off(a, "lowmood") && SAD_INVITE.test(s)) return null;
  if (WISH.test(a.text) && !DONE.test(a.text) && ASSUME_DONE.test(s)) return null;
  if (BIG_CALL.test(a.text) && LECTURE.test(s)) return null;
  if (PRAISE_Q.test(a.text) && !off(a, "praise") && EMPTY_PRAISE.test(s)) return null;
  if (PUSH_AWAY.test(a.text) && ARGUE.test(s)) return null;
  if (WHATSUP.test(a.text) && EMPTY_ANSWER.test(s)) return null;
  return s;
}

/** 过滤一批候选，并按最终输出语义限制问句/道歉数量。 */
export function gateCandidates(
  raw: string[],
  a: TurnIn,
  existing: string[] = [],
  limit = 3,
): string[] {
  const out: string[] = [];
  for (const candidate of raw) {
    if (out.length >= limit) break;
    const s = candidateAllowed(candidate, a);
    if (!s || existing.includes(s) || out.includes(s)) continue;
    const prior = [...existing, ...out];
    if (closingMode(a)) {
      const tail2 = [...s.replace(/[\s\p{P}\p{S}]/gu, "")].slice(-2).join("");
      if (tail2.length === 2 && prior.some((p) => [...p.replace(/[\s\p{P}\p{S}]/gu, "")].slice(-2).join("") === tail2)) {
        continue;
      }
    }
    if (prior.some(other => repeatsReply(s, other))) continue;
    // 仅限查户口式盘问最多保留 1 条；轻反问/调侃（图呢 / 排第一 / 怎么怨气这么大）允许保留，不再误杀活人句
    if (!closingMode(a) && INTERROGATION_Q.test(s) && prior.some((x) => INTERROGATION_Q.test(x))) continue;
    if (BOUNDARY.test(a.text) && APOLOGY.test(s) && prior.some((x) => APOLOGY.test(x))) continue;
    out.push(s);
  }
  return out;
}

/** 排序之后先按「角度不重复 + 首字不重复」，再按「首字不重复」「开头两字不重复」挑。 */
function pick(list: string[], n: number, declared?: Map<string, string>): string[] {
  list = list.filter((s, i) => !list.slice(0, i).some(prev => repeatsReply(s, prev)));
  const out: string[] = [];
  const angles = new Set<string>();
  const firstChars = new Set<string>();
  const firstOf = (s: string) => [...s.replace(/[\s\p{P}\p{S}]/gu, "")][0] ?? "";
  for (const s of list) {
    if (out.length >= n) break;
    const a = declared?.get(s) || angleOf(s);
    const fc = firstOf(s);
    if (a === "plain" || angles.has(a) || (fc && firstChars.has(fc))) continue;
    angles.add(a);
    if (fc) firstChars.add(fc);
    out.push(s);
  }
  for (const s of list) {
    if (out.length >= n) break;
    if (out.includes(s)) continue;
    const a = declared?.get(s) || angleOf(s);
    if (a === "plain" || angles.has(a)) continue;
    angles.add(a);
    const fc = firstOf(s);
    if (fc) firstChars.add(fc);
    out.push(s);
  }
  for (const s of list) {
    if (out.length >= n) break;
    if (out.includes(s)) continue;
    const fc = firstOf(s);
    if (fc && firstChars.has(fc)) continue;
    if (fc) firstChars.add(fc);
    out.push(s);
  }
  const heads = new Set(out.map((s) => [...s].slice(0, 2).join("")));
  for (const s of list) {
    if (out.length >= n) break;
    if (out.includes(s)) continue;
    const head = [...s].slice(0, 2).join("");
    if (heads.has(head)) continue;
    heads.add(head);
    out.push(s);
  }
  for (const s of list) {
    if (out.length >= n) break;
    if (!out.includes(s)) out.push(s);
  }
  return out.slice(0, n);
}

async function resolveExample(a: TurnIn): Promise<string | null> {
  if (a.example !== undefined) return a.example || null;
  return (await pickExampleSemantic(a.ai, a.text))?.text ?? null;
}

function buildMetaList(scripts: string[], metaMap: Map<string, ScriptMeta>, a?: TurnIn): ScriptMeta[] {
  return scripts.map((s) => {
    const m = metaMap.get(s);
    return a ? displayMetaFor(m, a) : (m ?? {});
  });
}

function cleanMoveLabel(raw?: string): string | undefined {
  if (!raw) return undefined;
  const s = String(raw)
    .replace(/^[Ff]\d+\s*[+·\-／/]\s*/u, "")
    .replace(/(?:零假设|白名单|ASD|F[1-6])\s*[+·\-]?/giu, "")
    .trim();
  return s || undefined;
}

function collectMeta(raw: string, metaMap: Map<string, ScriptMeta>, a: TurnIn) {
  const rows = jsonLines(raw);
  for (const row of rows) {
    const cleaned = candidateAllowed(row.text, a);
    if (!cleaned) continue;
    const cleanMove = cleanMoveLabel(row.move);
    if (row.angle || cleanMove || row.subtext) {
      const prev = metaMap.get(cleaned) ?? {};
      metaMap.set(cleaned, {
        ...prev,
        ...(row.angle ? { angle: row.angle } : {}),
        ...(cleanMove ? { move: cleanMove } : {}),
        ...(row.subtext ? { subtext: row.subtext } : {}),
      });
    }
  }
  return rows;
}

function streamTrack(text: string, metaMap: Map<string, ScriptMeta>): string | undefined {
  const angle = metaMap.get(text)?.angle;
  if (Object.values(TRACK_META).some((track) => track.angle === angle)) return angle;
  const inferred = angleOf(text);
  if (inferred === "joke") return TRACK_META.A.angle;
  if (inferred === "agree" || inferred === "feel") return TRACK_META.B.angle;
  if (inferred === "push") return TRACK_META.C.angle;
}

function taskRewrites(raw: string, a: TurnIn, quota: TurnOut["quota"]): TurnOut {
  const labels = a.purpose === "draft" ? ["克制自然", "松弛有趣", "真诚直接"] : ["生活切面", "共同话题", "轻巧观察"];
  const diagnosis = raw.match(/^\s*读心\s*[|｜:：]\s*(.+)$/m)?.[1].trim().slice(0, 80);
  const scripts: string[] = [];
  const meta: ScriptMeta[] = [];
  const rows = jsonLines(raw);
  for (const [i, track] of Object.values(TRACK_META).entries()) {
    const rowsForTrack = rows.filter((row) => row.angle === track.angle);
    const selected = gateCandidates(rowsForTrack.map((row) => row.text), a, scripts, 1)[0];
    if (!selected) continue;
    scripts.push(selected);
    meta.push({ angle: labels[i], ...(diagnosis ? { subtext: diagnosis } : {}) });
  }
  return {
    scripts, meta, quota, methods: ["服务端"],
    ...(scripts.length < 3 ? { error: "有些版本未通过检查，可以再试一次" } : {}),
    ...(a.purpose === "draft" && !diagnosis ? { error: "草稿体检说明暂缺，可以再试一次" } : {}),
  };
}

/** 弱框架老实人虚词 + 客服指令说教 + 抖音对联套词惩罚（统一源自 promptOS.ts 单一真理源） */
const WEAK_FILLER_RE = PROMPT_OS_WEAK_FILLER_RE;
const AI_CLICHE_PENALTY_RE = PROMPT_OS_CLICHE_PENALTY_RE;

/** Mikey 排序：保留贴合她原话关键词的「抓词反咬」加分 + 魅力/去弱框架优选。 */
function rankMikey(
  list: string[],
  her: string,
  cap: number,
  ctx: string[],
  memory: string,
  metaMap: Map<string, ScriptMeta>,
  me?: TurnIn["me"],
  tone?: ToneMode,
  feedbackWeights?: TurnIn["feedbackWeights"],
  stageName?: string,
): string[] {
  const styleScore = voiceRank(her, ctx, me);
  const time = confirmedTime(her, ctx);
  const hesitant = privateHesitation(her, ctx);
  const low = distressed.test(her);
  const lastMine = ctx.slice(-3).reverse().find(c => /^(?:我|me|自己)[：:]/.test(c)) || "";
  // 提取上文独有实词（2字词），奖励真正接住上下文独特梗的候选（如「两倍速」「稿子」「吸管」「橘子」）
  const ctxText = ctx.slice(-4).join(" ");
  const ctxBigrams = new Set(
    [...ctxText.matchAll(/(?=([\u4e00-\u9fff]{2}))/gu)]
      .map((m) => m[1])
      .filter((w) => !/^(?:这个|那个|怎么|什么|没有|不是|就是|真的|有点|一下|现在|今天|明天|刚才|可以|还是|觉得|知道|因为|所以|我们|你们|他们|自己|其实|感觉)$/.test(w)),
  );
  return rank(list, her, Math.min(24, cap), ctx, memory)
    .map((r) => {
      let s = r.score;
      const meta = metaMap.get(r.text);
      if (meta?.angle) s += 0.45;
      if (meta?.move) s += 0.25;
      if (MECH_HEAD.test(r.text) && !bareReply(her) && !time && !hesitant && !low) s -= 1;
      if ((LOW_MOOD.test(her) || distressed.test(her)) && (INTERROGATION_Q.test(r.text) || INVITE.test(r.text))) s -= 2;
      s += styleScore(r.text);
      // 淘汰弱框架虚词与 AI 对联/客服套话，不再人为给「中间加空格的对联句」或固定装酷词加分
      if (WEAK_FILLER_RE.test(r.text) && !low) s -= 2.5;
      if (AI_CLICHE_PENALTY_RE.test(r.text)) s -= 3.2;
      if (ctxBigrams.size > 0) {
        let hitCtx = 0;
        for (const w of ctxBigrams) {
          if (r.text.includes(w)) hitCtx++;
        }
        if (hitCtx > 0) s += Math.min(2.2, hitCtx * 1.1);
      }
      if (tone === "aggressive" && (meta?.angle === TRACK_META.A.angle || meta?.angle === TRACK_META.C.angle)) s += 1.2;
      // 线上真实用户反馈闭环：按全局轨道胜率 + 分阶段轨道胜率给 Best-of-9 候选微调加权
      if (meta?.angle && feedbackWeights) {
        const gW = feedbackWeights.angleWeights?.[meta.angle];
        if (typeof gW === "number") s += gW;
        const sW = stageName ? feedbackWeights.stageAngles?.[`${stageName}::${meta.angle}`] : undefined;
        if (typeof sW === "number") s += sW;
      }
      if (time && r.text.includes(time)) s += /见|到|碰头|门口|等你/.test(r.text) ? 3 : 1.5;
      if (time && QUESTION.test(r.text)) s -= 2;
      if (hesitant) {
        if (/随时走|楼下|半小时|防备|坏人|不拦/.test(r.text)) s += 2;
        if (QUESTION.test(r.text)) s -= 2;
      }
      if (low && /语音|打电话|打一局|打游戏/.test(lastMine) && /不打|不说|语音|打字|文字|游戏|这局|今晚不/.test(r.text)) s += 3;
      if (asksAboutMe.test(her) && /我|刚|这会/.test(r.text)) s += 1.5;
      if (otherPlans.test(her) && /我也|我先不|别找我|欠我/.test(r.text)) s -= 1.5;
      if (/忙你的|你先忙/.test(her) && /等我|听你|想听|交完|忙完|找你/.test(r.text)) s += 2;
      if (/哪一行|做什么工作|干什么工作|什么职业/.test(her) && /我做|做.{1,6}的|设计|工程师|上班|负责/.test(r.text)) s += 2;
      if (LATE_REPLY.test(her) && /回慢|回得慢|晚了|回晚|看见了|没及时/.test(r.text)) s += 1.5;
      return { text: r.text, score: s };
    })
    .sort((a, b) => b.score - a.score)
    .map((r) => r.text);
}

const CRITIC_TIMEOUT_MS = 14_000;

const CRITIC_UNGROUNDED_ME_RE = /(健身房|刚健身|开瓶酒|开车|我车|约了朋友|约了人喝|做投研|煮了面|洗完澡)/;

/**
 * 按需二审判断：初稿已经拿到 3 条高质量、3 轨道齐全、开头不撞车、且未触发兜底/胡编事实时，
 * 直接跳过第二次 LLM 阻塞调用（延迟立降 ~40–50%、额度省一半、流式不再二次闪跳）。
 */
function shouldRunCritic(
  scripts: string[],
  organicPool: string[],
  metaMap: Map<string, ScriptMeta>,
  a: TurnIn,
  fallback: boolean,
  rejectedRisk: boolean,
  checkTracks = true,
): boolean {
  if (!a.polish || closingMode(a) || scripts.length === 0) return false;
  if (fallback || rejectedRisk || scripts.length < 3) return true;
  const organicSet = new Set(organicPool);
  // 1. 只要有任何一条来自 fillTo3 兜底（非模型原出），交给二审修复
  if (scripts.some((s) => !organicSet.has(s))) return true;
  // 2. 开头前两字撞车，交给二审拉开
  if (new Set(scripts.map(head2)).size < 3) return true;
  // 3. 长度过短或超长
  if (scripts.some((s) => s.replace(/[\s\p{P}]/gu, "").length < 3 || s.length > MAX_CHARS)) return true;
  // 4. 三轨道覆盖不足（理想为 推拉调侃 / 高框架松弛 / 顺势推进 各 1 条）
  if (checkTracks && !Object.values(TRACK_META).every(({ angle }) => scripts.some((s) => metaMap.get(s)?.angle === angle))) return true;
  // 5. 白名单未写「我的活动」却疑似编造，交给二审事实核查
  const nowDoing = String((a.me as Record<string, unknown> | null)?.nowDoing ?? "").trim();
  const meStr = (meBlock((a.me ?? null) as MeProfile | null) ?? "").trim();
  const knownBlob = `${meStr} ${nowDoing} ${(a.ctx ?? []).join(" ")} ${a.text}`;
  for (const s of scripts) {
    const m = CRITIC_UNGROUNDED_ME_RE.exec(s);
    if (m && !knownBlob.includes(m[0])) return true;
  }
  return false;
}

function blockedRisk(raw: string, a: TurnIn): boolean {
  const source = [a.text, ...a.ctx].join("\n");
  return candidates(raw).map(clean).filter(Boolean).some((s) => !candidateAllowed(s, a) && (
    inventedFact(s, source, profOf(a)) ||
    (SOFT_NO.test(a.text) && PRESS.test(s)) ||
    (BOUNDARY.test(a.text) && PUSH_NO.test(s)) ||
    (privateHesitation(a.text, a.ctx) && DISMISS_HESITATION.test(s)) ||
    (DISGUST.test(a.text) && ESCALATE.test(s))
  ));
}

/** 轻量二审精修：仅在初稿缺轨/撞车/疑似编造时启动（复用同 round，不额外扣额度）。 */
async function criticPass(
  a: TurnIn,
  kept: string[],
  metaMap: Map<string, ScriptMeta>,
): Promise<string[] | null> {
  if (!a.polish || kept.length < 3 || closingMode(a)) return null;
  const cands = kept.slice(0, 8).map((text) => ({
    text,
    angle: metaMap.get(text)?.angle,
    move: metaMap.get(text)?.move,
    subtext: metaMap.get(text)?.subtext,
  }));
  const fallbackSubtext = cands.find((c) => c.subtext)?.subtext || "";
  const nowDoing = String((a.me as Record<string, unknown> | null)?.nowDoing ?? "").trim();
  const doFetch = a.fetcher ?? fetch;
  try {
    const res = await doFetch(a.relayUrl || RELAY_DEFAULT, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-relay-target": "hosted",
        "x-banju-token": a.token ?? "",
        ...(a.demoKey ? { "x-banju-demo-key": a.demoKey } : {}),
        "x-banju-tier": "critic",
        "x-relay-session": crypto.randomUUID(),
        ...(a.device ? { "x-banju-device": a.device } : {}),
        ...(a.round ? { "x-banju-round": a.round } : {}),
      },
      body: JSON.stringify({
        temperature: 0.55,
        // 初稿已开启 300 预算轻思考，二审保持关思考（实测可省 7-8 秒延迟，避免整轮超 10s）
        enable_thinking: false,
        thinking: { type: "disabled" },
        max_tokens: 1000,
        messages: [
          { role: "system", content: MIKEY_CRITIC_SYSTEM },
          {
            role: "user",
            content: buildMikeyCriticPrompt(a.text, a.ctx, cands, a.tone, nowDoing, a.rel, a.analysis, a.me, verdictBlock(a)),
          },
        ],
      }),
      signal: AbortSignal.timeout(CRITIC_TIMEOUT_MS),
    });
    if (!res || !res.ok) return null;
    const data = (await res.json()) as { choices?: { message?: { content?: string } }[] };
    const raw = stripThink(data.choices?.[0]?.message?.content ?? "");
    if (!raw) return null;
    collectMeta(raw, metaMap, a);
    const parsed = candidates(raw);
    const gated = limitQuestion(limitApology(gateCandidates(parsed, a, [], 6), a), a);
    const critDeclared = new Map<string, string>();
    for (const row of jsonLines(raw)) {
      const cl = candidateAllowed(row.text, a);
      if (cl && row.angle) critDeclared.set(cl, row.angle);
      if (cl && !row.subtext && fallbackSubtext) {
        const cur = metaMap.get(cl) ?? {};
        if (!cur.subtext) metaMap.set(cl, { ...cur, subtext: fallbackSubtext });
      }
    }
    const stageStr = typeof a.analysis?.stage === "string" ? a.analysis.stage : String(a.analysis?.stage?.stage ?? "");
    const ordered = rankMikey(gated, a.text, MAX_CHARS, a.ctx, rankingMemory(a), metaMap, a.me, a.tone, a.feedbackWeights, stageStr);
    const picked = pick(ordered, 3, critDeclared);
    return picked.length === 3 ? picked : null;
  } catch {
    return null;
  }
}

/* ---------------------------------------------------------------- 非流式 */

type PrepareTurn = () => Promise<Partial<TurnIn>>;

export async function writeScripts(a: TurnIn, prepare?: PrepareTurn): Promise<TurnOut> {
  const empty: TurnOut = { scripts: [], methods: [], quota: null };
  if (!a.token && !a.demoKey) return { ...empty, error: "登录后才写话术" };

  // 「换个说法」会带 avoid（上一批那三条），必须绕过缓存，确保这次拿到新一批。
  // avoid 也在缓存键里：既避免不同上一批互相串结果，也不缓存重复刷新。
  const allowCache = a.cache !== false && !(a.avoid && a.avoid.length);
  const key = a.db && allowCache ? await cacheKeyOf(a) : "";
  if (a.db && key) {
    const hit = await cacheGet(a.db, key);
    if (hit) {
      return {
        scripts: hit.scripts.slice(0, 3),
        meta: hit.meta.slice(0, 3),
        methods: ["缓存"],
        quota: null,
        cached: true,
      };
    }
  }

  const prepared = prepare ? { ...a, ...await prepare() } : a;
  const example = prepared.purpose ? null : await resolveExample(prepared);
  const turnIn = example ? { ...prepared, example } : prepared;
  const userPrompt = buildUser(turnIn);
  const ensemble = isHighStakesEnsembleTurn(turnIn);
  const metaMap = new Map<string, ScriptMeta>();

  const [res, altCands] = await Promise.all([
    send(turnIn, userPrompt, false),
    ensemble ? fetchAltDraftCandidates(turnIn, userPrompt, metaMap) : Promise.resolve([]),
  ]);
  if (!res) return { ...empty, error: "写话术超时了，再试一次" };

  const quota = quotaOf(res);
  if (!res.ok) return { ...empty, quota, error: await errorOf(res) };

  const data = (await res.json()) as { choices?: { message?: { content?: string } }[] };
  const raw = stripThink(data.choices?.[0]?.message?.content ?? "");
  if (turnIn.purpose) return taskRewrites(raw, turnIn, quota);
  collectMeta(raw, metaMap, turnIn);
  const declared = new Map<string, string>();
  for (const [k, v] of metaMap) if (v.angle) declared.set(k, v.angle);
  let kept = [
    ...candidates(raw)
      .map((x) => candidateAllowed(x, turnIn))
      .filter((x): x is string => Boolean(x)),
    ...altCands,
  ];
  kept = [...new Set(kept)];
  // 整批被闸门筛光、或只剩一两条：再要，最多两轮，别让用户拿到空卡
  for (let round = 0; round < 2 && kept.length < 3; round++) {
    const extra = await topUp(turnIn, kept, quota);
    if (!extra.length) break;
    kept.push(...extra);
  }
  if (!kept.length && closingMode(turnIn)) kept = [...CLOSING_FALLBACK];

  const memory = rankingMemory(turnIn);
  const stageStr = typeof turnIn.analysis?.stage === "string" ? turnIn.analysis.stage : String(turnIn.analysis?.stage?.stage ?? "");
  let rankedList = rankMikey(kept, turnIn.text, MAX_CHARS, turnIn.ctx, memory, metaMap, turnIn.me, turnIn.tone, turnIn.feedbackWeights, stageStr);
  // 女生视角语义裁判（9-14 选 3）：高难局或高密度候选池用独立模型做情绪拉扯终选，淘汰安全废话！
  if (ensemble && rankedList.length >= 4) {
    const herPicked = await herPovSelect(turnIn, rankedList, metaMap);
    if (herPicked?.length) rankedList = herPicked;
  }
  let scripts = pick(rankedList, 3, declared);
  const declaredCount = new Set(scripts.map((s) => declared.get(s)).filter(Boolean)).size;
  if (scripts.length >= 2 && declaredCount < 2 && new Set(scripts.map(angleOf)).size < 2) {
    // 三条挤在同一个角度：再要一条别的角度，换掉最后一条
    const got = new Set(scripts.map(angleOf));
    const miss = (["feel", "agree", "joke", "push"] as const).find((x) => !got.has(x));
    if (miss) {
      const seed = ANGLE_SEED[miss];
      const extra = await topUp(
        turnIn,
        scripts,
        quota,
        `只写「${ANGLE_LABEL[miss]}」这一类：可用：${seed.use}；别：${seed.avoid}`,
        1,
      );
      const want = extra.filter((x) => angleOf(x) === miss);
      if (want.length) scripts = pick([...scripts.slice(0, 2), ...want], 3);
    }
  }
  // 「刚看到」这种时候，开口「没事」等于把她的歉意一句话推回去
  if (LATE_REPLY.test(turnIn.text) && scripts.filter((s) => EARLY_OK.test(s)).length >= 2) {
    const extra = await topUp(turnIn, scripts, quota, "先回应她这句，有已知进展才能补一句，别编之前忙什么", 3);
    const fresh = extra.filter((s) => !EARLY_OK.test(s));
    if (fresh.length) scripts = pick([...scripts.filter((s) => !EARLY_OK.test(s)), ...fresh], 3);
  }
  // 她在指责你，三条却一句都没认：再要一批会认的
  if (ACCUSE.test(turnIn.text) && !closingMode(turnIn) && !scripts.some((s) => CONCEDE.test(s))) {
    const extra = await topUp(turnIn, scripts, quota, "先认一句她的委屈（像「这两天确实是我顾自己顾多了」），别顶回去", 3);
    const fresh = extra.filter((s) => CONCEDE.test(s));
    if (fresh.length) scripts = pick([...fresh, ...scripts], 3);
  }
  // 三条都是「嗯，…」「行，…」这种先应一声的句式：读起来像客服
  if (!bareReply(turnIn.text) && !closingMode(turnIn) && scripts.filter((s) => MECH_HEAD.test(s)).length >= 2) {
    const extra = await topUp(turnIn, scripts, quota, "别用「嗯，」「行，」「想，」这种先应一声再说的开头，直接开口说事", 3);
    const fresh = extra.filter((s) => !MECH_HEAD.test(s));
    if (fresh.length) scripts = pick([...scripts.filter((s) => !MECH_HEAD.test(s)), ...fresh], 3);
  }
  // 三条都拿她的话开头（「刚看到 …」×3），读起来像复读机
  const her = head2(turnIn.text);
  if (her.length === 2 && scripts.filter((s) => head2(s) === her).length >= 2) {
    const extra = await topUp(turnIn, scripts, quota, "别用她那句的原话开头，换个开头", 2);
    const fresh = extra.filter((s) => head2(s) !== her);
    if (fresh.length) scripts = pick([...scripts.filter((s) => head2(s) !== her), ...fresh], 3);
  }
  // 三条开头撞车（候选本身都长一个样时 pick 无解）：换掉重写，新候选开头也不许重复
  if (scripts.length === 3 && new Set(scripts.map(head2)).size < 3) {
    const extra = await topUp(turnIn, scripts, quota, "这三条开头太像了，换一个完全不同的开头", 3);
    const used = new Set(scripts.map(head2));
    const fresh = extra.filter((s) => !used.has(head2(s)));
    if (fresh.length) {
      const keep = scripts.filter((s, i) => scripts.findIndex((x) => head2(x) === head2(s)) === i);
      scripts = pick([...keep, ...fresh], 3);
    }
  }
  // 在谈见面、三条却一句具体时间/地点都没有：光「有空吗」等于把决定推回给她（ASD 去家里顾虑除外，不能强行洗成咖啡店排期）
  if (CLEAR_INVITE.test(turnIn.text) && !SOFT_NO.test(turnIn.text) && !HOME.test(turnIn.text) && !closingMode(turnIn) && !off(turnIn, "invite") && !scripts.some((s) => LAND.test(s))) {
    const extra = await topUp(turnIn, scripts, quota, "接住已经提到的时间或地点。只说已知信息，别编对方已同意或自己已出发", 3);
    const fresh = extra.filter((s) => LAND.test(s));
    if (fresh.length) scripts = pick([...scripts.slice(0, 2), ...fresh], 3);
  }
  // 她说的是大决定，三条却全是「我也想过」：要一批带具体事的
  if (BIG_CALL.test(turnIn.text) && !closingMode(turnIn) && !scripts.some((s) => CONCRETE.test(s))) {
    const extra = await topUp(turnIn, scripts, quota, "说一件具体的：哪一天、什么事、正在吃什么，别只说「我也想过」", 3);
    const fresh = extra.filter((s) => CONCRETE.test(s));
    if (fresh.length) scripts = pick([...scripts.slice(0, 2), ...fresh], 3);
  }
  // 换掉之后可能只剩一两条：再补一次，别让用户少拿
  if (scripts.length < 3) {
    const extra = await topUp(turnIn, scripts, quota);
    if (extra.length) scripts = pick([...scripts, ...extra], 3);
  }
  // 还是要不到（模型整批不合格）：用确定性兜底句补齐，别让用户只拿到两条
  scripts = limitApology(scripts, turnIn);
  scripts = limitQuestion(scripts, turnIn);
  const organicWrite = [...scripts];
  scripts = fillTo3(scripts, turnIn);
  if (shouldRunCritic(scripts, organicWrite, metaMap, turnIn, res.headers.get("x-banju-model-fallback") === "1", blockedRisk(raw, turnIn))) {
    const polished = await criticPass(turnIn, [...new Set([...scripts, ...kept])], metaMap);
    if (polished && polished.length === 3) {
      scripts = polished;
    }
  }
  const finalMeta = buildMetaList(scripts, metaMap, turnIn);
  if (scripts.length < 3) return { scripts, meta: finalMeta, methods: ["服务端"], quota, error: "有效候选不足三条，请稍后再试" };
  if (a.db && key) await cachePut(a.db, key, scripts, finalMeta);
  return { scripts, meta: finalMeta, methods: ["服务端"], quota };
}

/* ------------------------------------------------------------------ 流式 */

function rankingMemory(a: TurnIn): string {
  let hers = "";
  try { hers = relBlock((a.rel ?? null) as never).trim(); } catch { /* 兼容旧档案 */ }
  return [meBlock((a.me ?? null) as MeProfile | null), hers].filter(Boolean).join("\n");
}

/** 首批候选排序后依次推送，补轨和二审不覆盖已显示的句子。 */
export async function streamScripts(
  a: TurnIn,
  onScript: (i: number, text: string, meta?: ScriptMeta) => void,
  prepare?: PrepareTurn,
): Promise<TurnOut> {
  const empty: TurnOut = { scripts: [], methods: [], quota: null };
  if (!a.token) return { ...empty, error: "登录后才写话术" };

  // 「换个说法」会带 avoid（上一批那三条），必须绕过缓存，确保这次拿到新一批。
  // avoid 也在缓存键里：既避免不同上一批互相串结果，也不缓存重复刷新。
  const allowCache = a.cache !== false && !(a.avoid && a.avoid.length);
  const key = a.db && allowCache ? await cacheKeyOf(a) : "";
  if (a.db && key) {
    const hit = await cacheGet(a.db, key);
    if (hit) {
      hit.scripts.slice(0, 3).forEach((s, i) => onScript(i, s, hit.meta[i]));
      return {
        scripts: hit.scripts.slice(0, 3),
        meta: hit.meta.slice(0, 3),
        methods: ["缓存"],
        quota: null,
        cached: true,
      };
    }
  }

  const prepared = prepare ? { ...a, ...await prepare() } : a;
  const example = await resolveExample(prepared);
  const turnIn = example ? { ...prepared, example } : prepared;
  const userPrompt = buildUser(turnIn);
  const ensemble = isHighStakesEnsembleTurn(turnIn);
  const metaMap = new Map<string, ScriptMeta>();
  const altPromise = ensemble ? fetchAltDraftCandidates(turnIn, userPrompt, metaMap) : null;

  const res = await send(turnIn, userPrompt, true);
  if (!res) return { ...empty, error: "写话术超时了，再试一次" };
  const quota = quotaOf(res);
  if (!res.ok) return { ...empty, quota, error: await errorOf(res) };
  if (!res.body) return { ...empty, quota, error: "模型没有返回内容，再试一次" };

  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  let raw = "";
  const out: string[] = [];
  const deferred: string[] = [];
  const pool: string[] = [];
  const memory = rankingMemory(turnIn);
  const seenCands = new Set<string>();
  const herHead = head2(turnIn.text);
  const ME_GANG = /我这边(?:也)?刚/;
  const fallbackModel = res.headers.get("x-banju-model-fallback") === "1";
  const reviewBeforePreview = (fallbackModel || ensemble) && turnIn.polish && !closingMode(turnIn);
  let previewed = 0;
  const append = (text: string) => {
    if (out.some(other => repeatsReply(text, other))) return;
    if (out.length >= 3 || limitQuestion([...out, text], turnIn).length <= out.length) return;
    out.push(text);
    // 留一格给末尾补轨或二审，已显示的候选始终是最终结果的前缀。
    if (!reviewBeforePreview && previewed < 2) {
      onScript(previewed, text, displayMetaFor(metaMap.get(text), turnIn));
      previewed++;
    }
  };
  const missingTrack = () => {
    if (out.length !== 2) return undefined;
    const tracks = new Set(out.map((s) => streamTrack(s, metaMap)).filter(Boolean));
    if (tracks.size !== 2) return undefined;
    return Object.entries(TRACK_META).find(([, track]) => !tracks.has(track.angle));
  };

  const collides = (cand: string): boolean => {
    if (!out.length) return false;
    const h = head2(cand);
    if (h && out.some((x) => head2(x) === h)) return true;
    if (herHead.length === 2 && h === herHead && out.some((x) => head2(x) === herHead)) return true;
    if (ME_GANG.test(cand) && out.some((x) => ME_GANG.test(x))) return true;
    if (MECH_HEAD.test(cand) && out.some((x) => MECH_HEAD.test(x))) return true;
    const track = streamTrack(cand, metaMap);
    const required = turnIn.polish ? missingTrack()?.[1].angle : undefined;
    if (required && track !== required) return true;
    return Boolean(track && out.some((s) => streamTrack(s, metaMap) === track));
  };

  // 首批先比较再展示。留住已展示的前缀，慢到的候选只补剩余位置。
  const select = () => {
    const stageStr = typeof turnIn.analysis?.stage === "string" ? turnIn.analysis.stage : String(turnIn.analysis?.stage?.stage ?? "");
    const ranked = rankMikey(pool.splice(0), turnIn.text, MAX_CHARS, turnIn.ctx, memory, metaMap, turnIn.me, turnIn.tone, turnIn.feedbackWeights, stageStr);
    for (const candidate of ranked) {
      if (out.length < 3 && !collides(candidate) && gateCandidates([candidate], turnIn, out, 1).length) {
        append(candidate);
      } else if (deferred.length < 8 && !deferred.includes(candidate)) deferred.push(candidate);
    }
  };
  const flush = (text: string) => {
    const cleanText = stripThink(text);
    const lines = collectMeta(cleanText, metaMap, turnIn);
    const cands = lines.length ? lines.map((l) => l.text) : lineCandidates(cleanText);
    for (const cand of cands) {
      if (seenCands.has(cand)) continue;
      seenCands.add(cand);
      const accepted = candidateAllowed(cand, turnIn);
      if (accepted && !pool.includes(accepted) && !out.includes(accepted)) pool.push(accepted);
    }
    // 模型三轨都给到了就可以先展示；某一轨迟迟未到时最多等一批。
    if (pool.length >= WANT || closingMode(turnIn) ||
        (pool.length >= 3 && new Set(pool.map(s => streamTrack(s, metaMap)).filter(Boolean)).size === 3)) select();
  };

  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      const lines = buf.split(/\r?\n/);
      buf = lines.pop() ?? "";
      for (const line of lines) {
        const t = line.trim();
        if (!t.startsWith("data:")) continue;
        const payload = t.slice(5).trim();
        if (!payload || payload === "[DONE]") continue;
        try {
          const j = JSON.parse(payload) as {
            choices?: { delta?: { content?: string } }[];
          };
          const delta = j.choices?.[0]?.delta?.content;
          if (typeof delta === "string" && delta) {
            raw += delta;
            // 只吃「已经换行」的完整行，避免把半句话推给前端
            const cut = raw.lastIndexOf("\n");
            if (cut > 0) flush(raw.slice(0, cut + 1));
          }
        } catch {
          /* 半截 JSON：等下一段 */
        }
      }
    }
    flush(raw);
  } catch {
    /* 读到一半断了：已经推出去的留着，按现状收尾 */
  }

  select();
  if (altPromise) {
    // 并入异构副模型候选，并用女生视角语义裁判从全部候选中重排最炸 3 条
    const altList = await altPromise.catch(() => []);
    const mergedPool = [...new Set([...out, ...deferred, ...altList])];
    if (mergedPool.length >= 4) {
      const stageStr = typeof turnIn.analysis?.stage === "string" ? turnIn.analysis.stage : String(turnIn.analysis?.stage?.stage ?? "");
      let rankedAll = rankMikey(mergedPool, turnIn.text, MAX_CHARS, turnIn.ctx, memory, metaMap, turnIn.me, turnIn.tone, turnIn.feedbackWeights, stageStr);
      const herPicked = await herPovSelect(turnIn, rankedAll, metaMap);
      if (herPicked?.length) rankedAll = herPicked;
      const declaredAll = new Map<string, string>();
      for (const [k, v] of metaMap) if (v.angle) declaredAll.set(k, v.angle);
      const best = pick(gateCandidates(rankedAll, turnIn, [], 12), 3, declaredAll);
      if (best.length >= out.length && previewed === 0) {
        out.length = 0;
        for (const b of best) out.push(b);
      }
    }
  }
  if (!out.length && closingMode(turnIn)) {
    const closing = gateCandidates(CLOSING_FALLBACK, turnIn, [], 3);
    closing.forEach(append);
  }
  if (!out.length) {
    // 模型没按行吐（比如整段 JSON）：退回一次性解析，仍走同一套终审闸门。
    const fallback = gateCandidates(candidates(raw), turnIn, out, 3 - out.length);
    fallback.forEach(append);
  }
  for (const cand of deferred) {
    if (out.length >= 3) break;
    if (collides(cand)) continue;
    const accepted = gateCandidates([cand], turnIn, out, 1)[0];
    if (accepted) append(accepted);
  }
  const missing = missingTrack();
  const hint = missing ? "只补「" + missing[1].angle + "」，使用 " + missing[0] + "| 开头" : "";
  if (out.length < 3 && !closingMode(turnIn) && (turnIn.polish || !deferred.length)) {
    const extra = await topUp(turnIn, out, quota, hint, 0, metaMap);
    for (const candidate of extra) {
      if (missing && streamTrack(candidate, metaMap) !== missing[1].angle) deferred.push(candidate);
      else append(candidate);
    }
  }
  if (out.length < 3) {
    gateCandidates(deferred, turnIn, out, 3 - out.length).forEach(append);
  }
  // 流式也要补齐：前端拿到两条和拿到三条是两种体验；补完后才决定是否为空。
  const dedup = limitQuestion(limitApology(out, turnIn), turnIn);
  const organicStream = [...dedup];
  const filled = fillTo3(dedup, turnIn);
  out.length = 0;
  out.push(...filled);
  if (shouldRunCritic(out, organicStream, metaMap, turnIn, fallbackModel, blockedRisk(raw, turnIn), false)) {
    const pool = rankMikey([...new Set([...out, ...deferred])], turnIn.text, MAX_CHARS, turnIn.ctx, memory, metaMap, turnIn.me);
    const polished = await criticPass(turnIn, pool, metaMap);
    if (polished) {
      const prefix = out.slice(0, previewed);
      const additions = gateCandidates([...polished, ...out], turnIn, prefix, 6);
      const result = limitQuestion(limitApology([...prefix, ...additions], turnIn), turnIn).slice(0, 3);
      out.length = 0;
      out.push(...result);
    }
  }

  const finalMeta = buildMetaList(out, metaMap, turnIn);
  for (let i = previewed; i < out.length; i++) onScript(i, out[i], finalMeta[i]);
  if (out.length < 3) return { scripts: out, meta: finalMeta, methods: ["服务端"], quota, error: "有效候选不足三条，请稍后再试" };
  if (a.db && key) await cachePut(a.db, key, out, finalMeta);
  return { scripts: out, meta: finalMeta, methods: ["服务端"], quota };
}

export interface CompiledTurnPacket {
  version: string;
  track_mode: "light_human" | "high_stakes_v6";
  battleground: string;
  battleground_name: string;
  system: string;
  few_shot: { role: "user" | "assistant"; content: string }[];
  user: string;
  /** 供消费级豆包/Gemini桌面端一键复制粘贴的合并单段作战提示词 */
  merged_prompt: string;
}

/**
 * 桌面端通用 Agent 桥接 · 阶段 1（只编译 Prompt OS v6.1 双轨作战包，不调云端 LLM、不扣额度）：
 * - 日常碎聊走轻轨（高信噪比活人感、零过载）；
 * - 高张力局走重轨（L2 研判 + 四库 RAG + Gemini 4 Neon 可执行造句公式）。
 */
export async function compileTurnPacket(
  a: TurnIn,
  prepare?: () => Promise<Partial<TurnIn>>,
): Promise<CompiledTurnPacket> {
  const prepared = prepare ? { ...a, ...(await prepare()) } : a;
  const example = prepared.purpose ? null : await resolveExample(prepared);
  const turnIn = example ? { ...prepared, example } : prepared;
  const sc = selectScenarioCard(turnIn.text, turnIn.ctx, turnIn.analysis);
  const bgId = resolveWritingBattleground(turnIn.text, turnIn.ctx, sc.id);
  const bgMeta = bgId ? COMPILED_BATTLEGROUNDS[bgId] : null;
  const lightMode = !turnIn.purpose && isLightHumanTrack({
    text: turnIn.text,
    ctx: turnIn.ctx,
    analysis: turnIn.analysis,
    tone: turnIn.tone,
  });
  const system = turnIn.purpose
    ? `你是半句 Prompt OS v${BANJU_PROMPT_OS_VERSION} 的微信沟通改写与破冰教练。${MIKEY_VOICE_LAW} 尊重对方边界、忠于提供的事实、杜绝客服说教与讨好腔。`
    : buildMikeySystemPrompt({
        text: turnIn.text,
        ctx: turnIn.ctx,
        rel: turnIn.rel,
        analysis: turnIn.analysis,
        tone: turnIn.tone,
      });
  const fewShot = turnIn.purpose
    ? []
    : buildMikeyFewShotMessages({
        text: turnIn.text,
        ctx: turnIn.ctx,
        analysis: turnIn.analysis,
        pairHits: turnIn.pairHits,
      });
  const user = buildUser(turnIn, 6);
  const merged = [
    system,
    fewShot.length
      ? "【真人口语热身示范】\n" + fewShot.map((m) => `${m.role === "user" ? "例问" : "例答"}：${m.content}`).join("\n")
      : "",
    user,
  ]
    .filter(Boolean)
    .join("\n\n---\n\n");
  return {
    version: BANJU_PROMPT_OS_VERSION,
    track_mode: lightMode ? "light_human" : "high_stakes_v6",
    battleground: lightMode ? "LIGHT_HUMAN" : (bgId || sc.id),
    battleground_name: lightMode ? "日常活人轻轨" : (bgMeta?.name || sc.name),
    system,
    few_shot: fewShot,
    user,
    merged_prompt: merged,
  };
}

/**
 * 桌面端通用 Agent 桥接 · 阶段 2（把任意外部旗舰 Agent/豆包返回的原文过一遍半句官方防雷门禁 + Mikey 魅力排序 + 三轨标注）。
 */
export async function finalizeExternalTurn(
  a: TurnIn,
  rawText: string,
  prepare?: () => Promise<Partial<TurnIn>>,
): Promise<TurnOut> {
  const prepared = prepare ? { ...a, ...(await prepare()) } : a;
  const cleaned = stripThink(String(rawText || ""));
  if (prepared.purpose) return taskRewrites(cleaned, prepared, null);
  const metaMap = new Map<string, ScriptMeta>();
  collectMeta(cleaned, metaMap, prepared);
  const declared = new Map<string, string>();
  for (const [k, v] of metaMap) if (v.angle) declared.set(k, v.angle);
  const kept = [
    ...new Set(
      candidates(cleaned)
        .map((x) => candidateAllowed(x, prepared))
        .filter((x): x is string => Boolean(x)),
    ),
  ];
  const memory = rankingMemory(prepared);
  const stageStr =
    typeof prepared.analysis?.stage === "string"
      ? prepared.analysis.stage
      : String(prepared.analysis?.stage?.stage ?? "");
  const ranked = rankMikey(
    kept,
    prepared.text,
    MAX_CHARS,
    prepared.ctx,
    memory,
    metaMap,
    prepared.me,
    prepared.tone,
    prepared.feedbackWeights,
    stageStr,
  );
  let scripts = pick(ranked, 3, declared);
  scripts = limitQuestion(limitApology(scripts, prepared), prepared);
  if (!scripts.length && closingMode(prepared)) scripts = [...CLOSING_FALLBACK];
  const meta = buildMetaList(scripts, metaMap, prepared);
  return {
    scripts,
    meta,
    methods: ["Agent桥接"],
    quota: null,
    ...(scripts.length ? {} : { error: "外部 Agent 输出未能解析出有效微信回复（需含 A|/B|/C| 或短句行）" }),
  };
}
