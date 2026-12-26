// 「我是谁」——用户自己的真实情况。
// 生成时拼进 prompt，模型必须按这里说的回答，不许编学校、编城市、编年龄。
//
// 单一来源：机器人那份 `data/bot/me.json`。
// 网页跑在同一台机器上时，直接读写本地 bot 服务的 /me；连不上就退回 localStorage，
// 等下次连上再同步——这样「网页填的」和「机器人用的」永远是同一份。

/** 所有可填字段。加一项只改 ME_TEXT_KEYS 与 LABEL，读写两端自动跟上。 */
export interface MeProfile {
  city?: string;
  school?: string;
  age?: string;
  job?: string;
  /** 四个字母，如 INFP */
  mbti?: string;
  /** 十二星座之一，如 天秤（不带「座」） */
  zodiac?: string;
  /** 作息，如「一点睡」 */
  sleep?: string;
  /** 爱好，如「摄影、做饭」 */
  hobbies?: string;
  /** 说话风格，如「短句、少感叹号」 */
  style?: string;
  /** 别提的事，如「前任、工资」 */
  avoid?: string;
  /** 这一步想达到什么：先聊着 / 要到微信 / 约见面 / 升温 / 修复 */
  goal?: MeGoal;
  /** 已经加了她微信吗 */
  wechat?: YesNo;
  /** 已经见过面吗 */
  met?: YesNo;
  /** 补充说明（定位误差、异地之类，用户自己写才生效） */
  cityNote?: string;
  /** 此刻正在做的事（可选，一次点击注入真实生活锚点，不写进永久个人档案） */
  nowDoing?: string;
}

export const NOW_DOING_PRESETS = ["刚下班", "刚健身", "在外头晃", "在吃饭", "刚忙完", "在家放松"] as const;
const NOW_KEY = "mrw_now_doing_v1";

export function loadNowDoing(): string {
  try {
    return (sessionStorage.getItem(NOW_KEY) || "").trim();
  } catch {
    return "";
  }
}

export function saveNowDoing(v: string): void {
  try {
    const cleanVal = v.trim();
    if (cleanVal) sessionStorage.setItem(NOW_KEY, cleanVal);
    else sessionStorage.removeItem(NOW_KEY);
  } catch {
    /* 隐私模式下无法写 sessionStorage，跳过即可 */
  }
}

export type MeGoal = "" | "chat" | "wechat" | "meet" | "warm" | "repair";
export type YesNo = "" | "yes" | "no";

export const GOAL_OPTIONS: Array<{ v: MeGoal; label: string; hint: string }> = [
  { v: "", label: "不说也行", hint: "不限定，按聊天内容来" },
  { v: "chat", label: "先聊着", hint: "把气氛聊起来，别的先不想" },
  { v: "wechat", label: "要到微信", hint: "主要目标是换到微信" },
  { v: "meet", label: "约见面", hint: "往线下推，能定就定" },
  { v: "warm", label: "升温", hint: "可以稍微暧昧一点" },
  { v: "repair", label: "修复关系", hint: "先哄住情绪，不辩解" },
];

export const ME_TEXT_KEYS = [
  "city",
  "school",
  "age",
  "job",
  "sleep",
  "hobbies",
  "style",
  "avoid",
  "mbti",
  "zodiac",
  "cityNote",
] as const;

/** 枚举型字段：只认真实选项，写别的当没填。 */
export const ME_ENUM_KEYS = ["goal", "wechat", "met"] as const;

export type MeTextKey = (typeof ME_TEXT_KEYS)[number];

export const MBTI_LIST = [
  "INTJ", "INTP", "ENTJ", "ENTP",
  "INFJ", "INFP", "ENFJ", "ENFP",
  "ISTJ", "ISFJ", "ESTJ", "ESFJ",
  "ISTP", "ISFP", "ESTP", "ESFP",
] as const;

export const ZODIAC_LIST = [
  "白羊", "金牛", "双子", "巨蟹", "狮子", "处女",
  "天秤", "天蝎", "射手", "摩羯", "水瓶", "双鱼",
] as const;

const KEY = "mrw_me_v1";

// 「我的档案」同步到本机 bot 服务的地址。构建期注入（vite define）：
// 线上/桌面版留空 = 不同步，档案只存本浏览器；本机跑 Python 服务时再填。
// 原来这里硬编码 http://127.0.0.1:8899，线上每个访客都会去打自己的 localhost，
// 必然失败还要等 1.5 秒超时——白白拖慢设置页。
declare const __MRW_ME_API__: string | undefined;
const API = String(typeof __MRW_ME_API__ === "string" ? __MRW_ME_API__ : "").replace(/\/+$/, "");

