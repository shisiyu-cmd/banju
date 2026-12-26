// 远程构建用的空壳（vite alias：`./rulebook` → 这个文件）。
//
// 形状和 rulebook.ts 一模一样，但规则文本全是空串：客户端包里不留一个字。
// 真正下发的是服务端 `/api/analyze` 响应里的 `prompt: { system, alt, multi }`，
// 由 worker 按照请求带上来的人档案拼好再给前端（见 worker/src/index.ts）。
//
// 好处：有人下载一个 js 也拿不到这套提示词，得先有账号、走额度、一次一次问。
// 代价：断网（连服务端都问不到）时写不了话术 —— 判断照样在浏览器里算。

export type Goal = "chat" | "wechat" | "meet" | "warm" | "repair";

export const GOAL_LABEL: Record<Goal, string> = {
  chat: "先聊着",
  wechat: "要到微信",
  meet: "约见面",
  warm: "升温暧昧",
  repair: "修复关系",
};

export const GOAL_LIST: Goal[] = ["chat", "wechat", "meet", "warm", "repair"];

export interface ProfileCtx {
  city?: string | null;
  school?: string | null;
  goal?: Goal | "" | null;
  wechat?: "yes" | "no" | "" | null;
  met?: "yes" | "no" | "" | null;
  herName?: string | null;
  herCity?: string | null;
  herStage?: string | null;
  cityNote?: string | null;
}

export const SYSTEM_RULES = "";

/** 兼容老调用点（prompts.ts 里还有 `SYSTEM` 这个名字在用）。 */
export const SYSTEM = "";

export const SYSTEM_ALT = "";

export const SYSTEM_MULTI = "";

export function personalLines(_ctx: ProfileCtx = {}): string[] {
  return [];
}

export function profilePrefix(_ctx: ProfileCtx = {}): string {
  return "";
}

export function buildSystem(_ctx: ProfileCtx = {}): string {
  return "";
}

/** 规则文本是否在本地：远程构建里是 false，写话术前必须有服务端下发的 prompt。 */
export const RULES_LOCAL = false;
