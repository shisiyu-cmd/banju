// 半句 · 边缘 API（Cloudflare Worker）
//
// 分工：服务端跑判断 / 检索 / 渲染（可选生成），客户端只解析 blocks 排版。
// 语料（688 原则 + 1280 做法 + 47 案例 + 例句）**只在 Worker 包里**，
// 客户端包不再带 —— 这是这次拆分要解决的第一个问题。
//
// 路由：
//   GET  /api/health   版本 / 能力探测
//   POST /api/analyze  判断 + 检索 + 渲染（+ 可选生成）
//   GET  /api/quota    这台设备的今日用量
//
// 环境变量（wrangler.toml [vars] 或 secret）：
//   PROVIDER_BASE / PROVIDER_KEY / PROVIDER_MODEL  配齐了才在服务端生成
//   TURNSTILE_SECRET   配了才强制人机验证（不配 = 开发模式放行）
//   FREE_PER_DAY       每台设备每天免费轮数，默认 40
import { analyze, detectCoachStages, knowledgeQuery, knowledgeQueryContext, needsKnowledge, renderWith, retrieve, type KnowledgeQueryCtx } from "./engine";
import { rerank, rerankItems, type AiLike } from "./rerank";
import { rewriteExampleQuery, shouldSkipExample } from "./examples";
import {
  searchAnalyzeBundle,
  searchCasesFromVector,
  searchCoachCloud,
  searchKnowledgeDense,
  searchKnowledgeFromVector,
  searchPairsFromVector,
  searchPlaybookFromVector,
  synthesizeRetrievalQuery,
  type CaseHit,
  type PairHit,
  type PlaybookHit,
  type VectorizeLike,
} from "./knowledgeCloud";
import { buildConversationDigest } from "./conversationDigest";
import { isUnambiguousHardStop, runL2SemanticArbiter, shouldTriggerL2Arbiter } from "./judgeArbiter";
import { distressed, lateQuip, privateHesitation } from "./replyQuality.mjs";
import { voiceContext } from "./mikeyVoice";
import { matchDecisionCards } from "./decisionCards";
import { selectScenarioCard, type L2VerdictHint, type UserMemItem } from "./mikeyPrompt";
import { embedBatch } from "./vectors";
import { search as knowledgeSearch, type Hit } from "../../web/src/core/knowledge";
import { analyzeCache, pruneAnalyzeCache } from "./analyzeCache";
import { getRagBundle, putRagBundle, ragBundleKey } from "./ragCache";
import {
  compileTurnPacket,
  finalizeExternalTurn,
  gateCandidates,
  pruneTurnCache,
  streamScripts,
  verdictBlock,
  writeScripts,
  type TurnIn,
  type TurnVerdict,
} from "./turn";
// 规则原文只在服务端：客户端远程构建里 `./rulebook` 被 alias 成空壳，
// 这里拼好整段再随响应下发（见 /api/analyze 里的 prompt 字段）。
import { SYSTEM_ALT, SYSTEM_MULTI, buildSystem, profilePrefix, type ProfileCtx } from "../../web/src/core/prompts";
import { profileOf } from "../../web/src/core/me";
import { insightOf } from "../../web/src/core/insight";
// 自部署provider候选复用turn.ts最终闸门，排序仍用同一份rank。
import { rank } from "../../web/src/core/rank";

interface Env {
  DB?: D1Database;
  /** Workers AI（bge-m3 检索 + 可选重排） */
  AI?: AiLike;
  /** Cloudflare Vectorize K 层向量索引 */
  KVEC?: VectorizeLike;
  /** Cloudflare Vectorize Playbook 实战做法向量索引 */
  PBVEC?: VectorizeLike;
  /** Cloudflare Vectorize Mikey 对话对向量索引 */
  PAIRVEC?: VectorizeLike;
  /** Cloudflare Vectorize 多轮实战战役棋谱向量索引 */
  CASEVEC?: VectorizeLike;
  /** 内部写话术走 relay（额度与 Key 都在那边），可用 RELAY_URL 覆盖 */
  RELAY_URL?: string;
  PROVIDER_BASE?: string;
  PROVIDER_KEY?: string;
  PROVIDER_MODEL?: string;
  TURNSTILE_SECRET?: string;
  FREE_PER_DAY?: string;
  /** 每个出口 IP 每天最多多少轮（换 x-device 骗不过这一层）。默认 120。 */
  FREE_PER_DAY_IP?: string;
  /** IP 落库前的 HMAC 盐（不设就用内置常量）。 */
  IP_SALT?: string;
  /** 问答检索的内部口令：只有账号 Worker 带着它来，/api/search 才应答。 */
  SEARCH_KEY?: string;
  /** 仅CLI评测消融可用；没有配置密钥时，生产API拒绝所有ablate参数。 */
  EVAL_ABLATE_KEY?: string;
  /** service binding 到 banju-relay（Worker→Worker 只能这样走） */
  RELAY?: { fetch: (input: string, init: RequestInit) => Promise<Response> };
  VERSION?: string;
}

/** 漏配 IP_SALT 时每个 isolate 只告警一次（见 ipKey）。 */
let warnedNoSalt = false;

/** 线上反馈胜率加权表缓存（每 10 分钟从 banju-relay 内部端点拉一次，600ms fail-open，0 额外延迟） */
interface FeedbackSignals {
  scores: Record<string, number>;
  angleWeights: Record<string, number>;
  stageAngles: Record<string, number>;
}
let fbScoresCache: { ts: number; data: FeedbackSignals } = {
  ts: 0,
  data: { scores: {}, angleWeights: {}, stageAngles: {} },
};
async function getFeedbackSignals(env: Env): Promise<FeedbackSignals> {
  const now = Date.now();
  if (now - fbScoresCache.ts < 10 * 60 * 1000) return fbScoresCache.data;
  fbScoresCache.ts = now;
  if (!env.RELAY || !env.SEARCH_KEY) return fbScoresCache.data;
  try {
    const res = await env.RELAY.fetch("https://banju-relay/api/internal/kb-scores", {
      method: "GET",
      headers: { "x-search-key": env.SEARCH_KEY },
      signal: AbortSignal.timeout(600),
    });
    if (res.ok) {
      const j = (await res.json().catch(() => null)) as {
        ok?: boolean;
        scores?: Record<string, number>;
        angle_weights?: Record<string, number>;
        stage_angles?: Record<string, number>;
      } | null;
      if (j?.ok) {
        fbScoresCache = {
          ts: now,
          data: {
            scores: j.scores && typeof j.scores === "object" ? j.scores : {},
            angleWeights: j.angle_weights && typeof j.angle_weights === "object" ? j.angle_weights : {},
            stageAngles: j.stage_angles && typeof j.stage_angles === "object" ? j.stage_angles : {},
          },
        };
      }
    }
  } catch {
    /* fail-open 保留旧缓存 */
  }
  return fbScoresCache.data;
}
async function getFeedbackScores(env: Env): Promise<Record<string, number>> {
  return (await getFeedbackSignals(env)).scores;
}

// 兜底版本号：线上以 wrangler.toml 的 [vars] VERSION 为准（env 优先），
// 这里只在本地 `node worker/dist/worker.js` 直调时生效。
const VERSION = "3.47.0";

/** 额度用完之后，过一次人机验证再给的轮数。够一个人接着用完这个晚上，不够脚本刷。 */
const CAPTCHA_REFILL = 10;

const CORS_HEADERS = {
  // x-device 必须在白名单里：浏览器发自定义头会先打预检，
  // 少写一个头就是「本机 curl 好使、线上 CORS 报错」。
  "access-control-allow-headers": "content-type,x-device,x-banju-token,x-banju-round",
  "access-control-allow-methods": "GET,POST,OPTIONS",
};

// 只放行自己站点的跨域调用：Origin 不在表里就不给 ACAO、直接 403。
// 注意 CORS 是浏览器才遵守的——curl/脚本不发 Origin 照样能打进来，
// 所以它必须和 Origin 校验、额度、Turnstile 一起用，单独没用。
const ALLOWED_ORIGINS = new Set([
  "https://banju.example.com",
  "https://www.banju.example.com",
  "https://banju.pages.dev",
  // 本地开发/自托管预览（dev 常用端口），预检要过，不然改一次代码就怀疑一次 CORS
  "http://127.0.0.1:8799",
  "http://127.0.0.1:5173",
  "http://localhost:5173",
  "http://localhost:8799",
  "http://127.0.0.1:18799",
  "http://127.0.0.1:18800",
]);

/** 按请求的 Origin 生成 CORS 头：允许列表内就原样回，否则回主站（等于不给对方）。 */
function corsFor(req: Request): Record<string, string> {
  const origin = req.headers.get("origin");
  const allow = origin && ALLOWED_ORIGINS.has(origin) ? origin : "https://banju.example.com";
  return { "access-control-allow-origin": allow, ...CORS_HEADERS };
}

function json(req: Request, body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", ...corsFor(req) },
  });
}

class JsonBodyError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
    this.name = "JsonBodyError";
  }
}

/** 限长读取JSON：先用Content-Length早拒，再对真实stream累计计数，兼容chunked。 */
async function readJsonBody(req: Request, limit: number): Promise<Record<string, unknown>> {
  const header = req.headers.get("content-length");
  if (header !== null) {
    const raw = header.trim();
    if (!/^\d+$/.test(raw)) throw new JsonBodyError(400, "Content-Length 无效");
    const declared = Number(raw);
    if (!Number.isSafeInteger(declared)) throw new JsonBodyError(400, "Content-Length 无效");
    if (declared > limit) throw new JsonBodyError(413, "请求体太大");
  }
  if (!req.body) return {};

  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > limit) {
        try { await reader.cancel(); } catch { /* 请求体已经终止 */ }
        throw new JsonBodyError(413, "请求体太大");
      }
      chunks.push(value);
    }
  } catch (error) {
    if (error instanceof JsonBodyError) throw error;
    throw new JsonBodyError(400, "请求体读取失败");
  } finally {
    try { reader.releaseLock(); } catch { /* 已释放 */ }
  }

  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    throw new JsonBodyError(400, "body 不是合法 JSON");
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new JsonBodyError(400, "body 必须是 JSON 对象");
  }
  return value as Record<string, unknown>;
}

function bodyError(req: Request, error: unknown): Response {
  if (error instanceof JsonBodyError) return bad(req, error.message, error.status);
  return bad(req, "body 不是合法 JSON", 400);
}

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function jsonBytes(value: unknown): number {
  return new TextEncoder().encode(JSON.stringify(value ?? {})).byteLength;
}

