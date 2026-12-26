// 远程引擎客户端：判断、检索、渲染都在服务端（CF Worker）跑完，
// 浏览器只负责把四段文本画出来。
//
// 为什么要这一步：语料（688 条原则 / 1280 条做法 / 例句库）打包进前端，
// 任何人下载 `assets/localmode-*.js` 就能整段抠走。搬到服务端之后，
// 前端只剩一个渲染器 —— 这也是「前后端隔离」里最值钱的一半。
//
// 规矩：
//   1. 没配地址就完全不发请求（老用户离线照旧）；
//   2. 请求失败（断网、5xx、超时）一律返回 null，由调用方退回本地引擎，
//      绝不把「今天不能用了」变成用户看到的东西；
//   3. 带 `now`（毫秒）：服务端按这条消息的时间算间隔和时机，不吃墙钟。
import { record as recordErr } from "../diagnostics";
import { turnstileToken } from "./turnstile";

export interface RemotePrep {
  analysis: Record<string, unknown>;
  routed: Record<string, unknown>;
  selected: Record<string, unknown>;
  forModel: Record<string, unknown>;
  /** 服务端配了模型就顺手写好话术，没配就是空数组，由浏览器本地生成 */
  scripts: string[];
  /** 四段判断的现成文案（远程构建里客户端不再自己拼，直接用这份） */
  blocks?: { name: string; body: string }[];
  output?: string;
  /** 她其实在说什么 / 这一步该干什么 / 千万别这么回（服务端算好的） */
  insight?: Record<string, unknown> | null;
  version: string;
  /** 服务端拼好的系统提示词（客户端远程构建不带规则原文，靠这个写话术） */
  prompt?: { system: string; alt?: string; multi?: string } | null;
  ms: number;
}

const KEY_BASE = "mrw_api_base";

/** 构建期注入（见 `web/vite.config.ts` 的 define）。 */
declare const __MRW_API_BASE__: string;
declare const __MRW_SAME_ORIGIN__: boolean | undefined;

/** 服务端地址：用户在设置里填过就用它，构建时注入过就用它，否则同源 `/api`。 */
export function apiBase(): string | null {
  try {
    const set = localStorage.getItem(KEY_BASE);
    if (set !== null) {
      const v = set.trim().replace(/\/+$/, "");
      return v === "off" ? null : v;
    }
  } catch {
    /* 隐私模式下 localStorage 会抛，当作没配 */
  }
  const built = String(__MRW_API_BASE__ ?? "").trim().replace(/\/+$/, "");
  if (built) return built;
  // 同源构建：站点和 Worker 不同域，但 Pages Functions 在 /api 后面转 —— 打自己的域名最稳
  if (__MRW_SAME_ORIGIN__ === true) return location.origin;
  // 默认不联网：站点是纯静态托管，凭空打 /api 只会得到 404。
  return null;
}

export function setApiBase(base: string): void {
  try {
    localStorage.setItem(KEY_BASE, base.trim());
  } catch {
    /* 存不了就算了，下次还是老地址 */
  }
}

function deviceId(): string {
  const KEY = "mrw_device_id";
  try {
    const cur = localStorage.getItem(KEY);
    if (cur) return cur;
    const id = `d_${Math.random().toString(36).slice(2, 10)}${Date.now().toString(36)}`;
    localStorage.setItem(KEY, id);
    return id;
  } catch {
    return "anon";
  }
}

export interface RemoteInput {
  accountToken?: string;
  conv?: string;
  text: string;
  ctx: string[];
  profile?: Record<string, unknown> | null;
  /** 我是谁（城市/学校/目标/加没加微信）：服务端据此拼系统提示词 */
  me?: Record<string, unknown> | null;
  /** 毫秒 */
  now?: number | null;
  timeoutMs?: number;
}

/** 服务端说「额度用完，验证一下还能续」时，界面需要知道。 */
export interface RemoteQuota {
  used: number | null;
  free: number;
  left: number | null;
}

export const NEED_CAPTCHA = "need_captcha";

/** 远程调用的结果分类：只有「网络/服务端故障、或压根没配地址」才允许退回本地。 */
export type RemoteOutcome =
  | { ok: true; prep: RemotePrep }
  | {
      ok: false;
      reason: "no_base" | "network" | "server" | "quota" | "captcha";
      /** 额度类失败时带出数字，给界面明示「还剩几次」 */
      quota?: RemoteQuota;
    };

/** 打一次 `/api/analyze`。失败不再静默返回 null——调用方要按原因决定
 * 能不能退回本地：额度/验证码失败退回本地等于绕过额度，必须拦在界面上。 */
export async function remotePrep(input: RemoteInput): Promise<RemoteOutcome> {
  const first = await call(input, null);
  if (first.kind === "ok") return { ok: true, prep: first.value };
  // 额度用完不是故障：过一次人机验证再试一次，让真人能接着用。
  if (first.kind === "captcha") {
    const token = await turnstileToken();
    if (!token) {
      return { ok: false, reason: "captcha", quota: first.quota };
    }
    const second = await call(input, token);
    if (second.kind === "ok") return { ok: true, prep: second.value };
    if (second.kind === "quota") return { ok: false, reason: "quota", quota: second.quota };
    return { ok: false, reason: "network" };
  }
  if (first.kind === "quota") return { ok: false, reason: "quota", quota: first.quota };
  if (first.kind === "server") return { ok: false, reason: "server" };
  if (first.kind === "no_base") return { ok: false, reason: "no_base" };
  return { ok: false, reason: "network" };
}

