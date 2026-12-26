// 判断结果 → 这一轮该做什么。目前只搬了「潜台词改写回不回」这一小段。
// 完整版（场景路由 / 能力路由 / 五系统开关）对应 `server/fusion_controls.py`。

import { detect as detectSubtext, summary as subtextSummary, type SubtextHit } from "./subtext";
import type { Analysis } from "./judge";

export interface SubtextApplied {
  analysis: Analysis;
  subtext: SubtextHit | null;
}

/**
 * 潜台词：表面是收尾，实际在要东西。
 *
 * 必须在「回不回」之后、路由之前跑 —— 否则「你忙吧」会先被 E 型收尾
 * 判成不回，而那句恰恰是在等你留。
 */
export function applySubtext(
  analysis: Analysis,
  context: string[] | null | undefined = null,
  useSubtext = true,
): SubtextApplied {
  // 上下文由调用方给：judge 本身不保存上文，prepare 层才有
  const ctx = context ?? (analysis as unknown as { context?: string[] }).context ?? null;
  const sub = useSubtext
    ? detectSubtext(analysis.text, ctx, { temp: analysis.temp })
    : null;

  if (sub && !analysis.reply.should) {
    analysis.reply = {
      should: true,
      label: "回。她说的是反话",
      reason: subtextSummary(sub),
    };
  }
  return { analysis, subtext: sub };
}
