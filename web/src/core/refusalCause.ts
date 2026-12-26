/**
 * 被拒归因 —— 与 `server/fusion_refusal.py` 逐字对齐的 TS 镜像。
 *
 * 为什么不只是「换一句更软的话再问」：同样一句「不太方便」，
 * 可能是她真忙（该换时段）、可能是阶段不到（该退回聊天）、
 * 也可能是被推进吓到（该降温）。判错方向，下一句就是二次消耗。
 */

export type RefusalKind = "hard" | "soft" | "deflect" | "none";

export interface Cause {
  key: "asd" | "misread" | "stage" | "tempo" | "real_no";
  label: string;
  score: number;
  evidence: string[];
  why: string;
  fix: string;
  lines: string[];
}

export interface Drift {
  kind: string;
  evidence: string;
  fix: string;
}

export interface RefusalResult {
  pushed: boolean;
  refused: boolean;
  push?: string;
  reply?: string | null;
  refusal?: Exclude<RefusalKind, "none">;
  causes: Cause[];
  primary: Cause | null;
  secondary?: Cause[];
  confidence?: number;
  stop?: boolean;
  note?: string;
  drift: Drift | null;
  lines: string[];
}

export interface AnaLite {
  text?: string;
  temp?: string | null;
  attract?: string | null;
  stage?: unknown;
  mine_streak?: number;
  stop_contact?: boolean;
  memory?: { temp_trend?: string | null; stage?: string | null } | null;
  context?: string[] | null;
}

const PUSH = /加个?微信|加微信|微信|见一面|见个面|见面|碰个面|出来(玩|吃|喝|坐|走)|约(你|个|一下)|请你(吃|喝)|喝一杯|喝杯|看电影|周末|定位|订了|几点见|一起/;

const HARD_NO = ["不用了", "不了", "不想", "算了", "没兴趣", "不合适", "别了", "不需要", "别这样", "不要再", "不要再发"];

const SOFT_NO = ["再说", "改天", "下次", "看情况", "看看吧", "到时候", "最近忙", "有点忙", "太快", "不太熟", "慢慢来", "再等等", "不好意思", "不方便", "不太好吧", "我朋友", "我妈", "家里", "要加班", "等我", "以后吧", "过段时间", "不太方便", "不太行", "去不了", "来不了", "没时间", "没空"];

const ASD_WORDS = ["太快", "才认识", "刚认识", "不太熟", "不太好吧", "不合适", "慢慢来", "再等等", "我朋友在", "我妈在", "那种人", "第一次", "不好意思", "孤男寡女", "去家里", "去你家", "不太合适", "太突然"];

const MISREAD = ["你是不是", "对谁都", "图什么", "只想", "玩玩", "渣", "海王", "油", "套路", "认真的吗", "前女友", "多少个", "带过几个", "是不是想", "别以为", "你们男人"];

const BUSY = ["忙", "加班", "出差", "考试", "复习", "开会", "赶项目", "带娃", "家里有事"];

const WARM_TAIL = ["哈哈", "嘿嘿", "也是", "确实", "好啊", "好吧", "嗯嗯", "可以", "那", "我", "你", "笑死", "真的"];

const STAGE_IDX: Record<string, number> = { 初识: 0, 网聊: 1, 暧昧: 2, 约会: 3, 关系: 4, 摩擦: 3 };

export type Line = [string, string];

function hits(words: string[], t: string): string[] {
  return words.filter((w) => t.includes(w));
}

/** 把 ["她：…", "我：…"] 拆成 (who, body)。没有前缀的行跟着上一位。 */
export function lines(ctx: readonly unknown[] | null | undefined): Line[] {
  const out: Line[] = [];
  for (const raw of ctx ?? []) {
    const s = String(raw ?? "").trim();
    if (!s) continue;
    const m = /^(她|我)\s*[:：]\s*(.*)$/.exec(s);
    if (m) out.push([m[1], m[2].trim()]);
    else if (out.length) {
      const [who, body] = out[out.length - 1];
      out[out.length - 1] = [who, (body + " " + s).trim()];
    }
  }
  return out;
}

/** 最后一条「我」的推进消息，以及她最新的回复。 */
export function pushAt(ls: Line[]): { idx: number; push: string; reply: string | null } {
  let lastHer: string | null = null;
  for (let i = ls.length - 1; i >= 0; i -= 1) {
    if (ls[i][0] === "她") {
      lastHer = ls[i][1];
      break;
    }
  }
  for (let i = ls.length - 1; i >= 0; i -= 1) {
    const [who, body] = ls[i];
    if (who !== "我" || !PUSH.test(body)) continue;
    let reply = lastHer;
    if (reply === null) {
      for (let j = i + 1; j < ls.length; j += 1) {
        if (ls[j][0] === "她") {
          reply = ls[j][1];
          break;
        }
      }
    }
    return { idx: i, push: body, reply };
  }
  return { idx: -1, push: "", reply: null };
}

