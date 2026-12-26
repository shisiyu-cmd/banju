// 洞察层的空壳版本（远程构建用，见 vite.config.ts 的 ./insight alias）。
//
// 真身在 core/insight.ts：它把判断结果翻成「她其实在说什么」「这一步该干什么」
// 「千万别这么回」「还缺什么信息」——这套潜台词判定表是产品最值钱的一块 know-how，
// 打包进客户端就等于公开。所以远程构建里本地一律不算：服务端 /api/analyze 已经算好
// 随响应下发（RemotePrep.insight），本地这个函数只是给「老记录 / 没有服务端」兜底，
// 一律返回 null，卡片就不显示那几行，而不是在浏览器里重算一遍。
//
// 类型与真身保持一致：上层代码两边通用，只有实现不同。

export interface AvoidItem {
  text: string;
  why: string;
}

export interface Insight {
  subtext: string;
  kind: string;
  move: string;
  avoid: AvoidItem[];
  ask: string | null;
  askOptions: string[];
}

export interface InsightInput {
  text: string;
  analysis: unknown;
  context?: string[] | null;
  routed?: { intent?: string | null } | null;
  mem?: { stage?: string | null; taboo?: string | null; count?: number } | null;
  refused?: boolean;
}

/** 本地不算：这一层只在服务端算，结果随 /api/analyze 下发。
 *  返回空结构（字段全空）而不是 null：上层照常渲染，只是这几行不出现。 */
export function insightOf(_input: InsightInput): Insight {
  return { subtext: "", kind: "", move: "", avoid: [], ask: null, askOptions: [] };
}
