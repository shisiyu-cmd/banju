import { kvRead, kvWrite } from "./localstore";
// 本地存储。单独一层是为了让 App 不直接碰 localStorage，
// 这样换存储（比如换成 IndexedDB）只改这一个文件。
//
// 这里存两类东西：
//   1. 登录 token
//   2. **关系档案**（她是谁 / 到哪一步 / 禁区）——按用户要求只存在浏览器，
//      服务端不落库。每轮分析时随请求带上去，用完即弃。

const KEY = "mrw_token";
const THEME_KEY = "mrw_theme";
const MEM_KEY = "mrw_memory_v1";
const CONV_KEY = "mrw_convs_v1";

export const CAMPAIGN_GOALS = [
  "自动推进",
  "破冰建熟",
  "拉高暧昧",
  "本周约见",
  "冷战破冰",
  "长期保鲜",
] as const;

export interface StyleStatEntry {
  wins: number;
  losses: number;
}

export interface Memory {
  profile: string;
  stage: string;
  taboo: string;
  /** 本阶段推进目标（多轮布局：自动推进 / 破冰建熟 / 拉高暧昧 / 本周约见 / 冷战破冰 / 长期保鲜） */
  goal?: string;
  /** 资料卡：她叫什么（会话名之外的真名 / 昵称） */
  name?: string;
  age?: string;
  /** 16 型之一，空表示不知道 */
  mbti?: string;
  /** 星座，不带「座」 */
  zodiac?: string;
  /** 她喜欢什么：吃的、玩的、聊起来有劲的话题 */
  likes?: string;
  /** 怎么认识的：朋友介绍 / 探探 / 公司同事 */
  met?: string;
  /** #5 动态人物卡：AI 增量蒸馏出的工作作息 */
  schedule?: string;
  /** #5 动态人物卡：她的情绪软肋 / 最吃哪一套 */
  soft_spots?: string;
  /** #5 动态人物卡：尚未兑现的约定或口头承诺 */
  promises?: string;
  /** #5 动态人物卡：过往踩坑复盘与加分规律 */
  lessons?: string;
  /** #5 动态人物卡：整体气质与互动特征一句话总结 */
  distill_summary?: string;
  /** 上次增量蒸馏时间戳（毫秒） */
  distilled_at?: number;
  /** 上次增量蒸馏时的累计消息数 */
  distilled_count?: number;
  /** 5.0 按人自适应学习：记录各种话术角度在这个女生身上的真实互动胜负 */
  style_stats?: Record<string, StyleStatEntry>;
  /** 根据 style_stats 自动汇总的一句话实测偏好（直接注入 L2、写手与教练） */
  style_summary?: string;
  /** 最近一次复制/发出的话术角度，用于等她下一句回来时自动评估反应 */
  last_sent_angle?: { angle: string; at: number; herLen: number };
}

export const EMPTY_MEMORY: Memory = {
  profile: "",
  stage: "",
  taboo: "",
  goal: "",
  name: "",
  age: "",
  mbti: "",
  zodiac: "",
  likes: "",
  met: "",
  schedule: "",
  soft_spots: "",
  promises: "",
  lessons: "",
  distill_summary: "",
  style_summary: "",
};

/** 把单人实测胜负表压成一句精炼摘要，供 L2、写手与教练直接消费。 */
export function summarizeStyleStats(stats?: Record<string, StyleStatEntry> | null): string {
  if (!stats || typeof stats !== "object") return "";
  const scored = Object.entries(stats)
    .map(([angle, st]) => ({
      angle,
      wins: Number(st?.wins || 0),
      losses: Number(st?.losses || 0),
      net: Number(st?.wins || 0) - Number(st?.losses || 0),
      total: Number(st?.wins || 0) + Number(st?.losses || 0),
    }))
    .filter((x) => x.total >= 1);
  if (!scored.length) return "";
  const best = scored.filter((x) => x.net >= 1).sort((a, b) => b.net - a.net || b.wins - a.wins).slice(0, 2);
  const weak = scored.filter((x) => x.net <= -1).sort((a, b) => a.net - b.net || b.losses - a.losses).slice(0, 2);
  const bits: string[] = [];
  if (best.length) bits.push(`最吃${best.map((x) => `${x.angle}(+${x.net})`).join("、")}`);
  if (weak.length) bits.push(`慎用${weak.map((x) => `${x.angle}(${x.net})`).join("、")}`);
  return bits.join("；");
}

