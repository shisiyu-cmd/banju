// 聊天记录导入：把截图里认出来的整段对话按顺序存下来，重导入时去重。
//
// 为什么单独存
// ------------
// turns（每一轮判断）只记「她发的那一句」，我发过什么、以及截图里更早的
// 气泡都不在里面。用户反复贴同一张长截图时，如果每次都当新上下文，判断会
// 被重复的旧消息淹掉。按连续的气泡序列对齐，不能把两次「哈哈」当成同一条。

export type ChatSide = "她" | "我";
export interface ChatMsg {
  side: ChatSide;
  text: string;
  /** 首次导入这条消息的时间（毫秒）。老记录没有这个字段，切不出会话就不猜。 */
  at?: number;
  /** 截图上可见的原始时间标记。 */
  time?: string;
  note?: string;
  /** 用户确认发送的时间，或截图里能定位到日期的时间。 */
  sentAt?: number;
}

const KEY = "mrw_chatlog_v1";
const MAX = 3000; // 每个会话最多留多少条（半句 4.0 扩容至 3000 条）

type Store = Record<string, ChatMsg[]>;

/** 时间戳、系统提示、状态栏这些不是对话内容 */
const NOISE =
  /^(以下为新消息|对方正在输入|你已添加了|以上是打招呼|该消息已读|消息已发出|已读|送达|撤回了一条消息|你撤回了一条消息|拍了拍|加入了群聊|退出了群聊|开启了朋友验证|对方开启了朋友验证|\d{1,2}[:：]\d{2}|昨天|今天|前天|星期[一二三四五六日天]|上午|下午|晚上|\d{4}年\d{1,2}月\d{1,2}日.*)$/;

/** 比对用：去掉空白、标点、符号，只留字 */
export function normText(s: string): string {
  return String(s ?? "")
    .replace(/[\s\p{P}\p{S}]/gu, "")
    .toLowerCase();
}

function loadAll(): Store {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return {};
    const got = JSON.parse(raw) as unknown;
    return got && typeof got === "object" ? (got as Store) : {};
  } catch {
    return {};
  }
}

function saveAll(store: Store): boolean {
  try {
    localStorage.setItem(KEY, JSON.stringify(store));
    return true;
  } catch {
    return false;
  }
}

/**
 * OCR 的 turns（`她：…` / `我：…`）→ 结构化消息。
 * 认不出左右的行直接丢掉，宁缺毋滥。
 */
export function parseTurns(turns: string[]): ChatMsg[] {
  const out: ChatMsg[] = [];
  for (const row of turns ?? []) {
    const s = String(row ?? "").trim();
    const m = s.match(/^(她|我|他|ta|TA|对方)\s*[：:]\s*([\s\S]+)$/);
    if (!m) continue;
    const text = m[2].trim();
    if (!text || NOISE.test(text)) continue;
    out.push({ side: m[1] === "我" ? "我" : "她", text });
  }
  return out;
}

export function loadChat(conv: string): ChatMsg[] {
  return loadAll()[conv] ?? [];
}

/**
 * 导入一段对话：已经在记忆里的跳过，新的追加。
 * 返回新增/重复条数，界面上要如实告诉用户「识别了几条、几条是新的」。
 */
export function importChat(
  conv: string,
  msgs: ChatMsg[],
): { added: number; skipped: number; fresh: ChatMsg[]; failed?: boolean } {
  const all = loadAll();
  const cur = all[conv] ?? [];
  const rows = msgs.filter(m => m.text.trim());
  const key = (m: ChatMsg) => m.text.normalize("NFKC").replace(/\s+/g, "");
  const matches = (a: ChatMsg, b: ChatMsg) => {
    if (a.side !== b.side || key(a) !== key(b)) return false;
    if (a.sentAt && b.sentAt) return Math.floor(a.sentAt / 60000) === Math.floor(b.sentAt / 60000);
    return !a.time || !b.time || a.time === b.time;
  };
  // 只接受完整的旧片段，或现有记录尾部与截图开头的最长重叠。
  let start = cur.length;
  let overlap = 0;
  for (let i = cur.length - 1; i >= 0 && rows.length; i--) {
    const n = Math.min(cur.length - i, rows.length);
    if (n <= overlap || (n === 1 && i < cur.length - 1 && !rows[0].sentAt && !rows[0].time)) continue;
    let j = 0;
    while (j < n && matches(cur[i + j], rows[j])) j++;
    if (j !== n) continue;
    start = i;
    overlap = n;
    if (n === rows.length) break;
  }
  const now = Date.now();
  const fresh = rows.slice(overlap).map(m => ({ ...m, text: m.text.trim(), at: m.at ?? now }));
  let enriched = false;
  for (let j = 0; j < overlap; j++) {
    const m = rows[j], prev = cur[start + j];
    if (!m.time && !m.note && !m.sentAt) continue;
    cur[start + j] = { ...prev, time: prev.time ?? m.time, note: prev.note ?? m.note, sentAt: prev.sentAt ?? m.sentAt };
    enriched = true;
  }

  if (fresh.length || enriched) {
    all[conv] = [...cur, ...fresh].slice(-MAX);
    if (!saveAll(all)) return { added: 0, skipped: overlap, fresh: [], failed: true };
  }
  return { added: fresh.length, skipped: msgs.length - fresh.length, fresh };
}

