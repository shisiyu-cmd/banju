// 渲染：把「判断结果」变成四段给人看的话。
// 对应 `server/fusion_render.py`。
//
// 契约：四段，多一段都算违约 —— 判断 / 回不回 / 怎么回 / 下一步。

import type { Analysis } from "./judge";
import { ladder, speech } from "./ladder";
import { readiness } from "./meet";
import { whenLine } from "./when";
import { riskAssess } from "./risk";
import { clarifyAsk } from "./clarify";
import { scriptCap } from "./prompts";
import { steps, STAGE_IDX } from "./steps";
import { subjectOf } from "./open";
import { assessRefusal, refusalTextLines } from "./refusalCause";
import { worst as repeatWorst } from "./repeat";
import { line as curveLine, type Curve } from "./timeline";

export interface KEvidence {
  count?: number;
  scenes?: { scene: string; name: string; count: number }[];
}

export interface GateLike {
  advance?: boolean;
  missing?: string[];
  unknown?: string[];
  temp_ok?: boolean;
  attract_ok?: boolean;
}

function stageNameOf(a: unknown): string {
  const st = (a as { stage?: { stage?: string; name?: string } | string | null } | null)?.stage;
  if (typeof st === "string") return st;
  return st?.stage ?? st?.name ?? "";
}

/** 阶段还在初识/网聊时，不在这句里塞邀约（与 Python _no_invite 一致）。 */
function noInvite(a: unknown): boolean {
  const n = stageNameOf(a);
  return n === "初识" || n === "网聊";
}

/** 【下一步】 */
export function nextStep(
  a: Analysis & { tier?: string | null },
  _routed: unknown,
  _scripts: string[],
  _selected: unknown,
  gate?: GateLike,
): string {
  if (a.stop_contact) return "不再联系。她已经明确要求停止，不做追问、不解释、不约见";
  if (!a.reply?.should) {
    if (a.tier === "冷" || a.tier === "凉了") {
      return "不回。等她主动；这期间不要再发消息，也别看她有没有已读";
    }
    if (a.type === "E") return "不回。她已经收尾，接下去只会越聊越硬";
    return "不回。等她主动给新信息，你再接";
  }

  const st = (a.shit_test ?? {}) as { kind?: string };
  if (st.kind) return "这句是试探，正常回一句就好，不解释、不自证";
  if (a.message_function === "correction") {
    return "先把事实改成她的版本，再只回一句确认，不展开";
  }
  if (a.type === "D") return "回完这件事就结束，不追问、不顺势约，等她缓过来";

  const g = gate ?? (a.gate as GateLike) ?? {};
  const sig = a.signals as Record<string, boolean>;
  const wantsAdvance = Boolean(sig.advance);
  const tier = a.tier;
  const mtype = a.type;

  if (!(g.advance ?? true)) {
    const missing = g.missing ?? [];
    let stepBack = "先别约：她现在的投入偏低，这轮把话题聊到她愿意多说一点";
    if (missing.includes("吸引") && missing.includes("情绪")) {
      stepBack = "先别推：情绪和吸引都还没到，这轮只把话接好，不约、不追问";
    } else if (missing.includes("情绪")) {
      stepBack = "先别推：她现在情绪不在状态，接住就好，别加码";
    }
    if (tier === "冷") return stepBack + "。而且隔了一天多，先别急着发";
    if (tier === "凉了") return stepBack + "。隔了几天，别提旧话题";
    return stepBack;
  }

  const unknown = g.unknown ?? [];
  const canInvite = !noInvite(a);
  if (unknown.length && !wantsAdvance) {
    if (mtype === "Q") {
      return canInvite ? "先答她的问题，顺势补一句轻的邀约（别定死时间）" : "先答她的问题，答完就停：阶段还在网聊，这轮不约";
    }
    if (mtype === "A" || mtype === "C") {
      return canInvite ? "接住这句，顺手抛一个没有压力的由头（下周有空一起吃点东西）" : "接住这句，回一句就停：阶段还在网聊，先不抛由头";
    }
    return canInvite ? "可以往前半步：给一个低压力的由头，别一次约死" : "接住这句就好：阶段还在网聊，这轮只聊她的事";
  }

  if (wantsAdvance) {
    return canInvite ? "把时间和地点定下来，两句话内说完，别再讨论" : "她这句在往前推，接住就好：阶段还在网聊，这轮别定时间地点";
  }
  if (mtype === "Q") {
    return canInvite ? "答完她的问题，顺势给一个具体的下一步（时间或地点）" : "答完她的问题，答完就停：阶段还在网聊，不急着约";
  }
  if (mtype === "A") {
    return canInvite ? "接住这个梗，再带一句具体的邀约，别停在斗嘴" : "接住这个梗，回一句就停：阶段还在网聊，别急着约";
  }
  if (mtype === "B") {
    return canInvite ? "接住她说的那件事，再给一个具体的小邀约（时间 + 地点）" : "接住她说的那件事，补一句你自己的：阶段还在网聊，这轮不约";
  }
  if (tier === "冷") return "可以往前走一步，但先发这一条就停，等她的反应";
  if (!canInvite) return "可以往下走半步：把话题聊到共同点上，这轮先不约";
  return "可以往下走：给一个具体的小邀约（时间 + 地点），别停在闲聊";
}

