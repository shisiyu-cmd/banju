import { flushSync } from "react-dom";

/** 切会话时的整页转场：支持的浏览器做共享元素淡入，不支持的直接切。 */
export function switchView(fn: () => void) {
  const doc = document as Document & {
    startViewTransition?: (cb: () => void) => unknown;
  };
  const calm =
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (!doc.startViewTransition || calm) {
    fn();
    return;
  }
  try {
    doc.startViewTransition(() => flushSync(fn));
  } catch {
    fn();
  }
}

/** 轻触反馈：安卓 Chrome 上生效，iOS Safari 静默忽略。 */
export function haptic(pattern: number | number[] = 8) {
  try {
    navigator.vibrate?.(pattern);
  } catch {
    /* 不支持就算了 */
  }
}
