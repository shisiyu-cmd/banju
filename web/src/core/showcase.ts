// 展示面门槛：网聊能不能推进，先看「她为什么要跟你聊」。
//
// 出处（Mikey 网聊核心）：展示面是网聊的前提 —— 没有生活可看，就没有「我们」这一步；
// 但也不能全是物，得有人、有场景。这里不抓她的照片、不上传任何图，
// 只让用户把「我主页上有什么」写成几条，本地打分，判断该不该往下推。
//
// 纯函数 + localStorage，可离线、可回归。

export type Facet = "工作" | "爱好" | "运动" | "旅行" | "朋友" | "宠物" | "吃的" | "作品";

export interface Showcase {
  count: number;
  facets: Facet[];
  missing: Facet[];
  /** 是否有你本人在场景里（不是怼脸自拍） */
  hasSelf: boolean;
  /** 和她提过的兴趣有没有重合 */
  matchHer: boolean;
  score: number;
  verdict: "够用" | "偏薄" | "太薄";
  advice: string;
}

const LEX: Array<{ facet: Facet; words: string[] }> = [
  { facet: "工作", words: ["工位", "加班", "开会", "项目", "电脑", "写代码", "上班", "公司", "出差", "证书"] },
  { facet: "爱好", words: ["吉他", "书", "画画", "乐器", "摄影", "手工", "烘焙", "咖啡", "电影", "音乐", "游戏", "展", "唱片", "相机"] },
  { facet: "运动", words: ["跑步", "健身", "球", "游泳", "爬山", "骑行", "滑板", "徒步", "拳", "瑜伽"] },
  { facet: "旅行", words: ["旅行", "海边", "露营", "机票", "古城", "雪山", "自驾", "岛"] },
  { facet: "朋友", words: ["朋友", "合照", "聚会", "兄弟", "同学", "一群人", "生日"] },
  { facet: "宠物", words: ["猫", "狗", "宠物", "仓鼠", "鱼缸"] },
  { facet: "吃的", words: ["做饭", "火锅", "面", "菜", "烧烤", "早茶", "酒", "甜点"] },
  { facet: "作品", words: ["作品", "成品", "做完", "拍的", "写的", "画的", "剪的", "搭的"] },
];

const SELF_WORDS = ["我", "自拍", "出镜", "合影", "背影", "侧脸"];
const KEY = "mrw_showcase_v1";
const CAP = 20;
const MAX_LEN = 60;

export function facetsOf(items: string[]): Facet[] {
  const out: Facet[] = [];
  for (const raw of items) {
    const t = String(raw ?? "");
    for (const rule of LEX) {
      if (out.includes(rule.facet)) continue;
      if (rule.words.some((w) => t.includes(w))) out.push(rule.facet);
    }
  }
  return out;
}

function baseByCount(n: number): number {
  if (n <= 0) return 0;
  if (n <= 2) return 25;
  if (n <= 5) return 50;
  if (n <= 9) return 70;
  return 80;
}

export function showcaseOf(items: string[], likes = ""): Showcase {
  const list = items.map((x) => String(x ?? "").trim()).filter(Boolean);
  const facets = facetsOf(list);
  const all: Facet[] = LEX.map((r) => r.facet);
  const missing = all.filter((f) => !facets.includes(f));
  const hasSelf = list.some((t) => SELF_WORDS.some((w) => t.includes(w)));
  const herKey = String(likes ?? "");
  const matchHer = !!herKey && facets.some((f) => herKey.includes(f));

  let score = baseByCount(list.length) + Math.min(20, facets.length * 4);
  if (hasSelf) score += 8;
  if (matchHer) score += 8;
  score = Math.max(0, Math.min(100, score));

  const verdict: Showcase["verdict"] = score >= 70 ? "够用" : score >= 45 ? "偏薄" : "太薄";
  let advice: string;
  if (!list.length) {
    // 没填是我们的信息缺口，不是他的问题：不下结论，也不催他。
    advice = "还没填：写两三条你主页上真有的东西，我才好判断这道门槛够不够。";
  } else if (verdict === "太薄") {
    advice = "先把主页补齐再谈推进：她愿意跟你聊的前提，是你看起来有生活。先补运动、朋友、一件正在做的东西。";
  } else if (verdict === "偏薄") {
    advice = missing.length
      ? `还差 ${missing.slice(0, 3).join(" / ")}：补两三条就够，不用一次补齐。`
      : "素材数量还少：再补两三条，别只发物。";
  } else if (!hasSelf) {
    advice = "全是物、没有人：补一张你在场景里的照片（让别人拍，不要怼脸自拍）。";
  } else if (matchHer) {
    advice = "够用了，而且和她提过的兴趣有重合：把它用进对话——发一条，不配文。";
  } else {
    advice = "够用了：现在缺的不是素材，是把它用进对话（发一条，不配解释）。";
  }
  return { count: list.length, facets, missing, hasSelf, matchHer, score, verdict, advice };
}

export function loadShowcase(): string[] {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return [];
    const got = JSON.parse(raw);
    if (!Array.isArray(got)) return [];
    return got.filter((x): x is string => typeof x === "string").slice(0, CAP);
  } catch {
    return [];
  }
}

export function saveShowcase(items: string[]): string[] {
  const clean = items
    .map((x) => String(x ?? "").trim().slice(0, MAX_LEN))
    .filter(Boolean)
    .slice(0, CAP);
  try {
    localStorage.setItem(KEY, JSON.stringify(clean));
  } catch {
    /* 存不下就算了：不阻塞使用 */
  }
  return clean;
}