type CallResult =
  | { kind: "ok"; value: RemotePrep }
  | { kind: "captcha"; quota?: RemoteQuota }
  | { kind: "quota"; quota: RemoteQuota }
  | { kind: "server" }
  | { kind: "no_base" }
  | { kind: "fail" };

async function call(input: RemoteInput, token: string | null): Promise<CallResult> {
  const base = apiBase();
  if (!base) return { kind: "no_base" };
  const t0 = Date.now();
  const ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
  const timer = ctrl
    ? setTimeout(() => ctrl.abort(), Math.max(1500, input.timeoutMs ?? 12000))
    : null;
  try {
    // 自定义分析地址只拿到限本机、限本站的缓存分区，不传账号码。
    const device = deviceId();
    const accountScope = input.accountToken && crypto.subtle
      ? Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",
          new TextEncoder().encode(JSON.stringify([base, device, input.accountToken])))),
        b => b.toString(16).padStart(2, "0")).join("")
      : undefined;
    const res = await fetch(`${base}/api/analyze`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-device": device },
      body: JSON.stringify({
        accountScope,
        ...(input.accountToken && !accountScope ? { cache: false } : {}),
        conv: input.conv,
        text: input.text,
        ctx: input.ctx.slice(-24),
        profile: input.profile ?? {},
        me: input.me ?? null,
        now: input.now ?? Date.now(),
        ...(token ? { token } : {}),
      }),
      signal: ctrl?.signal,
    });
    if (res.status === 403) {
      const info = (await res.json().catch(() => ({}))) as {
        need_captcha?: boolean;
        quota?: RemoteQuota;
      };
      if (info.need_captcha) return { kind: "captcha", quota: info.quota };
      recordErr("remote", "HTTP 403 人机验证被拒", base);
      return { kind: "fail" };
    }
    if (res.status === 429) {
      const info = (await res.json().catch(() => ({}))) as { quota?: RemoteQuota };
      return { kind: "quota", quota: info.quota ?? { used: null, free: 0, left: 0 } };
    }
    if (res.status >= 500) {
      recordErr("remote", `HTTP ${res.status}`, base);
      return { kind: "server" };
    }
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      recordErr("remote", `HTTP ${res.status} ${body.slice(0, 120)}`, base);
      return { kind: "fail" };
    }
    const data = (await res.json()) as {
      ok?: boolean;
      analysis?: Record<string, unknown>;
      routed?: Record<string, unknown>;
      selected?: Record<string, unknown>;
      scripts?: string[];
      blocks?: { name?: string; body?: string }[];
      output?: string;
      insight?: Record<string, unknown> | null;
      version?: string;
      prompt?: { system?: string; alt?: string; multi?: string } | null;
    };
    // 服务端做了响应瘦身：只保证 analysis + blocks 在；routed/selected 是
    // 精简版（本地生成还要读 intent/subtext/mentor），forModel 已不再下发。
    if (!data.ok || !data.analysis) return { kind: "fail" };
    return {
      kind: "ok",
      value: {
        analysis: data.analysis,
        routed: data.routed ?? { intent: null, subtext: null },
        selected: data.selected ?? {},
        forModel: {},
        scripts: Array.isArray(data.scripts) ? data.scripts.map(String) : [],
        blocks: Array.isArray(data.blocks)
          ? data.blocks
              .filter((b) => b && typeof b.name === "string" && typeof b.body === "string")
              .map((b) => ({ name: String(b.name), body: String(b.body) }))
          : [],
        output: typeof data.output === "string" ? data.output : "",
        insight: data.insight && typeof data.insight === "object" ? data.insight : null,
        prompt: data.prompt && typeof data.prompt.system === "string"
          ? { system: data.prompt.system, alt: data.prompt.alt, multi: data.prompt.multi }
          : null,
        version: String(data.version ?? ""),
        ms: Date.now() - t0,
      },
    };
  } catch (e) {
    recordErr("remote", String((e as Error)?.message ?? e), base);
    return { kind: "fail" };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** 配额：给界面显示「今天还剩几次」。没配地址或没开额度就返回 null。 */
export async function remoteQuota(): Promise<{ used: number | null; free: number; left: number | null } | null> {
  const base = apiBase();
  if (!base) return null;
  try {
    const res = await fetch(`${base}/api/quota?device=${encodeURIComponent(deviceId())}`);
    if (!res.ok) return null;
    const d = (await res.json()) as { ok?: boolean; used?: number | null; free?: number; left?: number | null };
    if (!d.ok) return null;
    return { used: d.used ?? null, free: Number(d.free ?? 0), left: d.left ?? null };
  } catch {
    return null;
  }
}
