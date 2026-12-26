// 投入曲线（对齐 `server/fusion_slope.py` 与 skill 的 `scripts/slope.py`）。
//
// 总量回答「是什么」，斜率回答「在往哪走」：她第一段打 40 个字、最后一段 3 个字，
// 总量仍然好看，但这段已经结束了。
//
// 数据从 `chatlog.chatTimeline()` 来：只认导入时就打了时间戳的消息，
// 老记录没有时间就不切，绝不按顺序编——编出来的斜率比没有更糟。

import { loadTurns } from "../localstore";

export const GAP_H = 6; // 超过 6 小时算另一段会话
export const SHORT = 3; // 少于 3 条消息算「试探」，不计入走势
export const MIN_SESSIONS = 4; // 少于 4 段不算斜率
export const K_UP = 0.15;
export const K_DOWN = -0.15;

export interface Msg {
  who: "her" | "me";
  at: number;
  n: number;
}

export interface Session {
  start: string;
  end: string;
  n: number;
  her_n: number;
  me_n: number;
  her_chars: number;
  me_chars: number;
  started_by: "her" | "me";
  ended_by: "her" | "me";
  first_reply_min: number | null;
  dur_min: number;
  /** 段起点（毫秒），排序与展示都用它 */
  _at: number;
}

export interface Point {
  at: string;
  her_n: number;
  me_n: number;
  her_chars: number;
  me_chars: number;
  ratio: number;
  latency: number | null;
  started_by: string;
}

export interface Fit {
  k: number | null;
  dir: string;
  n: number;
}

export interface Curve {
  name: string;
  points: Point[];
  n: number;
  slopes: Record<string, Fit>;
  level: number | null;
  warning: string | null;
  notes: string[];
}

/** 从回合记录里补时间线：导入的聊天没有 `at`，但每轮都有 `ts`。
 *
 * 为什么要这条兜底
 * ----------------
 * `importChat` 是这一版才加上时间戳的，老用户导过的聊天一条都没有 `at`，
 * 于是「走势」永远算不出来。回合记录（`mrw_turns_v1`）从一开始就带 `ts`，
 * 所以拿它补：她的话用这一轮的 `ts`；我们这边只有真生成过话术时才算一句
 * （历史导入的回合没生成过，硬算就是把她一个人的独白当成对话）。
 */
export function turnsTimeline(conv: string): Msg[] {
  const out: Msg[] = [];
  for (const t of loadTurns(conv)) {
    const at = Number(t?.ts ?? 0);
    if (!at) continue;
    const her = String(t?.her ?? "").trim();
    if (her) out.push({ who: "her", at, n: her.length });
    if (!t?.historical) {
      const mine = String(t?.generation?.scripts?.[0] ?? "").trim();
      // 生成过话术才记一句「我」：加 1 分钟，保证同段内顺序是我们后说
      if (mine) out.push({ who: "me", at: at + 60_000, n: mine.length });
    }
  }
  return out.sort((a, b) => a.at - b.at);
}

const pad = (x: number): string => String(x).padStart(2, "0");

/** 本地时间 "YYYY-MM-DD HH:MM"，和 Python 的 strftime 一致 */
export function fmt(ts: number): string {
  const d = new Date(ts);
  return (
    `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ` +
    `${pad(d.getHours())}:${pad(d.getMinutes())}`
  );
}

const r1 = (x: number): number => Math.round(x * 10) / 10;
const r2 = (x: number): number => Math.round(x * 100) / 100;
const r3 = (x: number): number => Math.round(x * 1000) / 1000;

/** 按断点切会话：每段给起止、条数、谁先开口、谁收尾、她的字数、首发延迟。 */
export function sessions(msgs: Msg[], gapH = GAP_H): Session[] {
  const tl = [...(msgs ?? [])].filter((m) => m && m.at).sort((a, b) => a.at - b.at);
  if (!tl.length) return [];

  const groups: Msg[][] = [];
  let cur: Msg[] = [tl[0]];
  for (let i = 1; i < tl.length; i++) {
    if ((tl[i].at - tl[i - 1].at) / 3600000 > gapH) {
      groups.push(cur);
      cur = [tl[i]];
    } else {
      cur.push(tl[i]);
    }
  }
  groups.push(cur);

  const out: Session[] = [];
  for (const s of groups) {
    const her = s.filter((x) => x.who === "her");
    const me = s.filter((x) => x.who === "me");

    let firstReply: number | null = null;
    for (let i = 0; i < s.length; i++) {
      if (s[i].who !== "me") continue;
      const nxt = s.slice(i + 1).find((y) => y.who === "her");
      if (nxt) firstReply = r1((nxt.at - s[i].at) / 60000);
      break;
    }

    out.push({
      start: fmt(s[0].at),
      end: fmt(s[s.length - 1].at),
      n: s.length,
      her_n: her.length,
      me_n: me.length,
      her_chars: her.reduce((a, x) => a + x.n, 0),
      me_chars: me.reduce((a, x) => a + x.n, 0),
      started_by: s[0].who,
      ended_by: s[s.length - 1].who,
      first_reply_min: firstReply,
      dur_min: r1((s[s.length - 1].at - s[0].at) / 60000),
      _at: s[0].at,
    });
  }
  return out;
}