export function recordSent(conv: string, text: string, sentAt = Date.now()): boolean {
  const all = loadAll();
  const rows = all[conv] ?? [];
  const last = rows.at(-1);
  if (!text.trim()) return false;
  if (last?.side === "我" && last.sentAt && last.text === text) return true;
  all[conv] = [...rows, { side: "我" as const, text: text.trim(), at: sentAt, sentAt }].slice(-MAX);
  return saveAll(all);
}

export function recordReceived(conv: string, text: string): void {
  const all = loadAll();
  const rows = all[conv] ?? [];
  const last = rows.at(-1);
  const normalized = normText(text);
  if (!text.trim() || (last?.side === "她" && (last.text === text || (normalized && normText(last.text) === normalized)))) return;
  all[conv] = [...rows, { side: "她" as const, text: text.trim(), at: Date.now() }].slice(-MAX);
  saveAll(all);
}

function clockParts(time: string): [number, number] | null {
  const match = time.match(/(\d{1,2})[:：](\d{2})\s*$/);
  if (!match || +match[1] > 23 || +match[2] > 59) return null;
  let hour = +match[1];
  if (/下午|晚上|中午/.test(time) && hour < 12) hour += 12;
  if (/凌晨/.test(time) && hour === 12) hour = 0;
  return [hour, +match[2]];
}

function relativeMinute(time?: string): number | null {
  const parts = time ? clockParts(time) : null;
  const day = time?.match(/^(今天|昨天|前天)/)?.[1];
  if (!parts || !day) return null;
  return parts[0] * 60 + parts[1] - ["今天", "昨天", "前天"].indexOf(day) * 1440;
}

export function screenshotTime(time: string, capturedAt: number): number | undefined {
  const parts = clockParts(time);
  if (!parts) return;
  const absolute = time.match(/^(\d{4})[年/.-](\d{1,2})[月/.-](\d{1,2})日?/);
  // 只有可定位日期的时间才可用于安排提醒。截图的“昨天”可能来自更早的截图。
  if (!absolute) return;
  const date = new Date(+absolute[1], +absolute[2] - 1, +absolute[3], ...parts);
  if (+date <= capturedAt && date.getMonth() + 1 === +absolute[2] && date.getDate() === +absolute[3]) return +date;
}

export function screenshotContext(rows: ChatMsg[]): string[] {
  const timed = rows.filter((m) => m.time).slice(-4);
  const labels = timed.map((m) => `${m.side} ${m.time}`);
  const [prev, last] = timed.slice(-2);
  let gapMinutes = 0;
  if (prev?.sentAt && last?.sentAt) gapMinutes = (last.sentAt - prev.sentAt) / 60_000;
  else if (prev?.at && prev.at === last?.at) {
    const from = relativeMinute(prev.time);
    const to = relativeMinute(last.time);
    if (from !== null && to !== null) gapMinutes = to - from;
  }
  const lastNote = rows.at(-1)?.note;
  return [
    labels.length ? `截图可见时间（顺序）：${labels.join(" → ")}` : "",
    gapMinutes >= 1 ? `截图最近两处日期时间标记相隔约 ${Math.round(gapMinutes)} 分钟` : "",
    lastNote ? `截图观察（待核对）：${lastNote}` : "",
  ].filter(Boolean);
}

function formatLocalTs(ms: number): string {
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return "";
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

export function stripChatTs(line: string): string {
  return String(line || "").replace(/\s*@\s*\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}\s*$/, "").trim();
}

/** 整条时间线 → 提示词里的「她：…／我：…」行（withTime=true 时保留时间戳，供服务端时间维度雷达计算回复间隔与断联天数） */
export function chatContext(conv: string, limit = 12, opts?: { withTime?: boolean }): string[] {
  const withTime = opts?.withTime === true;
  return loadChat(conv)
    .slice(-limit)
    .map((m) => {
      const base = `${m.side}：${m.text}`;
      if (!withTime) return base;
      const ms = m.sentAt || m.at;
      if (typeof ms === "number" && Number.isFinite(ms) && ms > 1_577_836_800_000) {
        const tsStr = formatLocalTs(ms);
        if (tsStr) return `${base} @ ${tsStr}`;
      }
      return base;
    });
}

/** 会话删除时清掉它的聊天记录（跟 turns/facts/memory 一起删，别留原文残留）。 */
export function dropChat(conv: string): void {
  const all = loadAll();
  if (all[conv]) {
    delete all[conv];
    saveAll(all);
  }
}

/** 会话重命名时把聊天记录搬到新名下（不搬的话记录会在新会话里消失）。 */
export function renameChat(from: string, to: string): void {
  const all = loadAll();
  if (all[from]) {
    all[to] = all[from];
    delete all[from];
    saveAll(all);
  }
}

/**
 * 时间线：[{who, at, n}]，只保留有导入时间的消息。
 *
 * 为什么老消息不猜时间
 * --------------------
 * 截图里的「昨天/10:24」只能拿到时刻、拿不到日期，硬按顺序等差补日期，
 * 切出来的会话就是编的，斜率也会跟着假。所以宁可少，不猜。
 */
export function chatTimeline(conv: string): { who: "her" | "me"; at: number; n: number }[] {
  const out: { who: "her" | "me"; at: number; n: number }[] = [];
  for (const m of loadChat(conv)) {
    if (!m.at || !m.text) continue;
    out.push({ who: m.side === "我" ? "me" : "her", at: m.at, n: m.text.length });
  }
  out.sort((a, b) => a.at - b.at);
  return out;
}