export function refusalOf(reply: string | null | undefined): { kind: RefusalKind; hits: string[] } {
  const t = reply ?? "";
  const hard = hits(HARD_NO, t);
  if (hard.length) return { kind: "hard", hits: hard };
  const soft = hits(SOFT_NO, t);
  if (soft.length) return { kind: "soft", hits: soft };
  if (t.length <= 4 && !["好", "行", "可以", "几点", "哪"].some((w) => t.includes(w))) {
    return { kind: "deflect", hits: [t] };
  }
  if (/^哈+$|^嘿+$/.test(t)) return { kind: "deflect", hits: [t] };
  return { kind: "none", hits: [] };
}

export function countRefusals(ls: Line[], n = 8): number {
  const tail = ls.slice(-n);
  if (!tail.some(([who, body]) => who === "我" && PUSH.test(body))) return 0;
  let cnt = 0;
  tail.forEach(([who, body], k) => {
    if (who !== "她") return;
    const { kind } = refusalOf(body);
    if ((kind === "hard" || kind === "soft") && tail.slice(0, k).some(([w]) => w === "我")) cnt += 1;
  });
  return cnt;
}

function stageName(a: AnaLite): string {
  const st = a.stage;
  if (st && typeof st === "object") {
    const v = (st as { name?: unknown }).name;
    return v ? String(v) : "";
  }
  return String(st ?? "");
}

function cause(
  key: Cause["key"],
  label: string,
  score: number,
  evidence: string[],
  why: string,
  fix: string,
  ls: string[],
): Cause {
  // 把握不写成 100%：归因是判断，不是证据本身。
  const s = Math.max(0, Math.min(0.95, Math.round(score * 1000) / 1000));
  return { key, label, score: s, evidence: evidence.filter(Boolean), why, fix, lines: ls.filter((x) => x.length <= 30).slice(0, 3) };
}

function cAsd(reply: string, kind: RefusalKind, a: AnaLite): Cause {
  const hit = hits(ASD_WORDS, reply);
  let sc = 0;
  const ev: string[] = [];
  if (kind === "soft") {
    sc += 0.35;
    ev.push(`她是软拒（「${reply.slice(0, 24)}」），不是硬拒`);
  }
  if (hit.length) {
    sc += 0.25;
    ev.push(`原话里有「${hit[0]}」——这是怕自己显得随便，不是对你没兴趣`);
  }
  if (reply.length >= 6 || hits(WARM_TAIL, reply).length) {
    sc += 0.2;
    ev.push(`这句还带着话（${reply.length} 字），说明她愿意继续聊`);
  }
  if (a.temp === "温" || a.temp === "热") {
    sc += 0.15;
    ev.push(`温度还是「${a.temp}」`);
  }
  if (a.attract === "中" || a.attract === "高") {
    sc += 0.15;
    ev.push(`吸引是「${a.attract}」`);
  }
  if (hits(BUSY, reply).length && !hit.length) sc -= 0.35;
  return cause(
    "asd",
    "ASD（怕自己显得随便）",
    sc,
    ev,
    "她不是不想见，是怕「这么快就答应」在自己或朋友那儿不好解释",
    "常态化安抚并温和问清真实顾虑，绝不讲道理对抗；把答应成本降到她无需自我解释（顺路/人多/很短）并交还选择权",
    ["行 那先不急着见", "我周末本来也要去那边 顺路", "时间你定 我配合"],
  );
}

function cMisread(reply: string, kind: RefusalKind, a: AnaLite): Cause {
  const hit = hits(MISREAD, reply);
  let sc = 0;
  const ev: string[] = [];
  if (hit.length) {
    sc += 0.55 + Math.min(0.15, 0.1 * (hit.length - 1));
    ev.push(`她在审你：「${reply.slice(0, 26)}」`);
  }
  const cold = a.temp === "凉" || a.temp === "冷" || a.attract === "低";
  if (hit.length && cold) {
    sc += 0.2;
    ev.push("而且温度/吸引跟着掉了——这不是矜持，是定性之后在收");
  }
  if (["不合适", "看不出来", "你觉得我"].some((w) => reply.includes(w))) {
    sc += 0.15;
    ev.push("她在给关系定性，不是在给时间");
  }
  if (kind === "hard") sc += 0.1;
  return cause(
    "misread",
    "误区（她误读了我们的意图）",
    sc,
    ev,
    "她以为你只想得到某一件事，或者对谁都这样——这时候任何「我不是那种人」都是加分给反方",
    "不辩论、不自证。话变短、事做实，用一致性证明；一句把定位说清楚就停，别解释第二遍",
    ["我这人比较慢", "不是急着要什么 就是聊得来", "你怎么想都行 我不着急证明"],
  );
}