export function loadToken(): string {
  try {
    return localStorage.getItem(KEY) ?? "";
  } catch {
    return "";
  }
}

export function saveToken(token: string): void {
  try {
    if (token) localStorage.setItem(KEY, token);
    else localStorage.removeItem(KEY);
  } catch {
    /* 隐私模式下可能写不了，不影响本次会话 */
  }
}

/* ---------------------------------------------------------------- 关系档案 */

type MemoryMap = Record<string, Memory>;

function readMemories(): MemoryMap {
  const obj = kvRead<unknown>(MEM_KEY, null) ?? readLegacy(MEM_KEY) ?? {};
  return obj && typeof obj === "object" ? (obj as MemoryMap) : {};
}

function writeMemories(map: MemoryMap): void {
  // 和会话记录同一个后端：以前它单独躺在 localStorage 里，
  // 清缓存后记录还在、档案全丢，用户看到的是「什么都没了」。
  kvWrite(MEM_KEY, map);
}

export function loadMemory(conv: string): Memory {
  const got = readMemories()[conv];
  return got ? { ...EMPTY_MEMORY, ...got } : { ...EMPTY_MEMORY };
}

export function saveMemory(conv: string, mem: Memory): void {
  const all = readMemories();
  const t = (v?: string) => (v ?? "").trim();
  const cleanStats = mem.style_stats && Object.keys(mem.style_stats).length ? mem.style_stats : undefined;
  const computedSummary = cleanStats ? summarizeStyleStats(cleanStats) : t(mem.style_summary);
  const clean: Memory = {
    profile: t(mem.profile),
    stage: t(mem.stage),
    taboo: t(mem.taboo),
    goal: t(mem.goal),
    name: t(mem.name),
    age: t(mem.age),
    mbti: t(mem.mbti),
    zodiac: t(mem.zodiac),
    likes: t(mem.likes),
    met: t(mem.met),
    schedule: t(mem.schedule),
    soft_spots: t(mem.soft_spots),
    promises: t(mem.promises),
    lessons: t(mem.lessons),
    distill_summary: t(mem.distill_summary),
    style_summary: computedSummary,
    ...(cleanStats ? { style_stats: cleanStats } : {}),
    ...(mem.last_sent_angle ? { last_sent_angle: mem.last_sent_angle } : {}),
    ...(mem.distilled_at ? { distilled_at: mem.distilled_at } : {}),
    ...(typeof mem.distilled_count === "number" ? { distilled_count: mem.distilled_count } : {}),
  };
  const empty =
    !cleanStats &&
    !clean.last_sent_angle &&
    [
      clean.profile, clean.stage, clean.taboo, clean.goal, clean.name, clean.age,
      clean.mbti, clean.zodiac, clean.likes, clean.met,
      clean.schedule, clean.soft_spots, clean.promises, clean.lessons, clean.distill_summary,
    ].every((v) => !v);
  if (empty) delete all[conv];
  else all[conv] = clean;
  writeMemories(all);
}

/** 记住用户刚发出/复制的话术风格，等她下一句回复进来时自动计算对她的真实效果。 */
export function markSentStyleAngle(conv: string, angle: string, prevHerLen = 0): void {
  const cleanAngle = angle.trim().slice(0, 16);
  if (!conv || !cleanAngle) return;
  const cur = loadMemory(conv);
  saveMemory(conv, {
    ...cur,
    last_sent_angle: { angle: cleanAngle, at: Date.now(), herLen: prevHerLen },
  });
}

