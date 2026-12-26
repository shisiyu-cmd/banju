// 识别器：把一句话映射成类型（A/B/C/D/E/Q/N）、停联、纠错、废物测试。
// 对应 `server/runtime/detectors.py`，正则逐条照搬。

import {
  A_PATTERNS, ADVANCE_WORDS, AFFIRM_WORDS, B_PATTERNS, C_PATTERNS,
  CORRECTION_PATTERNS,
  D_EMOTION, D_PATTERNS, EMOTION_NEED, EMOTION_WORDS, EMOJI, E_PATTERNS,
  E_SINGLE, E_TONE, E_WORDS, FAKE_D, INVEST_WORDS, NOISE_PATTERNS, NOT_STOP,
  PROTEST_WORDS, QUESTION_PATTERNS, QUIP_BLOCK, QUIP_Q, SCHED_Q, SHIT_TEST,
  STICKER, STOP_CONTACT, STOP_MEME, STOP_NOT_REAL, THIRD_PARTY,
} from "./lexicon";
import { predictType } from "./typeClf";

export function norm(s: string | null | undefined): string {
  return (s ?? "").trim();
}

const SEP_CHARS = "，。！？；,.!?;";

function clauseBefore(text: string, pos: number): string {
  let start = 0;
  for (const sep of SEP_CHARS) {
    const idx = text.lastIndexOf(sep, pos - 1);
    if (idx > start) start = idx + 1;
  }
  return text.slice(start, pos);
}

function re(pattern: string): RegExp {
  return new RegExp(pattern);
}

// ---- 停联的前置排除 ----
function stopAllowed(m: string, pattern: string, start: number): boolean {
  // 1) 梗 / 引文
  for (const p of STOP_MEME) if (re(p).test(m)) return false;
  // 2) 否定之否定 / 疑问 / 第三方宾语
  for (const p of STOP_NOT_REAL) if (re(p).test(m)) return false;
  // 3) 「别理我」必须是短句开头
  if (pattern === "别理我") {
    if (m.length > 12 || !m.startsWith("别理我")) return false;
  }
  // 4) 第三方主语
  const clause = clauseBefore(m, start);
  if (/(会|应该|可能)/.test(clause) && !/[我你]/.test(clause)) return false;
  return true;
}

export function detectStopContact(msg: string): [boolean, string | null] {
  const m = norm(msg);
  if (!m) return [false, null];

  for (const np of NOT_STOP) {
    if (re(np).test(m)) {
      const strong = STOP_CONTACT.some((p) => {
        const hit = re(p).exec(m);
        return hit !== null && stopAllowed(m, p, hit.index);
      });
      if (!strong) return [false, null];
    }
  }
  for (const p of STOP_CONTACT) {
    const hit = re(p).exec(m);
    if (hit && stopAllowed(m, p, hit.index)) return [true, p];
  }
  return [false, null];
}

export function detectCorrection(msg: string): [boolean, string | null] {
  const m = norm(msg);
  if (!m) return [false, null];
  for (const p of CORRECTION_PATTERNS) {
    if (re(p).test(m)) return [true, p];
  }
  return [false, null];
}

export interface ShitTest {
  kind: string;
  label: string;
  tip: string;
}

export function detectShitTest(msg: string): ShitTest | null {
  const m = norm(msg);
  if (!m) return null;
  for (const spec of SHIT_TEST) {
    for (const p of spec.patterns) {
      const hit = re(p).exec(m);
      if (!hit) continue;
      if (spec.key === "nuclear") {
        const prefix = m.slice(Math.max(0, hit.index - 2), hit.index);
        if (/[不没]/.test(prefix)) continue;
      }
      return { kind: spec.key, label: spec.name, tip: spec.tip };
    }
  }
  return null;
}

