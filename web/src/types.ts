// 后端返回结构的类型。手写而不是从 OpenAPI 生成：
// 接口只有 14 个、结构稳定，生成器带来的构建依赖不值得。

export type MessageType = "A" | "B" | "C" | "D" | "E" | "Q" | "X" | "N";

export interface ShitTest {
  kind: string;
  label: string;
  tip: string;
}

export interface Features {
  len: number;
  core_len: number;
  single_char: boolean;
  has_question: boolean;
  has_emoji: boolean;
  has_emotion: string[];
  emotional_need: string[];
  has_protest: string[];
  has_advance: string[];
  has_invest: string[];
}

export interface ReplyVerdict {
  should: boolean;
  label: string;
  reason: string;
}

/** 聊天对象的性格短标签。证据不够时 provisional=true，界面显示「暂定」。 */
export interface StageView {
  stage: string;
  hint: string;
  confident: boolean;
  calibrated_by?: "l2";
}

export interface PersonaView {
  tags: string[];
  provisional: boolean;
  sample: number;
}

export interface Analysis {
  type: MessageType;
  type_reason: string[];
  confidence: "high" | "low";
  temp: string;
  temp_reason: string[];
  attract: string;
  attract_reason: string[];
  attract_evidence: "low" | "medium" | "none";
  tier: string | null;
  interval_hours: number | null;
  stop_contact: boolean;
  message_function: string | null;
  shit_test: ShitTest | null;
  cautions: string[];
  reply: ReplyVerdict;
  /** 推进门槛：情绪 + 吸引都到位才允许转下一步 */
  gate?: Gate;
  /** 这一轮用了哪几条导师做法（反馈闭环用） */
  mentor_ids?: string[];
  /** 会话记忆：这段关系走到哪了 */
  memory?: RelationState;
  /** 她的性格短标签（从上下文判，判不出是暂定） */
  persona?: PersonaView;
  stage?: StageView;
  /** 情绪张力态势（高张力 / 有波动 / 偏平淡 / 真降温）：比单一温度/吸引度更贴合真实波动 */
  tension?: "高张力" | "有波动" | "偏平淡" | "真降温" | string;
  /** 16 类精准细分意图（L2 全息诊断输出） */
  intent?: string;
  /** 博弈高位（我方高位 / 势均力敌 / 略处低位 / 严重低位） */
  power?: string;
  /** 长程走势（持续升温 / 高位拉扯 / 陷入平淡 / 突然转冷 / 触底反弹） */
  trend?: string;
  /** 最佳回复时机建议 */
  window?: string;
  /** 检测到双方明确高意愿，允许跳过中间流程直约见面/私密转场 */
  fast_track?: boolean;
  gate_text?: string;
  features: Features;
}

export interface SystemSwitch {
  enabled: boolean;
  why: string;
}

export interface Routing {
  scenes: string[];
  scene_names: string[];
  rules_scenes: string[];
  kb_changed: boolean;
  knowledge_votes: Record<string, number>;
  capabilities: string[];
  features: string[];
  systems: Record<string, SystemSwitch>;
  knowledge_scenes: { scene: string; score: number; hits: number }[];
  knowledge_confirms: boolean | null;
}

export interface KEvidence {
  count: number;
  scenes: { scene: string; name: string; count: number }[];
  confidence?: string;
  note: string;
  example?: string;
}

export interface Selected {
  state: string;
  goal: string[];
  hints: string[];
  avoid: string[];
  scenes: string[];
  capabilities: string[];
  k_evidence: KEvidence;
  systems: Record<string, boolean>;
  privacy: string;
}

export type TurnTone = "default" | "playful" | "steady" | "direct" | "aggressive";

export type UserMemKind = "her_said" | "fact" | "liked_reply";

export interface UserMemItem {
  kind: UserMemKind;
  text: string;
  her?: string;
}