/** 逐段序列：只保留够长的会话（>= SHORT 条）。 */
export function series(msgs: Msg[]): Point[] {
  const out: Point[] = [];
  for (const s of sessions(msgs)) {
    if (s.n < SHORT) continue;
    const tot = s.her_chars + s.me_chars;
    out.push({
      at: s.start,
      her_n: s.her_n,
      me_n: s.me_n,
      her_chars: s.her_chars,
      me_chars: s.me_chars,
      ratio: r2(s.her_chars / (tot || 1)),
      latency: s.first_reply_min,
      started_by: s.started_by || "me",
    });
  }
  return out;
}

/** 最小二乘斜率，按均值归一化：>0.15 上扬，<-0.15 下滑。 */
export function fit(vals: (number | null | undefined)[]): Fit {
  const xs = (vals ?? []).filter((v): v is number => v !== null && v !== undefined).map(Number);
  if (xs.length < MIN_SESSIONS) return { k: null, dir: "样本不够", n: xs.length };
  const n = xs.length;
  const mx = (n - 1) / 2;
  const my = xs.reduce((a, b) => a + b, 0) / n;
  let den = 0;
  let num = 0;
  for (let i = 0; i < n; i++) {
    den += (i - mx) ** 2;
    num += (i - mx) * (xs[i] - my);
  }
  const base = Math.abs(my) || 1;
  const k = r3(den ? num / den / base : 0);
  const dir = k >= K_UP ? "上扬" : k <= K_DOWN ? "下滑" : "持平";
  return { k, dir, n };
}

/** 曲线报告：序列 + 四条斜率 + 0–100 曲线分 + 预警。 */
export function curve(msgs: Msg[], name = ""): Curve {
  const pts = series(msgs);
  const out: Curve = {
    name,
    points: pts,
    n: pts.length,
    slopes: {},
    level: null,
    warning: null,
    notes: [],
  };
  if (pts.length < MIN_SESSIONS) {
    out.notes.push(
      `会话不够（${pts.length} 段，要 ${MIN_SESSIONS} 段才看斜率）：先聊起来，别急着判趋势`,
    );
    return out;
  }

  // 只有她那边有时间（老数据只存了她的话）：占比与延迟都是假的，宁可不判。
  // 判定线放在 2 段：只有一段里有「我」的时候，斜率本身就没意义。
  if (pts.filter((p) => p.me_n > 0).length < 2) {
    out.notes.push("只记到她这边的时间：你那句没入库，投入曲线先不算");
    return out;
  }

  out.slopes = {
    her_n: fit(pts.map((p) => p.her_n)),    her_chars: fit(pts.map((p) => p.her_chars)),
    ratio: fit(pts.map((p) => p.ratio)),
    latency: fit(pts.map((p) => p.latency)),
  };
  const lat = out.slopes.latency;
  if (lat.k !== null) {
    // 延迟的斜率方向是反的：变大 = 变冷
    lat.dir = lat.k >= K_UP ? "变慢" : lat.k <= K_DOWN ? "变快" : "持平";
  }

  // 曲线分：最近 3 段 vs 前面 3 段。先按各自段数取均值再比。
  const last = pts.slice(-3);
  const prev = pts.slice(0, -3).slice(-3);
  if (prev.length) {
    const a = prev.reduce((s, p) => s + p.her_n, 0) / prev.length;
    const b = last.reduce((s, p) => s + p.her_n, 0) / last.length;
    const rr = last.reduce((s, p) => s + p.ratio, 0) / last.length;
    const score = 50 + (b - a) * 12 + (rr - 0.5) * 40;
    out.level = Math.max(0, Math.min(100, Math.round(score)));
  }

  const s = out.slopes;
  if (s.her_n.dir === "下滑" && (s.latency.dir === "变慢" || s.ratio.dir === "下滑")) {
    out.warning = "线在凉：她越说越少，还越回越慢";
  } else if (s.her_n.dir === "下滑") {
    out.warning = "她的话在变少：别加码，先降频等她一句";
  } else if (s.latency.dir === "变慢") {
    out.warning = "她回得越来越慢：这是最靠前的降温信号";
  } else if (s.her_n.dir === "上扬" && s.ratio.dir !== "下滑") {
    out.warning = null;
    out.notes.push("她的条数在涨：可以往前推一步，别一直原地聊");
  }
  if (pts[pts.length - 1].her_n === 0) {
    out.notes.push("上一段全是你在说：下一段等她开，或者拎一件真事再开");
  }
  if (pts.slice(-3).every((p) => p.started_by === "me")) {
    out.notes.push("最近 3 段都是你开场：先停两天，让她来找你一次");
  }
  return out;
}

/** 给四段输出用的一行（不带「走势：」前缀）。 */
export function line(rep: Curve): string {
  const pts = rep.points;
  if (!pts.length) return "没有会话记录（先攒几段带时间的聊天）";
  const tail =
    `${rep.n} 段 · 她 ${pts[0].her_n}→${pts[pts.length - 1].her_n} 条 · ` +
    `占比 ${pts[0].ratio.toFixed(2)}→${pts[pts.length - 1].ratio.toFixed(2)}`;
  if (rep.level === null) return tail + " · 段数不够不判趋势";
  const lv = rep.level >= 60 ? "升温" : rep.level <= 40 ? "在凉" : "平";
  const warn = rep.warning ? "｜" + rep.warning : "";
  return `${lv}（${rep.level}/100）· ${tail}${warn}`;
}