/** 【判断】 */
export function judgmentBlock(
  a: Analysis & { tier?: string | null },
  _routed: unknown,
  selected: { k_evidence?: KEvidence },
  _gate?: GateLike,
): string {
  const ev = selected?.k_evidence ?? {};
  const known: string[] = [];
  const guess: string[] = [];
  const unknown: string[] = [];

  if (a.type) {
    if (a.confidence === "high") known.push(`${a.type} 型（规则命中）`);
    else known.push(`${a.type} 型（没看出明确信号，按分享处理）`);
  }
  // 间隔不到 6 分钟就不写：「间隔 0.0 小时」比不写更吵，而且这一行对判断没有贡献。
  if (a.interval_hours !== null && a.interval_hours !== undefined && Math.abs(a.interval_hours) >= 0.1) {
    known.push(`间隔 ${a.interval_hours.toFixed(1)} 小时`);
  }
  if (a.stop_contact) known.push("她要求停止联系");
  if (a.message_function === "correction") known.push("她在纠正事实");
  const st = (a.shit_test ?? {}) as { kind?: string; label?: string };
  if (st.kind) known.push(`废测：${st.label ?? st.kind}`);
  if (a.attract_evidence === "low") unknown.push("吸引（只有时间/地点信息，证据不足）");
  if (a.temp_prior === "—") unknown.push("温度（系统消息不判）");
  const sg0 = (a.sig ?? {}) as unknown as Record<string, unknown>;
  const cnt = (key: string): number => {
    const v = sg0[key];
    if (typeof v === "boolean") return v ? 1 : 0;
    if (Array.isArray(v)) return v.length;
    const num = Number(v ?? 0);
    return Number.isFinite(num) ? Math.trunc(num) : 0;
  };
  // 账本：信号层只统计 hist，有些入口拿不到 hist；上下文里写了「她：」「我：」时按行数补。
  // 与 Python 侧 fusion_render.py:196-205 逐字对齐。
  const ctxLines = (((a as unknown as { context?: unknown[] }).context ?? []) as unknown[]).map((x) => String(x));
  const herCtx = ctxLines.filter((x) => x.startsWith("她")).length;
  const myCtx = ctxLines.filter((x) => x.startsWith("我")).length;
  const herN = cnt("her_count") || herCtx;
  const myN = cnt("my_count") || myCtx;
  if (herN || myN) {
    known.push("账本 我 " + myN + " 条 / 她 " + herN + " 条 · 她提问 " + cnt("questions") + " 次");
  }
  if (ev.count) {
    guess.push("方法论命中 " + (ev.scenes ?? []).map((x) => x.name).join("、"));
  }
  if (!unknown.length) unknown.push("她对你的整体态度（单条判不出）");

  const tempTxt =
    a.temp !== "—" && (a.temp_resp || a.temp_arousal)
      ? `${a.temp}（回应 ${a.temp_resp ?? 0} · 情绪 ${a.temp_arousal ?? 0}）`
      : a.temp ?? "—";

  let body =
    `温度：${tempTxt}。吸引：${a.attract ?? "—"}。已知：${known.join("、") || "—"}；` +
    `推测：${guess.join("、") || "—"}；未知：${unknown.join("、") || "—"}`;

  const mem = (a as { memory?: { note?: string; count?: number } }).memory ?? {};
  if (mem.note && (mem.count ?? 0) > 1) {
    body += `。这段：${mem.note}（第 ${mem.count} 轮）`;
  }
  return body;
}

export interface Block {
  name: string;
  body: string;
}

export interface GenLike {
  scripts?: string[];
  error?: string | null;
  usage?: unknown;
}