export interface EmbedItem {
  text: string;
  scale: number;
  b64: string;
}

export interface ScriptMeta {
  angle?: string;
  /** 5.0 法医级研判置信度、硬依据、缺失提示、单边视角与回复间隔 */
  confidence?: "高" | "中" | "需补信息";
  evidence?: string[];
  missing?: string;
  unilateral?: boolean;
  reply_gap?: string;
  move?: string;
  subtext?: string;
}

export interface Generation {
  scripts: string[];
  scriptMeta?: ScriptMeta[];
  tone?: TurnTone;
  method: string;
  methods: string[];
  provider: string;
  usage: { tokens_in?: number; tokens_out?: number };
  cost: number;
  ms: number;
  error: string | null;
  /** 质量闸门驳回的理由（太长/问句/模板…），没有 error 时用它解释 */
  rejected?: string | null;
}

export interface Block {
  name: string;
  body: string;
}

export interface Quota {
  limit: number;
  used: number;
  left: number;
}

export interface AnalyzeResponse {
  ok: boolean;
  output: string;
  blocks: Block[];
  analysis: Analysis;
  routing: Routing;
  selected: Selected;
  generation: Generation | null;
  clues: { kind: string; text: string; age_days: number }[];
  conversation: string;
  privacy: string;
  provider: string | null;
  elapsed_ms: number;
  quota?: Quota;
  /**
   * 服务端拼好的系统提示词。远程构建里客户端不带规则原文（vite alias
   * 把 ./rulebook 换成空壳），写话术只能用这一份。
   */
  /** 服务端写好的话术：有值就说明客户端不用自己生成 */
  scripts?: string[];
  methods?: string[];
  prompt?: { system: string; alt?: string; multi?: string } | null;
  /** 服务端写话术失败时的人话（登录 / 额度 / 超时…） */
  gen_error?: string;
  /** 服务端的账号额度回执（relay 回的 x-banju-used / limit） */
  gen_quota?: { used: number; limit: number } | null;
  verdict?: WritingVerdict;
  arbiter?: "l1_rules" | "l2_semantic";
  /** 两段式 SSE 研判：草稿阶段是否仍在后台跑 14 维 L2 全息研判 */
  pending_l2?: boolean;
  /** 本轮四库检索结果是否已写入跨接口复用缓存 */
  rag_cached?: boolean;
  /** 她其实在说什么 / 这一步该干什么 / 千万别这么回 / 缺什么信息（服务端算好的） */
  insight?: TurnInsight | null;
}

export interface Health {
  ok: boolean;
  version: string;
  // 以下字段只有本机引擎（8770）会返回；引擎 Worker（banju-api）只给
  // engine/corpus/generate/quota/turnstile，所以这些必须是可选的，
  // 否则前端会在「有 health、没 knowledge」时白屏。
  privacy?: string;
  guest_mode?: boolean;
  knowledge?: {
    principles: number;
    fc: number;
    cp: number;
    theory: number;
    hints: number;
    backend: string;
    dense_available: boolean;
    error: string | null;
    by_scene: Record<string, number>;
  };
  providers?: string[];
  model_mode?: string;
  deepseek_configured?: boolean;
  model_unavailable?: string | null;
  ledger?: { ok: boolean; bad_at: number | null; records: number };
  time?: string;
  /** 引擎 Worker 的字段 */
  engine?: string;
  corpus?: string;
  generate?: boolean;
  quota?: boolean;
  turnstile?: boolean;
}

export interface User {
  id: number;
  name: string;
  plan: string;
  is_admin: boolean;
  quota: number;
  used_today: number;
}

export interface Me {
  ok: boolean;
  user: User;
  left: number;
  provider: string | null;
  model_error: string | null;
}

export interface StoredMessage {
  role: "her" | "suggestion";
  text: string;
  ts: number;
}


