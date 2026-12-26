/**
 * 云端账号（邮箱登录）的客户端封装。
 *
 * 为什么单独一份：产品跑在 Cloudflare Pages（静态），
 * 账号接口在 Worker 上（有 D1 / 有邮件）。两边不同源，
 * 所以这里统一管「接口地址从哪来」和「登录态存在哪」。
 */

import { apiBase } from "./core/remote";

export interface Account {
  email: string;
  code: string; // 账号码 bj_xxx，转发时当令牌用
  session: string;
  plan: string;
  quota: number;
  /** 到期时间（秒）。0 或不填 = 不限。后台改过天数后靠刷新拿到 */
  expires_at?: number;
  /** 今天已用几次（同样靠刷新拿，不在登录那一刻定格） */
  used_today?: number;
}

const KEY = "mrw_account_v1";
const AUTH_BASE_KEY = "mrw_auth_base";

/** 账号接口的根地址 */
export function authBase(): string {
  try {
    const custom = localStorage.getItem(AUTH_BASE_KEY);
    if (custom) return custom.replace(/\/+$/, "");
    const host = location.hostname;
    // 本地 / 桌面端（127.0.0.1 / localhost）
    if (host === "127.0.0.1" || host === "localhost") {
      // 桌面客户端打包时注入了 https://banju.example.com，把账号/会员接口一并走同域 /relay
      const remote = apiBase();
      if (remote && /^https:\/\//i.test(remote)) return remote.replace(/\/+$/, "") + "/relay";
      return location.origin;
    }
    // 生产站点（banju.example.com / www.banju.example.com / *.pages.dev）：统一走同源 Pages 反代 /relay
    return location.origin + "/relay";
  } catch {
    return "";
  }
}

export function loadAccount(): Account | null {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return null;
    const a = JSON.parse(raw) as Account;
    return a?.code ? a : null;
  } catch {
    return null;
  }
}

export function saveAccount(a: Account | null): void {
  try {
    if (a) localStorage.setItem(KEY, JSON.stringify(a));
    else localStorage.removeItem(KEY);
  } catch {
    /* 存不下就算了 */
  }
}

async function call<T>(path: string, body?: unknown, session?: string): Promise<T> {
  const res = await fetch(authBase() + path, {
    method: body ? "POST" : "GET",
    cache: "no-store",
    headers: {
      ...(body ? { "Content-Type": "application/json" } : {}),
      ...(session ? { authorization: `Bearer ${session}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(data?.error || `请求失败（${res.status}）`);
  return data;
}

/** 后端公开配置（Turnstile site key 之类）。拿不到就返回空对象，不影响登录注册。 */
let _cfg: { turnstile_site_key?: string; version?: string } | null = null;
export async function getConfig(): Promise<{ turnstile_site_key?: string; version?: string }> {
  if (_cfg) return _cfg;
  try {
    const res = await fetch(`${authBase()}/api/config`);
    _cfg = (await res.json()) as { turnstile_site_key?: string; version?: string };
  } catch {
    _cfg = {};
  }
  return _cfg;
}

export async function login(email: string, password: string): Promise<Account> {
  const d = await call<{
    ok: boolean;
    session: string;
    email: string;
    code: string;
    plan: string;
    quota_daily: number;
    used_today?: number;
    expires_at?: number;
  }>("/api/auth/login", { email, password });

  return {
    email: d.email,
    code: d.code,
    session: d.session,
    plan: d.plan,
    quota: d.quota_daily,
    used_today: typeof d.used_today === "number" ? d.used_today : undefined,
    expires_at: typeof d.expires_at === "number" ? d.expires_at : undefined,
  };
}

/** 注册第一步：给邮箱发验证码 */
export async function requestCode(
  email: string,
  turnstile?: string,
): Promise<{ ok: boolean; mail_sent: boolean; ttl: number }> {
  return call("/api/auth/code", { email, ...(turnstile ? { turnstile } : {}) });
}

/** 注册第二步：验证码换 ticket（一次性，15 分钟） */
export async function verifyCode(
  email: string,
  code: string,
): Promise<{ ok: boolean; ticket: string; expires_in: number }> {
  return call("/api/auth/code/verify", { email, code });
}

/** 邀请码能不能用（不消耗）：注册页输入完先问一句，别让人白填一遍密码 */
export interface InviteInfo {
  ok: boolean;
  valid: boolean;
  quota_daily: number;
  days: number;
  uses_left: number;
}

export async function checkInvite(code: string): Promise<InviteInfo> {
  return call<InviteInfo>("/api/auth/invite", { code });
}

/** 注册第三步：凭 ticket 设密码建号；有邀请码时可以不走 ticket */
export async function register(
  email: string,
  password: string,
  ticket?: string,
  invite?: string,
): Promise<Account> {
  const body: Record<string, string> = { email, password };
  if (invite) body.invite = invite;
  else if (ticket) body.ticket = ticket;
  const d = await call<{
    ok: boolean;
    session: string;
    email: string;
    code: string;
    plan: string;
    quota_daily: number;
  }>("/api/auth/register", body);
  return {
    email: d.email,
    code: d.code,
    session: d.session,
    plan: d.plan,
    quota: d.quota_daily,
  };
}

export async function forgot(email: string): Promise<{ mail_sent: boolean; reset_url?: string }> {
  return call("/api/auth/forgot", { email });
}

export async function resetPassword(token: string, password: string): Promise<void> {
  await call("/api/auth/reset", { token, password });
}

export async function refresh(a: Account): Promise<Account> {
  // 套餐和额度是会变的（后台加次数、加天数、换套餐、续费），
  // 所以每次都要问服务端，不能拿登录那一刻的快照糊弄用户。
  //
  // 先走 /api/me：只要账号码，不依赖 session —— session 过期、或者
  // 这台设备只填了账号码也能读到真实额度。
  try {
    const res = await fetch(`${authBase()}/api/me`, {
      cache: "no-store",
      headers: { "x-banju-token": a.code },
    });
    if (res.ok) {
      const d = (await res.json()) as {
        plan?: string;
        quota_daily?: number;
        used?: number;
        expires_at?: number;
      };
      return {
        ...a,
        plan: d.plan || a.plan,
        quota: Number(d.quota_daily) || a.quota,
        used_today: Number(d.used) || 0,
        expires_at: Number(d.expires_at) || 0,
      };
    }
  } catch {
    /* 网络不通就退回 session 那条路 */
  }

  const d = await call<{
    email: string;
    code: string;
    plan: string;
    quota_daily: number;
    used_today?: number;
    expires_at?: number;
  }>("/api/auth/me", undefined, a.session);
  return {
    ...a,
    email: d.email,
    code: d.code,
    plan: d.plan,
    quota: d.quota_daily,
    used_today: Number(d.used_today) || 0,
    expires_at: Number(d.expires_at) || 0,
  };
}

export async function logout(a: Account): Promise<void> {
  try {
    await call("/api/auth/logout", {}, a.session);
  } catch {
    /* 网络失败也让本地退出 */
  }
}
