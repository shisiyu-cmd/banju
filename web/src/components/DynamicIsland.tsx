import { useEffect, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import type { Phase } from "./ProcessTrace";

export interface DynamicIslandProps {
  phase: Phase | null;
  count?: number;
  started?: number;
  busy: boolean;
  askStatus?: string;
  toast: string | null;
  healthOk: boolean;
  online: boolean;
}

const SPRING = {
  type: "spring" as const,
  stiffness: 430,
  damping: 32,
  mass: 0.72,
};

const PHASE_COPY: Record<Exclude<Phase, "done">, string> = {
  reading: "在读她这句话",
  picking: "正在挑做法",
  writing: "正在写话术",
};

const PHASE_INDEX: Record<Phase, number> = {
  reading: 0,
  picking: 1,
  writing: 2,
  done: 3,
};

/**
 * 顶栏中央条件动态胶囊：
 * 只在「正在分析/写话术」或「有反馈 Toast」时显现；闲置时返回 null 保持顶栏克制留白。
 */
export function DynamicIsland({
  phase,
  count = 0,
  started,
  busy,
  askStatus,
  toast,
  healthOk,
  online,
}: DynamicIslandProps) {
  const [elapsed, setElapsed] = useState(0);

  const runningPhase = phase && phase !== "done" ? phase : null;
  const processing = busy || Boolean(askStatus || runningPhase);

  useEffect(() => {
    if (!processing || !started) {
      setElapsed(0);
      return;
    }
    const tick = () => {
      setElapsed(Math.max(0, Math.round((Date.now() / 1000 - started) * 10) / 10));
    };
    tick();
    const id = window.setInterval(tick, 500);
    return () => window.clearInterval(id);
  }, [processing, started]);

  if (!processing && !toast) return null;

  const mode: "processing" | "toast" = processing ? "processing" : "toast";
  const activeIdx = runningPhase ? PHASE_INDEX[runningPhase] : 0;
  const liveLabel = askStatus
    ? askStatus
    : runningPhase === "writing" && count > 0
      ? `正在写话术 ${Math.min(count, 3)}/3`
      : runningPhase
        ? PHASE_COPY[runningPhase]
        : "处理中";
  const positiveToast = toast ? /复制|完成|已保存|成功|更新|已开|已关/.test(toast) : false;

  return (
    <div className="di-anchor has-activity" aria-live="polite">
      <motion.div
        layout
        transition={SPRING}
        className={`di-shell mode-${mode}`}
        style={{ borderRadius: 980 }}
      >
        <AnimatePresence mode="wait" initial={false}>
          {mode === "processing" ? (
            <motion.div
              key="processing"
              className="di-live"
              initial={{ opacity: 0, scale: 0.96 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.96 }}
              transition={{ duration: 0.16 }}
            >
              <span className="di-wave" aria-hidden="true">
                <i />
                <i />
                <i />
                <i />
              </span>
              <AnimatePresence mode="wait" initial={false}>
                <motion.span
                  key={liveLabel}
                  className="di-live-txt"
                  initial={{ opacity: 0, y: 4 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -4 }}
                  transition={{ duration: 0.14 }}
                >
                  {liveLabel}
                </motion.span>
              </AnimatePresence>
              <span className="di-live-right">
                {elapsed > 0 ? <span className="di-time">{elapsed.toFixed(1)}s</span> : null}
                <span className="di-mini-dots" aria-hidden="true">
                  {[0, 1, 2, 3].map((i) => (
                    <i
                      key={i}
                      className={i < activeIdx ? "done" : i === activeIdx ? "on" : undefined}
                    />
                  ))}
                </span>
              </span>
            </motion.div>
          ) : (
            <motion.div
              key={`toast-${toast}`}
              className="di-toast"
              role="status"
              initial={{ opacity: 0, y: -4, scale: 0.96 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: -4, scale: 0.96 }}
              transition={{ duration: 0.16 }}
            >
              {positiveToast ? (
                <span className="di-check" aria-hidden="true">
                  <svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M3.5 8.5 6.5 11.5 12.5 5" />
                  </svg>
                </span>
              ) : (
                <span className={"di-orb" + (healthOk && online ? " ok" : "")} aria-hidden="true" />
              )}
              <span className="di-toast-txt">{toast}</span>
            </motion.div>
          )}
        </AnimatePresence>
      </motion.div>
    </div>
  );
}
