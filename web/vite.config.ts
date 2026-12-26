import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { resolve } from "node:path";
import { readFileSync } from "node:fs";

// 构建期就把版本号打进包里：用户说「还是老样子」时，先让他看设置页底部
// 的构建号 —— 一眼分清「功能没生效」和「浏览器还拿着旧包」。
const APP_VERSION = (() => {
  try {
    return JSON.parse(readFileSync(resolve(__dirname, "../version.json"), "utf8")).version as string;
  } catch {
    return "";
  }
})();

// 开发时 `npm run dev` 跑在 5173，把 /api 代理到 Python 服务，
// 这样 HMR 和真实接口能同时用。
// 生产不用 dev server：`npm run build` 出 dist/，Python 直接托管。
//
// `MRW_REMOTE=1` 打「服务端引擎」版：语料（688 条原则 / 1280 条做法 / 例句库）
// 换成空表，前端只剩渲染器。判断、检索、生成都在 Worker 上跑 —— 这是防止
// 有人下载一个 js 就把整库抠走的唯一有效手段（混淆只能拖十分钟）。
const REMOTE = process.env.MRW_REMOTE === "1";

export default defineConfig({
  plugins: [react()],
  base: "/",
  // 构建期常量。用 define 而不是 `import.meta.env.*`：
  // 后者只有在代码里逐字写成 `import.meta.env.VITE_X` 才会被替换，
  // 一旦写成 `(import.meta as any).env?.VITE_X` 就变成运行时 undefined ——
  // 远程引擎地址丢了，页面会静悄悄退回本地引擎（不回退报错，最难查）。
  define: {
    __MRW_API_BASE__: JSON.stringify(process.env.VITE_API_BASE ?? ""),
    __MRW_TURNSTILE_SITEKEY__: JSON.stringify(process.env.VITE_TURNSTILE_SITE_KEY ?? ""),
    // 本机 bot 服务的「我的档案」同步地址。生产/桌面默认空 —— 空就不发请求，
    // 否则每个访客的浏览器都会去打 127.0.0.1（线上必然失败，白等 1.5 秒超时）。
    __MRW_ME_API__: JSON.stringify(process.env.VITE_ME_API ?? ""),
    __MRW_VERSION__: JSON.stringify(APP_VERSION),
    // 是不是「服务端引擎」发布版。发布版里浏览器没有离线内核（判断链、规则原文、
    // 洞察表、写话术都在 Worker 上），界面上也就不该出现「断网兜底」这个开关 ——
    // 勾了既算不出判断，还会让话术绕开 /api/turn、按次扣额、慢三倍。
    __MRW_REMOTE__: JSON.stringify(REMOTE),
    // 同源模式：前端只打 /api、/relay，由 Pages Functions 转给 Worker
    __MRW_SAME_ORIGIN__: JSON.stringify(process.env.MRW_SAME_ORIGIN === "1"),
  },
  resolve: {
    alias: [
      // OCR 只用 wasm 后端。不这么改的话，ocr-browser 会直接 import
      // "onnxruntime-web"（带 webgpu 的 jsep 版），那个 wasm 有 28MB，
      // 超过 Pages 单文件 25MB 的上限，部署直接失败。
      { find: /^onnxruntime-web$/, replacement: "onnxruntime-web/wasm" },
      // 语料入口换包：只换这一处，`knowledge.ts / mentor.ts / example.ts`
      // 一行都不用改（它们统一从 `./corpus` 取数据）。
      ...(REMOTE
        ? [{ find: /^\.\/corpus$/, replacement: resolve(__dirname, "src/core/corpus.remote.ts") }]
        : []),
      // 规则原文（写话术的系统提示词）同理：远程构建换成空壳，改由服务端下发。
      // 只换 `./rulebook` 这一个 specifier —— prompts.ts 里转出去，闸门逻辑一行不动。
      ...(REMOTE
        ? [{ find: /^\.\/rulebook$/, replacement: resolve(__dirname, "src/core/rulebook.remote.ts") }]
        : []),
      // 判断链（judge / route / policy / signals / persona / steps / timeline /
      // refusalCause / decide / scoring / ladder / risk / open / repeat）整段
      // 挂在 `./core/prepare` 和 `./core/render` 两个入口下：远程构建把它们换成
      // 空壳，整个子图就从包里消失，判断只剩服务端一份。
      // 代价是断网时没有本地判断 —— localmode.ts 会先看 RULES_LOCAL 直接给提示。
      ...(REMOTE
        ? [
            { find: /^(\.\/core\/prepare|\.\/prepare)$/, replacement: resolve(__dirname, "src/core/prepare.remote.ts") },
            { find: /^(\.\/core\/render|\.\/render)$/, replacement: resolve(__dirname, "src/core/render.remote.ts") },
        { find: /^(\.\.\/core\/insight|\.\/core\/insight|\.\/insight)$/, replacement: resolve(__dirname, "src/core/insight.remote.ts") },
          ]
        : []),
    ],
  },
  build: {
    outDir: "dist",
    emptyOutDir: true,
    sourcemap: false,
    target: "es2022",
  },
  server: {
    port: 5173,
    strictPort: false,
    proxy: {
      "/api": {
        target: "http://127.0.0.1:8770",
        changeOrigin: false,
      },
    },
  },
});