/** 这段关系的状态：情绪/吸引的当前值、走向、聊了几轮。 */
export interface RelationState {
  count: number;
  last_ts?: number | null;
  temp?: string | null;
  attract?: string | null;
  prev_temp?: string | null;
  prev_attract?: string | null;
  temp_trend?: string | null;
  attract_trend?: string | null;
  temp_seq?: string[];
  attract_seq?: string[];
  note?: string;
}

export interface HistoryResponse {
  ok: boolean;
  messages: StoredMessage[];
  clues: { kind: string; text: string; age_days: number }[];
  turns: Turn[];
  state?: RelationState;
}


/** 推进门槛：情绪和吸引都到位才允许转下一步 */
export interface Gate {
  advance: boolean;
  temp_ok: boolean;
  attract_ok: boolean;
  temp?: string;
  attract?: string;
  missing?: string[];
  /** 看不清的维度（未知），这类不放拦 */
  unknown?: string[];
  reason?: string;
}

export interface TurnAnalysis {
  type?: string | null;
  /** 这一轮用了哪几条导师做法（反馈闭环用） */
  mentor_ids?: string[];
  temp?: string | null;
  attract?: string | null;
  stop_contact?: boolean | null;
  /** 情绪张力态势（高张力 / 有波动 / 偏平淡 / 真降温） */
  tension?: string | null;
  /** 16 类精准细分意图（L2 全息诊断输出） */
  intent?: string | null;
  /** 博弈高位 */
  power?: string | null;
  /** 长程走势 */
  trend?: string | null;
  /** 回复时机 */
  window?: string | null;
  /** 双方高意愿快通道直约信号 */
  fast_track?: boolean | null;
  reply?: { should?: boolean; label?: string; reason?: string };
  gate?: Gate;
  /** 她的性格短标签，切回会话时一起复原 */
  persona?: PersonaView;
  stage?: StageView;
}

/**
 * 她其实在说什么 / 这一步该干什么 / 千万别这么回 / 信息不够时该问的一句。
 *
 * 从服务端随判断一起下发，**不挂话术生成**：判断说「不回」、没登录、
 * 模型出错时这几句照样要有，否则卡片会突然少一半。
 */
export interface ProfilePatch {
  likes?: string[];
  taboo?: string[];
  facts?: string[];
  mbti?: string;
  zodiac?: string;
}

export interface TurnInsight {
  subtext?: string;
  kind?: string;
  intent?: string;
  power?: string;
  trend?: string;
  window?: string;
  /** 5.0 法医级研判置信度、硬依据、缺失提示、单边视角与回复间隔 */
  confidence?: "高" | "中" | "需补信息";
  evidence?: string[];
  missing?: string;
  unilateral?: boolean;
  reply_gap?: string;
  move?: string;
  /** 可精准回调的前文伏笔/个人线索 */
  hooks?: string[];
  /** 已读上下文句数与召回记忆数（用于展示长语境深度） */
  context_depth?: number;
  memory_depth?: number;
  /** 下两步预案：她若顺接 / 她若冷掉 */
  if_warm?: string;
  if_cold?: string;
  /** L2 顺路提炼的档案增量（自动回写进本地关系档案） */
  profile_patch?: ProfilePatch;
  /** 关系关键里程碑/拐点（用于自动关系时间线） */
  milestone?: string;
  avoid?: Array<{ text: string; why: string }>;
  ask?: string | null;
  askOptions?: string[];
}

export interface WritingVerdict {
  should: boolean;
  label?: string;
  reason?: string;
  intent?: string;
  temp?: string;
  attract?: string;
  stage?: string;
  tension?: string;
  power?: string;
  trend?: string;
  window?: string;
  fast_track?: boolean;
  subtext?: string;
  /** 5.0 法医级研判置信度、硬依据、缺失提示、单边视角与回复间隔 */
  confidence?: "高" | "中" | "需补信息";
  evidence?: string[];
  missing?: string;
  unilateral?: boolean;
  reply_gap?: string;
  move?: string;
  hooks?: string[];
  avoid?: string[];
  if_warm?: string;
  if_cold?: string;
}

