// 时机：现在能不能发、什么时候发。与 server/fusion_when.py（对齐 social-wingman v22.1）
// 以及 skill 的 scripts/when.py 逐字段一致。
//
// 三样东西叠在一起：
//   通用作息曲线（BASE）  人这个点会不会看手机
// + 她自己的活跃直方图    她历史消息落在哪些小时（rec.active_hours）
// + 会话重启收益          她上次说话的时段，加一点点
// − 打扰惩罚              凌晨、你已连发、你刚发过不到 1.5 小时

export const BASE: number[] = [
  0.06, 0.02, 0.01, 0.01, 0.01, 0.02, 0.05, 0.22,
  0.38, 0.44, 0.48, 0.52, 0.66, 0.56, 0.46, 0.46,
  0.52, 0.62, 0.78, 0.88, 1.0, 0.94, 0.8, 0.42,
];

const NIGHT = new Set([0, 1, 2, 3, 4, 5, 6]);

export interface WhenRec {
  last_ts?: string | null;
  mine_streak?: number | null;
  last_speaker?: string | null;
  active_hours?: number[] | null;
}

export interface WhenDecision {
  now: string;
  hour: number;
  verdict: string;
  score_now: number;
  window: [number, number] | null;
  peak: number;
  peak_score: number;
  worst: number;
  worst_score: number;
  hours_until: number;
  since_h: number | null;
  mine_streak: number;
  last_speaker: string | null;
  sample: number;
  reasons: string[];
  scores: number[];
  basis: { her_hist: number[]; sample: number; weight: number; last_hour: number | null };
}

function pinnedHour(): number | null {
  const env = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env;
  const pin = env?.MRW_NOW_HOUR;
  if (pin && /^\d+$/.test(pin)) return Number(pin) % 24;
  return null;
}

function nowObj(now?: Date | number | null): Date {
  if (now instanceof Date) return now;
  if (typeof now === "number") return new Date(now * 1000);
  return new Date();
}

/** 统一换算为北京时间（UTC+8），避免 Cloudflare Worker 在 UTC 时区把晚上 22 点算成 14 点。 */
function cstParts(d: Date): { y: number; mo: number; da: number; h: number; mi: number } {
  const shifted = new Date(d.getTime() + 8 * 3600_000);
  return {
    y: shifted.getUTCFullYear(),
    mo: shifted.getUTCMonth() + 1,
    da: shifted.getUTCDate(),
    h: shifted.getUTCHours(),
    mi: shifted.getUTCMinutes(),
  };
}

function norm(hist: number[] | null | undefined): { hn: number[]; n: number } {
  const h = Array.isArray(hist) ? hist.slice() : [];
  while (h.length < 24) h.push(0);
  const top = h.length ? Math.max(...h) : 0;
  const n = h.reduce((a, b) => a + (Number(b) || 0), 0);
  if (!top) return { hn: new Array(24).fill(0), n: 0 };
  return { hn: h.map((x) => Number(x) / top), n };
}

function herHist(rec: WhenRec | null | undefined, explicit?: number[] | null): number[] {
  if (explicit) return explicit;
  return (rec?.active_hours as number[]) ?? new Array(24).fill(0);
}

const r3 = (v: number): number => Math.round(v * 1000) / 1000;

export function scores(
  rec: WhenRec | null | undefined,
  herHistogram?: number[] | null,
): { sc: number[]; basis: WhenDecision["basis"] } {
  const { hn, n } = norm(herHist(rec, herHistogram));
  const w = Math.min(1, n / 8);
  const out: number[] = [];
  for (let h = 0; h < 24; h += 1) {
    let s = 0.55 * BASE[h] + 0.45 * hn[h] * w;
    if (NIGHT.has(h) && hn[h] < 0.2) s -= 0.35;
    out.push(r3(s));
  }
  let lastHour: number | null = null;
  const ts = String(rec?.last_ts ?? "");
  if (ts.length >= 13 && /^\d{2}$/.test(ts.slice(11, 13))) {
    lastHour = Number(ts.slice(11, 13));
    out[lastHour] = r3(out[lastHour] + 0.04);
  }
  return { sc: out, basis: { her_hist: hn, sample: n, weight: Math.round(w * 100) / 100, last_hour: lastHour } };
}

function windowOf(sc: number[], thr: number): [number, number] | null {
  const runs: number[][] = [];
  let cur: number[] = [];
  for (let h = 0; h < 48; h += 1) {
    if (sc[h % 24] >= thr) cur.push(h);
    else {
      if (cur.length >= 2) runs.push(cur.slice());
      cur = [];
    }
  }
  if (cur.length >= 2) runs.push(cur.slice());
  if (!runs.length) return null;
  let best = runs[0];
  for (const r of runs) if (r.length > best.length) best = r;
  if (best.length >= 24) return [best[0] % 24, best[0] % 24];
  return [best[0] % 24, ((best[best.length - 1] % 24) + 1) % 24];
}