/** 只认白名单字段，数字转成字符串；脏数据进不来。 */
function clean(o: Record<string, unknown> | null | undefined): MeProfile {
  const out: MeProfile = {};
  if (!o) return out;
  for (const k of ME_TEXT_KEYS) {
    const v = o[k];
    if (typeof v === "string") out[k] = v;
    else if (typeof v === "number") out[k] = String(v);
  }
  const goal = String(o.goal ?? "");
  if (GOAL_OPTIONS.some((g) => g.v === goal && g.v !== "")) out.goal = goal as MeGoal;
  for (const k of ["wechat", "met"] as const) {
    const v = String(o[k] ?? "");
    if (v === "yes" || v === "no") out[k] = v;
  }
  return out;
}

/** 有任何一个字段非空就算填过档。 */
export function hasMe(me: MeProfile | null | undefined): boolean {
  if (!me) return false;
  if (ME_TEXT_KEYS.some((k) => ((me[k] ?? "") as string).trim() !== "")) return true;
  return Boolean(me.goal || me.wechat || me.met);
}

export function loadMe(): MeProfile {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return {};
    return clean(JSON.parse(raw) as Record<string, unknown>);
  } catch {
    return {};
  }
}

export function saveMe(me: MeProfile): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(me));
  } catch {
    /* 隐私模式下写不进去就算了，生成时退回无档案 */
  }
}

function withTimeout(ms: number): { signal: AbortSignal } | Record<string, never> {
  try {
    const c = new AbortController();
    setTimeout(() => c.abort(), ms);
    return { signal: c.signal };
  } catch {
    return {};
  }
}

/** 从本地 bot 服务读档案；没配同步地址或连不上就返回 null（调用方保留本地缓存）。 */
export async function fetchMe(): Promise<MeProfile | null> {
  if (!API) return null;
  try {
    const res = await fetch(`${API}/me`, withTimeout(1500) as RequestInit);
    if (!res.ok) return null;
    const body = (await res.json()) as { me?: Record<string, unknown> };
    const out = clean(body.me);
    if (hasMe(out)) saveMe(out);
    return out;
  } catch {
    return null;
  }
}

/** 把档案写回 data/bot/me.json（服务端按字段合并）；成功返回 true。 */
export async function pushMe(me: MeProfile): Promise<boolean> {
  if (!API) return false;
  try {
    const res = await fetch(`${API}/me`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ me }),
      ...(withTimeout(2000) as RequestInit),
    });
    return res.ok;
  } catch {
    return false;
  }
}

const LABEL: Record<MeTextKey, string> = {
  city: "城市",
  school: "学校",
  age: "年龄",
  job: "在做",
  sleep: "作息",
  hobbies: "爱好",
  style: "说话风格",
  avoid: "别提",
  mbti: "MBTI",
  zodiac: "星座",
  cityNote: "补充",
};

/**
 * 拼成一段给模型看的「我的真实情况」；什么都没填就返回 null。
 *
 * MBTI / 星座不是用来给她算命的：它们只决定我该怎么开口（内向的人别连环追问，
 * 外向的人可以抛话题）和挑什么话题。所以附带一句用法，免得模型张口就「你是天秤吧」。
 */
export function meBlock(me: MeProfile | null | undefined): string | null {
  if (!me) return null;
  const parts: string[] = [];
  for (const k of ME_TEXT_KEYS) {
    const v = ((me[k] ?? "") as string).trim();
    if (!v) continue;
    // 目标和「加没加微信」由 personalLines 单独展开成规则，这里不重复塞
    if (k === "cityNote") continue;
    parts.push(`${LABEL[k]}：${k === "mbti" ? v.toUpperCase() : v}`);
  }
  if (!parts.length && !me.nowDoing?.trim()) return null;
  if (me.nowDoing?.trim()) parts.push(`此刻状态：${me.nowDoing.trim()}`);
  const line = parts.join("；");
  const personality = ((me.mbti ?? "") + (me.zodiac ?? "")).trim();
  if (!personality) return line;
  return `${line}（MBTI 和星座只用来定语气、挑话题，别在回话里说出来，也别拿它解释她的行为）`;
}

/** 拼给 personalLines 用的一份真实处境（没填的留空，规则就不会出现）。 */
export function profileOf(
  me: MeProfile | null | undefined,
  her?: { name?: string | null; city?: string | null; stage?: string | null } | null,
): {
  city: string;
  school: string;
  goal: MeGoal;
  wechat: YesNo;
  met: YesNo;
  cityNote: string;
  herName: string;
  herCity: string;
  herStage: string;
} {
  const m = me ?? {};
  return {
    city: String(m.city ?? "").trim(),
    school: String(m.school ?? "").trim(),
    goal: (m.goal ?? "") as MeGoal,
    wechat: (m.wechat ?? "") as YesNo,
    met: (m.met ?? "") as YesNo,
    cityNote: String(m.cityNote ?? "").trim(),
    herName: String(her?.name ?? "").trim(),
    herCity: String(her?.city ?? "").trim(),
    herStage: String(her?.stage ?? "").trim(),
  };
}
