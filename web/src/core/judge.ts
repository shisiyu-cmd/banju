// 总判断：把各层合成一个结果。对应 `server/runtime/judge.py::analyze`。
//
// 这是内核的对外入口：给一句话 + 上文，输出类型、间隔、温度、吸引、
// 停联、废测、回不回、推进门槛。

import { advanceGate, decideReply, quickTemp, type Gate, type Decide } from "./decide";
import {
  detectCorrection, detectShitTest, detectStopContact, detectType,
  features, norm, type Features, type ShitTest,
} from "./detectors";
import { computeInterval, intervalTier, attractPrior, type Evidence } from "./scoring";
import { extract, aggregateWindow, temperature, type Sig, type HistItem } from "./signals";
import { predictAffect } from "./affectClf";
import { profile as personaProfile, personaView, type PersonaView } from "./persona";
import { detectStage } from "./stage";
import { whenLine } from "./when";

export interface Reply {
  should: boolean;
  label: string;
  reason: string;
}

export interface Analysis {
  type: string;
  type_reason: string[];
  confidence: "low" | "high";
  usable: boolean;
  interval_hours: number | null;
  interval_desc: string;
  tier: string | null;
  tier_action: string;
  temp: string;
  temp_prior: string;
  temp_reason: string[];
  temp_resp: number;
  temp_arousal: number;
  attract: string;
  attract_reason: string[];
  attract_evidence: Evidence;
  stop_contact: boolean;
  stop_contact_reason: string | null;
  message_function: string | null;
  correction_reason: string | null;
  shit_test: ShitTest | null;
  features: Features;
  /** 原始信号：性格画像要用（signals 那份是给路由的布尔快照，维度不够） */
  sig: Sig;
  personaSig?: Sig;
  /** 界面用的性格短标签（含「暂定」判定），由 analyze 补上 */
  persona?: PersonaView;
  stage?: { stage: string; hint: string; confident: boolean };
  when_line?: string;
  cautions: string[];
  reply: Reply;
  signals: Record<string, boolean>;
  text: string;
  gate?: Gate;
  memory_before?: unknown;
}

// 对应 cfg.USE_AFFECT（App 里没有环境变量）。第二档重训后默认关闭：
// 弱标签模型在规则判不出的区域会自信地给错答案，详见 fusion_config.py。
const USE_AFFECT = false;

function buildCautions(mtype: string, f: Features, tier: string | null): string[] {
  const out: string[] = [];
  if (mtype === "X") {
    out.push(
      "**明确要求停止联系**：不回、不解释、不延展、不约见。" +
      "【下一步】只能是「不再联系」，不能有任何「过几天再发」的内容",
    );
    return out;
  }
  if (mtype === "N") {
    out.push("这是系统消息（加好友/撤回/拍一拍），不是她说的，不用分析，让用户贴她的原话");
    return out;
  }
  if (mtype === "D") out.push("D 型：认真回一句，不加玩笑、不加问句、不解释");
  if (mtype === "A") out.push("A 型：可以顶，但顶完一句就停");
  if (mtype === "E") out.push("E 型：不追、不补场、不问「怎么不回」");
  if (mtype === "C") out.push("C 型：给具体肯定，不说空泛评价");
  if (mtype === "B") out.push("B 型：接住并延展一句，不要只回「嗯」");
  if (mtype === "Q") out.push("Q 型：先答她的具体问题，再留一句钩子；不要给空泛评价，不要反问回去");
  if (f.has_protest.length) out.push("有抗议词：先接情绪，别推进");
  if (tier === "冷" || tier === "凉了") {
    out.push(`间隔${tier}：不要提「怎么不回」，用具体新信息轻起话头`);
  }
  return out;
}

export interface JudgeInput {
  message: string;
  context?: string[] | null;
  lastActivity?: number | null;
  hist?: HistItem[] | null;
  now?: number;
}

