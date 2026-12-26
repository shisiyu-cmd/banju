// 上报：把「准 / 不准 / 复制 / 换一批 / 问教练」发到服务端，用来算准率、
// 训练候选打分器、以后攒偏好对。
//
// 两条口径：
//   1. 一律 fire-and-forget —— 网络慢、被墙、服务端没部署这条路由，都不能
//      影响用户点按钮。失败就算了，不重试、不提示。
//   2. 默认不带原文。只有设置里那个「允许用我的匿名样本」勾上了，才把
//      她这句话一起发（服务端也只在这时才写 her 列）。

import { authBase } from "./account";
import { deviceId, loadCfg } from "./providercfg";
import { DEFAULT_SANITIZE, sanitizeLine } from "./core/contactImport";
import type { Turn } from "./types";

declare const __MRW_VERSION__: string | undefined;

const KEY = "mrw_privacy_v1";

export interface Privacy {
  /** 允许把原话当匿名样本发给服务端 */
  samples: boolean;
}

export function loadPrivacy(): Privacy {
  try {
    const raw = localStorage.getItem(KEY);
    const obj = raw ? (JSON.parse(raw) as Partial<Privacy>) : null;
    return { samples: obj?.samples === true };
  } catch {
    return { samples: false };
  }
}

export function savePrivacy(p: Privacy): void {
  try {
    localStorage.setItem(KEY, JSON.stringify({ samples: p.samples === true }));
  } catch {
    /* 隐私模式存不了就算了，下次再问 */
  }
}

export function samplesAllowed(): boolean {
  return loadPrivacy().samples;
}

export type ReportAction =
  | "verdict_up"
  | "verdict_down"
  | "verdict_clear"
  | "copy"
  | "retry"
  | "ask";

export interface ReportEvent {
  action: ReportAction;
  turn: Turn;
  conv?: string;
  /** 复制/选中的是第几条候选（0 起） */
  chosen?: number;
  /** 点「不准」时的可选原因标签（如：判断偏了 / 编造事实） */
  reason?: string;
}

/** 一轮的稳定标识：同一轮的多条反馈会归到一起。 */
function turnKey(turn: Turn, conv?: string): string {
  const her = turn.her || "";
  let h = 0;
  for (let i = 0; i < her.length; i++) h = (h * 31 + her.charCodeAt(i)) | 0;
  return `${conv || "-"}:${turn.ts || 0}:${(h >>> 0).toString(36)}`;
}

export function reportTurn(ev: ReportEvent): void {
  try {
    const { turn } = ev;
    if (!turn?.her) return;
    const cfg = loadCfg();
    const samples = samplesAllowed();
    const chosenMeta =
      Number.isInteger(ev.chosen) && ev.chosen !== undefined
        ? turn.generation?.scriptMeta?.[ev.chosen] ?? null
        : null;
    const body = {
      turn: turnKey(turn, ev.conv),
      action: ev.action,
      her: samples ? turn.her.slice(0, 800) : "",
      her_len: turn.her.length,
      analysis: turn.analysis ?? null,
      scripts: (turn.generation?.scripts ?? []).slice(0, 8),
      chosen: Number.isInteger(ev.chosen) ? ev.chosen : undefined,
      chosen_angle: chosenMeta?.angle ?? "",
      chosen_formula: chosenMeta?.move ?? "",
      reason: ev.reason ? ev.reason.slice(0, 60) : "",
      stage: turn.analysis?.stage?.stage ?? "",
      model: turn.generation?.provider ?? "",
      prompt_ver: String(typeof __MRW_VERSION__ === "string" ? __MRW_VERSION__ : ""),
      latency_ms: turn.elapsed_ms,
      samples,
    };
    const headers: Record<string, string> = {
      "content-type": "application/json",
      "x-banju-device": deviceId(),
    };
    const token = (cfg.relayToken || "").trim();
    if (token) headers["x-banju-token"] = token;

    void fetch(`${authBase()}/api/feedback`, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      keepalive: true,
    }).catch(() => {
      /* 上报失败不影响任何功能 */
    });

    // 若用户已在设置里主动开启「允许匿名贡献脱敏样本」，在点准/不准/复制时同步脱敏归档进样本池
    if (samples && (ev.action === "verdict_up" || ev.action === "verdict_down" || ev.action === "copy")) {
      void contributeTurnSample({
        turn,
        userVerdict: ev.action === "verdict_up" ? "up" : ev.action === "verdict_down" ? "down" : "copy",
        reason: ev.reason,
        chosen: ev.chosen,
      });
    }
  } catch {
    /* 同上 */
  }
}

/** 显式单轮或全局 Opt-In 贡献：先在本机跑 8 类 PII 脱敏，再匿名上报至 D1 审核池（后续同步至私有 GitHub 数据仓库） */
export async function contributeTurnSample(args: {
  turn: Turn;
  userVerdict?: "up" | "down" | "copy" | "manual";
  reason?: string;
  chosen?: number;
}): Promise<boolean> {
  try {
    const { turn } = args;
    if (!turn?.her) return false;
    const her = sanitizeLine(turn.her, DEFAULT_SANITIZE).slice(0, 400);
    if (!her) return false;
    const ctx = (turn.ctx ?? [])
      .slice(-8)
      .map((line) => sanitizeLine(line, DEFAULT_SANITIZE).slice(0, 200))
      .filter(Boolean);
    const scripts = (turn.generation?.scripts ?? [])
      .slice(0, 6)
      .map((s) => sanitizeLine(s, DEFAULT_SANITIZE).slice(0, 120))
      .filter(Boolean);
    const res = await fetch(`${authBase()}/api/contribute`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-banju-device": deviceId(),
      },
      body: JSON.stringify({
        consent: true,
        her,
        ctx,
        verdict: {
          type: turn.analysis?.type ?? "",
          temp: turn.analysis?.temp ?? "",
          attract: turn.analysis?.attract ?? "",
          should: turn.analysis?.reply?.should !== false,
          label: turn.analysis?.reply?.label ?? "",
        },
        scripts,
        user_verdict: args.userVerdict ?? "manual",
        reason: args.reason ? sanitizeLine(args.reason, DEFAULT_SANITIZE).slice(0, 60) : "",
        chosen: Number.isInteger(args.chosen) ? args.chosen : -1,
        stage: turn.analysis?.stage?.stage ?? "",
      }),
      keepalive: true,
    });
    return res.ok;
  } catch {
    return false;
  }
}