function parseTs(ts: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})/.exec(ts);
  if (!m) return null;
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]));
}

export function decide(
  rec: WhenRec | null | undefined,
  now?: Date | number | null,
  herHistogram?: number[] | null,
): WhenDecision {
  const explicit = now !== null && now !== undefined;
  const at = nowObj(now);
  const pin = pinnedHour();
  const baseCst = cstParts(at);
  const curHour = !explicit && pin !== null ? pin : baseCst.h;
  const curMin = !explicit && pin !== null ? 0 : baseCst.mi;
  const r = rec ?? {};
  const { sc, basis } = scores(r, herHistogram);
  let peak = 0;
  let worst = 0;
  for (let h = 1; h < 24; h += 1) {
    if (sc[h] > sc[peak]) peak = h;
    if (sc[h] < sc[worst]) worst = h;
  }
  const thr = sc[peak] * 0.86;
  const win = windowOf(sc, thr);
  const cur = sc[curHour];

  let sinceH: number | null = null;
  const ts = String(r.last_ts ?? "");
  const parsed = parseTs(ts);
  if (parsed) sinceH = Math.round(((at.getTime() - parsed.getTime()) / 3600000) * 10) / 10;

  const streak = Number(r.mine_streak ?? 0) || 0;
  const lastSpeaker = r.last_speaker ?? null;

  const reasons: string[] = [];
  let verdict = "";
  const hh = (v: number): string => String(v).padStart(2, "0");
  if (streak >= 2) {
    verdict = "别发";
    reasons.push(`你已经连发 ${streak} 条她没回：再发就是等她，不是聊`);
  } else if (sinceH !== null && sinceH < 1.5) {
    verdict = "等一下";
    reasons.push(`上一条才 ${sinceH.toFixed(1)} 小时前：现在补第二条会显得你一直盯着屏幕`);
  } else if (cur >= thr) {
    verdict = "现在可以发";
    reasons.push(
      `现在 ${curHour} 点在她/大多数人的活跃段（${cur.toFixed(2)}，峰值 ${sc[peak].toFixed(2)}）`,
    );
  } else if (NIGHT.has(curHour)) {
    verdict = "别发";
    reasons.push(`${curHour} 点：这个点发出去，她明天看到的第一条是个半夜找你的人`);
  } else {
    const [w0, w1] = win ?? [peak, (peak + 2) % 24];
    const delta = (w0 - curHour + 24) % 24;
    if (delta <= 3) verdict = `等 ${delta} 小时（${hh(w0)} 点后）`;
    else verdict = `今晚别发（下一个窗口 ${hh(w0)}–${hh(w1)} 点）`;
    reasons.push(`现在 ${curHour} 点分数 ${cur.toFixed(2)}，窗口在 ${hh(w0)}–${hh(w1)} 点`);
  }

  if (basis.sample < 5) {
    reasons.push(`她的作息只攒了 ${basis.sample} 条消息：这版按通用曲线算，样本够了会自动更准`);
  }
  if (NIGHT.has(peak)) reasons.push(`注意：她的历史显示 ${peak} 点也在活动`);

  const [w0] = win ?? [peak, (peak + 2) % 24];
  const delta = (w0 - curHour + 24) % 24;
  const until = cur >= thr ? 0 : delta;
  const pad = (v: number): string => String(v).padStart(2, "0");

  return {
    now: `${baseCst.y}-${pad(baseCst.mo)}-${pad(baseCst.da)} ${pad(curHour)}:${pad(curMin)}`,
    hour: curHour,
    verdict,
    score_now: r3(cur),
    window: win,
    peak,
    peak_score: sc[peak],
    worst,
    worst_score: sc[worst],
    hours_until: until,
    since_h: sinceH,
    mine_streak: streak,
    last_speaker: lastSpeaker,
    sample: basis.sample,
    reasons,
    scores: sc,
    basis,
  };
}

export function whenLine(rec?: WhenRec | Date | number | null, now?: Date | number | null): string {
  let r: WhenRec = {};
  let at = now;
  if (rec instanceof Date || typeof rec === "number") at = rec;
  else if (rec) r = rec;
  const d = decide(r, at);
  const bits: string[] = [d.verdict];
  if (d.window) bits.push(`窗口 ${String(d.window[0]).padStart(2, "0")}–${String(d.window[1]).padStart(2, "0")} 点`);
  if (d.since_h !== null && d.since_h !== undefined) bits.push(`距上一条 ${d.since_h.toFixed(1)} 小时`);
  return `时机：${bits.join(" · ")}｜${d.reasons[0]}`;
}

/** 兼容旧接口：固定曲线的单点分数。 */
export function score(hour: number): number {
  return Math.round(BASE[((Math.trunc(hour) % 24) + 24) % 24] * 100) / 100;
}

export function peakHour(): number {
  let best = 0;
  for (let h = 1; h < 24; h += 1) if (BASE[h] > BASE[best]) best = h;
  return best;
}
