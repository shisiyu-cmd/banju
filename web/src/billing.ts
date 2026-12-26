/**
 * 会员 / 充值：套餐、下单、查单、兑换码。
 *
 * 接口都在 Worker 上（authBase），登录态沿用 account.session。
 */

import { authBase, loadAccount } from "./account";

export interface Plan {
  id: string;
  name: string;
  days: number;
  price: number;
  quota: number;
  badge: string;
}

export interface PayInfo {
  qr: string;
  text: string;
}

export interface PlansResp {
  free: { plan: string; quota_daily: number };
  plans: Plan[];
  pay: PayInfo;
}

export interface OrderResp {
  ok: true;
  order_no: string;
  plan: string;
  plan_name: string;
  amount: number;
  days: number;
  quota_daily: number;
  pay: PayInfo;
}

async function call<T>(path: string, body?: unknown): Promise<T> {
  const a = loadAccount();
  const res = await fetch(authBase() + path, {
    method: body ? "POST" : "GET",
    headers: {
      ...(body ? { "Content-Type": "application/json" } : {}),
      ...(a?.session ? { authorization: `Bearer ${a.session}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(data?.error || `请求失败（${res.status}）`);
  return data;
}

export function fetchPlans(): Promise<PlansResp> {
  return call<PlansResp>("/api/plans");
}

export function createOrder(plan: string): Promise<OrderResp> {
  return call<OrderResp>("/api/order", { plan });
}

export function checkOrder(no: string): Promise<{ order_no: string; status: string; plan: string; amount: number }> {
  return call(`/api/order?no=${encodeURIComponent(no)}`);
}

export function redeemCode(code: string): Promise<{ ok: true; plan: string; quota_daily: number; expires_at: number }> {
  return call("/api/redeem", { code });
}