function cStage(reply: string, kind: RefusalKind, ls: Line[], a: AnaLite): Cause {
  const st = stageName(a);
  const idx = STAGE_IDX[st] ?? 1;
  let push = "";
  for (let i = ls.length - 1; i >= 0; i -= 1) {
    const [who, body] = ls[i];
    if (who === "我" && PUSH.test(body)) {
      push = body;
      break;
    }
  }
  const isMeet = /见面|见一面|见个面|出来|约|几点见|订了/.test(push);
  let sc = 0;
  const ev: string[] = [];
  if (isMeet && idx <= 1) {
    sc += 0.5;
    ev.push(`现在是「${st || "网聊"}」（第 ${idx + 1} 档），你就提了见面`);
  }
  if (isMeet && !push.includes("微信")) {
    sc += 0.15;
    ev.push("聊天还没换到微信就直接约见面");
  }
  if (kind === "soft" && !hits(ASD_WORDS, reply).length) sc += 0.1;
  if (hits(BUSY, reply).length || hits(MISREAD, reply).length) sc -= 0.25;
  if (countRefusals(ls) >= 2) sc -= 0.35;
  return cause(
    "stage",
    "阶段不够（越级推进）",
    sc,
    ev,
    "拒绝不是针对你这个人，是针对「还不到这步」——她自己也知道你们还没到那",
    "退回聊天：先换信息（做什么、在哪、什么时候有空），等阶梯过了第三档再提见面",
    ["你平时几点下班", "周末一般怎么过", "那我先记着 等你有空"],
  );
}

function cTempo(reply: string, a: AnaLite, when?: { verdict?: string; why?: string } | null): Cause {
  const hit = hits(BUSY, reply);
  let sc = 0;
  const ev: string[] = [];
  if (hit.length) {
    sc += 0.7;
    ev.push(`她给的理由是「${hit[0]}」——这是时间问题，不是意愿问题`);
  }
  const w = when ?? {};
  if (w.verdict === "别发" || w.verdict === "等一下") {
    sc += 0.25;
    ev.push(`时机本身也不对：${w.why || w.verdict}`);
  }
  const streak = Number(a.mine_streak ?? 0);
  if (streak >= 2) {
    sc += 0.3;
    ev.push(`你已经连发 ${streak} 条，她还没回`);
  }
  return cause(
    "tempo",
    "节奏/时机不对",
    sc,
    ev,
    "她不是拒绝这件事，是这一刻不方便；你连着顶上去，反而会变成压力",
    "换时段、给窗口、别连发；隔一天再出现，用一件具体的小事重新开场",
    ["那先忙 我不打扰", "改天你闲了说声", "我先去忙了 回头聊"],
  );
}

function cReal(reply: string, kind: RefusalKind, ls: Line[], a: AnaLite): Cause {
  const reps = countRefusals(ls);
  let sc = 0;
  const ev: string[] = [];
  const hardSeen = kind === "hard" || ls.some(([w, b]) => w === "她" && refusalOf(b).kind === "hard");
  if (hardSeen) {
    sc += 0.5;
    ev.push(`她明确说了不（「${reply.slice(0, 24)}」）`);
  }
  if (reps >= 2) {
    sc += 0.7;
    ev.push(`最近已经拒了 ${reps} 次`);
  }
  if (a.stop_contact) {
    sc += 0.4;
    ev.push("判断层已经给出「停止联系」");
  }
  if (a.temp === "冷") {
    sc += 0.2;
    ev.push("温度是「冷」");
  }
  return cause(
    "real_no",
    "真拒（这次就是答案）",
    sc,
    ev,
    "连着拒、或者明确说别再来，这不是需要破解的阻力，是她已经做了决定",
    "停。不补救、不解释、不追问、不换号再试；留一句体面的收尾就退出",
    ["明白 那我不打扰了", "祝顺利"],
  );
}

