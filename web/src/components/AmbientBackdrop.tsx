import { useEffect, useRef } from "react";

/**
 * Apple Studio 单色建筑光学动态背景画布（Alabaster Porcelain / Space Black Titanium）。
 *
 * 摒弃任何杂色色斑与漂浮圆点，采用 HTML5 Canvas 在低倍缩放高帧率下渲染：
 * - 3 道缓慢游走的大尺度单色穹顶/钛金属光带
 * - 1 道斜向光学柔光束（Skylight / Caustic Beam）
 * - 桌面精细指针下的超轻阻尼视差（Zero-React-Rerender）
 * - 自动监听页面隐藏暂停、系统深浅色切换及 prefers-reduced-motion 静态降级
 */
export function AmbientBackdrop() {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d", { alpha: false });
    if (!ctx) return;

    const mqDark = window.matchMedia?.("(prefers-color-scheme: dark)");
    const mqReduced = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    const mqFine = window.matchMedia?.("(pointer: fine)");

    const resolveDark = () => {
      const attr = document.documentElement.getAttribute("data-theme");
      if (attr === "dark") return true;
      if (attr === "light") return false;
      return Boolean(mqDark?.matches);
    };

    let isDark = resolveDark();
    let reduced = Boolean(mqReduced?.matches);
    let finePointer = Boolean(mqFine?.matches);

    let width = 1;
    let height = 1;
    let rafId = 0;
    let lastTime = performance.now();
    let elapsed = 0;

    // 指针阻尼插值，不触发任何 React 状态更新
    let targetPx = 0;
    let targetPy = 0;
    let curPx = 0;
    let curPy = 0;

    const resize = () => {
      const vw = Math.max(1, window.innerWidth);
      const vh = Math.max(1, window.innerHeight);
      const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
      // 0.5x CSS 分辨率 + 合成层平滑放大，保持超低功耗与极柔顺光影过渡
      width = Math.max(240, Math.round(vw * 0.5 * dpr));
      height = Math.max(240, Math.round(vh * 0.5 * dpr));
      canvas.width = width;
      canvas.height = height;
    };

    const drawFrame = (tSec: number) => {
      const minDim = Math.min(width, height);
      const maxDim = Math.max(width, height);

      if (isDark) {
        // Space Black Titanium 基底
        ctx.fillStyle = "#07080a";
        ctx.fillRect(0, 0, width, height);

        // 1. 顶部斜向冷钛天光
        const s1x = width * (0.28 + 0.08 * Math.sin(tSec * 0.17) + curPx * 0.06);
        const s1y = height * (0.14 + 0.06 * Math.cos(tSec * 0.13) + curPy * 0.06);
        const g1 = ctx.createRadialGradient(s1x, s1y, 0, s1x, s1y, maxDim * 0.68);
        g1.addColorStop(0, "rgba(255, 255, 255, 0.056)");
        g1.addColorStop(0.42, "rgba(216, 222, 232, 0.024)");
        g1.addColorStop(1, "rgba(7, 8, 10, 0)");
        ctx.fillStyle = g1;
        ctx.fillRect(0, 0, width, height);

        // 2. 右下金属拉丝漫反射光场
        const s2x = width * (0.76 + 0.09 * Math.cos(tSec * 0.14 + 1.1) - curPx * 0.05);
        const s2y = height * (0.72 + 0.08 * Math.sin(tSec * 0.11 + 0.6) - curPy * 0.05);
        const g2 = ctx.createRadialGradient(s2x, s2y, 0, s2x, s2y, maxDim * 0.62);
        g2.addColorStop(0, "rgba(212, 218, 228, 0.038)");
        g2.addColorStop(0.5, "rgba(180, 188, 200, 0.015)");
        g2.addColorStop(1, "rgba(7, 8, 10, 0)");
        ctx.fillStyle = g2;
        ctx.fillRect(0, 0, width, height);

        // 3. 中央流动轻雾面反光
        const s3x = width * (0.5 + 0.14 * Math.sin(tSec * 0.09 + 2.4) + curPx * 0.03);
        const s3y = height * (0.44 + 0.1 * Math.cos(tSec * 0.12 + 1.8) + curPy * 0.03);
        const g3 = ctx.createRadialGradient(s3x, s3y, 0, s3x, s3y, minDim * 0.72);
        g3.addColorStop(0, "rgba(255, 255, 255, 0.028)");
        g3.addColorStop(0.55, "rgba(195, 205, 220, 0.012)");
        g3.addColorStop(1, "rgba(7, 8, 10, 0)");
        ctx.fillStyle = g3;
        ctx.fillRect(0, 0, width, height);

        // 4. 斜向极细丝绸光带
        const drift = Math.sin(tSec * 0.11) * width * 0.09;
        const beam = ctx.createLinearGradient(drift, 0, width + drift, height);
        beam.addColorStop(0, "rgba(255, 255, 255, 0)");
        beam.addColorStop(0.46, "rgba(255, 255, 255, 0.022)");
        beam.addColorStop(0.54, "rgba(220, 226, 236, 0.014)");
        beam.addColorStop(1, "rgba(255, 255, 255, 0)");
        ctx.fillStyle = beam;
        ctx.fillRect(0, 0, width, height);
      } else {
        // Alabaster Porcelain 基底（纯单色建筑天光，零杂色色相）
        ctx.fillStyle = "#f4f5f7";
        ctx.fillRect(0, 0, width, height);

        // 1. 左上柔和天光高光带
        const s1x = width * (0.24 + 0.09 * Math.sin(tSec * 0.16) + curPx * 0.06);
        const s1y = height * (0.16 + 0.07 * Math.cos(tSec * 0.13) + curPy * 0.06);
        const g1 = ctx.createRadialGradient(s1x, s1y, 0, s1x, s1y, maxDim * 0.68);
        g1.addColorStop(0, "rgba(255, 255, 255, 0.88)");
        g1.addColorStop(0.48, "rgba(255, 255, 255, 0.42)");
        g1.addColorStop(1, "rgba(244, 245, 247, 0)");
        ctx.fillStyle = g1;
        ctx.fillRect(0, 0, width, height);

        // 2. 右下铂金景深柔光（纯冷灰阶微明暗）
        const s2x = width * (0.78 + 0.08 * Math.cos(tSec * 0.12 + 0.9) - curPx * 0.05);
        const s2y = height * (0.74 + 0.08 * Math.sin(tSec * 0.1 + 0.4) - curPy * 0.05);
        const g2 = ctx.createRadialGradient(s2x, s2y, 0, s2x, s2y, maxDim * 0.64);
        g2.addColorStop(0, "rgba(210, 216, 228, 0.34)");
        g2.addColorStop(0.55, "rgba(224, 228, 236, 0.16)");
        g2.addColorStop(1, "rgba(244, 245, 247, 0)");
        ctx.fillStyle = g2;
        ctx.fillRect(0, 0, width, height);

        // 3. 中部漂浮光学柔光场
        const s3x = width * (0.54 + 0.13 * Math.sin(tSec * 0.09 + 2.1) + curPx * 0.04);
        const s3y = height * (0.42 + 0.1 * Math.cos(tSec * 0.11 + 1.5) + curPy * 0.04);
        const g3 = ctx.createRadialGradient(s3x, s3y, 0, s3x, s3y, minDim * 0.72);
        g3.addColorStop(0, "rgba(255, 255, 255, 0.66)");
        g3.addColorStop(0.55, "rgba(255, 255, 255, 0.22)");
        g3.addColorStop(1, "rgba(244, 245, 247, 0)");
        ctx.fillStyle = g3;
        ctx.fillRect(0, 0, width, height);

        // 4. 斜向建筑光影丝带
        const drift = Math.sin(tSec * 0.11) * width * 0.09;
        const beam = ctx.createLinearGradient(drift, 0, width + drift, height);
        beam.addColorStop(0, "rgba(255, 255, 255, 0)");
        beam.addColorStop(0.45, "rgba(255, 255, 255, 0.36)");
        beam.addColorStop(0.56, "rgba(224, 228, 235, 0.18)");
        beam.addColorStop(1, "rgba(255, 255, 255, 0)");
        ctx.fillStyle = beam;
        ctx.fillRect(0, 0, width, height);
      }
    };

    const tick = (now: number) => {
      rafId = 0;
      if (document.hidden || reduced) return;
      const dt = Math.min(0.05, Math.max(0, (now - lastTime) / 1000));
      lastTime = now;
      elapsed += dt;

      // 超轻阻尼追随指针
      curPx += (targetPx - curPx) * 0.04;
      curPy += (targetPy - curPy) * 0.04;

      drawFrame(elapsed);
      rafId = window.requestAnimationFrame(tick);
    };

    const startLoop = () => {
      if (rafId) {
        window.cancelAnimationFrame(rafId);
        rafId = 0;
      }
      if (reduced) {
        drawFrame(0);
        return;
      }
      if (!document.hidden) {
        lastTime = performance.now();
        rafId = window.requestAnimationFrame(tick);
      }
    };

    const onPointerMove = (e: PointerEvent) => {
      if (!finePointer || (e.pointerType && e.pointerType !== "mouse" && e.pointerType !== "pen")) {
        return;
      }
      const vw = window.innerWidth || 1;
      const vh = window.innerHeight || 1;
      targetPx = (e.clientX / vw - 0.5) * 2;
      targetPy = (e.clientY / vh - 0.5) * 2;
    };

    const onPointerLeave = () => {
      targetPx = 0;
      targetPy = 0;
    };

    const onVisibility = () => {
      if (!document.hidden && !reduced) {
        startLoop();
      } else if (rafId) {
        window.cancelAnimationFrame(rafId);
        rafId = 0;
      }
    };

    const onThemeSync = () => {
      isDark = resolveDark();
      drawFrame(elapsed);
    };

    const onReducedChange = () => {
      reduced = Boolean(mqReduced?.matches);
      startLoop();
    };

    const onFineChange = () => {
      finePointer = Boolean(mqFine?.matches);
    };

    const obs = new MutationObserver((mutations) => {
      for (const m of mutations) {
        if (m.attributeName === "data-theme") {
          onThemeSync();
          break;
        }
      }
    });
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });

    resize();
    drawFrame(0);
    startLoop();

    window.addEventListener("resize", resize, { passive: true });
    document.addEventListener("visibilitychange", onVisibility);
    document.addEventListener("pointermove", onPointerMove, { passive: true });
    document.documentElement.addEventListener("pointerleave", onPointerLeave, { passive: true });
    mqDark?.addEventListener?.("change", onThemeSync);
    mqReduced?.addEventListener?.("change", onReducedChange);
    mqFine?.addEventListener?.("change", onFineChange);

    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
      obs.disconnect();
      window.removeEventListener("resize", resize);
      document.removeEventListener("visibilitychange", onVisibility);
      document.removeEventListener("pointermove", onPointerMove);
      document.documentElement.removeEventListener("pointerleave", onPointerLeave);
      mqDark?.removeEventListener?.("change", onThemeSync);
      mqReduced?.removeEventListener?.("change", onReducedChange);
      mqFine?.removeEventListener?.("change", onFineChange);
    };
  }, []);

  return (
    <div className="ab-stage" aria-hidden="true">
      <canvas ref={canvasRef} className="ab-canvas" />
      <div className="ab-grain" />
    </div>
  );
}
