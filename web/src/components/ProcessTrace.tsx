import { useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";

/**
 * 过程动画：让「等」这件事有进度。
 *
 * 只在真的在跑的时候出现，四步对应后端真实在干的事：
 *   读这句   —— 请求已发出，还在等服务端读这句话（analyze）
 *   找同一类 —— 判断的标题回来了，服务端还在找同类、挑做法
 *   写三条   —— 收到了几条就报几条，没到的位置用骨架占着
 *   摆上来   —— 三条到齐准备落卡
 */
export type Phase = "reading" | "picking" | "writing" | "done";

const STEPS: { key: Phase; label: string }[] = [
  { key: "reading", label: "读这句" },
  { key: "picking", label: "找同一类" },
  { key: "writing", label: "写三条" },
  { key: "done", label: "摆上来" },
];

const HEAD: Record<Exclude<Phase, "done">, string> = {
  reading: "在读她这句话",
  picking: "判断出来了，正在挑做法",
  writing: "正在写，写好一条先给你一条",
};

export function ProcessTrace({
  phase,
  count = 0,
  started,
}: {
  phase: Phase;
  count?: number;
  /** 提交时的时间戳（秒），用来显示已经等了多久 */
  started?: number;
}) {
  const [shown, setShown] = useState(0);

  useEffect(() => {
    if (!started) return;
    const id = window.setInterval(() => {
      setShown(Math.max(0, Math.round((Date.now() / 1000 - started) * 10) / 10));
    }, 500);
    return () => window.clearInterval(id);
  }, [started]);

  if (phase === "done") return null;

  const settled = phase === "writing" && count >= 3;
  const at = settled ? STEPS.length - 1 : Math.max(0, STEPS.findIndex((s) => s.key === phase));
  const fill = Math.max(8, Math.min(100, ((at + 0.5) / STEPS.length) * 100));
  const head = settled ? "三条都摆上来了" : HEAD[phase];

  return (
    <motion.div
      className="pt"
      role="status"
      aria-live="polite"
      initial={{ opacity: 0, y: 10, scale: 0.985 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      transition={{ type: "spring", stiffness: 380, damping: 32 }}
    >
      <div className="pt-head">
        <span className="pt-name">
          <span className="pt-orb" aria-hidden="true" />
          <AnimatePresence mode="wait" initial={false}>
            <motion.span
              key={head}
              initial={{ opacity: 0, y: 3 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -3 }}
              transition={{ duration: 0.14 }}
            >
              {head}
            </motion.span>
          </AnimatePresence>
          {settled ? null : (
            <span className="pt-dots" aria-hidden="true">
              <b />
              <b />
              <b />
            </span>
          )}
        </span>
        <span className="pt-meta">
          {phase === "writing" ? `${count}/3` : null}
          {shown > 0 ? <span className="pt-time">{shown.toFixed(1)}s</span> : null}
        </span>
      </div>

      <div className="pt-track" aria-hidden="true">
        <motion.span
          className="pt-fill"
          animate={{ width: `${fill}%` }}
          transition={{ type: "spring", stiffness: 260, damping: 28 }}
        />
        <span className="pt-run" />
      </div>

      <ol className="pt-steps">
        {STEPS.map((s, i) => {
          const isDone = i < at;
          const isOn = i === at;
          return (
            <motion.li
              key={s.key}
              className={isDone ? "done" : isOn ? "on" : ""}
              animate={{ scale: isOn ? 1.02 : 1 }}
              transition={{ type: "spring", stiffness: 420, damping: 30 }}
            >
              <i aria-hidden="true">
                {isDone ? (
                  <svg width="10" height="10" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M3.5 8.5 6.5 11.5 12.5 5" />
                  </svg>
                ) : null}
              </i>
              {s.label}
            </motion.li>
          );
        })}
      </ol>

      {phase === "writing" && count < 3 ? (
        <div className="pt-skel" aria-hidden="true">
          {Array.from({ length: Math.max(1, 3 - count) }).map((_, i) => (
            <span key={i} style={{ width: `${[92, 78, 64][i % 3]}%` }} />
          ))}
        </div>
      ) : null}
    </motion.div>
  );
}

/** 数字滚动：额度这种「变了要让眼睛看见」的地方用 */
export function CountUp({ value, ms = 420 }: { value: number; ms?: number }) {
  const [shown, setShown] = useState(value);
  const from = useRef(value);

  useEffect(() => {
    if (from.current === value) return;
    const start = performance.now();
    const a = from.current;
    const b = value;
    let raf = 0;
    const tick = (now: number) => {
      const t = Math.min(1, (now - start) / ms);
      const k = 1 - Math.pow(1 - t, 3);
      setShown(Math.round(a + (b - a) * k));
      if (t < 1) raf = requestAnimationFrame(tick);
      else from.current = b;
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [value, ms]);

  return <>{shown}</>;
}
