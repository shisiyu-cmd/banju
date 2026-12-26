import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { MotionConfig } from "framer-motion";
import App from "./App";
import { Landing } from "./components/Landing";
import "./styles.css";
import "./responsive.css";
import "./motion.css";
import "./account.css";
import "./sheet.css";
import "./mobile.css";
import "./coach.css";
import "./apple-studio.css";
import "./workbench.css";
import "./landing.css";
import { initLiquidGlassPointer } from "./liquidGlass";

initLiquidGlassPointer();

/**
 * 路由只有两条：
 *   `/`（空 hash）   → 产品介绍页，页尾「进入工作台」跳到 `#/app`
 *   `#/app`         → 工作台
 *
 * 早先的版本用「访问过就直进工作台」来避免老用户被拦一屏，结果是：
 * 老用户（或者带着 token 的人）打开首页永远看不到介绍页，产品升级了也像没变。
 * 现在首页固定是介绍页，工作台有独立地址，收藏哪个进哪个。
 */
function readRoute(): string {
  return window.location.hash.replace(/^#\/?/, "");
}

function isDesktopClient(): boolean {
  return Boolean(
    (window as { banjuDesktop?: { isDesktop?: boolean } }).banjuDesktop?.isDesktop,
  );
}

function Root() {
  const [route, setRoute] = useState(readRoute);
  const desktop = isDesktopClient();

  useEffect(() => {
    const onHash = () => setRoute(readRoute());
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  // 桌面端直接进工作台；网页端 `#/app` 之外一律进产品介绍页。
  const intro = !desktop && route !== "app";

  if (intro) {
    return (
      <Landing
        onEnter={() => {
          window.location.hash = "#/app";
        }}
      />
    );
  }
  return <App />;
}

const root = document.getElementById("root");
if (!root) throw new Error("找不到 #root 挂载点");

createRoot(root).render(
  <StrictMode>
    <MotionConfig reducedMotion="user">
      <Root />
    </MotionConfig>
  </StrictMode>,
);

// service worker 只在网页端构建产物上注册：桌面端内置静态服，且 dev server 的 HMR 与缓存会打架。
if (import.meta.env.PROD && !isDesktopClient() && "serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/sw.js").catch(() => {
      /* 装不上不影响使用，静默 */
    });
  });
}
