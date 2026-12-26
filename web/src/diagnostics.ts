// 最小可用的错误观测：记下最近发生的异常，用户可以在设置里导出。
//
// 为什么需要
// ----------
// App 装到手机上之后，崩了、模型调不通、白屏 —— 开发者什么都看不到。
// 完整方案要接第三方（Sentry 之类），但先把「最近发生了什么」留住，
// 用户反馈时能贴一段，就已经解决八成问题。
//
// 设计约束：
//   - 只存**错误摘要**，不存聊天内容（隐私）
//   - 环形缓冲，最多 50 条，存 IndexedDB
//   - 永不抛错：观测本身不能把应用搞崩

import { idbGet, idbSet } from "./idb";

export interface ErrEntry {
  at: number;
  kind: string;      // "error" / "rejection" / "model" / "storage" / "manual"
  message: string;
  stack?: string;
  ctx?: string;
}

const KEY = "diag_errors";
const MAX = 50;

let cache: ErrEntry[] = [];
let loaded = false;

/** 截断长文本，别让一条堆栈撑爆存储。 */
function clip(s: unknown, n = 400): string {
  const t = String(s ?? "");
  return t.length > n ? t.slice(0, n) + "…" : t;
}

export async function loadErrors(): Promise<ErrEntry[]> {
  if (loaded) return cache;
  const v = await idbGet<ErrEntry[]>(KEY);
  cache = Array.isArray(v) ? v : [];
  loaded = true;
  return cache;
}

export async function record(kind: string, error: unknown, ctx?: string): Promise<void> {
  try {
    await loadErrors();
    const e = error as { message?: string; stack?: string } | string;
    const entry: ErrEntry = {
      at: Date.now(),
      kind,
      message: clip(typeof e === "string" ? e : e?.message ?? e),
      stack: clip(typeof e === "string" ? "" : e?.stack ?? "", 800),
      ctx: ctx ? clip(ctx, 120) : undefined,
    };
    cache = [...cache, entry].slice(-MAX);
    await idbSet(KEY, cache);
  } catch {
    /* 观测失败就失败，绝不外抛 */
  }
}

export async function clearErrors(): Promise<void> {
  cache = [];
  loaded = true;
  await idbSet(KEY, cache);
}

/** 导出成一段可以直接贴给人看的文本。 */
export async function exportDiagnostics(): Promise<string> {
  const rows = await loadErrors();
  const head = [
    `半句 诊断信息  ${new Date().toISOString()}`,
    `ua: ${navigator.userAgent}`,
    `错误条数: ${rows.length}`,
    "",
  ];
  const body = rows.map(
    (r) =>
      `[${new Date(r.at).toISOString()}] ${r.kind}${r.ctx ? " (" + r.ctx + ")" : ""}\n` +
      `  ${r.message}` +
      (r.stack ? `\n${r.stack.split("\n").slice(0, 4).join("\n")}` : ""),
  );
  return head.concat(body).join("\n");
}

/** 装上全局错误捕获（应用启动时调一次）。 */
export function installHandlers(): void {
  if (typeof window === "undefined") return;
  window.addEventListener("error", (e) => {
    void record("error", e.error ?? e.message);
  });
  window.addEventListener("unhandledrejection", (e) => {
    void record("rejection", e.reason);
  });
}
