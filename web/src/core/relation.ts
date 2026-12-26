// 她的资料卡：每个会话一份，存在浏览器本地，随请求带给模型。
//
// 服务端只做格式化、不落库（见 server/fusion_web_context.py::memory_block）。
// 这里和那一段保持同一套标签，本地模式与服务端模式才说同样的话。

export interface Relation {
  profile: string;
  stage: string;
  taboo: string;
  name?: string;
  age?: string;
  mbti?: string;
  zodiac?: string;
  likes?: string;
  met?: string;
}

const CARD: [keyof Relation, string][] = [
  ["name", "名字"],
  ["age", "年龄"],
  ["mbti", "MBTI"],
  ["zodiac", "星座"],
  ["likes", "喜欢"],
  ["met", "怎么认识"],
];

const LONG: [keyof Relation, string][] = [
  ["profile", "她是谁"],
  ["stage", "现在到哪一步"],
  ["taboo", "不能碰"],
];

/** 空字段不写：写「不能碰：无」等于告诉模型这里没有雷区。 */
export function relBlock(rel?: Relation | null): string {
  if (!rel) return "";
  const card: string[] = [];
  for (const [k, label] of CARD) {
    const v = String(rel[k] ?? "").trim();
    if (v) card.push(`${label} ${v}`);
  }
  const lines: string[] = [];
  if (card.length) lines.push(`她的资料：${card.join("｜")}`);
  for (const [k, label] of LONG) {
    const v = String(rel[k] ?? "").trim();
    if (v) lines.push(`${label}：${v}`);
  }
  return lines.join("\n");
}