function grams(t: string, n = 3): Set<string> {
  const s = (t ?? "").replace(/[\s，。,.!！?？~～、：:；;"'“”‘’()（）[\]【】…—-]+/g, "");
  const out = new Set<string>();
  for (let i = 0; i < Math.max(0, s.length - n + 1); i += 1) out.add(s.slice(i, i + n));
  return out;
}

/** 她没拒，但也没往我们预期的方向走：降温 / 没接 / 换话题。 */
export function driftOf(
  parent: readonly unknown[] | null | undefined,
  reply: string,
  trend: string | null = null,
): Drift | null {
  if (!reply) return null;
  const ls = lines(parent);
  let mine = "";
  for (let i = ls.length - 1; i >= 0; i -= 1) {
    if (ls[i][0] === "我") {
      mine = ls[i][1];
      break;
    }
  }
  const tr = String(trend ?? "").toLowerCase();
  if (tr === "down" || tr === "降温" || tr === "降") {
    return { kind: "降温", evidence: "温度走势在往下", fix: "别再加热，也别追问；把话缩到一句，留她一个能接的口子" };
  }
  if (reply.length <= 3 && mine.length >= 6) {
    return { kind: "没接", evidence: `你那条她只回了「${reply}」`, fix: "别补第二条。换个具体的事再开口，或者等她主动" };
  }
  if (mine.length >= 8) {
    if (/[?？]|吗|呢|几点|什么|怎么|哪个|多少|多久/.test(mine)) return null;
    if (["我也", "也是", "我这边", "我们那边", "一样", "确实", "对啊", "是啊", "真的", "哈哈", "笑死", "懂了"].some((w) => reply.includes(w))) return null;
    const g1 = grams(mine);
    const g2 = grams(reply);
    if (g1.size && g2.size) {
      let inter = 0;
      g1.forEach((g) => {
        if (g2.has(g)) inter += 1;
      });
      if (inter / g1.size < 0.15) {
        return { kind: "换话题", evidence: "她没接你那句，自己开了个新话题", fix: "顺着她新开的话题走，别把上一条硬拉回来" };
      }
    }
  }
  return null;
}

export function assessRefusal(
  ctx: readonly unknown[] | null | undefined,
  her: string,
  a: AnaLite = {},
  when?: { verdict?: string; why?: string } | null,
): RefusalResult {
  let ls = lines(ctx);
  if (her && (!ls.length || ls[ls.length - 1][0] !== "她" || ls[ls.length - 1][1] !== her)) {
    ls = [...ls, ["她", her]];
  }
  const { idx, push, reply } = pushAt(ls);
  if (idx < 0) {
    return { pushed: false, refused: false, causes: [], primary: null, drift: driftOf(ctx, her, a.memory?.temp_trend ?? null), lines: [] };
  }
  let { kind } = refusalOf(reply);
  if (kind === "none" && reply) {
    if (hits(MISREAD, reply).length) kind = "deflect";
    else if (hits(BUSY, reply).length) kind = "soft";
  }
  if (kind === "none") {
    return {
      pushed: true,
      refused: false,
      push,
      reply,
      causes: [],
      primary: null,
      note: "推进过，但她这条没拒（也没明确答应）——先当正常接话，别自己加戏",
      drift: driftOf(ctx, reply ?? "", a.memory?.temp_trend ?? null),
      lines: [],
    };
  }
  const r = reply ?? "";
  const cands = [cAsd(r, kind, a), cMisread(r, kind, a), cStage(r, kind, ls, a), cTempo(r, a, when), cReal(r, kind, ls, a)]
    .filter((c) => c.score > 0)
    .sort((x, y) => y.score - x.score);
  if (!cands.length) {
    return {
      pushed: true,
      refused: true,
      push,
      reply,
      causes: [],
      primary: null,
      note: "她拒了，但看不出是哪一类阻力——先别急着换话术，把上文补两条再判",
      drift: null,
      lines: [],
    };
  }
  const primary = cands[0];
  const secondary = cands.slice(1).filter((c) => c.score >= 0.4);
  const stop = primary.key === "real_no" || Boolean(a.stop_contact);
  return {
    pushed: true,
    refused: true,
    push,
    reply,
    refusal: kind as Exclude<RefusalKind, "none">,
    causes: cands,
    primary,
    secondary,
    confidence: Math.round(primary.score * 1000) / 1000,
    stop,
    drift: null,
    lines: primary.lines,
  };
}

/** 给渲染层用的几行：归因 / 也可能 / 调整 / 停；没推过就给偏离。 */
export function refusalTextLines(res: RefusalResult | null | undefined): string[] {
  if (!res) return [];
  if (!res.pushed) {
    const dr = res.drift;
    if (!dr) return [];
    return [`偏离：${dr.kind} · ${dr.evidence ?? ""}`, `调整：${dr.fix}`];
  }
  if (!res.refused) {
    const out: string[] = res.note ? [`归因：${res.note}`] : [];
    if (res.drift) out.push(`偏离：${res.drift.kind} · ${res.drift.evidence}`, `调整：${res.drift.fix}`);
    return out;
  }
  const p = res.primary;
  if (!p) return [`归因：${res.note ?? "判不出是哪一类阻力"}`];
  const out = [`归因：${p.label}（把握 ${Math.round(p.score * 100)}%）`];
  if (p.evidence.length) out[0] += " · " + p.evidence.slice(0, 2).join("；");
  const sec = res.secondary ?? [];
  if (sec.length) out.push("也可能：" + sec.slice(0, 2).map((c) => `${c.label} ${Math.round(c.score * 100)}%`).join("、"));
  out.push("调整：" + p.fix);
  if (res.stop) out.push("停：这次是真拒，不再补救、不再追问");
  return out;
}
