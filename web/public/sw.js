// Service worker —— 离线能打开壳子，静态资源走缓存。
//
// 三条原则：
// 1. /api/ 永不缓存。判断结果带着当时的上下文和配额状态，缓存了就会在没网时
//    把上一次的结论当成这次的答案，比打不开更危险。
// 2. **HTML 走网络优先**，其余静态资源走缓存优先。导航请求量很小，网络优先
//    没有性能代价；反过来用缓存优先的话，改了前端会被旧缓存挡住。
// 3. 预缓存列表里**只放稳定路径**。Vite 产物的文件名带 hash（index-xxxx.js），
//    写死在列表里会在下一次构建后 404，addAll 一旦失败整个 SW 就装不上。
//    带 hash 的资源交给运行时缓存，它们的文件名变了就是新资源，本来也不会脏。
//
// 缓存版本：每次发布时把 CACHE_VERSION 递增（与 version.json 同步），
// activate 会把旧版本的缓存整仓清掉 —— 不清理的话，同名的缓存里会越积越多
// 旧 hash 文件（index-旧.js 永远不会再被引用，但一直占着磁盘）。

const CACHE_VERSION = "3.52.1";
const SHELL = `banju-shell-${CACHE_VERSION}`;
const ASSETS = [
  "/",
  "/index.html",
  "/manifest.webmanifest",
  "/icons/icon-192.png",
  "/icons/icon-512.png",
];

self.addEventListener("install", (e) => {
  // 只预缓存「壳子 + 入口脚本」：Vite 产物的文件名带 hash，写死会在下次构建后
  // 404；但完全不预缓存入口脚本，第一次访问就断网的人会拿到一个加载不出 JS 的
  // 空壳（入口 js 是我们装好 SW 之前就发出去的请求，运行时缓存来不及收）。
  // 所以装 SW 时顺手把 index.html 里引用的 /assets/*.js|css 一起抓下来。
  e.waitUntil(
    (async () => {
      const cache = await caches.open(SHELL);
      await cache.addAll(ASSETS);
      try {
        const res = await fetch("/index.html", { cache: "reload" });
        if (res.ok) {
          const html = await res.clone().text();
          await cache.put("/index.html", res);
          const urls = [...html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)].map((m) => m[1]);
          if (urls.length) await cache.addAll([...new Set(urls)]);
        }
      } catch {
        /* 入口脚本没抓到就退回运行时缓存，不要把整个 install 弄失败 */
      }
      await self.skipWaiting();
    })()
  );
});
self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys.filter((k) => k !== SHELL).map((k) => caches.delete(k))
      )
    ).then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET") return;
  if (/^\/(?:api|relay|download|ops-)/.test(url.pathname)) return; // 动态接口与账号额度永不缓存
  if (url.origin !== self.location.origin) return;

  // HTML：网络优先，断了才用缓存。写缓存也要 waitUntil 包住，不然 SW
  // 一忙起来这个 put 就被掐了，下次离线还是拿旧壳。
  if (e.request.mode === "navigate") {
    e.respondWith(
      fetch(e.request).then((res) => {
        if (res && res.ok) {
          const copy = res.clone();
          e.waitUntil(caches.open(SHELL).then((c) => c.put(e.request, copy)));
        }
        return res;
      }).catch(() => caches.match(e.request).then((hit) =>
        hit || caches.match("/index.html")))
    );
    return;
  }

  // 静态资源：缓存优先 + 后台更新（后台更新同样用 waitUntil 保住）
  e.respondWith(
    caches.match(e.request).then((hit) => {
      if (hit) {
        e.waitUntil(
          fetch(e.request).then((res) => {
            if (res && res.ok) return caches.open(SHELL).then((c) => c.put(e.request, res));
          }).catch(() => {})
        );
        return hit;
      }
      return fetch(e.request).then((res) => {
        if (res && res.ok && res.type === "basic") {
          const copy = res.clone();
          e.waitUntil(caches.open(SHELL).then((c) => c.put(e.request, copy)));
        }
        return res;
      }).catch(() => new Response("", { status: 504 }));
    })
  );
});