export interface TurnGeneration {
  provider?: string | null;
  scripts?: string[];
  scriptMeta?: ScriptMeta[];
  tone?: TurnTone;
  /** 服务端写话术用的方式（"服务端" / "多角度"…） */
  methods?: string[];
  error?: string | null;
  /** 被质量闸门驳回的理由（太长/问句/模板…） */
  rejected?: string | null;
  /** 生成这一轮时算的洞察（老记录只有这里）；新记录以 Turn.insight 为准 */
  insight?: TurnInsight | null;
}

/** 一轮完整结论。切走再切回来靠它复原。 */
export interface Turn {
  id?: number;
  her: string;
  ts?: number;
  round?: string;
  /** 本轮点选/附带的上文语境（如「上文语境：刚约好/她挺开心」），按需生成与换档时一起带上 */
  ctx?: string[];
  verdict?: WritingVerdict;
  blocks: Block[];
  analysis?: TurnAnalysis;
  generation?: TurnGeneration;
  /**
   * 洞察独立存放：只要判断回来就写入，跟话术生成成功与否无关。
   * 读取顺序 turn.insight → generation.insight → 按判断现算。
   */
  insight?: TurnInsight | null;
  elapsed_ms?: number;
  /** 导入的历史聊天：没生成过话术，只用来给判断提供上下文 */
  historical?: boolean;
  /** 本轮实际裁决层（l2_semantic | l1_rules） */
  arbiter?: "l1_rules" | "l2_semantic";
  /** 两段式流式研判中：L1 规则卡已秒出，L2 14 维全息研判正在后台升级 */
  refining?: boolean;
}

export interface ParseResult {
  ok: boolean;
  source: string;
  lines: string[];
  turns: string[];
  notes: string[];
  dropped: string[];
}

export interface Conversation {
  id: number;
  name: string;
  created: number;
  seen: number;
  /** 服务端返回时带着；本地新建、还没说过话的会话没有 */
  user_id?: number;
}

/** 一个模型供应商（OpenAI 兼容端点）。key 永远不回传，只有 has_key。 */
export interface Provider {
  id: string;
  name: string;
  kind: string;
  base_url: string;
  model: string;
  enabled: boolean;
  builtin: boolean;
  has_key: boolean;
  ready: boolean;
  vision: boolean;
}

export interface ProvidersResponse {
  ok: boolean;
  active: string;
  active_name?: string;
  items: Provider[];
  file?: string;
}

export interface ProviderInput {
  id?: string;
  name: string;
  base_url: string;
  model: string;
  api_key?: string;
  enabled?: boolean;
  vision?: boolean;
}
/** 截图识别结果：和 ParseResult 同构，多一个用了哪个模型。 */
export interface OcrResult extends ParseResult {
  provider?: string;
  raw?: string;
  /** 整理好的整段对话（左边她、右边我），长截图导入用 */
  msgs?: { side: "她" | "我"; text: string }[];
}
export interface ModelOption {
  id: string;
  name: string;
}

/** 长期记忆里的一条事实。valid_to 有值代表已失效（她改口过）。 */
export interface FactItem {
  id: number;
  kind: string;
  subject?: string;
  predicate?: string;
  object?: string;
  text: string;
  confidence?: number;
  valid_from?: number;
  valid_to?: number | null;
}

export interface FactsResponse {
  ok: boolean;
  items: FactItem[];
}

/** /api/turn 的返回：只装「写话术」这一件事的结果 */
export interface TurnResponse {
  ok?: boolean;
  scripts?: string[];
  meta?: ScriptMeta[];
  methods?: string[];
  gen_error?: string;
  gen_quota?: { used: number; limit: number } | null;
}

export type WritingTask = "draft" | "restart";
