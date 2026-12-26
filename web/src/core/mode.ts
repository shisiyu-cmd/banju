/**
 * 显式输入分型与语气档。
 *
 * 为什么要显式：用户自己知道「我这句话是要开场、回她、还是收尾」，
 * 让产品去猜不如让他点一下。推断值只做默认，用户点了就以他为准。
 *
 * 分型（mode × sub）决定「这一步要达成什么」，语气（tone）只决定「听起来像谁」。
 * 两件事分开传，改一个不会把另一个带偏。
 */

export type ChatMode = "open" | "reply" | "close";
export type ChatSub = "starter" | "reengage" | "askout" | "reject";
export type Tone = "flirty" | "feisty" | "friendly" | "funny" | "formal";

export const MODES: { id: ChatMode; name: string }[] = [
  { id: "open", name: "开场" },
  { id: "reply", name: "回她" },
  { id: "close", name: "收尾" },
];

export const SUBS: Record<ChatMode, { id: ChatSub; name: string }[]> = {
  open: [
    { id: "starter", name: "第一次说话" },
    { id: "reengage", name: "重新起头" },
  ],
  reply: [{ id: "starter", name: "接她的话" }],
  close: [
    { id: "askout", name: "约她出来" },
    { id: "reject", name: "收个尾" },
  ],
};

export const TONES: { id: Tone; name: string }[] = [
  { id: "flirty", name: "暧昧" },
  { id: "feisty", name: "嘴贫" },
  { id: "friendly", name: "自然" },
  { id: "funny", name: "好笑" },
  { id: "formal", name: "正经" },
];

/** 分型 → 一句指令。只讲「这一步要达成什么」，不讲语气。 */
export function modeHint(mode: ChatMode, sub: ChatSub): string {
  if (mode === "open") {
    if (sub === "reengage") {
      return "这一步是重新起头：别提她多久没回，用一个新话题直接开，短，给她一个能接的点";
    }
    return "这是第一句：给她一个能接的具体点，不用问句开场，不自报家门，不夸她";
  }
  if (mode === "close") {
    if (sub === "askout") {
      return "这一步是约她：给一个确定的时间地点，说完就停，不问她要不要";
    }
    return "这一步是收尾：短、干净、留体面，不解释、不追问、不阴阳";
  }
  return "这一步是回她：接住她话里那个具体的东西，再补一句你自己的";
}

/** 语气 → 一句指令。只讲「听起来像谁」，不讲这一步要干什么。 */
export function toneHint(tone: Tone): string {
  switch (tone) {
    case "flirty":
      return "语气带点暧昧：留白，说一半，让她想追问";
    case "feisty":
      return "语气嘴贫：轻轻顶她一句，不损人、不抬杠";
    case "funny":
      return "语气好笑：一个具体的小画面或反差，别用网络梗";
    case "formal":
      return "语气正经：短句、克制、不玩梗";
    default:
      return "语气自然：像熟人聊天，不刻意";
  }
}

/** 从判断结果推一个默认分型；用户点过就不再覆盖。 */
export function inferMode(a: {
  type?: string | null;
  intent?: string | null;
  stop_contact?: boolean;
  context?: string[] | null;
}): { mode: ChatMode; sub: ChatSub } {
  const intent = a.intent ?? "";
  if (a.stop_contact || a.type === "X" || intent === "closing") {
    return { mode: "close", sub: "reject" };
  }
  if (intent === "invite_push") return { mode: "close", sub: "askout" };
  if (a.type === "OPEN" || intent === "opener") return { mode: "open", sub: "starter" };
  return { mode: "reply", sub: "starter" };
}

/**
 * 语气也能自动：她自己什么状态，就配什么味道。
 * 严肃/收尾用正经，玩笑用好笑，热且高用暧昧，热但偏聊用嘴贫，其余自然。
 */
export function inferTone(a: {
  type?: string | null;
  temp?: string | null;
  attract?: string | null;
  intent?: string | null;
  stop_contact?: boolean;
}): Tone {
  if (a.stop_contact || a.type === "X" || a.intent === "closing") return "formal";
  if (a.type === "A") return "funny";
  if (a.temp === "凉") return "friendly";
  if (a.attract === "高" && a.temp === "热") return "flirty";
  if (a.temp === "热") return "feisty";
  if (a.type === "D" || a.type === "E") return "friendly";
  return "friendly";
}

/** 存本机：模式与语气是长期偏好，不用每次选。 */
const KEY = "mrw_mode_v1";

export type TonePick = Tone | "auto";

export interface ModePrefs {
  mode: ChatMode | null;
  sub: ChatSub | null;
  tone: TonePick;
}

export function loadPrefs(): ModePrefs {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) {
      const p = JSON.parse(raw) as Partial<ModePrefs>;
      return {
        mode: (p.mode as ChatMode) ?? null,
        sub: (p.sub as ChatSub) ?? null,
        tone: (p.tone as TonePick) ?? "auto",
      };
    }
  } catch {
    /* 坏了就用默认 */
  }
  return { mode: null, sub: null, tone: "auto" };
}

export function savePrefs(p: ModePrefs): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(p));
  } catch {
    /* 存不下就算了 */
  }
}
