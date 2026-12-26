// 决策与门槛：回不回、温度归一、能不能推进。
// 对应 `server/runtime/decide.py` 与 `server/runtime/gate.py`。

import { AFFIRM_WORDS, CTX_PATTERNS, CTX_WORDS } from "./lexicon";

export function ctxNeedsReply(ctx: string[] | null | undefined): boolean {
  if (!ctx || !ctx.length) return false;
  const recent = ctx.slice(-3).map(String).join(" ");
  if (CTX_WORDS.some((w) => recent.includes(w))) return true;
  return CTX_PATTERNS.some((p) => new RegExp(p).test(recent));
}

export interface DecideOut {
  type?: string | null;
  interval_tier?: string | null;
  tier?: string | null;
  temp_prior?: string | null;
  temp?: string | null;
  stop_contact?: boolean | null;
  context?: string[];
  she?: string | null;
  text?: string | null;
}

export type Decide = [boolean, string, string];

const SOFT_ACK_RE = /^(?:嗯嗯+|恩恩+|好的|好哒|好呀|好滴|嗯哼|嗯|哦哦|好|行)$/;
const CTX_CLOSING_RE = /(?:晚安|早点睡|先睡了|去睡了|去洗澡|洗漱|先忙|拜拜|下线|明天聊|回聊|刚说晚安|去忙了)/;
const CTX_WARM_OR_INVITE_RE =
  /(?:周末|周[一二三四五六日天]|今晚|明晚|明天|后天|几点|[一二三四五六七八九十两\d]+点|出来|见面|碰一面|一起|去吃|吃个?饭|吃顿|日料|火锅|烧烤|喝一杯|喝点|咖啡|接你|发位置|发定位|约好|挺开心|开心|哈哈|期待|喜欢|想你|好玩|不错|太好了|爱你|抱抱|呀|啦|~|？|\?|吗$)/;
const CTX_COLD_OR_REFUSE_RE = /(?:一直很敷衍|敷衍|拒绝|算了|不去|没空|别了|不用了|随便|呵呵|冷淡)/;

function classifyShortAckContext(ctx: string[]): "closing" | "warm" | "cold" | "ambiguous" {
  const clean = (ctx ?? []).map((s) => String(s).trim()).filter(Boolean);
  if (!clean.length) return "ambiguous";
  const tail = clean.slice(-3);
  const joined = tail.join(" ");
  if (CTX_CLOSING_RE.test(joined)) return "closing";
  if (CTX_COLD_OR_REFUSE_RE.test(joined)) return "cold";
  if (CTX_WARM_OR_INVITE_RE.test(joined)) return "warm";
  // 她上一句也是 1-2 字纯冷淡短回（哦/嗯/行吧）
  const prevHer = [...tail].reverse().find((l) => /^她[：:]/.test(l));
  if (prevHer) {
    const body = prevHer.replace(/^她[：:]\s*/, "").replace(/[，。！？、,.!?~～\s]/g, "");
    if (/^(?:哦|嗯|行吧|好吧|呵呵)$/.test(body)) return "cold";
  }
  return "ambiguous";
}

