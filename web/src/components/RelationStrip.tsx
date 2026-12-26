import type { PersonaView, RelationState, StageView } from "../types";

/** 最后互动的时间，人话。 */
export function lastSeen(ts?: number | null): string {
  if (!ts) return "";
  const diff = (Date.now() / 1000 - ts) / 60; // 分钟
  if (diff < 1) return "刚刚";
  if (diff < 60) return `${Math.round(diff)} 分钟前`;
  if (diff < 60 * 24) return `${Math.round(diff / 60)} 小时前`;
  return `${Math.round(diff / 60 / 24)} 天前`;
}

export interface RelationStripProps {
  state: RelationState | null;
  persona?: PersonaView | null;
  stage?: StageView | null;
}

/**
 * 这段关系的轻量状态条：去掉单句易误判的「情绪/吸引/暂定性格/暂定阶段」，
 * 仅在多轮样本充分且有把握时才展示性格与阶段，保持界面干净可信。
 */
export function RelationStrip({ state, persona, stage }: RelationStripProps) {
  const hasState = Boolean(state && state.count);
  const seen = lastSeen(state?.last_ts);
  const tags = persona?.tags ?? [];
  const showPersona = Boolean(persona && !persona.provisional && persona.sample >= 6 && tags.length > 0);
  const showStage = Boolean(stage && stage.confident);

  if (!hasState && !showPersona && !showStage) return null;

  return (
    <div className="relation-strip">
      {showPersona ? (
        <span className="rs-item rs-persona" title={`基于 ${persona?.sample ?? 0} 条聊天记录观察`}>
          <span className="rs-key">风格</span>
          <span className="rs-val">{tags.join(" · ")}</span>
        </span>
      ) : null}

      {showStage && stage ? (
        <span className="rs-item rs-stage" title="基于近期多轮对话进度">
          <span className="rs-key">阶段</span>
          <span className="rs-val">{stage.stage}</span>
        </span>
      ) : null}

      {hasState ? (
        <>
          <span className="rs-item">
            <span className="rs-key">已聊</span>
            <span className="rs-val">{state?.count} 轮</span>
          </span>
          {seen ? (
            <span className="rs-item rs-muted">
              <span className="rs-key">最后</span>
              <span className="rs-val">{seen}</span>
            </span>
          ) : null}
        </>
      ) : null}
    </div>
  );
}