export function judge(input: JudgeInput) {
  const she = norm(input.message);
  const prev = input.context && input.context.length ? input.context[input.context.length - 1] : null;
  const { type, why: typeWhy } = detectType(she, prev);
  const f = features(she);
  const { hours, desc } = computeInterval(input.lastActivity ?? null, input.now);
  const [tier, tierAction] = intervalTier(hours);

  const sig = extract(input.hist, she);
  // 画像用的窗口聚合（最近 6 条她的消息 + 当前这条）
  const personaSig = aggregateWindow(input.hist, sig);
  let [tLv, tWhy, tResp, tArousal] = temperature(sig, type, she);
  let [aLv, aWhy, aEvidence] = attractPrior(she, type, f, input.hist, sig);

  // 规则能定性时不让模型推翻它：这个分类器 cv_acc 只有 55%，
  // 让它覆盖规则等于把「凉」洗成「温」。模型只在规则没证据时补空。
  if (USE_AFFECT) {
    if (tLv === "温" && tResp === 0 && tArousal === 0) {
      const mt = predictAffect("temp", she, sig as unknown as Record<string, unknown>);
      if (mt.label) {
        tLv = mt.label;
        tWhy = [`模型按判据判断（${mt.prob.toFixed(2)}）`];
      }
    }
    if (aLv === "未知") {
      const ma = predictAffect("attract", she, sig as unknown as Record<string, unknown>);
      if (ma.label) {
        aLv = ma.label;
        aWhy = [`模型按判据判断（${ma.prob.toFixed(2)}）`];
        aEvidence = "medium";
      }
    }
  }

  const [stop, stopHit] = detectStopContact(she);
  const [corr, corrHit] = detectCorrection(she);

  let mtype = type;
  if (stop) mtype = "X";

  let shit: ShitTest | null = null;
  if (mtype !== "N") shit = detectShitTest(she);

  let confidence: "low" | "high" = typeWhy.some((x) => x.includes("无明显特征")) ? "low" : "high";
  let typeReason = [...typeWhy];
  if (stop) {
    confidence = "high";
    typeReason = ["它要求停止联系：" + (stopHit ?? "")];
  }

  const temp = mtype === "N" ? "—" : quickTemp({ temp_prior: tLv });

  const merged = {
    type: mtype,
    interval_tier: tier,
    tier,
    temp_prior: tLv,
    temp,
    stop_contact: stop,
    context: input.context ?? [],
    she,
  };
  const [should, label, reason] = decideReply(merged, input.context ?? []);
  const ctxHold = mtype === "E" && decideCtxHold(input.context ?? []);

  const signals = {
    stop_contact: Boolean(stop),
    correction: corr,
    shit_test: Boolean(shit),
    protest: f.has_protest.length > 0,
    emotion_word: f.has_emotion.length > 0,
    emotional_need: f.emotional_need.length > 0,
    advance: f.has_advance.length > 0,
    invest: f.has_invest.length > 0,
    cold: tier === "冷" || tier === "凉了",
    closing: mtype === "E" && !ctxHold,
    ctx_hold: ctxHold,
    noise: mtype === "N",
    question: mtype === "Q",
    serious: mtype === "D",
    banter: mtype === "A",
    share: mtype === "B",
    seek_approval: mtype === "C",
  };

  const base = {
    type: mtype,
    type_reason: typeReason,
    confidence,
    usable: mtype !== "N",
    interval_hours: hours,
    interval_desc: desc,
    tier,
    tier_action: tierAction,
    temp,
    temp_prior: tLv,
    temp_reason: tWhy,
    temp_resp: tResp,
    temp_arousal: tArousal,
    attract: aLv,
    attract_reason: aWhy,
    attract_evidence: aEvidence,
    sig,
    personaSig,
    stop_contact: stop,
    stop_contact_reason: stopHit,
    message_function: corr ? "correction" : null,
    correction_reason: corrHit,
    shit_test: shit,
    features: f,
    cautions: buildCautions(mtype, f, tier),
    reply: { should, label, reason },
    signals,
    text: she,
  };

  const gate = advanceGate({ ...base, reply: base.reply, attract_evidence: aEvidence });
  return { ...base, gate } as Analysis;
}

function decideCtxHold(ctx: string[]): boolean {
  // 与 decide.ctxNeedsReply 同义：E 型但上文有情绪 → 不是真收尾
  const c = ctx.slice(-3).map(String).join(" ");
  if (!c) return false;
  const words = ["不理", "不回", "生气", "失望", "难受", "不开心",
    "随便", "没事", "行吧", "呵呵", "好吧", "你倒是", "能不能", "说过", "答应"];
  if (words.some((w) => c.includes(w))) return true;
  const pats = ["你.{0,4}怎么", "为(什么|啥).{0,4}(不|没)", "你.{0,4}是不是",
    "到底", "老是", "总是", "每次", "多久", "几点", "[？?]"];
  return pats.some((p) => new RegExp(p).test(c));
}

/** 对应 fusion_runtime.analyze：多包一层 context / temp / tier。 */
export function analyze(
  message: string,
  context?: string[] | null,
  lastActivity?: number | null,
  hist?: HistItem[] | null,
  now?: number,
): Analysis {
  const ctx = (context ?? []).map(String).filter((x) => x.trim());
  const a = judge({ message, context: ctx, lastActivity, hist, now });
  // 画像用多轮聚合的那份信号；一条上文都没有时就是当前这条
  const p = personaProfile(a.personaSig ?? a.sig);
  const st = detectStage(
    (a.personaSig ?? a.sig ?? {}) as unknown as Record<string, unknown>,
    ctx.length,
  );
  // 时机行也在这里算好：显式时间（她上一条的时间）优先，和 Python 的 "ts or last_ts" 一致。
  // 没有她上一条的时间时**不要**拿 now 顶上：Python 那边 now=None 会走
  // MRW_NOW_HOUR / 墙钟，顶上之后 20 点会被压成这条消息的时间，样本对拍会整片红。
  const whenRec = { last_ts: null as string | null };
  const when_line = whenLine(whenRec, lastActivity ?? null);
  return { ...a, persona: personaView(p, ctx.length + 1), stage: st, when_line };
}

export { decideReply, advanceGate, detectType, features, norm };
export type { Decide, Evidence, Sig };