function bytesToBase64(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

function quantizeInt8(vec: Float32Array): { scale: number; b64: string } {
  let maxAbs = 0;
  for (let i = 0; i < vec.length; i++) {
    const a = Math.abs(vec[i]);
    if (a > maxAbs) maxAbs = a;
  }
  const scale = maxAbs > 0 ? maxAbs / 127 : 1 / 127;
  const q = new Int8Array(vec.length);
  for (let i = 0; i < vec.length; i++) {
    q[i] = Math.max(-127, Math.min(127, Math.round(vec[i] / scale)));
  }
  return { scale, b64: bytesToBase64(new Uint8Array(q.buffer)) };
}

function parseUserMem(raw: unknown): UserMemItem[] {
  if (!Array.isArray(raw)) return [];
  const out: UserMemItem[] = [];
  for (const row of raw) {
    if (out.length >= 12) break;
    if (!row || typeof row !== "object" || Array.isArray(row)) continue;
    const rec = row as Record<string, unknown>;
    const kind = rec.kind;
    if (kind !== "her_said" && kind !== "fact" && kind !== "liked_reply") continue;
    const text = [...String(rec.text ?? "").trim()].slice(0, 160).join("");
    if (!text) continue;
    const her = typeof rec.her === "string" ? [...rec.her.trim()].slice(0, 120).join("") : "";
    out.push(her ? { kind, text, her } : { kind, text });
  }
  while (out.length > 0 && jsonBytes(out) > 8192) out.pop();
  return out;
}

function parseWritingVerdict(raw: unknown): L2VerdictHint | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return;
  const row = raw as Record<string, unknown>;
  if (typeof row.should !== "boolean") return;
  const short = (key: string, max: number) =>
    typeof row[key] === "string" ? row[key].replace(/\s+/g, " ").trim().slice(0, max) || undefined : undefined;
  const strList = (key: string, maxItems: number, maxLen: number) =>
    Array.isArray(row[key])
      ? (row[key] as unknown[]).map((x) => String(x || "").replace(/\s+/g, " ").trim().slice(0, maxLen)).filter(Boolean).slice(0, maxItems)
      : undefined;
  const oneOf = (key: string, options: string[]) => options.find((value) => value === row[key]);
  const hooks = strList("hooks", 3, 44);
  const avoid = strList("avoid", 3, 48);
  return {
    should: row.should,
    label: short("label", 32),
    reason: short("reason", 64),
    intent: short("intent", 16),
    temp: oneOf("temp", ["热", "温", "凉"]),
    attract: oneOf("attract", ["高", "中", "低", "未知"]),
    stage: oneOf("stage", ["初识", "网聊", "暧昧", "约会", "关系", "摩擦"]),
    tension: oneOf("tension", ["高张力", "有波动", "偏平淡", "真降温"]),
    power: oneOf("power", ["我方高位", "势均力敌", "略处低位", "严重低位"]),
    trend: oneOf("trend", ["持续升温", "高位拉扯", "陷入平淡", "突然转冷", "触底反弹"]),
    window: short("window", 24),
    fast_track: typeof row.fast_track === "boolean" ? row.fast_track : undefined,
    subtext: short("subtext", 56),
    move: short("move", 68),
    ...(hooks?.length ? { hooks } : {}),
    ...(avoid?.length ? { avoid } : {}),
    if_warm: short("if_warm", 52),
    if_cold: short("if_cold", 52),
  };
}

const WECHAT_STAGE_HINT: Record<string, string> = {
  初识: "初识阶段：先用轻松有画面感的话题破冰建熟悉感，别查户口，也别急着约见",
  网聊: "网聊升温阶段：制造情绪波动与共同话题，观察她是否接梗和抛信息，窗口开了再约见",
  暧昧: "暧昧拉扯阶段：保持高位松弛与情绪张力，结合她的反馈果断推进具体见面",
  约会: "约会推进阶段：直接敲定具体时间地点或轻松行程，用陈述句牵引，别反复请示",
  关系: "亲密关系阶段：稳住框架与情绪价值，坦诚表达需求、保持新鲜感",
  摩擦: "情绪摩擦阶段：先稳住场面或接住情绪，绝不讲道理辩输赢，等降温再谈推进",
};

function normalizeStageHint(analysis: Record<string, unknown> | null | undefined): void {
  if (!analysis || typeof analysis !== "object") return;
  const st = analysis.stage;
  if (!st || typeof st !== "object") return;
  const stRec = st as Record<string, unknown>;
  const name = typeof stRec.stage === "string" ? stRec.stage : "";
  if (name && WECHAT_STAGE_HINT[name]) {
    stRec.hint = WECHAT_STAGE_HINT[name];
  }
}

// 旧客户端带回的判断与刚生成的判断要走同一个检查。绝不把“不回”改成“回”。
// fromL2=true 时尊重 L2 结合长上下文作出的精细研判，不再用死板旧正则（晚回/软推/闺蜜/聊我）粗暴覆写！
function alignVerdict(
  text: string,
  ctx: string[],
  v?: L2VerdictHint | null,
  opts?: { fromL2?: boolean },
): L2VerdictHint | undefined {
  if (v?.should === false) return { ...v, fast_track: false };
  const fromL2 = opts?.fromL2 === true;
  if (privateHesitation(text, ctx)) {
    if (fromL2 && v) {
      // L2 已结合上下文精判：仅压住盲目 fast_track，保留 L2 自己的 subtext / move / avoid / hooks
      return { ...v, fast_track: false };
    }
    return {
      should: true, label: "回，降压给台阶", reason: "多半是面子矜持，用轻反抛或低压力短台阶化解顾虑",
      intent: "假性矜持", temp: "热", attract: "高", tension: "高张力", power: "势均力敌", trend: "高位拉扯", window: "立刻回",
      fast_track: false, subtext: "面子矜持叠甲，需要不丢脸且随时能撤的台阶",
      move: "轻调侃卸下防备，或给楼下逛一圈 / 随时可走的极短台阶，不辩白不硬磨",
      avoid: ["别发誓自证「我是正经人不会乱来」", "别立刻灰溜溜撤回改天再约"],
      if_warm: "她顺着玩笑接住，就干脆敲定时间碰头", if_cold: "她明确不想去就松弛转轻松话题，不硬磨也不赌气",
    };
  }
  if (!v) return;
  if (distressed.test(text) && /(?<![不别禁勿忌])(?:调侃|逗她|打趣|开玩笑|推拉|邀约|自嘲|量体温|多少度|吃药|轻推)/.test([v.label, v.move].join(" "))) {
    return {
      ...v,
      should: true,
      fast_track: false,
      intent: v.intent || "真难受脆弱",
      label: "回，先接她的不舒服",
      reason: "她说的是自己的真实难受",
      subtext: v.subtext || "这件事让她不好受",
      move: "先稳稳接住她的难受，给温暖陪伴，不讲道理不逗她",
      if_warm: v.if_warm || "听她接着说",
      if_cold: v.if_cold || "给她空间",
    };
  }
  if (fromL2) return v;
  if (/(算了吧|去不了|不去了|改天吧|下次吧)/.test(text) && /改约|定时间|换时间|后天|改到/.test(v.move || "")) {
    return { should: true, fast_track: false, label: "回，先把这次约定放下", reason: "她提出取消",
      move: "接下取消的安排，不主动追问新时间", if_warm: "她另提时间时再接", if_cold: "先不补话" };
  }
  const rhythm = voiceContext(text, ctx);
  if (lateQuip.test(text) && !rhythm.care) {
    return { ...v, fast_track: false, label: "回，认下晚回", reason: "她拿消息的速度打趣",
      subtext: "她在说你回得慢", move: "接她的比喻，拿自己开个玩笑就收",
      if_warm: "接回刚才的话题", if_cold: "不再补解释" };
  }
  if (rhythm.self && !rhythm.care && !rhythm.time && /反问|继续问|再问|追问|提问|抛.{0,10}问题|邀约|约她|顺势约|自曝/.test(v.move || "")) {
    return { ...v, fast_track: false, label: "回，换你说自己", reason: "该给她一点你的信息了",
      subtext: "话题到了你这边", move: "说一个真实的偏好或此刻状态，不再问她",
      if_warm: "接她感兴趣的细节", if_cold: "不补问题" };
  }
  if (rhythm.outside && !rhythm.care && /见面|陪她|参与|一起|邀约|约她|顺势约|帮忙|陪练/.test(v.move || "")) {
    return { ...v, fast_track: false, label: "回，接她的安排", reason: "她在分享自己的计划",
      subtext: "她说了自己的去向", move: "就她提到的活动说一句，不替自己占位置",
      if_warm: "她再展开就接细节", if_cold: "让她先忙自己的事" };
  }
  if (/自曝|自爆|糗事|自己也.{0,6}过|忙正事|招牌菜/.test(v.move || "")) {
    return { ...v, move: "先回应她提到的点，关于自己只说档案中已有的事实" };
  }
  return v;
}

function applyWritingVerdict(base: TurnVerdict, verdict: L2VerdictHint, text = ""): TurnVerdict {
  const clearFalseStop =
    verdict.should === true &&
    verdict.intent !== "明确拒联" &&
    !isUnambiguousHardStop(text, base);
  return {
    ...base,
    ...(clearFalseStop ? { stop_contact: false, type: base.type === "X" ? "A" : base.type } : {}),
    temp: verdict.temp ?? base.temp,
    attract: verdict.attract ?? base.attract,
    stage: verdict.stage ? { stage: verdict.stage } : base.stage,
    tension: verdict.tension ?? base.tension,
    fast_track: verdict.fast_track ?? base.fast_track,
    reply: {
      should: verdict.should,
      label: verdict.label ?? base.reply?.label,
      reason: verdict.reason ?? base.reply?.reason,
    },
  };
}

/**
 * K 层云端语义检索：优先使用 Workers AI `@cf/baai/bge-m3` 稠密检索（对齐本地 Python 与 F11 结论），
 * 仅在 AI 不可用/超时时退回 null（走原有字面 sparse 路径）；判断为不回时直接跳过，不花 AI 调用。
 */
interface HybridInfo { pool: number; kept: number; ms: number; ok: boolean; first: string; backend?: string }
interface DenseBundleRaw {
  kHits: Hit[] | null;
  pbHits: PlaybookHit[] | null;
  pairHits: PairHit[] | null;
  caseHits: CaseHit[] | null;
  synthQuery: string;
  startedAt: number;
  text: string;
  ctx: string[];
}

/** Wave 1（~0.4-0.6s）：仅跑 1 次 BGE-M3 向量 + 4 路 Vectorize 稠密初召，不等 Rerank，便于与 L2 语义仲裁器并发！ */
async function fetchDenseBundle(
  env: Env,
  text: string,
  ctx: string[],
  opts?: { profile?: Record<string, unknown> | null; now?: unknown; useRerank?: boolean; qCtx?: KnowledgeQueryCtx },
): Promise<DenseBundleRaw | null> {
  if (!env.AI || !env.KVEC) return null;
  const qCtx = opts?.qCtx ?? knowledgeQueryContext({ text, ctx, profile: opts?.profile ?? null, now: (opts?.now as number | string | null) ?? null });
  if (!qCtx.enabled) return null;
  try {
    const sc = selectScenarioCard(text, ctx, null);
    const hDigest = buildConversationDigest(ctx, text, { recentLimit: 40 });
    const q = synthesizeRetrievalQuery({
      text,
      ctx,
      baseQuery: qCtx.query || knowledgeQuery(text, ctx),
      scenarioName: sc.name,
      subtextHint: sc.subtextHint,
      radarLine: hDigest.radarLine,
    });
    const startedAt = Date.now();
    const wantPool = opts?.useRerank ? 14 : 8;
    const fbScores = await getFeedbackScores(env);
    const { kHits, pbHits, pairHits, caseHits } = await searchAnalyzeBundle(
      env.AI,
      q,
      env.KVEC,
      env.PBVEC,
      wantPool,
      {
        stages: qCtx.stages,
        scenes: qCtx.scenes,
        mode: "reply",
        forReply: true,
        fastTrack: qCtx.fastTrack,
        inRoom: qCtx.inRoom,
        feedbackScores: fbScores,
        db: env.DB ?? null,
      },
      env.CASEVEC,
      env.PAIRVEC,
      shouldSkipExample(text) ? null : rewriteExampleQuery(text),
    );
    return { kHits, pbHits, pairHits, caseHits, synthQuery: q, startedAt, text, ctx };
  } catch {
    return null;
  }
}