/** 根据她下一句的真实反应（字数增长 / 温度 / 吸引 / 走势）自动更新对她的单人风格胜负表。 */
export function recordStyleReaction(
  conv: string,
  reaction: { herLen: number; temp?: string | null; attract?: string | null; trend?: string | null; intent?: string | null },
): Memory | null {
  const cur = loadMemory(conv);
  const pending = cur.last_sent_angle;
  if (!pending || !pending.angle) return null;
  // 超过 48 小时不再把她的下一句归因到旧回复
  if (Date.now() - pending.at > 48 * 3600_000) {
    saveMemory(conv, { ...cur, last_sent_angle: undefined });
    return null;
  }
  let score = 0;
  if (reaction.temp === "热") score += 1;
  if (reaction.attract === "高") score += 1;
  if (reaction.trend === "持续升温" || reaction.trend === "触底反弹") score += 1;
  if (reaction.herLen >= Math.max(12, pending.herLen + 4)) score += 1;
  if (reaction.temp === "凉" || reaction.trend === "突然转冷" || reaction.intent === "冷淡敷衍") score -= 2;
  if (reaction.intent === "明确拒联") score -= 3;
  const stats: Record<string, StyleStatEntry> = { ...(cur.style_stats ?? {}) };
  if (score !== 0) {
    const prev = stats[pending.angle] ?? { wins: 0, losses: 0 };
    stats[pending.angle] = {
      wins: prev.wins + (score > 0 ? 1 : 0),
      losses: prev.losses + (score < 0 ? 1 : 0),
    };
  }
  const updated: Memory = {
    ...cur,
    style_stats: stats,
    style_summary: summarizeStyleStats(stats),
    last_sent_angle: undefined,
  };
  saveMemory(conv, updated);
  return updated;
}

export function renameMemory(from: string, to: string): void {
  const all = readMemories();
  if (all[from]) {
    all[to] = all[from];
    delete all[from];
    writeMemories(all);
  }
}

export function deleteMemory(conv: string): void {
  const all = readMemories();
  delete all[conv];
  writeMemories(all);
}

export function hasMemory(conv: string): boolean {
  const m = readMemories()[conv];
  return !!m && !!(m.profile || m.stage || m.taboo);
}

/** 导出全部本地记忆，配合「导出我的数据」一起给用户。 */
export function allMemories(): MemoryMap {
  return readMemories();
}

/* -------------------------------------------------------------- 本地会话名 */

/**
 * 只在本地记「这个浏览器新建过哪些还没说过话的会话」。
 * 说过话之后服务端就有了，列表以服务端为准。
 */
export function loadLocalConvs(): string[] {
  // 老数据可能在 localStorage 里：localstore 的 hydrate 会一次性搬走
  const arr = kvRead<unknown>(CONV_KEY, null) ?? readLegacy(CONV_KEY);
  if (!Array.isArray(arr)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const x of arr) {
    if (typeof x !== "string" || !x || seen.has(x)) continue;
    seen.add(x);
    out.push(x);
  }
  return out;
}

function readLegacy(key: string): unknown {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export function saveLocalConvs(names: string[]): void {
  const unique = Array.from(new Set(names.filter((x) => typeof x === "string" && x.trim().length > 0)));
  kvWrite(CONV_KEY, unique.slice(-50));
}

/** 复制失败时把文字选中，至少让用户能按 Ctrl+C —— 比只弹一句「失败了」有用。 */
function selectTextOf(text: string): void {
  try {
    const range = document.createRange();
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    let node: Node | null = null;
    while ((node = walker.nextNode())) {
      if ((node.textContent || "").includes(text.slice(0, 12))) {
        range.selectNodeContents(node);
        const sel = window.getSelection();
        sel?.removeAllRanges();
        sel?.addRange(range);
        return;
      }
    }
  } catch {
    /* 选区失败无所谓 */
  }
}

export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // 非 https 下剪贴板 API 常被禁用，退回 execCommand
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try {
      ok = document.execCommand("copy");
    } catch {
      ok = false;
    }
    ta.remove();
    if (!ok) selectTextOf(text);
    return ok;
  }
}

/* ---------------------------------------------------------------- 主题 */

export type Theme = "system" | "light" | "dark";

export function loadTheme(): Theme {
  try {
    const v = localStorage.getItem(THEME_KEY);
    if (v === "light" || v === "dark" || v === "system") return v;
    // 默认深色：这一版走 Codex 的终端感 + 液态玻璃，
    // 玻璃在深色底上才有层次。浅色仍可切（顶栏 ◐）。
    return "dark";
  } catch {
    return "light";
  }
}

export function saveTheme(theme: Theme): void {
  try {
    if (theme === "system") localStorage.removeItem(THEME_KEY);
    else localStorage.setItem(THEME_KEY, theme);
  } catch {
    /* 同上 */
  }
}
