import type { Health } from "../types";

/**
 * 后端状态提示。
 *
 * 三种情况要说清楚，因为用户接下来要做的事完全不同：
 *   1. 配好了模型        → 什么都不显示（正常）
 *   2. 有可用 key 但失败  → 说是一次性故障，可以重试
 *   3. 一个都没有        → 告诉他怎么配上
 *
 * 注意别再把「不是 DeepSeek」当成「本地模型」——模型现在是用户自己加的，
 * 名字有无限种可能。
 */
export function ModelBanner({ health }: { health: Health | null }) {
  if (!health) return null;
  // 引擎 Worker 的 /api/health 只报版本和开关，不带厂商列表。
  // 没有这段信息就别猜「没配模型」——否则每次打开都会顶一条假的警告。
  if (!health.providers) return null;

  const providers = health.providers ?? [];
  const first = providers[0];

  if (!first) {
    return (
      <p className="banner warn">
        {health.model_unavailable ??
          "还没有可用的模型。点右上角模型名，填一个 OpenAI 兼容端点的 key 就能开始。"}
      </p>
    );
  }
  if (first === "stub") {
    return (
      <p className="banner warn">
        当前是演示话术（没有配置任何模型），下面的「怎么回」不是模型写的。
      </p>
    );
  }
  return null;
}
