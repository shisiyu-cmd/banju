// 远程构建里的空壳（vite.config.ts 在 MRW_REMOTE=1 时把 `./core/render`
// 指到这里）：四段判断的文案由服务端 `/api/analyze` 的 `blocks` 直接下发，
// 客户端不再自己拼「回不回 / 判断 / 怎么回 / 下一步」。
//
// 这里保留同名的导出面，让类型与调用点不用改；函数本体返回空，
// 正常路径不该走到（localmode.ts 在远程构建里用的是服务端 blocks）。

/* eslint-disable @typescript-eslint/no-explicit-any */
export interface KEvidence {
  [key: string]: unknown;
}

export interface GateLike {
  [key: string]: unknown;
}

export interface Block {
  name: string;
  body: string;
}

export interface GenLike {
  [key: string]: unknown;
}

export const HARD_CAP = 30;

export function hardRules(_cap: number = HARD_CAP, _suggest?: number): string {
  return "";
}

export const HARD_RULES = "";

export function nextStep(..._args: any[]): string {
  return "";
}

export function judgmentBlock(..._args: any[]): Block {
  return { name: "判断", body: "" };
}

export function assemble(..._args: any[]): { output: string; blocks: Block[] } {
  return { output: "", blocks: [] };
}

export function gateSummary(_gate: GateLike | null | undefined): string {
  return "";
}