export function decideReply(out: DecideOut, context?: string[]): Decide {
  const t = out.type;
  const tier = out.interval_tier ?? out.tier;
  const temp = out.temp_prior ?? out.temp;
  const ctx = context ?? out.context ?? [];

  if (out.stop_contact) return [false, "不回", "她明确要求停止联系"];
  if (t === "N") return [false, "不回", "系统消息，不是她说的话"];
  // 纯确认词：她在回答你上一句，不是收尾。
  // 「你是南湖的？」→「是的」，这时候说「不回」等于让话掉地上。
  const core = (out.she ?? out.text ?? "").replace(/[，。！？、,.!?~～\s]/g, "");
  if (AFFIRM_WORDS.has(core)) {
    return [true, "回。她答了，接一句", "她在回答你，别让话掉地上"];
  }
  // 像「嗯嗯 / 好的 / 嗯」这类短应答不能一刀切：必须结合上文区分开心答应、礼貌收尾还是敷衍冷淡
  if (SOFT_ACK_RE.test(core) && (core !== "嗯" || ctx.length > 0)) {
    const ackKind = classifyShortAckContext(ctx);
    if (ackKind === "closing") return [false, "不回", "上文已在收尾（晚安/去忙），不用再拖长"];
    if (ackKind === "cold") return [false, "不回", "结合上文她偏冷或连续敷衍，先停住别硬追"];
    if (ackKind === "warm") {
      return [true, "回。她在开心应下，顺势接住", `结合上文，「${core}」更像答应或气氛不错，别冷落`];
    }
    if (ctxNeedsReply(ctx)) return [true, "回。她这句是在等你反应", "上文有情绪，不是真收尾"];
    return [
      true,
      "看上文。可轻接，也可收住",
      `单看「${core}」可能是开心答应、礼貌收尾或略敷衍，选下场景更准`,
    ];
  }
  if (t === "E") {
    if (ctxNeedsReply(ctx)) return [true, "回。她这句是在等你反应", "上文有情绪，不是真收尾"];
    return [false, "不回", "她已经收尾，回一句反而拖长"];
  }
  if (t === "D") return [true, "回。现在就回", "她在认真说事，别拖"];
  if (temp === "凉" && (tier === "冷" || tier === "凉了")) {
    return [false, "不回", "温度凉且已隔一天以上，先放掉"];
  }
  if (temp === "低" && tier === "凉了") return [false, "不回", "温度低且已隔三天以上，基本放掉"];
  // 曾经这里有一条「凉 + 正常/偏慢 → 不回，理由：只接她主动提起的」。
  // 她刚发消息来，本身就是「主动提起」，结论和理由自相矛盾，
  // 会误杀「冷淡但主动开口」的情况。温度凉只影响长度和语气，不决定回不回。
  if (tier === "冷") return [true, "回。但别急着发，等半天", "隔了一天多，别一上来就追问"];
  if (tier === "凉了") return [true, "回。当作重新开始", "隔了几天，别提旧话题"];
  if (tier === "偏慢") return [true, "回。现在发", "隔了几小时，正常回"];
  return [true, "回。现在发", "她有新信息，正常接住"];
}

/** 先验 → 三档：高→热、中→温、低→凉。 */
export function quickTemp(out: { temp_prior?: string | null }): string {
  const prior = out.temp_prior;
  if (prior === "—") return "—";
  if (prior === "热" || prior === "温" || prior === "凉") return prior;
  if (prior === "高") return "热";
  if (prior === "中") return "温";
  if (prior === "低") return "凉";
  return "凉";
}

export interface Gate {
  advance: boolean;
  temp_ok: boolean;
  attract_ok: boolean;
  temp: string;
  attract: string;
  evidence: string;
  missing: string[];
  unknown: string[];
  reason: string;
}

export function advanceGate(a: {
  temp?: string | null;
  temp_prior?: string | null;
  attract?: string | null;
  attract_prior?: string | null;
  attract_evidence?: string | null;
  reply?: { should?: boolean } | null;
  stop_contact?: boolean | null;
}): Gate {
  const temp = a.temp ?? a.temp_prior ?? "—";
  const attract = a.attract ?? a.attract_prior ?? "—";
  const evidence = a.attract_evidence ?? "none";

  const tempOk = temp !== "凉";
  const attractOk = attract !== "低";

  const unknown: string[] = [];
  if (attract === "未知" || attract === "—") unknown.push("吸引");
  if (temp === "—") unknown.push("情绪");

  const missing: string[] = [];
  if (!tempOk) missing.push("情绪");
  if (!attractOk) missing.push("吸引");

  const should = a.reply?.should ?? true;
  const stop = Boolean(a.stop_contact);
  const advance = tempOk && attractOk && should && !stop;

  let reason: string;
  if (stop) reason = "她要求停止联系，任何推进都不做";
  else if (!should) reason = "这一轮判断为不回，谈不上推进";
  else if (advance && unknown.length) {
    reason = `${unknown.join("、")}还没看清，可以往前走但别一次压太多`;
  } else if (advance) reason = `情绪${temp}、吸引${attract}，可以推进`;
  else if (missing.length) reason = `${missing.join("、")}没到位，先稳住`;
  else reason = "先稳住";

  return {
    advance, temp_ok: tempOk, attract_ok: attractOk,
    temp, attract, evidence, missing, unknown, reason,
  };
}