/** 负面情绪是不是冲着「你」来的。 */
export function emotionAtYou(msg: string): [boolean, string | null] {
  const m = norm(msg);
  const words = [...D_EMOTION].sort((a, b) => b.length - a.length);

  for (const w of words) {
    const rx = new RegExp(escapeRe(w), "g");
    let hit: RegExpExecArray | null;
    while ((hit = rx.exec(m))) {
      let start = 0;
      for (const sep of SEP_CHARS) {
        const idx = m.lastIndexOf(sep, hit.index - 1);
        if (idx > start) start = idx + 1;
      }
      const clause = m.slice(start, hit.index);
      if (THIRD_PARTY.some((tp) => clause.includes(tp))) continue;

      const prefix = clause.slice(-6);
      const comfort = /(别|不要|不用|不必|莫)(那么|这么|这样|那样|太)?$/.exec(prefix);
      if (comfort) {
        const before = clause.slice(0, clause.length - comfort[0].length);
        if (!before.endsWith("你")) continue;
      }
      if (/(让人|叫人|使人|令人)$/.test(clause)) continue;
      if (/(不|没)(会|能|会太)?$/.test(clause) && !clause.endsWith("我不")) continue;

      const after = m.slice(hit.index + w.length, hit.index + w.length + 2);
      if (/^(不|吗)[？?]?$/.test(after)) continue;

      if (clause.includes("你") || clause.includes("我") || clause.length <= 4) {
        return [true, w];
      }
    }
  }
  return [false, null];
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function isPureLaugh(s: string): boolean {
  if (!s) return false;
  const core = s.replace(/[，。！？、,.!?~～\s哈嘻呵嘿]/g, "");
  return core === "" && /[哈嘻呵嘿]/.test(s);
}

/** 整条消息能否被收尾词完全切分（DP）。 */
export function allClosingWords(s: string, maxLen = 8): boolean {
  if (!s || s.length > maxLen) return false;
  const n = s.length;
  const ok: boolean[] = new Array(n + 1).fill(false);
  ok[0] = true;
  const words = [...E_WORDS, ...E_SINGLE];
  for (let i = 0; i < n; i++) {
    if (!ok[i]) continue;
    for (const w of words) {
      const j = i + w.length;
      if (j <= n && s.slice(i, j) === w) ok[j] = true;
    }
  }
  return ok[n];
}

function stickerQuip(m: string): boolean {
  return (
    m.length <= 8 &&
    !QUIP_Q.test(m) &&
    !QUIP_BLOCK.test(m) &&
    STICKER.test(m)
  );
}

export interface DetectResult {
  type: string;
  why: string[];
}

/** 模型判断的最低置信度。低于这个分数交回规则。 */
export const MIN_TYPE_PROB = 0.55;

/** 短问句：两个字也确实是问你（「咋了」「怎么了」），不能被判成收尾。 */
const SOFT_Q = [
  "咋了", "咋回事", "怎么了", "为什么", "为啥", "真的吗", "你说呢",
  "然后呢", "后来呢", "啥意思", "什么情况", "在吗", "人呢",
];

export function looksLikeQuestion(msg: string): boolean {
  const raw = msg ?? "";
  const core = raw.replace(/[，。！？、,.!?~～\s]/g, "");
  if (!core) return false;
  if (/[?？]$/.test(raw.trim()) || /(吗|呢|么)$/.test(core)) return true;
  return SOFT_Q.some((w) => core.includes(w));
}

export function detectType(msg: string, prev?: string | null): DetectResult {
  const m = norm(msg);
  if (!m) return { type: "E", why: ["空消息"] };

  for (const p of NOISE_PATTERNS) {
    if (re(p).test(m)) return { type: "N", why: [`系统消息：${p}`] };
  }

  const core = m.replace(/[，。！？、,.!?~～\s]/g, "");
  if (core.length <= 1) return { type: "E", why: [`单字/极短：${core}`] };

  const sched = SCHED_Q.exec(m);
  if (sched) return { type: "Q", why: [`调度类问句：${sched[0]}`] };

  const pred = predictType(m);
  // 置信度闸门 + 问句保护：分类器在短句上低分乱猜（「真的吗」D 0.26、「咋了」E 0.46），
  // 低分交回规则；问句不许被判成 E/D——她在问你，不是要收场。
  if (pred.label && pred.prob >= MIN_TYPE_PROB && !(looksLikeQuestion(m) && (pred.label === "E" || pred.label === "D"))) {
    return { type: pred.label, why: [`模型判断 ${pred.label}（${pred.prob.toFixed(2)}）`] };
  }
  return detectTypeRules(m, prev);
}

export function detectTypeRules(msg: string, _prev?: string | null): DetectResult {
  const m = norm(msg);
  if (!m) return { type: "E", why: ["空消息"] };

  for (const p of NOISE_PATTERNS) {
    if (re(p).test(m)) return { type: "N", why: [`系统消息：${p}`] };
  }
  for (const p of FAKE_D) {
    if (re(p).test(m)) return { type: "A", why: [`玩笑式抗议：${p}`] };
  }
  for (const p of D_PATTERNS) {
    if (re(p).test(m)) return { type: "D", why: [`认真信号：${p}`] };
  }
  const [emo, emoW] = emotionAtYou(m);
  if (emo) return { type: "D", why: [`负面情绪指向你：${emoW}`] };

  if (isPureLaugh(m)) return { type: "A", why: ["纯笑，接梗"] };

  const core = m.replace(/[，。！？、,.!?~～\s]/g, "");
  // 纯确认词先于「单字/极短」和 E 判定：「是的」是在回答你，不是收尾。
  if (AFFIRM_WORDS.has(core)) {
    return { type: "A", why: [`确认/回答：${core}`] };
  }
  if (E_SINGLE.has(core) || core.length <= 1) {
    return { type: "E", why: [`单字/极短：${core}`] };
  }
  const stripped = m.replace(E_TONE, "");
  if (E_WORDS.has(stripped) || E_WORDS.has(core)) {
    return { type: "E", why: [`社交收尾词：${stripped || core}`] };
  }
  if (E_SINGLE.has(stripped)) {
    return { type: "E", why: [`社交收尾词（剥语气词）：${stripped}`] };
  }
  if (stripped && allClosingWords(stripped)) {
    return { type: "E", why: [`收尾词组合：${stripped}`] };
  }
  for (const p of E_PATTERNS) {
    if (re(p).test(m)) return { type: "E", why: [`敷衍：${p}`] };
  }

  for (const p of QUESTION_PATTERNS) {
    if (re(p).test(m)) {
      if (/^(你是不是|你觉不觉得|你觉得我|我在你|对你来说)/.test(m)) {
        return { type: "C", why: [`试探式提问：${p}`] };
      }
      return { type: "Q", why: [`提问：${p}`] };
    }
  }
  for (const p of C_PATTERNS) {
    if (re(p).test(m)) return { type: "C", why: [`求认同/试探：${p}`] };
  }
  for (const p of A_PATTERNS) {
    if (re(p).test(m)) return { type: "A", why: [`接梗/挑衅：${p}`] };
  }
  for (const p of B_PATTERNS) {
    if (re(p).test(m)) return { type: "B", why: [`分享自己：${p}`] };
  }
  if (stickerQuip(m)) return { type: "A", why: ["贴纸/表情短句，按接梗处理"] };
  return { type: "B", why: ["无明显特征，按分享处理"] };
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

export function features(msg: string): Features {
  const m = norm(msg);
  const core = m.replace(/[，。！？、,.!?~～\s]/g, "");
  return {
    len: m.length,
    core_len: core.length,
    single_char: core.length <= 1,
    has_question: /[？?]|吗$|呢$/.test(m),
    has_emoji: EMOJI.test(m),
    has_emotion: EMOTION_WORDS.filter((w) => m.includes(w)),
    emotional_need: EMOTION_NEED.filter((w) => m.includes(w)),
    has_protest: PROTEST_WORDS.filter((w) => m.includes(w)),
    has_advance: ADVANCE_WORDS.filter((w) => m.includes(w)),
    has_invest: INVEST_WORDS.filter((w) => m.includes(w)),
  };
}