/** Wave 2A：对初召四库跑可选 BGE 重排（在 /api/analyze 里与 L2 仲裁器 Promise.all 并发，0 额外等待）。 */
async function finalizeDenseBundle(
  env: Env,
  bundle: DenseBundleRaw | null,
  useRerank: boolean,
): Promise<{
  hits: Hit[] | null;
  pbHits: PlaybookHit[] | null;
  pairHits: PairHit[] | null;
  caseHits: CaseHit[] | null;
  synthQuery?: string;
  info: HybridInfo | null;
}> {
  if (!bundle || !env.AI) return { hits: null, pbHits: null, pairHits: null, caseHits: null, info: null };
  const { kHits: dense, pbHits: rawPbHits, pairHits: rawPairHits, caseHits, synthQuery: q, startedAt: t0, text, ctx } = bundle;
  try {
    if (dense && dense.length) {
      const [kept, pbKept, pairKept] = useRerank
        ? await Promise.all([
            rerank(env.AI, q, dense, 8),
            rawPbHits?.length
              ? rerankItems(env.AI, q, rawPbHits, (p) => `${p.when}｜${p.do}`, 5, 1300)
              : Promise.resolve(rawPbHits?.slice(0, 5) ?? null),
            rawPairHits?.length
              ? rerankItems(env.AI, q, rawPairHits, (p) => `她：${p.her} → 回：${p.reply}`, 6, 1300)
              : Promise.resolve(rawPairHits?.slice(0, 6) ?? null),
          ])
        : [dense, rawPbHits?.slice(0, 5) ?? null, rawPairHits?.slice(0, 6) ?? null];
      return {
        hits: kept,
        pbHits: pbKept,
        pairHits: pairKept,
        caseHits,
        synthQuery: q,
        info: {
          pool: dense.length,
          kept: kept.length,
          ms: Date.now() - t0,
          ok: Boolean(kept.length),
          first: String(kept[0]?.id ?? ""),
          backend: useRerank ? "dense+rerank" : "dense",
        },
      };
    }
    const pbSlim = rawPbHits?.slice(0, 5) ?? null;
    const pairSlim = rawPairHits?.slice(0, 6) ?? null;
    if (!useRerank) return { hits: null, pbHits: pbSlim, pairHits: pairSlim, caseHits, synthQuery: q, info: null };
    const pool = retrieve({ text, ctx, k: 14 });
    if (pool.length < 2) return { hits: null, pbHits: pbSlim, pairHits: pairSlim, caseHits, synthQuery: q, info: null };
    const ranked = await rerank(env.AI, q, pool, 8);
    return {
      hits: ranked,
      pbHits: pbSlim,
      pairHits: pairSlim,
      caseHits,
      synthQuery: q,
      info: {
        pool: pool.length,
        kept: ranked.length,
        ms: Date.now() - t0,
        ok: Boolean(ranked.length) && ranked[0]?.id !== pool[0]?.id ? true : ranked.length === pool.slice(0, 8).length,
        first: String(ranked[0]?.id ?? ""),
        backend: "rerank",
      },
    };
  } catch {
    return { hits: null, pbHits: null, pairHits: null, caseHits: null, info: null };
  }
}

async function hybridHits(
  env: Env,
  text: string,
  ctx: string[],
  opts?: { profile?: Record<string, unknown> | null; now?: unknown; useRerank?: boolean; qCtx?: KnowledgeQueryCtx },
): Promise<{
  hits: Hit[] | null;
  pbHits: PlaybookHit[] | null;
  pairHits: PairHit[] | null;
  caseHits: CaseHit[] | null;
  synthQuery?: string;
  info: HybridInfo | null;
}> {
  const bundle = await fetchDenseBundle(env, text, ctx, opts);
  return finalizeDenseBundle(env, bundle, Boolean(opts?.useRerank));
}

function bad(req: Request, msg: string, status = 400): Response {
  return json(req, { ok: false, error: msg }, status);
}

/** 这台设备今天用了多少轮（D1 没绑定时返回 null = 不限额）。 */
async function usedToday(env: Env, device: string): Promise<number | null> {
  if (!env.DB) return null;
  const day = new Date().toISOString().slice(0, 10);
  const row = await env.DB.prepare("SELECT n FROM usage WHERE device = ?1 AND day = ?2")
    .bind(device, day)
    .first<{ n: number }>();
  return row?.n ?? 0;
}

/**
 * 原子占额：先 INSERT OR IGNORE 保证行存在，再条件 UPDATE（n < limit）占一格。
 * 并发的两个请求只有一个能把 n 从 limit-1 加到 limit，另一个 changes=0。
 * 返回 true = 占到了。D1 没绑定 = 开发模式，直接放行不限额。
 */
async function reserve(env: Env, device: string, limit: number): Promise<boolean> {
  if (!env.DB) return true;
  const day = new Date().toISOString().slice(0, 10);
  await env.DB.prepare("INSERT OR IGNORE INTO usage (device, day, n) VALUES (?1, ?2, 0)")
    .bind(device, day)
    .run();
  const upd = await env.DB.prepare(
    "UPDATE usage SET n = n + 1 WHERE device = ?1 AND day = ?2 AND n < ?3",
  )
    .bind(device, day, limit)
    .run();
  return Boolean(upd.meta.changes);
}

/** 退还一格设备额度（引擎出错/被 IP 层拦下时用；不会退成负数）。 */
async function release(env: Env, device: string): Promise<void> {
  if (!env.DB) return;
  const day = new Date().toISOString().slice(0, 10);
  await env.DB.prepare("UPDATE usage SET n = MAX(0, n - 1) WHERE device = ?1 AND day = ?2")
    .bind(device, day)
    .run();
}

/** 出口 IP 不落明文：HMAC-SHA256 后取前 12 字节当额度键。
 * 盐从 env.IP_SALT 拿，没有就用内置常量（换盐会让历史额度键对不上，属预期）。 */
async function ipKey(env: Env, ip: string | null): Promise<string | null> {
  if (!ip) return null;
  const salt = env.IP_SALT || "banju-ip-salt-2026";
  if (!env.IP_SALT && !warnedNoSalt) {
    warnedNoSalt = true;
    // 每个 isolate 只喊一次，别把日志刷满；健康检查里的 ip_salt_custom 是长期信号。
    console.warn("[banju] IP_SALT 未配置：IP 额度键退化为内置公开常量，建议 wrangler secret put IP_SALT");
  }
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(salt),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(ip));
  return "ip_" + [...new Uint8Array(sig)].slice(0, 12).map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** 这个出口 IP 今天用了多少轮（D1 没绑定或拿不到 IP 时返回 null = 不限额）。 */
async function usedByIp(env: Env, key: string | null): Promise<number | null> {
  if (!env.DB || !key) return null;
  const day = new Date().toISOString().slice(0, 10);
  const row = await env.DB.prepare("SELECT n FROM usage_ip WHERE ip = ?1 AND day = ?2")
    .bind(key, day)
    .first<{ n: number }>();
  return row?.n ?? 0;
}

/** IP 维度原子占额（同 reserve，表是 usage_ip）。拿不到 IP 时放行不限额。 */
async function reserveIp(env: Env, key: string | null, limit: number): Promise<boolean> {
  if (!env.DB || !key) return true;
  const day = new Date().toISOString().slice(0, 10);
  await env.DB.prepare("INSERT OR IGNORE INTO usage_ip (ip, day, n) VALUES (?1, ?2, 0)")
    .bind(key, day)
    .run();
  const upd = await env.DB.prepare(
    "UPDATE usage_ip SET n = n + 1 WHERE ip = ?1 AND day = ?2 AND n < ?3",
  )
    .bind(key, day, limit)
    .run();
  return Boolean(upd.meta.changes);
}

/** 退还一格 IP 额度。 */
async function releaseIp(env: Env, key: string | null): Promise<void> {
  if (!env.DB || !key) return;
  const day = new Date().toISOString().slice(0, 10);
  await env.DB.prepare("UPDATE usage_ip SET n = MAX(0, n - 1) WHERE ip = ?1 AND day = ?2")
    .bind(key, day)
    .run();
}

async function verifyTurnstile(env: Env, token: string, ip: string | null): Promise<boolean> {
  if (!env.TURNSTILE_SECRET) return true; // 开发模式：没配密钥就不拦
  if (!token) return false;
  const form = new FormData();
  form.append("secret", env.TURNSTILE_SECRET);
  form.append("response", token);
  if (ip) form.append("remoteip", ip);
  const r = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
    method: "POST",
    body: form,
    signal: AbortSignal.timeout(5000),
  });
  if (!r.ok) return false;
  const data = (await r.json()) as { success?: boolean; hostname?: string };
  if (!data.success) return false;
  // 防重放：同一个 token 只能出自我们自己的域（banju.example.com / pages.dev / workers.dev / 本地调试）
  const host = String(data.hostname || "").toLowerCase();
  if (host && !/^(localhost|127\.0\.0\.1|(www\.)?banju-ai\.top|[a-z0-9-]+\.(pages|workers)\.dev)$/.test(host)) return false;
  return true;
}

