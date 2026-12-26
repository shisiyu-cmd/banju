// 见面推进：读她的准备信号，给出「直接约」的分寸（与 server/fusion_meet.py 逐条对应）。

export const READY_RE =
  /你在哪|你在干嘛|干嘛呢|在干嘛|好无聊|无聊|想出去|出去走走|好闲|没事干|什么时候有空|有空吗|哪天|周末|你那边|远不远|过来|见面/;

export const DECLINE_RE = /再说|改天|下次|不太|不了|没空|忙|算了|不去|不方便|太远|以后吧|看情况/;

export const MY_MEET_RE =
  /见面|见一面|见个面|见你|出来|约你|一起吃|带你|接你|来找我|来我这|来我这边|过去找你|明天见|后天见|周末见/;

export const HINT_READY = "她已经在给口子：直接说你想见她（哪天、在哪），别绕、别试探";
export const HINT_PLAN = "约就把时间地点定死（人流多的地方、别太晚），说完给她自己回去的空间";
export const HINT_HOLD = "她上次没接见面这件事，这轮别再提，把话题放回她身上";

export const MEET_SENTENCES = [HINT_READY, HINT_PLAN, HINT_HOLD];

function countOf(v: unknown): number {
  if (Array.isArray(v)) return v.length;
  if (typeof v === "boolean") return v ? 1 : 0;
  return Number(v) || 0;
}

export function readiness(
  text: string | null | undefined,
  sig?: Record<string, unknown> | null,
  temp?: string | null,
  attract?: string | null,
): number {
  let score = 0;
  if (READY_RE.test(String(text ?? ""))) score += 1;
  const s = sig ?? {};
  if (countOf(s.questions) >= 1 && Boolean(s.responded)) score += 1;
  if (temp === "热") score += 1;
  if (attract === "高") score += 1;
  return Math.min(3, score);
}

function asked(context?: string[] | null, n = 6): boolean {
  const recent = (context ?? []).slice(-n);
  return recent.some((c) => String(c).startsWith("我") && MY_MEET_RE.test(String(c)));
}

export function declinedRecently(context?: string[] | null, n = 6): boolean {
  const recent = (context ?? []).slice(-n);
  let askedMe = false;
  for (const line of recent) {
    const s = String(line);
    if (s.startsWith("我") && MY_MEET_RE.test(s)) {
      askedMe = true;
      continue;
    }
    if (askedMe && s.startsWith("她") && DECLINE_RE.test(s)) return true;
  }
  return false;
}

export function meetHint(args: {
  text?: string | null;
  sig?: Record<string, unknown> | null;
  temp?: string | null;
  attract?: string | null;
  context?: string[] | null;
  stage?: string | null;
}): string | null {
  const { text, sig, temp, attract, context, stage } = args;
  if (declinedRecently(context)) return stage && ["暧昧", "约会", "关系"].includes(stage) ? HINT_HOLD : null;
  if (stage && !["暧昧", "约会", "关系"].includes(stage)) return null;
  if (readiness(text, sig, temp, attract) < 2) return null;
  return asked(context) ? HINT_PLAN : HINT_READY;
}