/** 四段输出。 */
// Python 的 "%.2f" 是银行家舍入（1.125 → 1.12），toFixed 是四舍五入（→ 1.13），
// 对拍要逐字一致，所以这里自己实现 half-even。
/** 硬上限：30 字（用户口径）。她的字数只影响括号里的建议，不改这条硬线。 */
export const HARD_CAP = 30;

export function hardRules(cap: number = HARD_CAP, suggest?: number): string {
  const tip = suggest && suggest < cap ? "（她这句字少，建议 ≤" + suggest + "）" : "";
  return "主话术 ≤" + cap + " 字" + tip + "；不用问号；不用 。！～ 结尾；备选 ≥1 条且不同质；不许写没提过的地点/数字/经历；判不回就不写话术";
}

export const HARD_RULES = hardRules();

export function assemble(
  a: Analysis & { tier?: string | null },
  routed: unknown,
  selected: { k_evidence?: KEvidence },
  gen: GenLike | null,
  gate?: GateLike,
): { output: string; blocks: Block[] } {
  const blocks: Block[] = [];
  blocks.push({ name: "判断", body: judgmentBlock(a, routed, selected, gate) });
  blocks.push({ name: "回不回", body: a.reply?.label ?? "不回" });

  const scripts = gen?.scripts ?? [];
  if (scripts.length) {
    let body = "主：" + scripts[0];
    if (scripts.length > 1) body += "\n备选：" + scripts[1];
    blocks.push({ name: "怎么回", body });
  } else if (a.reply?.should) {
    if (gen?.error && !gen?.usage) {
      blocks.push({ name: "怎么回", body: "没有可用的模型，这一轮不生成话术" });
    } else if (gen?.error) {
      blocks.push({ name: "怎么回", body: `模型调用失败（${String(gen.error).slice(0, 40)}），别硬发` });
    } else {
      blocks.push({ name: "怎么回", body: "这次没生成出合格的一句，别硬发" });
    }
  } else {
    blocks.push({ name: "怎么回", body: "不回，不用写" });
  }

  let step = nextStep(a, routed, scripts, selected, gate);
  // 阶梯与本档能说什么：对应 skill 的 stage / speech 两段（Python 侧 fusion_ladder 同文案）
  const stg = (a as { stage?: { stage?: string; name?: string; confident?: boolean } | string | null }).stage;
  const sname = typeof stg === "string" ? stg : (stg?.stage ?? stg?.name ?? "");
  if (sname) {
    const sigRaw = (a.sig ?? {}) as unknown as Record<string, unknown>;
    // 阶梯判定用的账本：信号层没有 hist 时按上下文行数补一份，
    // 与 Python 侧 fusion_render.py:266-273 一致（否则「她回过话」会被判成没回）。
    const ctx2 = (((a as unknown as { context?: unknown[] }).context ?? []) as unknown[]).map((x) => String(x));
    const nOf = (v: unknown): number => {
      if (typeof v === "boolean") return v ? 1 : 0;
      if (Array.isArray(v)) return v.length;
      const num = Number(v ?? 0);
      return Number.isFinite(num) ? Math.trunc(num) : 0;
    };
    const sig: Record<string, unknown> = { ...sigRaw };
    const herCtx2 = ctx2.filter((x) => x.startsWith("她")).length;
    const myCtx2 = ctx2.filter((x) => x.startsWith("我")).length;
    if (!nOf(sig.her_count) && herCtx2) sig.her_count = herCtx2;
    if (!nOf(sig.my_count) && myCtx2) sig.my_count = myCtx2;
    const rd = readiness(a.text ?? "", sig, a.temp ?? null, a.attract ?? null);
    const lad = ladder(sname, sig, a.temp ?? null, rd, Boolean((a as { memory?: { met?: boolean } }).memory?.met), stg && typeof stg === "object" ? stg.confident !== false : true);
    if (lad) step = step + "\n" + lad.text;
    const sp = speech(sname);
    if (sp) step = step + "\n" + sp;
    const mv = (routed as { move?: { name?: string; do?: string } } | null)?.move;
    // 邀约类动作（名字里带时间/地点/约/见）受阶段闸门管：阶段不到约会不放行，
    // 否则「初识」会同时出现「别说见面」和「直接给时间地点」。
    const inviteWord = ["时间", "地点", "约", "见"].some((k) => (mv?.name ?? "").includes(k));
    const stageOk = !inviteWord || (STAGE_IDX[sname] ?? 0) >= 3;
    const advanceOk = Boolean(gate?.advance ?? (a as unknown as { gate?: { advance?: boolean } }).gate?.advance);

    const subj = subjectOf(a as unknown as Record<string, unknown>);
    if (subj) step = step + "\n主体：" + subj.advice + "——" + subj.why;
    else if (mv && mv.do) step = step + "\n主体：" + (mv.name || "接她的") + "——" + mv.do;
    if (mv && mv.do && advanceOk && stageOk) {
      step = step + "\n这一轮动作：" + (mv.name || "接她的") + "——" + mv.do;
    }
    step = step + "\n" + ((a as unknown as { when_line?: string }).when_line ?? whenLine());
    const st2 = steps(
      {
        ctx: ctx2,
        stage: sname,
        channel: (a as { memory?: { channel?: string } }).memory?.channel ?? "wechat",
        memory: (a as { memory?: Record<string, unknown> }).memory as never,
      },
      { temp: a.temp ?? null, attract: a.attract ?? null },
    );
    if (st2.turns.length) {
      const t1 = st2.turns[0];
      step = step + "\n剧本：" + (st2.ok ? "可以推" : "先别推") + " · 第 1 步 " + t1.目标 + "（" + t1.动作 + "）";
    }
    const rp = repeatWorst(scripts, ctx2);
    if (rp) step = step + "\n重复：" + rp.line;
    // 走势只在算得出曲线分时才写：段数不够时写「没有会话记录」纯属噪音。
    const sl = (a as { slope?: Curve | null }).slope;
    if (sl && sl.level !== null && sl.level !== undefined) step = step + "\n走势：" + curveLine(sl);
    const mts = (routed as { mentor?: Array<{ id?: string; score?: number; when?: string; do?: string }> } | null)?.mentor;
    if (mts && mts.length) {
      const m0 = mts[0];
      step = step + "\n打法：[" + String(m0.id ?? "") + "] " + String(m0.when ?? "") + " → " + String(m0.do ?? "");
    }
    step = step + "\n硬约束：" + hardRules(HARD_CAP, scriptCap([...String(a.text ?? "")].length));
  }
  // 关系事实（见过面没有、认识多久）文本里常常没有；缺了它结论会反过来，
  // 所以宁可多问一句，也只问一句。
  const mem = (a as { memory?: { note?: string; count?: number; stage?: string; taboo?: string } }).memory ?? {};
  const ctxLen = Math.max(0, (mem.count ?? 0) - 1);
  const q = clarifyAsk(a, routed as { intent?: string | null } | null, mem, ctxLen);
  if (q) step = step + "\n还差一句：" + q;
  const rk = riskAssess(scripts, a, (a as { context?: string[] | null }).context ?? null);
  if (rk) step = step + "\n风险：" + rk.text;
  // 她没往预期方向走（降温 / 没接 / 换话题）：插在结论第一行之后，
  // 先给结论，再给为什么，最后才是怎么调 —— 顺序反了会像在讲道理。
  // 归因（推进被拒）优先于「偏离」：同一轮里两者只会出现一个。
  const rf = assessRefusal(
    (a as { context?: string[] | null }).context ?? [],
    String(a.text ?? ""),
    {
      temp: a.temp ?? null,
      attract: a.attract ?? null,
      stage: (a as { stage?: unknown }).stage,
      mine_streak: (a as { mine_streak?: number }).mine_streak,
      stop_contact: Boolean((a as { stop_contact?: boolean }).stop_contact),
      memory: (a as { memory?: { temp_trend?: string | null } }).memory,
    },
    (a as { when?: { verdict?: string; why?: string } }).when ?? null,
  );
  const drLines = refusalTextLines(rf);
  if (drLines.length) {
    const nl = step.indexOf("\n");
    step = nl < 0
      ? step + drLines.map((x) => "\n" + x).join("")
      : step.slice(0, nl) + drLines.map((x) => "\n" + x).join("") + step.slice(nl);
  }
  blocks.push({ name: "下一步", body: step });

  const output = blocks.map((b) => `【${b.name}】${b.body}`).join("\n");
  return { output, blocks };
}

/** 给界面用的一行：情绪✓ 吸引✗ → 先稳住。 */
export function gateSummary(gate: GateLike | null | undefined): string {
  if (!gate) return "";
  const ok = (v?: boolean) => (v ? "✓" : "✗");
  return `情绪 ${ok(gate.temp_ok)} · 吸引 ${ok(gate.attract_ok)} · ${
    gate.advance ? "可以推进" : "先稳住"
  }`;
}
