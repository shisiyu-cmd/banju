// 关系阶段判断（与 server/fusion_stage.py 逐字对应）
//
// 课程里的九阶段是给「教人」用的，产品里每次只输出一句话，档位越细越判不准。
// 这里收敛成六档，每一档只对应一个动作倾向。

export type Stage = "初识" | "网聊" | "暧昧" | "约会" | "关系" | "摩擦";

export const STAGES: Stage[] = ["初识", "网聊", "暧昧", "约会", "关系", "摩擦"];

export const H_INIT = "你们还在最前面：先答她问的，再交换一件粗一点的信息（在哪个城市、在读还是工作），目标是让她愿意继续聊、找机会换到微信，不是约见面";
export const H_ONLINE = "网聊阶段：把信息换清楚、聊出共同点；这一步的目标是自然换到微信（给个理由），不是约见面";
export const H_FLIRT = "已经在暧昧：可以找理由要微信了（语音、发照片、这边消息容易漏），要到之后再谈见面";
export const H_DATE = "已经在安排见面：把时间地点定死，别再反复确认";
export const H_REL = "关系已经走近：可以直接说你要什么，不用绕";
export const H_FRICTION = "现在在摩擦：先接住情绪，不推进、也不讲道理";

export const STAGE_SENTENCES = [H_INIT, H_ONLINE, H_FLIRT, H_DATE, H_REL, H_FRICTION];

function n(sig: Record<string, unknown>, key: string): number {
  const v = sig?.[key];
  if (typeof v === "boolean") return v ? 1 : 0;
  if (Array.isArray(v)) return v.length;
  if (typeof v === "number") return v;
  return 0;
}

export interface StageView {
  stage: Stage;
  hint: string;
  confident: boolean;
}

export function detectStage(sig: Record<string, unknown>, ctxLen = 0, herCount?: number): StageView {
  const s = sig || {};
  const her = herCount ?? n(s, "her_count");

  const neg = n(s, "neg_her");
  const withdraw = n(s, "withdraw");
  const horsemen = n(s, "horsemen");
  const protest = s.protest ? 1 : 0;
  const intimate = n(s, "intimate_her") || n(s, "intimate");
  const plans = n(s, "plans") + n(s, "plan_strong");
  const disclose = n(s, "disclose_her");
  const questions = n(s, "questions");

  if (horsemen || protest || (neg && withdraw)) return { stage: "摩擦", hint: H_FRICTION, confident: true };
  if (intimate >= 1) return { stage: "关系", hint: H_REL, confident: true };
  // v18：只出现「周末/请你」这类词不算约会——必须落到具体（时间+动作）或已经定了。
  // 她一句「请我疯狂周末吗」只是打趣，判成约会就会逼着话术去定时间地点。
  const planStrong = Boolean(s.plan_strong);
  const planSpecific = Boolean(s.plan_specific);
  const plansSoft = Boolean((s as Record<string, unknown>).plan_tease) && !planStrong;
  if (plans >= 1 && !plansSoft && (planStrong || planSpecific)) {
    return { stage: "约会", hint: H_DATE, confident: true };
  }
  if (disclose >= 1 || questions >= 2 || her >= 6) return { stage: "暧昧", hint: H_FLIRT, confident: her >= 3 };
  if (her <= 1 && ctxLen <= 1) return { stage: "初识", hint: H_INIT, confident: her === 0 };
  return { stage: "网聊", hint: H_ONLINE, confident: her >= 2 };
}

export function stageHint(sig: Record<string, unknown>, ctxLen = 0, herCount?: number): string | null {
  const v = detectStage(sig, ctxLen, herCount);
  return v.confident ? v.hint : null;
}
