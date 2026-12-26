/**
 * 液态玻璃光学高光追踪（Zero-React-Rerender）。
 *
 * 只在桌面精细指针设备上启用：用单个 passive pointermove + rAF 节流，
 * 给当前悬停的玻璃容器写入 `--lg-x` / `--lg-y` 相对坐标和 `data-lg-hover="1"`，
 * 让鼠标掠过时玻璃表面呈现柔和的边缘高光折射，不触发任何 React 重渲染。
 */

const LG_SELECTOR = [
  ".topbar-cluster",
  ".di-shell",
  ".composer-inner",
  ".empty .example",
  ".turn .say.main",
  ".lp-stage",
  ".lp-bento-card",
  ".lp-pro-card",
  ".lp-scene",
  ".lp-start-card",
  ".src-menu",
  ".dd-menu",
].join(", ");

export function initLiquidGlassPointer(): () => void {
  if (typeof window === "undefined" || typeof document === "undefined") {
    return () => {};
  }
  const coarse = window.matchMedia?.("(pointer: coarse)")?.matches;
  const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches;
  if (coarse || reduced) {
    return () => {};
  }

  let active: HTMLElement | null = null;
  let rafId = 0;
  let lastX = 0;
  let lastY = 0;
  let lastTarget: EventTarget | null = null;

  const clearActive = () => {
    if (active) {
      active.removeAttribute("data-lg-hover");
      active = null;
    }
  };

  const flush = () => {
    rafId = 0;
    const node = lastTarget instanceof Element ? lastTarget : null;
    const next = node ? (node.closest(LG_SELECTOR) as HTMLElement | null) : null;
    if (active && active !== next) {
      active.removeAttribute("data-lg-hover");
    }
    if (!next) {
      active = null;
      return;
    }
    const rect = next.getBoundingClientRect();
    next.style.setProperty("--lg-x", `${Math.round(lastX - rect.left)}px`);
    next.style.setProperty("--lg-y", `${Math.round(lastY - rect.top)}px`);
    if (active !== next) {
      next.setAttribute("data-lg-hover", "1");
      active = next;
    }
  };

  const onMove = (e: PointerEvent) => {
    if (e.pointerType && e.pointerType !== "mouse" && e.pointerType !== "pen") {
      return;
    }
    lastX = e.clientX;
    lastY = e.clientY;
    lastTarget = e.target;
    if (!rafId) {
      rafId = window.requestAnimationFrame(flush);
    }
  };

  const onLeave = () => {
    if (rafId) {
      window.cancelAnimationFrame(rafId);
      rafId = 0;
    }
    clearActive();
  };

  document.addEventListener("pointermove", onMove, { passive: true });
  document.documentElement.addEventListener("pointerleave", onLeave, { passive: true });

  return () => {
    document.removeEventListener("pointermove", onMove);
    document.documentElement.removeEventListener("pointerleave", onLeave);
    if (rafId) window.cancelAnimationFrame(rafId);
    clearActive();
  };
}