/** 服务端生成：OpenAI 兼容接口，只让它按 JSON 吐三句。 */
async function generateScripts(
  env: Env,
  out: ReturnType<typeof analyze>,
  turn: TurnIn,
): Promise<string[]> {
  if (!env.PROVIDER_BASE || !env.PROVIDER_KEY || !env.PROVIDER_MODEL) return [];
  const a = out.analysis as { type?: string; temp?: string; attract?: string };
  const blocks = out.blocks.map((b) => `${b.name}：${b.body}`).join("\n");
  const sys =
    "你在替一个男生写微信回复。只输出 JSON 数组，三项字符串，不要解释。" +
    "每条不超过 30 字，不用问号，不用句号或波浪号结尾，不编造他没提过的地点数字经历。";
  const user = `她这句：${turn.text}\n判断：类型 ${a.type ?? "?"} · 温度 ${a.temp ?? "?"} · 吸引 ${a.attract ?? "?"}\n${blocks}\n${verdictBlock(turn)}`;
  let r: Response;
  try {
    r = await fetch(`${env.PROVIDER_BASE.replace(/\/$/, "")}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${env.PROVIDER_KEY}` },
      body: JSON.stringify({
        model: env.PROVIDER_MODEL,
        temperature: 0.7,
        messages: [
          { role: "system", content: sys },
          { role: "user", content: user },
        ],
      }),
      signal: AbortSignal.timeout(15_000), // 生成拖死整个请求就不值了，15s 不回来按失败处理
    });
  } catch {
    return [];
  }
  if (!r.ok) return [];
  let data: { choices?: { message?: { content?: string } }[] };
  try {
    data = (await r.json()) as { choices?: { message?: { content?: string } }[] };
  } catch {
    return [];
  }
  const raw = data.choices?.[0]?.message?.content ?? "";
  const m = /\[[\s\S]*\]/.exec(raw);
  if (!m) return [];
  try {
    const arr = JSON.parse(m[0]) as unknown[];
    const candidates = arr
      .map((x) => String(x).trim().replace(/^["'「『]|["'」』]$/g, ""))
      .filter(Boolean)
      .slice(0, 6);
    const kept = gateCandidates(candidates, turn, [], 3);
    if (!kept.length) return [];
    // 排序按「是否落到她原话里的具体东西」打分，取前三
    return rank(kept, turn.text, 30, turn.ctx, "").slice(0, 3).map((r) => r.text);
  } catch {
    return [];
  }
}

/**
 * 响应瘦身：请求里有价值的语料（原则原文、做法原文）不能跟着响应回流。
 *
 * 之前把 `routed`（含 k_hits 的 8 条原则**全文** + mentor 原文）、`selected`、
 * `forModel`（selected 的重复副本）一起发回，等于把知识库改成了「每次 8 条的
 * 查询接口」。现在只发：
 *   · analysis  —— 界面渲染要读（信号/门槛/档案回显），不含语料原文
 *   · blocks    —— 渲染好的四段文本（这就是产品本身）
 *   · routed    —— 只留 intent / subtext 两个客户端判断要用的小字段
 *   · selected  —— 只留「本地生成提示词」会读的字段，且全部按提示词的用量截断
 *   · forModel  —— 客户端从没用过，直接不回
 */
function slimRouted(r: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (r.intent !== undefined) out.intent = r.intent;
  if (r.subtext !== undefined) out.subtext = r.subtext;
  return out;
}

function slimSelected(s: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  // buildPrompt 原样读的标量/小块字段；capabilities/scenes/systems/privacy 客户端不读，不回
  for (const k of ["state", "intent", "subtext", "tension", "facts", "k_evidence"]) {
    if (s[k] !== undefined) out[k] = s[k];
  }
  // move / mentor 只留 prompt.ts 会拼进提示词的字段，并按 prompt.ts 自己的
  // slice(0,2) 边界截好 —— 多一个字都不会进生成提示词，却会给爬虫多一个字。
  const move = (s.move ?? {}) as Record<string, unknown>;
  out.move = {
    do: typeof move.do === "string" ? move.do : "",
    skeletons: ((move.skeletons as string[]) ?? []).slice(0, 2),
    avoid: typeof move.avoid === "string" ? move.avoid : "",
  };
  const mentor = ((s.mentor as Record<string, unknown>[]) ?? [])
    .slice(0, 2)
    .map((m) => ({
      stage: typeof m.stage === "string" ? m.stage : "", // askable 要读 stage
      when: typeof m.when === "string" ? m.when : "",
      do: typeof m.do === "string" ? m.do : "",
      skeletons: ((m.skeletons as string[]) ?? []).slice(0, 2),
      avoid: typeof m.avoid === "string" ? m.avoid : "",
    }));
  out.mentor = mentor;
  if (Array.isArray(s.goal)) out.goal = (s.goal as string[]).slice(0, 3);
  if (Array.isArray(s.hints)) out.hints = (s.hints as string[]).slice(0, 4);
  if (Array.isArray(s.avoid)) out.avoid = (s.avoid as string[]).slice(0, 4);
  return out;
}

const DEMO_SCHEMA = "CREATE TABLE IF NOT EXISTS demo_quota (day TEXT NOT NULL, k TEXT NOT NULL, n INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (day, k))";

export default {
  async scheduled(event: { scheduledTime: number }, env: Env) {
    if (!env.DB) return;
    await pruneTurnCache(env.DB, event.scheduledTime);
    await pruneAnalyzeCache(env.DB, event.scheduledTime);
    await env.DB.prepare(DEMO_SCHEMA).run();
    const day = new Date(event.scheduledTime).toISOString().slice(0, 10);
    await env.DB.prepare("DELETE FROM demo_quota WHERE day < ?").bind(day).run();
  },

  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: corsFor(req) });

    // 浏览器带 Origin 的跨域调用：只认白名单里的站点。
    // 不带 Origin 的（curl/脚本）不受 CORS 约束，交给下面两道闸门 + IP 额度 + Turnstile。
    const origin = req.headers.get("origin");
    if (origin && !ALLOWED_ORIGINS.has(origin)) {
      return json(req, { ok: false, error: "origin not allowed" }, 403);
    }

    // 浏览器指纹闸门（zone 版 WAF 用不了时的等价物）：/api/analyze 只给真浏览器。
    // ① UA 不含 Mozilla/5.0 的（curl/python/requests 等脚本）直接 403；
    // ② cf.botScore 1–29 = 大概率机器流量，也 403（0/undefined = workers.dev 没开 Bot 管理，跳过）。
    // 面板里「cf.threat_score gt 10」那条规则在这里等价成这两行，不用等用户有自有域名。
    if ((url.pathname === "/api/analyze" || url.pathname === "/api/turn" || url.pathname === "/api/embed") && req.method === "POST") {
      const ua = req.headers.get("user-agent") || "";
      const botScore = (req.cf as { botScore?: number } | undefined)?.botScore;
      if (!/Mozilla\/5\.0/i.test(ua)) {
        return json(req, { ok: false, error: "需要浏览器访问" }, 403);
      }
      if (typeof botScore === "number" && botScore > 0 && botScore < 30) {
        return json(req, { ok: false, error: "需要浏览器访问" }, 403);
      }
    }

    if (url.pathname === "/api/health") {
      return json(req, {
        ok: true,
        version: env.VERSION || VERSION,
        engine: "worker",
        corpus: "server",
        generate: Boolean(env.PROVIDER_KEY),
        quota: Boolean(env.DB),
        turnstile: Boolean(env.TURNSTILE_SECRET),
        // 只报「有没有自己配盐」，不报盐本身。
        // 线上一直是 true；新部署/重置部署漏配时会掉成 false，
        // 这时 IP 额度键用的是源码里的公开常量（见 ipKey），不致命但会被推断。
        ip_salt_custom: Boolean(env.IP_SALT),
      });
    }

    const device = (req.headers.get("x-device") || url.searchParams.get("device") || "").slice(0, 64);

    if (url.pathname === "/api/quota" && req.method === "GET") {
      const used = await usedToday(env, device || "anon");
      const free = Number(env.FREE_PER_DAY || 40);
      return json(req, { ok: true, used, free, left: used === null ? null : Math.max(0, free - used) });
    }

    // ---- 知识库检索：给问答（/api/ask）用的内部端点 ----
    // 语料只在 Worker 包里，账号 Worker 没有它；问答要先来这里拿命中的原则原文，
    // 再拼进教练提示词。带内部口令才应答，且**不扣免费额度**（账号 Worker 那边
    // 已经扣过账号额度），否则一次问答要烧两个池子。
    if (url.pathname === "/api/search" && req.method === "POST") {
      if (!env.SEARCH_KEY) return bad(req, "not found", 404);
      const given = req.headers.get("x-search-key") || "";
      if (given !== env.SEARCH_KEY) return bad(req, "forbidden", 403);
      let body: Record<string, unknown>;
      try {
        body = await readJsonBody(req, 128 * 1024);
      } catch (error) {
        return bodyError(req, error);
      }
      const q = String(body?.q ?? "").trim();
      if (!q) return bad(req, "缺少 q");
      if ([...q].length > 500) return bad(req, "q 太长（上限 500 字）");
      const k = Math.max(1, Math.min(10, Number(body?.k) || 8));
      const mode = body?.mode === "coach" ? "coach" : "search";
      const sCtx = Array.isArray(body?.context) ? (body.context as unknown[]).map((x) => String(x || "").slice(0, 500)).slice(-60) : [];
      const sDigest = buildConversationDigest(sCtx, q, { recentLimit: 60, nowMs: Date.now() });
      if (mode === "coach" && env.AI && env.KVEC) {
        const stages = detectCoachStages(q, sCtx);
        void getFeedbackScores(env);
        const matchedDC = matchDecisionCards(q, sCtx, 3, sDigest.telemetry);
        const bundle = await searchCoachCloud({
          ai: env.AI,
          db: env.DB ?? null,
          kvec: env.KVEC,
          pbvec: env.PBVEC,
          pairvec: env.PAIRVEC,
          casevec: env.CASEVEC,
          question: q,
          context: sCtx,
          stages,
          k,
          useRerank: body?.rerank !== false,
          feedbackScores: fbScoresCache.data.scores,
        });
        if (bundle && (bundle.hits.length || bundle.pbHits.length || bundle.pairHits.length || bundle.caseHits.length)) {
          return json(req, {
            ok: true,
            backend: bundle.backend,
            stages: bundle.stages,
            hits: bundle.hits.map((h) => ({ id: h.id, text: h.text, score: h.score, primary: h.primary })),
            pb_hits: bundle.pbHits.map((p) => ({
              id: p.id,
              when: p.when,
              do: p.do,
              avoid: p.avoid,
              stage: p.stage,
              score: p.score,
            })),
            pair_hits: bundle.pairHits.map((p) => ({
              id: p.id,
              her: p.her,
              reply: p.reply,
              tactic: p.tactic,
              angle: p.angle,
              stage: p.stage,
              score: p.score,
            })),
            case_hits: bundle.caseHits.map((c) => ({
              id: c.id,
              title: c.title,
              stage: c.stage,
              opening_state: c.opening_state,
              turns: c.turns,
              turning_point: c.turning_point,
              takeaway: c.takeaway,
              score: c.score,
            })),
            decision_cards: matchedDC.map((d) => ({
              id: d.id,
              name: d.name,
              stage: d.stage,
              rule: d.rule,
            })),
            digest: {
              radarLine: sDigest.radarLine,
              openLoops: sDigest.openLoops,
              unilateral: sDigest.telemetry.flags.unilateralHerOnly,
            },
          });
        }
      }
      // 兜底：单库 K 检索或本地字面 sparse
      const dense = mode !== "coach" && env.AI && env.KVEC
        ? await searchKnowledgeDense(env.AI, q, k, env.KVEC, { mode: "coach", forReply: false, db: env.DB ?? null })
        : null;
      const hits = (dense && dense.length ? dense : knowledgeSearch(q, { k }).hits).map((h) => ({
        id: h.id,
        text: h.text,
        score: h.score,
      }));
      const fallbackDC = matchDecisionCards(q, sCtx, 2).map((d) => ({ id: d.id, name: d.name, stage: d.stage, rule: d.rule }));
      return json(req, {
        ok: true,
        hits,
        pb_hits: [],
        pair_hits: [],
        case_hits: [],
        decision_cards: fallbackDC,
        digest: {
          radarLine: sDigest.radarLine,
          openLoops: sDigest.openLoops,
          unilateral: sDigest.telemetry.flags.unilateralHerOnly,
        },
        stages: detectCoachStages(q, sCtx),
        backend: dense && dense.length ? "dense" : "sparse",
      });
    }

    // ---- 无状态客户端向量嵌入（方案 A：0 云端存储，浏览器自行保留与检索） ----
    if (url.pathname === "/api/embed" && req.method === "POST") {
      let eb: Record<string, unknown>;
      try {
        eb = await readJsonBody(req, 16 * 1024);
      } catch (error) {
        return bodyError(req, error);
      }
      const rawTexts = Array.isArray(eb.texts) ? (eb.texts as unknown[]) : [];
      const texts: string[] = [];
      for (const item of rawTexts) {
        if (texts.length >= 12) break;
        const clean = [...String(item ?? "").trim()].slice(0, 300).join("");
        if (clean) texts.push(clean);
      }
      if (!texts.length) return bad(req, "texts required", 400);
      if (!env.AI) return json(req, { ok: false, error: "embed unavailable" }, 503);
      const vecMap = await embedBatch(env.AI, texts, 2000);
      const items = texts.map((t) => {
        const vec = vecMap.get(t);
        if (!vec) return null;
        const { scale, b64 } = quantizeInt8(vec);
        return { text: t, scale, b64 };
      });
      return json(req, { ok: true, dim: 1024, items });
    }

    // ---- 写话术：判断之后再调一次，只做「写」这一件事 ----
    // 为什么不塞进 /api/analyze：判断是纯规则、几百毫秒就出来了，
    // 写话术要等模型十几秒。合成一个响应会把判断也一起拖住。
    // 诊断：确认 AI 绑定在不在、调用到底抛什么（3.44.21）
    if (url.pathname === "/api/turn" && req.method === "POST") {
      let tb: Record<string, unknown>;
      try {
        tb = await readJsonBody(req, 256 * 1024);
      } catch (error) {
        return bodyError(req, error);
      }
      const tText = String(tb.text ?? "").slice(0, 500);
      if (!tText) return bad(req, "text required", 400);
      const purpose = tb.purpose === "draft" || tb.purpose === "restart" ? tb.purpose : undefined;
      if (purpose === "draft" && (typeof tb.draft !== "string" || !tb.draft.trim() || tb.draft.length > 200)) {
        return bad(req, "请输入 200 字以内的草稿", 400);
      }
      if (purpose === "restart") {
        const age = Date.now() - Number(tb.cooldown_since);
        const day = 86_400_000;
        if (!Number.isFinite(age) || age < 2 * day || age > 5 * day) return bad(req, "重启只在冷却第 2–5 天开放", 400);
      }
      const tRawCtx = tb.ctx ?? tb.context;
      const tCtx = Array.isArray(tRawCtx) ? (tRawCtx as unknown[]).map(String).slice(-120) : [];
      if (tCtx.some((x) => [...x].length > 500)) return bad(req, "ctx 单条太长（上限 500 字）");
      const tRawProfile = tb.profile ?? tb.memory;
      const tProfile =
        tRawProfile && typeof tRawProfile === "object" && !Array.isArray(tRawProfile)
          ? (tRawProfile as Record<string, unknown>)
          : null;
      const tMe =
        tb.me && typeof tb.me === "object" && !Array.isArray(tb.me)
          ? (tb.me as Record<string, unknown>)
          : null;
      if (jsonBytes(tProfile) > 16384) return bad(req, "profile 太大");
      if (jsonBytes(tMe) > 16384) return bad(req, "me 太大");
      const requestedAblate = typeof tb.ablate === "string" ? tb.ablate.trim() : "";
      if (requestedAblate && !["lowmood", "praise", "invite"].includes(requestedAblate)) {
        return bad(req, "ablate 参数无效", 400);
      }
      if (
        requestedAblate &&
        (!env.EVAL_ABLATE_KEY || !constantTimeEqual(req.headers.get("x-banju-eval-key") || "", env.EVAL_ABLATE_KEY))
      ) {
        return bad(req, "评测消融接口未启用", 403);
      }
      const rawTone = typeof tb.tone === "string" ? tb.tone.trim() : "";
      if (rawTone && !["default", "playful", "steady", "direct", "aggressive"].includes(rawTone)) {
        return bad(req, "tone 参数无效", 400);
      }
      const tone = (rawTone || "default") as "default" | "playful" | "steady" | "direct" | "aggressive";
      // 云端检索（bge-m3 dense）默认开启，显式 hybrid: false 才关闭（方便消融对比）。
      // 当判断需要 K 检索时，一次批量请求同时预热「K 层 / Playbook / 对话对共享查询」和「例句库改写查询」，省一次 Workers AI 往返。
      const tHybrid = tb.hybrid !== false && !purpose;
      const tNow = tb.now ?? Date.now();
      const parsedVerdict = parseWritingVerdict(tb.verdict);
      const requestedVerdict = parsedVerdict && alignVerdict(tText, tCtx, parsedVerdict);
      const restartOut = purpose === "restart"
        ? analyze({ text: tText, ctx: tCtx, profile: tProfile as never, now: tNow as never, hybrid: false, hits: null })
        : null;
      const restartBase = restartOut?.analysis as TurnVerdict | undefined;
      if (restartBase && (restartBase.stop_contact || restartBase.type === "X" || restartBase.type === "N")) {
        return bad(req, "这段对话不适合重启", 400);
      }
      const prepareTurn = async () => {
        let tH: { hits: Hit[] | null; info: HybridInfo | null } = { hits: null, info: null };
        let tPbHits: PlaybookHit[] | null = null;
        let tPairHits: PairHit[] | null = null;
        let tCaseHits: CaseHit[] | null = null;
        let tFbSignals: FeedbackSignals = fbScoresCache.data;
        if (tHybrid && env.AI) {
          const useRerank = tb.rerank !== false;
          const tStage = typeof tProfile?.stage === "string" ? tProfile.stage : null;
          const ragKey = await ragBundleKey({ text: tText, ctx: tCtx, stage: tStage, rerank: useRerank });
          const cachedRag = await getRagBundle(env.DB ?? null, ragKey);
          if (cachedRag && (cachedRag.kHits.length || cachedRag.pbHits.length || cachedRag.pairHits.length)) {
            // 命中 /api/analyze 或上一轮切语气刚写入的四库检索缓存：0 次 bge-m3 / Vectorize / reranker，省 1.5-2.2 秒与 50% Neurons！
            tH = { hits: cachedRag.kHits.length ? cachedRag.kHits : null, info: null };
            tPbHits = cachedRag.pbHits;
            tPairHits = cachedRag.pairHits;
            tCaseHits = cachedRag.caseHits;
            tFbSignals = await getFeedbackSignals(env);
          } else {
            const qCtx = knowledgeQueryContext({ text: tText, ctx: tCtx, profile: tProfile as never, now: tNow as never });
            if (qCtx.enabled) {
              const sc = selectScenarioCard(tText, tCtx, null);
              const tDigest = buildConversationDigest(tCtx, tText, { recentLimit: 40 });
              const synthQuery = synthesizeRetrievalQuery({
                text: tText,
                ctx: tCtx,
                baseQuery: qCtx.query,
                scenarioName: sc.name,
                subtextHint: sc.subtextHint,
                radarLine: tDigest.radarLine,
              });
              const batch = [synthQuery];
              if (!shouldSkipExample(tText)) batch.push(rewriteExampleQuery(tText));
              const vecMap = await embedBatch(env.AI, batch);
              const qv = vecMap.get(synthQuery.slice(0, 800));
              if (qv) {
                // 默认开启四库联合交叉编码重排（bge-reranker-base），显式 rerank: false 才关闭
                const wantKPool = useRerank ? 18 : 8;
                const wantPbPool = useRerank ? 12 : 5;
                const wantPairPool = useRerank ? 12 : 6;
                const inRoom = Boolean(qCtx.inRoom) || /(已经到了|刚进门|在你家|到你家了|坐在沙发|洗完澡)/.test(tText);
                tFbSignals = await getFeedbackSignals(env);
                const fbScores = tFbSignals.scores;
                const [kDense, pbDense, pairDense, caseDense] = await Promise.all([
                  searchKnowledgeFromVector(env.KVEC, qv, wantKPool, 1700, {
                    stages: qCtx.stages,
                    scenes: qCtx.scenes,
                    mode: "reply",
                    forReply: true,
                    fastTrack: qCtx.fastTrack,
                    inRoom,
                    feedbackScores: fbScores,
                    db: env.DB ?? null,
                  }),
                  searchPlaybookFromVector(env.PBVEC, qv, wantPbPool, 1700, {
                    stages: qCtx.stages,
                    preferSrc: "mikey",
                    mode: "reply",
                    forReply: true,
                    fastTrack: qCtx.fastTrack,
                    inRoom,
                    feedbackScores: fbScores,
                    db: env.DB ?? null,
                  }),
                  searchPairsFromVector(env.PAIRVEC, qv, wantPairPool, 1700, {
                    stages: qCtx.stages,
                    preferSrc: "mikey",
                    mode: "reply",
                    forReply: true,
                    fastTrack: qCtx.fastTrack,
                    inRoom,
                    feedbackScores: fbScores,
                    db: env.DB ?? null,
                  }),
                  tCtx.length >= 2 && env.CASEVEC
                    ? searchCasesFromVector(env.CASEVEC, qv, 3, 1400, {
                        stages: qCtx.stages,
                        feedbackScores: fbScores,
                        db: env.DB ?? null,
                      })
                    : Promise.resolve(null),
                ]);
                const [kKept, pbKept, pairKept] = useRerank
                  ? await Promise.all([
                      kDense?.length ? rerank(env.AI, synthQuery, kDense, 8) : Promise.resolve(null),
                      pbDense?.length
                        ? rerankItems(env.AI, synthQuery, pbDense, (p) => `${p.when}｜${p.do}`, 5, 1300)
                        : Promise.resolve(null),
                      pairDense?.length
                        ? rerankItems(env.AI, synthQuery, pairDense, (p) => `她：${p.her} → 回：${p.reply}`, 6, 1300)
                        : Promise.resolve(null),
                    ])
                  : [kDense, pbDense?.slice(0, 5) ?? null, pairDense?.slice(0, 6) ?? null];
                if (kKept?.length) {
                  tH = { hits: kKept, info: null };
                } else {
                  tH = await hybridHits(env, tText, tCtx, { profile: tProfile, now: tNow, useRerank, qCtx });
                }
                tPbHits = pbKept;
                tPairHits = pairKept;
                tCaseHits = caseDense;
                // 回写跨接口四库缓存，供紧随其后的切语气 / 换个说法直接 0ms 复用
                if (tH.hits?.length || tPbHits?.length || tPairHits?.length) {
                  void putRagBundle(env.DB ?? null, ragKey, {
                    kHits: tH.hits ?? [],
                    pbHits: tPbHits ?? [],
                    pairHits: tPairHits ?? [],
                    caseHits: tCaseHits ?? [],
                    qCtx,
                    synthQuery,
                    backend: useRerank ? "dense+rerank" : "dense",
                  });
                }
              } else {
                tH = await hybridHits(env, tText, tCtx, { profile: tProfile, now: tNow, useRerank, qCtx });
              }
            }
          }
        }
        const tOut = restartOut ?? analyze({ text: tText, ctx: tCtx, profile: tProfile as never, now: tNow as never, hybrid: false, hits: tH.hits });
        const tBase = tOut.analysis as TurnVerdict;
        const tVerdict = isUnambiguousHardStop(tText, tBase) ? undefined : requestedVerdict;
        return {
          selected: tOut.selected,
          analysis: tVerdict ? applyWritingVerdict(tBase, tVerdict, tText) : tBase,
          l2: tVerdict,
          kHits: (tH.hits ?? []).slice(0, 4),
          pbHits: tPbHits ?? [],
          pairHits: tPairHits ?? [],
          caseHits: tCaseHits ?? [],
          feedbackWeights: { angleWeights: tFbSignals.angleWeights, stageAngles: tFbSignals.stageAngles },
        };
      };
      const tArgs = {
        text: tText,
        ctx: tCtx,
        selected: null,
        analysis: null,
        l2: requestedVerdict,
        purpose,
        userMem: parseUserMem(tb.user_mem),
        tone,
        polish: tb.polish !== false,
        me: tMe,
        rel: tProfile,
        draft: String(tb.draft ?? "").slice(0, 200) || undefined,
        avoid: (Array.isArray(tb.avoid) ? (tb.avoid as unknown[]) : [])
          .slice(0, 4)
          .map((x) => String(x).slice(0, 40)),
        token: (req.headers.get("x-banju-token") || "").trim(),
        device: (req.headers.get("x-device") || "anon").slice(0, 64),
        round: (req.headers.get("x-banju-round") || "").trim() || undefined,
        relayUrl: env.RELAY_URL,
        fetcher: env.RELAY ? env.RELAY.fetch.bind(env.RELAY) : undefined,
        // 缓存：同一账号、同一完整生成输入，14 天内复用。
        db: env.DB ?? null,
        cache: tb.cache !== false,
        retrieval: { hybrid: tHybrid, rerank: tb.rerank !== false, now: tb.now },
        // 直白模式：把兴趣与见面说明白，但只用真话与她的明确同意（不编条件、不越过拒绝）。
        mode: tb.mode === "direct" ? ("direct" as const) : ("normal" as const),
        ablate: requestedAblate || undefined,
        ai: env.AI ?? null,
      };

      // 桌面端通用 Agent 桥接 · 模式 1：只编译并返回 Prompt OS v6.0 作战包（不调云端 LLM、不扣额度）
      if (tb.compile_only === true) {
        const packet = await compileTurnPacket(tArgs as never, prepareTurn);
        return json(req, {
          ok: true,
          compiled_prompt: packet,
        });
      }

      // 桌面端通用 Agent 桥接 · 模式 2：把外部旗舰 Agent（Antigravity / 豆包 / Ollama / 剪贴板）输出过半句官方门禁与三轨排序
      if (typeof tb.finalize_raw === "string" && tb.finalize_raw.trim()) {
        const fin = await finalizeExternalTurn(tArgs as never, tb.finalize_raw.slice(0, 12000), prepareTurn);
        return json(req, {
          ok: fin.scripts.length > 0,
          scripts: fin.scripts,
          meta: fin.meta ?? [],
          methods: fin.methods,
          gen_error: fin.error ?? "",
          gen_quota: null,
          cached: false,
        });
      }

      // 流式：模型一边吐字一边往前端推，首句不用等整段（SSE）。
      // 前端发 stream: true 才走这条；不支持流式的老客户端继续拿一次性 JSON。
      if (tb.stream === true && !purpose) {
        const enc = new TextEncoder();
        const sse = new ReadableStream<Uint8Array>({
          async start(ctrl) {
            const send = (event: string, data: unknown) => {
              try {
                ctrl.enqueue(enc.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
              } catch {
                /* 客户端已经断开 */
              }
            };
            try {
              const out = await streamScripts(tArgs as never, (i, text, meta) =>
                send("script", {
                  i,
                  text,
                  ...(meta?.angle ? { angle: meta.angle } : {}),
                  ...(meta?.move ? { move: meta.move } : {}),
                }), prepareTurn,
              );
              send("done", {
                ok: out.scripts.length > 0,
                scripts: out.scripts,
                meta: out.meta ?? [],
                methods: out.methods,
                gen_error: out.error ?? "",
                gen_quota: out.quota,
              });
            } catch (e) {
              console.error("stream turn failed", e instanceof Error ? e.name : typeof e);
              send("done", {
                ok: false,
                scripts: [],
                methods: [],
                gen_error: "写话术暂时失败，请稍后重试",
                gen_quota: null,
              });
            }
            try {
              ctrl.close();
            } catch {
              /* 已关闭 */
            }
          },
        });
        return new Response(sse, {
          headers: {
            ...corsFor(req),
            "content-type": "text/event-stream; charset=utf-8",
            "cache-control": "no-cache, no-transform",
            "x-accel-buffering": "no",
          },
        });
      }

      const tWrote = await writeScripts(tArgs as never, prepareTurn);
      return json(req, {
        ok: true,
        scripts: tWrote.scripts,
        meta: tWrote.meta ?? [],
        methods: ["服务端"],
        gen_error: tWrote.error ?? "",
        gen_quota: tWrote.quota,
        cached: tWrote.cached === true,
      });
    }

    // ---- 落地页免登录试一条：每 IP + 设备每天严格限 2 次，走同一套 4 步 Mikey 公式 ----
    if (url.pathname === "/api/demo-turn" && req.method === "POST") {
      if (!env.SEARCH_KEY || !env.RELAY || !env.DB) {
        return json(req, { ok: false, error: "体验通道暂未开启，请进入工作台登录后使用" }, 503);
      }
      let dbBody: Record<string, unknown>;
      try {
        dbBody = await readJsonBody(req, 8 * 1024);
      } catch (error) {
        return bodyError(req, error);
      }
      const dText = String(dbBody.text ?? "").trim().slice(0, 120);
      if ([...dText].length < 2) return bad(req, "先输入一句她发来的话（2～120 字）", 400);

      const DEMO_LIMIT = 2;
      let demoLeft: number;
      try {
        await env.DB.prepare(DEMO_SCHEMA).run();
        const day = new Date().toISOString().slice(0, 10);
        const ipK = await ipKey(env, req.headers.get("cf-connecting-ip"));
        const devK = device ? `dev:${device.slice(0, 48)}` : null;
        if (!ipK && !devK) return bad(req, "请刷新页面后重试", 400);
        // 同一条写入语句检查两个维度，任何一方用尽都不会扣掉另一方次数。
        const booked = await env.DB.prepare(`
          INSERT INTO demo_quota(day,k,n)
          SELECT ?1, k, 1 FROM (SELECT ?2 AS k UNION ALL SELECT ?3)
          WHERE k IS NOT NULL AND NOT EXISTS (
            SELECT 1 FROM demo_quota WHERE day = ?1 AND k IN (?2,?3) AND n >= ?4
          )
          ON CONFLICT(day,k) DO UPDATE SET n = n + 1
        `).bind(day, ipK, devK, DEMO_LIMIT).run();
        if (!booked.meta.changes) {
          return json(req, { ok: false, error: "今日 2 次免费体验已用完，进入工作台登录每天可继续用", left: 0, limit: DEMO_LIMIT }, 429);
        }
        const after = await env.DB.prepare("SELECT MAX(n) AS n FROM demo_quota WHERE day = ? AND k IN (?,?)")
          .bind(day, ipK, devK).first<{ n: number }>();
        demoLeft = Math.max(0, DEMO_LIMIT - (after?.n ?? 1));
      } catch {
        return json(req, { ok: false, error: "暂时无法核对体验次数，请稍后重试" }, 503);
      }

      let dPbHits: PlaybookHit[] = [];
      let dPairHits: PairHit[] = [];
      if (env.AI) {
        try {
          const qCtx = knowledgeQueryContext({ text: dText, ctx: [], profile: null, now: Date.now() as never });
          if (qCtx.enabled) {
            const vecMap = await embedBatch(env.AI, [qCtx.query]);
            const qv = vecMap.get(qCtx.query.slice(0, 800));
            if (qv) {
              const [pbDense, pairDense] = await Promise.all([
                searchPlaybookFromVector(env.PBVEC, qv, 2, 1500, {
                  stages: qCtx.stages,
                  preferSrc: "mikey",
                  mode: "reply",
                  forReply: true,
                  fastTrack: qCtx.fastTrack,
                  inRoom: qCtx.inRoom,
                  db: env.DB ?? null,
                }),
                searchPairsFromVector(env.PAIRVEC, qv, 3, 1500, {
                  stages: qCtx.stages,
                  preferSrc: "mikey",
                  mode: "reply",
                  forReply: true,
                  fastTrack: qCtx.fastTrack,
                  inRoom: qCtx.inRoom,
                  db: env.DB ?? null,
                }),
              ]);
              dPbHits = pbDense ?? [];
              dPairHits = pairDense ?? [];
            }
          }
        } catch {
          /* fail-open */
        }
      }

      const dOut = analyze({ text: dText, ctx: [], profile: null, now: Date.now() as never, hybrid: false, hits: null });
      const dInsight = insightOf({
        text: dText,
        analysis: dOut.analysis as never,
        context: [dText],
        mem: { stage: (dOut.analysis as { stage?: { stage?: string } })?.stage?.stage ?? "", taboo: "", count: 1 },
      });
      const dWrote = await writeScripts({
        text: dText,
        ctx: [],
        selected: dOut.selected,
        analysis: dOut.analysis as never,
        pbHits: dPbHits,
        pairHits: dPairHits,
        polish: false,
        demoKey: env.SEARCH_KEY,
        device: (device || "demo").slice(0, 64),
        round: `demo-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        relayUrl: env.RELAY_URL,
        fetcher: (input, init) => env.RELAY!.fetch(input, init),
        db: env.DB ?? null,
        ai: env.AI ?? null,
        cache: true,
      });
      return json(req, {
        ok: dWrote.scripts.length > 0,
        verdict: dOut.blocks.find((b) => b.name === "回不回")?.body ?? "",
        insight: dInsight,
        scripts: dWrote.scripts,
        meta: dWrote.meta ?? [],
        error: dWrote.error ?? "",
        left: demoLeft,
        limit: DEMO_LIMIT,
      });
    }

    if (url.pathname === "/api/analyze" && req.method === "POST") {
      let body: Record<string, unknown>;
      try {
        body = await readJsonBody(req, 256 * 1024);
      } catch (error) {
        return bodyError(req, error);
      }
      const text = String(body.text ?? "").trim();
      if (!text) return bad(req, "缺少 text");
      if ([...text].length > 500) return bad(req, "text 太长（上限 500 字）");
      const rawCtx = body?.ctx ?? (body as { context?: unknown } | null)?.context;
      const ctx = Array.isArray(rawCtx) ? (rawCtx as unknown[]).map(String).slice(-120) : [];
      if (ctx.some((x) => [...String(x)].length > 500)) return bad(req, "ctx 单条太长（上限 500 字）");
      const rawProfile = body.profile ?? body.memory;
      const profileIn =
        rawProfile && typeof rawProfile === "object" && !Array.isArray(rawProfile)
          ? (rawProfile as Record<string, unknown>)
          : null;
      const rawRel = body.memory ?? body.profile;
      const relIn =
        rawRel && typeof rawRel === "object" && !Array.isArray(rawRel)
          ? (rawRel as Record<string, unknown>)
          : null;
      const bodyFacts = (body as { facts?: unknown } | null)?.facts;
      if (profileIn && Array.isArray(bodyFacts) && bodyFacts.length) {
        profileIn.facts = bodyFacts.slice(-24);
      }
      if (jsonBytes(profileIn) > 16384) return bad(req, "profile 太大");
      if (jsonBytes(relIn) > 16384) return bad(req, "memory 太大");
      const analyzeUserMem = parseUserMem((body as { user_mem?: unknown } | null)?.user_mem);

      const rawMe = body.me;
      const meIn =
        rawMe && typeof rawMe === "object" && !Array.isArray(rawMe)
          ? (rawMe as Record<string, unknown>)
          : null;
      if (jsonBytes(meIn) > 16384) return bad(req, "me 太大");
      const her = (() => {
        const r = relIn && typeof relIn === "object" ? (relIn as Record<string, unknown>) : null;
        const p = r?.profile && typeof r.profile === "object" ? (r.profile as Record<string, unknown>) : null;
        return {
          name: typeof r?.name === "string" ? r.name : null,
          city: typeof p?.city === "string" ? p.city : null,
          stage: typeof r?.stage === "string" ? r.stage : null,
        };
      })();
      const profCtx: ProfileCtx =
        meIn && typeof meIn === "object"
          ? (profileOf(meIn as never, her) as ProfileCtx)
          : profileIn && ("goal" in profileIn || "city" in profileIn || "wechat" in profileIn)
            ? (profileIn as ProfileCtx)
            : { herName: her.name, herCity: her.city, herStage: her.stage };
      const prompt = {
        system: buildSystem(profCtx),
        alt: profilePrefix(profCtx) + SYSTEM_ALT,
        multi: profilePrefix(profCtx) + SYSTEM_MULTI,
      };

      const dev = (typeof body.device === "string" && body.device || device || "anon").slice(0, 64);
      const ip = req.headers.get("cf-connecting-ip");
      const free = Number(env.FREE_PER_DAY || 40);
      const ipFree = Number(env.FREE_PER_DAY_IP || 120);

      // ---- 设备额度：原子占额。先按 free 抢，抢不到再看验证码档 ----
      const started = Date.now();
      const token = (req.headers.get("x-banju-token") || "").trim();
      const wantGen = Boolean(env.PROVIDER_KEY) || body.gen === "server";
      const aNow = body.now ?? started;
      const aHybrid = body.hybrid !== false;
      // Live clients send Date.now() every time. Preserve explicit historical replay times.
      const clock = typeof aNow === "number" && Math.abs(aNow - started) < 60_000
        ? "live" : aNow;
      const accountScope = typeof body.accountScope === "string" ? body.accountScope.slice(0, 64) : "";
      const scope = [env.IP_SALT, token, accountScope, dev, body.conv ?? null];
      const cache = env.DB && !wantGen && body.cache !== false && (token || (dev.trim() && dev !== "anon"))
        ? await analyzeCache(env.DB, scope, {
            version: env.VERSION || VERSION, text, ctx, profileIn, relIn, meIn, userMem: analyzeUserMem, clock,
            l2: body.l2 !== false, arbiter: Boolean(env.SEARCH_KEY), l2v: "5.2",
            hybrid: aHybrid, rerank: body.rerank !== false,
          }).catch(() => null)
        : null;
      const wantAnalyzeStream = body.stream === true;
      const cached = await cache?.get().catch(() => null);
      if (cached) {
        const used = await usedToday(env, dev);
        const cachedPayload = {
          ...cached, cached: true, prompt, captcha_used: false,
          quota: used === null ? null : { used, free, left: Math.max(0, free - used) },
          elapsed_ms: Date.now() - started,
        };
        if (wantAnalyzeStream) {
          const bodyStr = `event: done\ndata: ${JSON.stringify(cachedPayload)}\n\n`;
          return new Response(bodyStr, {
            headers: {
              ...corsFor(req),
              "content-type": "text/event-stream; charset=utf-8",
              "cache-control": "no-cache, no-transform",
              "x-accel-buffering": "no",
            },
          });
        }
        return json(req, cachedPayload);
      }
      let needCaptcha = false;
      const got = await reserve(env, dev, free);
      if (!got) {
        const used = (await usedToday(env, dev)) ?? free; // 只给文案用，竞态下可能差 1
        if (used < free + CAPTCHA_REFILL) {
          // 额度用完了，但过了人机验证还能再给几轮 —— 防脚本，不防真人。
          const okHuman = await verifyTurnstile(env, String(body?.token ?? ""), ip);
          if (!okHuman) {
            return json(
              req,
              {
                ok: false,
                error: "额度用完了，过一下人机验证再继续",
                need_captcha: true,
                quota: { used, free, left: 0 },
              },
              403,
            );
          }
          const got2 = await reserve(env, dev, free + CAPTCHA_REFILL);
          if (!got2) {
            return json(
              req,
              { ok: false, error: "今天的额度用完了", quota: { used, free, left: 0 } },
              429,
            );
          }
          needCaptcha = true;
        } else {
          return json(
            req,
            { ok: false, error: "今天的额度用完了", quota: { used, free, left: 0 } },
            429,
          );
        }
      }

      // 换 x-device 只能骗过设备额度，骗不过出口 IP：脚本换 100 个设备 id，
      // 还是从同一个 IP 来。这一层没有验证码续命 —— 到了就是到了。
      // IP 只以 HMAC 键入库（ipKey），明文不落盘。
      // 占不到 IP 额度就把刚占的设备额度退回去，不让「被 IP 层拒」也扣设备次数。
      const ikey = await ipKey(env, ip);
      const gotIp = await reserveIp(env, ikey, ipFree);
      if (!gotIp) {
        await release(env, dev);
        return json(req, { ok: false, error: "这个网络今天用得有点多，明天再来吧" }, 429);
      }

      const nowNum = typeof aNow === "number" && Number.isFinite(aNow) ? aNow : started;
      const analyzeDigest = buildConversationDigest(ctx, text, { recentLimit: 60, maxOpenLoops: 6, nowMs: nowNum });
      const matchedDC = matchDecisionCards(text, ctx, 3, analyzeDigest.telemetry);
      const aStage = typeof profileIn?.stage === "string" ? profileIn.stage : null;
      const aUseRerank = body?.rerank !== false;
      const memoryDepth = analyzeUserMem.length + (Array.isArray(profileIn?.facts) ? profileIn.facts.length : 0);

      const computeFullAnalyze = async () => {
        let failedArbitration = false;
        let aInfo: HybridInfo | null = null;
        let aHits: Hit[] | null = null;
        let aPbHits: PlaybookHit[] | null = null;
        let aPairHits: PairHit[] | null = null;
        let aCaseHits: CaseHit[] | null = null;
        let aQCtx: KnowledgeQueryCtx | null = null;
        let ragCached = false;

        aQCtx = knowledgeQueryContext({ text, ctx, profile: profileIn as never, now: aNow as never });
        // Wave 1（~0.4–0.6s）：只跑 1 次向量 + 4 路稠密初召，不等 3 路 Rerank，立刻解锁 L2 与 Rerank 并发！
        const denseRaw = aHybrid
          ? await fetchDenseBundle(env, text, ctx, { profile: profileIn, now: aNow, useRerank: aUseRerank, qCtx: aQCtx })
          : null;

        // 先用初召 K 层算出极速 L1 底座（<3ms）供 L2 参考与兜底
        const baseOut = analyze({ text, ctx, profile: profileIn as never, now: aNow as never, hybrid: false, hits: denseRaw?.kHits ?? null });
        const willRunL2 = Boolean(
          body?.l2 !== false &&
          env.SEARCH_KEY &&
          shouldTriggerL2Arbiter({
            text,
            ctx,
            fastTrack: Boolean(aQCtx?.fastTrack),
            hasDecisionCard: matchedDC.length > 0,
            analysis: baseOut.analysis as never,
          }),
        );
        const sc = selectScenarioCard(text, ctx, baseOut.analysis as never);
        const selMove = (baseOut.selected?.move as { do?: string; avoid?: string } | undefined) ?? undefined;
        const initTopPb = denseRaw?.pbHits?.[0];
        const initPbHint = initTopPb?.do
          ? `${initTopPb.do}${initTopPb.avoid ? `（避坑：${initTopPb.avoid}）` : ""}`
          : selMove?.do
            ? `${selMove.do}${selMove.avoid ? `（避坑：${selMove.avoid}）` : ""}`
            : "";
        const initTopCase = denseRaw?.caseHits?.[0];
        const initCaseHint = initTopCase
          ? `《${initTopCase.title}》转折：${initTopCase.turning_point}｜心法：${initTopCase.takeaway}`
          : "";

        // Wave 2（核心提速：3 路 BGE Rerank 与 L2 全息仲裁并发执行，省去 2.5–3.5s 串行等待、大幅压低超时降级率！）
        const [aH, rawVerdict] = await Promise.all([
          aHybrid
            ? finalizeDenseBundle(env, denseRaw, aUseRerank)
            : Promise.resolve({ hits: null, pbHits: null, pairHits: null, caseHits: null, synthQuery: undefined, info: null }),
          willRunL2
            ? runL2SemanticArbiter({
                text,
                ctx,
                l1Label: String((baseOut.analysis?.reply as { label?: string } | undefined)?.label || ""),
                l1Temp: String(baseOut.analysis?.temp || ""),
                l1Attract: String(baseOut.analysis?.attract || ""),
                l1Stage: String((baseOut.analysis as { stage?: { stage?: string } })?.stage?.stage || profileIn?.stage || ""),
                scenarioName: sc.name,
                fastTrackHint: Boolean(aQCtx?.fastTrack),
                kRefs: (denseRaw?.kHits ?? []).slice(0, 4).map((h) => h.text),
                pbHint: initPbHint,
                caseHint: initCaseHint,
                decisionRules: matchedDC.map((d) => `${d.name}：${d.rule}`),
                profile: profileIn ?? relIn,
                userMem: analyzeUserMem,
                digest: analyzeDigest,
                fetcher: env.RELAY ? env.RELAY.fetch.bind(env.RELAY) : undefined,
                relayUrl: env.RELAY_URL,
                demoKey: env.SEARCH_KEY,
              })
            : Promise.resolve(null),
        ]);

        aInfo = aH.info;
        aHits = aH.hits;
        aPbHits = aH.pbHits;
        aPairHits = aH.pairHits;
        aCaseHits = aH.caseHits;
        // 写入跨接口四库 RAG 缓存，紧接着点「生成 3 条参考回复」(/api/turn) 时 0 次重复召回！
        if (aHybrid && (aHits?.length || aPbHits?.length || aPairHits?.length || aCaseHits?.length)) {
          const rKey = await ragBundleKey({ text, ctx, stage: aStage, rerank: aUseRerank });
          await putRagBundle(env.DB ?? null, rKey, {
            kHits: aHits ?? [],
            pbHits: aPbHits ?? [],
            pairHits: aPairHits ?? [],
            caseHits: aCaseHits ?? [],
            qCtx: aQCtx,
            synthQuery: aH.synthQuery,
            backend: aInfo?.backend,
          });
          ragCached = true;
        }
        const out = aUseRerank && aHits?.length
          ? analyze({ text, ctx, profile: profileIn as never, now: aNow as never, hybrid: false, hits: aHits })
          : baseOut;
        normalizeStageHint(out.analysis as Record<string, unknown>);
        // 把本轮命中的云端 K 原则、Playbook 与战役棋谱 ID 并入 analysis.mentor_ids，供用户点「准/不准/复制」时形成胜率闭环
        if ((aHits?.length || aPbHits?.length || aCaseHits?.length) && out.analysis && typeof out.analysis === "object") {
          const prevIds = Array.isArray((out.analysis as { mentor_ids?: unknown[] }).mentor_ids)
            ? ((out.analysis as { mentor_ids: unknown[] }).mentor_ids.map(String))
            : [];
          const mergedIds = [
            ...new Set([
              ...prevIds,
              ...(aHits ?? []).slice(0, 4).map((h) => h.id),
              ...(aPbHits ?? []).slice(0, 2).map((p) => p.id),
              ...(aCaseHits ?? []).slice(0, 1).map((c) => c.id),
            ]),
          ].slice(0, 10);
          (out.analysis as Record<string, unknown>).mentor_ids = mergedIds;
        }

        // L2/L6（她其实在说什么 / 这一步该干什么 / 千万别这么回 / 缺什么信息）
        let insight = insightOf({
          text,
          analysis: out.analysis,
          context: ctx,
          routed: out.routed as never,
          mem: {
            stage: (profileIn?.stage as string | undefined) ?? null,
            taboo: (profileIn?.taboo as string | undefined) ?? null,
            count: Math.max(0, ctx.length - 1),
          },
        });

        // 动态注入导师实战避坑（盘活 2,929 条 Playbook 的 avoid 字段，替代千篇一律的静态避坑套话）
        if (aPbHits?.length && !(out.analysis as { stop_contact?: boolean })?.stop_contact) {
          const dynAvoids: { text: string; why: string }[] = [];
          const seenAv = new Set<string>();
          for (const p of aPbHits) {
            const av = String(p.avoid || "").trim();
            if (!av || [...av].length < 4 || [...av].length > 36) continue;
            if (/^(无|没有|别乱说|不要乱说)$/.test(av)) continue;
            if (seenAv.has(av)) continue;
            seenAv.add(av);
            const doHint = String(p.do || "").trim().slice(0, 32);
            dynAvoids.push({
              text: av,
              why: doHint ? `针对这局更容易踩雷；建议：${doHint}` : "针对这一步常见踩坑",
            });
            if (dynAvoids.length >= 2) break;
          }
          if (dynAvoids.length) {
            const baseAvoids = (insight.avoid ?? []).filter((x) => !seenAv.has(x.text));
            insight = { ...insight, avoid: [...dynAvoids, ...baseAvoids].slice(0, 3) };
          }
        }

        // L2 唯一语义裁决合入（不再用 holdPrivate 跳过 L2，仅在离线/L2 未返回时才启用私密矜持规则兜底）
        let arbiterMode: "l1_rules" | "l2_semantic" = "l1_rules";
        let writingVerdict: L2VerdictHint | undefined;
        const offlineHoldPrivate =
          !rawVerdict &&
          privateHesitation(text, ctx) &&
          out.analysis?.reply?.should === true &&
          !out.analysis?.stop_contact &&
          !["X", "N"].includes(out.analysis?.type);
        failedArbitration = willRunL2 && !rawVerdict;
        const l2 = rawVerdict
          ? alignVerdict(text, ctx, rawVerdict, { fromL2: true })
          : offlineHoldPrivate
            ? alignVerdict(text, ctx, undefined, { fromL2: false })
            : undefined;
        if (l2) {
          if (rawVerdict) arbiterMode = "l2_semantic";
          const aRec = out.analysis as Record<string, unknown>;
          // L2 确认是撒娇玩笑或转述第三人（非明确拒联）时，彻底清除 L1 死正则误报的 stop_contact / X 型！
          if (rawVerdict && l2.should === true && l2.intent !== "明确拒联" && !isUnambiguousHardStop(text, aRec as never)) {
            aRec.stop_contact = false;
            aRec.stop_contact_reason = null;
            if (aRec.type === "X") aRec.type = "A";
          } else if (rawVerdict && l2.intent === "明确拒联") {
            aRec.stop_contact = true;
            aRec.type = "X";
          }
          const replyObj = aRec.reply as { should?: boolean; label?: string; reason?: string } | undefined;
          if (replyObj) {
            replyObj.should = l2.should;
            if (l2.label) replyObj.label = l2.label;
            if (l2.reason) replyObj.reason = l2.reason;
          }
          if (l2.temp) {
            aRec.temp = l2.temp;
            aRec.temp_prior = l2.temp === "热" ? "高" : l2.temp === "温" ? "中" : "低";
            const gateObj = aRec.gate as { temp_ok?: boolean } | undefined;
            if (gateObj) gateObj.temp_ok = l2.temp === "热" || l2.temp === "温";
          }
          if (l2.attract) {
            aRec.attract = l2.attract;
            const gateObj = aRec.gate as { attract_ok?: boolean } | undefined;
            if (gateObj) gateObj.attract_ok = l2.attract === "高" || l2.attract === "中";
          }
          if (l2.stage) {
            const stObj = (aRec.stage && typeof aRec.stage === "object" ? aRec.stage : {}) as Record<string, unknown>;
            aRec.stage = {
              ...stObj,
              stage: l2.stage,
              hint: WECHAT_STAGE_HINT[l2.stage] || stObj.hint,
              confident: true,
              calibrated_by: "l2",
            };
          } else {
            normalizeStageHint(aRec);
          }
          if (l2.tension) aRec.tension = l2.tension;
          if (l2.intent) aRec.intent = l2.intent;
          if (l2.power) aRec.power = l2.power;
          if (l2.trend) aRec.trend = l2.trend;
          if (l2.window) aRec.window = l2.window;
          if (typeof l2.fast_track === "boolean") {
            aRec.fast_track = l2.fast_track;
          }
          // 同步刷新 blocks（「回不回」「判断」「下一步」），彻底消除卡片顶部 L2 与展开详情旧 L1 精分打架！
          if (Array.isArray(out.blocks)) {
            const vb = out.blocks.find((b) => b.name === "回不回");
            if (vb && l2.label) vb.body = l2.label;
            const jb = out.blocks.find((b) => b.name === "判断");
            if (jb) {
              const summaryParts = [
                l2.temp ? `温度：${l2.temp}` : "",
                l2.attract ? `吸引：${l2.attract}` : "",
                l2.stage ? `阶段：${l2.stage}` : "",
                l2.intent ? `意图：${l2.intent}` : "",
                l2.move ? `打法：${l2.move}` : "",
              ].filter(Boolean);
              if (summaryParts.length) jb.body = summaryParts.join("。");
            }
            const nb = out.blocks.find((b) => b.name === "下一步");
            if (nb && (l2.if_warm || l2.if_cold)) {
              nb.body = [
                l2.if_warm ? `顺接：${l2.if_warm}` : "",
                l2.if_cold ? `冷回：${l2.if_cold}` : "",
              ].filter(Boolean).join("；");
            }
          }
          let mergedAvoid = insight.avoid ?? [];
          if (l2.avoid?.length) {
            const seenAv = new Set<string>();
            const l2Av = l2.avoid
              .map((t) => String(t || "").trim())
              .filter((t) => t && !seenAv.has(t) && (seenAv.add(t), true))
              .map((t) => ({ text: t, why: "针对这局最易踩死的真雷区" }));
            mergedAvoid = [...l2Av, ...mergedAvoid.filter((x) => !seenAv.has(x.text))].slice(0, 3);
          }
          const hooksOut = l2.hooks?.length
            ? l2.hooks
            : analyzeDigest.openLoops.slice(0, 3);
          insight = {
            ...insight,
            ...(l2.confidence ? { confidence: l2.confidence } : {}),
            ...(l2.evidence?.length ? { evidence: l2.evidence } : {}),
            ...(l2.missing ? { missing: l2.missing } : {}),
            ...(l2.intent ? { intent: l2.intent } : {}),
            ...(l2.power ? { power: l2.power } : {}),
            ...(l2.trend ? { trend: l2.trend } : {}),
            ...(l2.window ? { window: l2.window } : {}),
            ...(hooksOut.length ? { hooks: hooksOut } : {}),
            avoid: mergedAvoid,
            subtext: l2.subtext || insight.subtext,
            move: l2.move || insight.move,
            ...(l2.if_warm ? { if_warm: l2.if_warm } : {}),
            ...(l2.if_cold ? { if_cold: l2.if_cold } : {}),
            ...(l2.profile_patch ? { profile_patch: l2.profile_patch } : {}),
            ...(l2.milestone ? { milestone: l2.milestone } : {}),
          };
          writingVerdict = { ...l2, hooks: hooksOut.length ? hooksOut : l2.hooks, if_warm: insight.if_warm, if_cold: insight.if_cold };
        }
        insight = {
          ...insight,
          context_depth: ctx.length,
          memory_depth: memoryDepth,
          ...(analyzeDigest.telemetry.flags.unilateralHerOnly ? { unilateral: true } : {}),
          ...(analyzeDigest.telemetry.temporal.herLastGapLabel ? { reply_gap: analyzeDigest.telemetry.temporal.herLastGapLabel } : {}),
          ...(!insight.hooks?.length && analyzeDigest.openLoops.length ? { hooks: analyzeDigest.openLoops.slice(0, 3) } : {}),
        };

        let scripts: string[] = [];
        let genError = "";
        let genQuota: { used: number; limit: number } | null = null;
        const round = (req.headers.get("x-banju-round") || String(body.round ?? "")).trim();
        const draft = String(body.draft ?? "").slice(0, 200);
        const avoid = (Array.isArray(body.avoid) ? body.avoid : [])
          .slice(0, 4)
          .map((x) => String(x).slice(0, 40));
        const turnArgs: TurnIn = {
          text,
          ctx,
          selected: out.selected as never,
          analysis: out.analysis as never,
          l2: writingVerdict,
          me: meIn,
          rel: relIn,
          userMem: parseUserMem(body.user_mem),
          draft: draft || undefined,
          avoid,
          token,
          device: dev,
          round: round || undefined,
          relayUrl: env.RELAY_URL,
          fetcher: env.RELAY ? env.RELAY.fetch.bind(env.RELAY) : undefined,
          db: env.DB ?? null,
          cache: body.cache !== false,
          mode: body.mode === "direct" ? "direct" : "normal",
          ai: env.AI ?? null,
        };
        if (wantGen) scripts = await generateScripts(env, out, turnArgs);
        if (wantGen && !scripts.length) {
          const wrote = await writeScripts(turnArgs);
          scripts = wrote.scripts;
          genError = wrote.error ?? "";
          genQuota = wrote.quota;
        }
        const final = scripts.length ? renderWith(out, scripts) : { blocks: out.blocks, output: out.output };

        const result = {
          ok: true,
          version: env.VERSION || VERSION,
          blocks: final.blocks,
          output: final.output,
          analysis: out.analysis,
          routed: slimRouted(out.routed),
          selected: slimSelected(out.selected),
          generate: scripts.length ? "server" : "client",
          scripts,
          gen_error: scripts.length ? "" : genError,
          gen_quota: genQuota,
          insight,
          verdict: writingVerdict,
          hybrid: aInfo,
          arbiter: arbiterMode,
          dc: matchedDC.map((d) => d.id),
          case_id: aCaseHits?.[0]?.id ?? null,
          rag_cached: ragCached,
        };
        const retrievalFailed = aHybrid && env.AI && env.KVEC && aQCtx?.enabled && !aInfo?.ok;
        if (cache && !failedArbitration && !retrievalFailed) {
          await cache.put(result).catch(() => {});
        }
        const used = await usedToday(env, dev);
        return {
          ...result, cached: false, prompt, captcha_used: needCaptcha,
          quota: used === null ? null : { used, free, left: Math.max(0, free - used) },
          elapsed_ms: Date.now() - started,
        };
      };

      // 两段式 SSE 流式判断卡：先 50ms 吐出 L1 规则底牌 + 8 项长程态势 + 伏笔，再在后台跑四库检索与 L2 14 维全息研判无缝升级！
      if (wantAnalyzeStream) {
        const enc = new TextEncoder();
        const sse = new ReadableStream<Uint8Array>({
          async start(ctrl) {
            const send = (event: string, data: unknown) => {
              try {
                ctrl.enqueue(enc.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
              } catch {
                /* 客户端已断开 */
              }
            };
            try {
              const draftOut = analyze({ text, ctx, profile: profileIn as never, now: aNow as never, hybrid: false, hits: null });
              normalizeStageHint(draftOut.analysis as Record<string, unknown>);
              const draftQCtx = knowledgeQueryContext({ text, ctx, profile: profileIn as never, now: aNow as never });
              const willRunL2 = Boolean(
                body?.l2 !== false &&
                env.SEARCH_KEY &&
                shouldTriggerL2Arbiter({
                  text,
                  ctx,
                  fastTrack: Boolean(draftQCtx?.fastTrack),
                  hasDecisionCard: matchedDC.length > 0,
                  analysis: draftOut.analysis as never,
                }),
              );
              const draftBaseInsight = insightOf({
                text,
                analysis: draftOut.analysis,
                context: ctx,
                routed: draftOut.routed as never,
                mem: {
                  stage: aStage,
                  taboo: (profileIn?.taboo as string | undefined) ?? null,
                  count: Math.max(0, ctx.length - 1),
                },
              });
              // 当 L1 在疑似撒娇/转述上误触发 stop_contact 且马上会交给 L2 精判时，初版草稿不提前闪出「不回·拒联」吓用户
              const ambiguousDraftStop =
                willRunL2 &&
                Boolean((draftOut.analysis as { stop_contact?: boolean })?.stop_contact || draftOut.analysis?.type === "X") &&
                !isUnambiguousHardStop(text, draftOut.analysis as never);
              if (ambiguousDraftStop) {
                const dRec = draftOut.analysis as Record<string, unknown>;
                dRec.stop_contact = false;
                const rep = dRec.reply as { should?: boolean; label?: string; reason?: string } | undefined;
                if (rep) {
                  rep.should = true;
                  rep.label = "深度研判中…";
                  rep.reason = "检测到疑似玩笑或转述语境，正在结合上下文精判";
                }
                const vb = draftOut.blocks?.find((b) => b.name === "回不回");
                if (vb) vb.body = "深度研判中…";
              }
              const draftInsight = {
                ...draftBaseInsight,
                ...(ambiguousDraftStop
                  ? { subtext: "正在结合上下文区分真实态度与玩笑/转述…", move: "等待全息研判结论" }
                  : {}),
                context_depth: ctx.length,
                memory_depth: memoryDepth,
                ...(analyzeDigest.openLoops.length ? { hooks: analyzeDigest.openLoops.slice(0, 3) } : {}),
              };
              send("draft", {
                ok: true,
                version: env.VERSION || VERSION,
                blocks: draftOut.blocks,
                output: draftOut.output,
                analysis: draftOut.analysis,
                routed: slimRouted(draftOut.routed),
                selected: slimSelected(draftOut.selected),
                generate: "client",
                scripts: [],
                gen_error: "",
                gen_quota: null,
                insight: draftInsight,
                arbiter: "l1_rules",
                dc: matchedDC.map((d) => d.id),
                pending_l2: willRunL2,
                elapsed_ms: Date.now() - started,
              });
              const fullPayload = await computeFullAnalyze();
              send("done", fullPayload);
            } catch (e) {
              await release(env, dev);
              await releaseIp(env, ikey);
              console.error("stream analyze failed", e instanceof Error ? e.name : typeof e);
              send("error", { ok: false, error: "分析暂时失败，请稍后重试" });
            }
            try {
              ctrl.close();
            } catch {
              /* 已关闭 */
            }
          },
        });
        return new Response(sse, {
          headers: {
            ...corsFor(req),
            "content-type": "text/event-stream; charset=utf-8",
            "cache-control": "no-cache, no-transform",
            "x-accel-buffering": "no",
          },
        });
      }

      try {
        const fullPayload = await computeFullAnalyze();
        return json(req, fullPayload);
      } catch (e) {
        // 引擎出错：这次请求没产出，退两笔额度（设备 + IP）；细节只记错误类型。
        await release(env, dev);
        await releaseIp(env, ikey);
        console.error("analyze failed", e instanceof Error ? e.name : typeof e);
        return bad(req, "分析暂时失败，请稍后重试", 500);
      }
    }

    return bad(req, "not found", 404);
  },
};

