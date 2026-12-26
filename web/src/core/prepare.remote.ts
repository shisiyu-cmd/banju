// 远程构建里的空壳（vite.config.ts 在 MRW_REMOTE=1 时把 `./core/prepare`
// 指到这里）：判断链（judge / route / policy / signals / persona / steps /
// timeline / refusalCause…）整段留在服务端，客户端一行不留。
//
// 为什么：这些文件打包进 `localmode-*.js` 就等于把「怎么判断一句话」公开，
// 语料和提示词搬走之后，这是最后一块真正的家底。
//
// 代价写在这里：断网时不再有本地判断 —— 调用方（localmode.ts）在远程构建里
// 会先看 RULES_LOCAL，直接给「连不上服务端」的提示，不会走到这个函数。
// 这里的 throw 只是兜底，正常路径不该触发。

/* eslint-disable @typescript-eslint/no-explicit-any */
export interface Prepared {
  analysis: any;
  routed: any;
  selected: any;
  forModel: any;
  client: any;
  kHits: any;
}

export interface PrepareInput {
  text: string;
  context?: string[];
  facts?: unknown;
  memory?: Record<string, unknown> | null;
  withKnowledge?: boolean;
  [key: string]: unknown;
}

export function prepare(_input: PrepareInput): Prepared {
  throw new Error("这个版本的判断在服务端，连不上就用不了（联网再试一次）");
}
