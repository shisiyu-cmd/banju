// Pages Functions（高级模式）：把同源请求转给两个 Worker，并提供桌面端安装包国内直连边缘流式代理。
//
// 为什么要有这一层：`*.workers.dev` 与 `github.com` 在大陆网络不稳定/被阻断，直连容易失败；
// 而自定义域名（banju.example.com）走 Cloudflare 边缘直连可达。
// 前端因此只需打同源地址（`/api/*`、`/relay/*`、`/download/*`），全程免梯子。

const API = "https://banju-api.example.workers.dev";
const RELAY = "https://banju-relay.example.workers.dev";
const GH_REPO = "shisiyu-cmd/banju-releases";
const TAG_RE = /^v\d+\.\d+\.\d+(?:-[a-z0-9.]+)?$/i;
const ASSET_RE = /^Banju-[A-Za-z0-9._-]+\.(?:exe|dmg|zip|blockmap|yml)$/i;
const STABLE_TAG_RE = /^v\d+\.\d+\.\d+$/;
const WINDOWS_ASSET_RE = /^Banju-(\d+\.\d+\.\d+)-Windows-nsis\.exe(?:\.blockmap)?$/;
const GITHUB_AGENT = "banju-edge/1.0";

function latestRelease() {
  return fetch(`https://api.github.com/repos/${GH_REPO}/releases/latest`, {
    headers: { "User-Agent": GITHUB_AGENT, Accept: "application/vnd.github+json" },
    cf: { cacheTtl: 300, cacheEverything: true },
  });
}

async function windowsManifest(request) {
  const headers = { "cache-control": "no-store", "x-banju-proxy": "pages-download" };
  try {
    // Windows 可独立发版，旧版客户端的跨平台 latest.json 仍以 GitHub Latest 为准。
    const catalog = await fetch(`https://api.github.com/repos/${GH_REPO}/releases?per_page=10`, {
      headers: { "User-Agent": GITHUB_AGENT, Accept: "application/vnd.github+json" },
      cf: { cacheTtl: 300, cacheEverything: true },
    });
    if (!catalog.ok) return new Response(null, { status: 502, headers });
    const releases = await catalog.json();
    const release = releases.find(({ tag_name: tag, draft, prerelease, assets }) => {
      if (draft || prerelease || !STABLE_TAG_RE.test(tag) || !Array.isArray(assets)) return false;
      const installer = `Banju-${tag.slice(1)}-Windows-nsis.exe`;
      return assets.some(({ name }) => name === installer) && assets.some(({ name }) => name === "latest.yml");
    });
    if (!release) return new Response(null, { status: 404, headers });
    const tag = release.tag_name;
    const manifest = await fetch(`https://github.com/${GH_REPO}/releases/download/${tag}/latest.yml`, {
      method: request.method,
      headers: { "User-Agent": GITHUB_AGENT },
    });
    if (!manifest.ok) return new Response(null, { status: 502, headers });
    headers["content-type"] = "application/yaml; charset=utf-8";
    return new Response(manifest.body, { status: 200, headers });
  } catch {
    return new Response(null, { status: 502, headers });
  }
}

function pass(res, noStore = false) {
  // 原样回包（状态码 / 头 / body 都保留），只补一个标记方便排查
  const headers = new Headers(res.headers);
  headers.set("x-banju-proxy", "pages");
  if (noStore) {
    headers.set("cache-control", "no-store, no-cache, must-revalidate");
  }
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}

async function handleDownload(request, url) {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response("Method Not Allowed", { status: 405 });
  }
  const rest = url.pathname.slice("/download".length);
  if (rest === "/windows/latest.yml") return windowsManifest(request);

  // 1) 版本更新探测：/download/latest.json（供桌面端免梯子检查新版本）
  if (rest === "/latest.json") {
    try {
      const gh = await latestRelease();
      if (!gh.ok) {
        return new Response(JSON.stringify({ error: "release_fetch_failed", status: gh.status }), {
          status: 502,
          headers: { "content-type": "application/json; charset=utf-8", "access-control-allow-origin": "*" },
        });
      }
      const data = await gh.json();
      const tag = String(data.tag_name || "").trim();
      const origin = url.origin;
      const assets = Array.isArray(data.assets)
        ? data.assets
            .filter((a) => ASSET_RE.test(String(a?.name || "")))
            .map((a) => ({
              name: a.name,
              size: a.size,
              download_url: `${origin}/download/${encodeURIComponent(tag)}/${encodeURIComponent(a.name)}`,
            }))
        : [];
      return new Response(
        JSON.stringify({
          tag_name: tag,
          published_at: data.published_at || "",
          html_url: `${origin}/#desktop`,
          assets,
        }),
        {
          status: 200,
          headers: {
            "content-type": "application/json; charset=utf-8",
            "cache-control": "public, max-age=300",
            "access-control-allow-origin": "*",
            "x-banju-proxy": "pages-download",
          },
        },
      );
    } catch (e) {
      return new Response(JSON.stringify({ error: "release_proxy_error", detail: String(e) }), {
        status: 502,
        headers: { "content-type": "application/json; charset=utf-8", "access-control-allow-origin": "*" },
      });
    }
  }

  // 2) 桌面端安装包直连流式下载：/download/v3.45.4/Banju-3.45.4-Windows-nsis.exe
  const parts = rest.replace(/^\/+/, "").split("/");
  if (parts.length !== 2) {
    return new Response("Not Found", { status: 404 });
  }
  let [tag, filename] = parts;
  try {
    [tag, filename] = parts.map(decodeURIComponent);
  } catch {
    return new Response("Bad Request", { status: 400 });
  }
  if (tag === "windows") {
    const updateAsset = WINDOWS_ASSET_RE.exec(filename);
    if (!updateAsset) return new Response("Not Found", { status: 404 });
    tag = "v" + updateAsset[1];
  }
  if (!TAG_RE.test(tag) || !ASSET_RE.test(filename)) {
    return new Response("Forbidden", { status: 403 });
  }

  const upstreamUrl = `https://github.com/${GH_REPO}/releases/download/${encodeURIComponent(tag)}/${encodeURIComponent(filename)}`;
  try {
    const requestHeaders = new Headers({ "User-Agent": GITHUB_AGENT });
    const range = request.headers.get("range");
    if (range) requestHeaders.set("range", range);
    const upstream = await fetch(upstreamUrl, {
      method: request.method,
      headers: requestHeaders,
      redirect: "follow",
    });
    if (!upstream.ok && upstream.status !== 416) {
      return new Response("安装包暂未同步，请稍后重试或前往备用地址下载", {
        status: upstream.status === 404 ? 404 : 502,
        headers: { "content-type": "text/plain; charset=utf-8" },
      });
    }
    const headers = new Headers();
    for (const name of ["content-length", "content-range", "accept-ranges", "etag"]) {
      const value = upstream.headers.get(name);
      if (value) headers.set(name, value);
    }
    headers.set("content-type", "application/octet-stream");
    headers.set("content-disposition", `attachment; filename="${filename}"`);
    headers.set("cache-control", upstream.ok ? "public, max-age=86400" : "no-store");
    headers.set("x-banju-proxy", "pages-download");
    return new Response(request.method === "HEAD" ? null : upstream.body, {
      status: upstream.status,
      headers,
    });
  } catch (e) {
    return new Response("下载代理连接失败：" + String(e), {
      status: 502,
      headers: { "content-type": "text/plain; charset=utf-8" },
    });
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;

    // 桌面端安装包与版本检测（免梯子国内直连）
    if (path === "/download" || path.startsWith("/download/")) {
      return handleDownload(request, url);
    }

    // 公开 /admin 与 /api/admin/* 一律隐藏（返回 404，防止扫站机器人探测）
    if (
      path === "/admin" ||
      path === "/admin/" ||
      path === "/relay/admin" ||
      path === "/relay/admin/" ||
      path === "/api/admin" ||
      path.startsWith("/api/admin/") ||
      path === "/relay/api/admin" ||
      path.startsWith("/relay/api/admin/")
    ) {
      return new Response("Not Found", {
        status: 404,
        headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
      });
    }

    // 隐藏管理后台入口：通过 Pages Secret `ADMIN_PATH` 匹配，仅转发到 banju-relay
    const adminSlug = String(env.ADMIN_PATH || "").trim().replace(/^\/+|\/+$/g, "");
    if (adminSlug.length >= 8) {
      const adminPrefix = "/" + adminSlug;
      if (path === adminPrefix || path === adminPrefix + "/") {
        try {
          const res = await fetch(new Request(RELAY + adminPrefix, request));
          return pass(res, true);
        } catch (e) {
          return new Response(JSON.stringify({ error: "admin 转发失败：" + String(e) }), {
            status: 502,
            headers: { "content-type": "application/json; charset=utf-8" },
          });
        }
      }
      if (path.startsWith(adminPrefix + "/api/")) {
        const rest = path.slice((adminPrefix + "/api/").length);
        try {
          const res = await fetch(new Request(RELAY + "/api/admin/" + rest + url.search, request));
          return pass(res, true);
        } catch (e) {
          return new Response(JSON.stringify({ error: "admin api 转发失败：" + String(e) }), {
            status: 502,
            headers: { "content-type": "application/json; charset=utf-8" },
          });
        }
      }
    }

    // 账号 / 卡密 / 后台接口都在 relay 上；同源前缀 /relay 剥掉再转
    if (path === "/relay" || path.startsWith("/relay/")) {
      const rest = path.slice("/relay".length) || "/";
      try {
        const res = await fetch(new Request(RELAY + rest + url.search, request));
        return pass(res, true);
      } catch (e) {
        return new Response(JSON.stringify({ error: "relay 转发失败：" + String(e) }), {
          status: 502,
          headers: { "content-type": "application/json; charset=utf-8" },
        });
      }
    }

    if (path.startsWith("/api/")) {
      try {
        const res = await fetch(new Request(API + path + url.search, request));
        return pass(res, true);
      } catch (e) {
        return new Response(JSON.stringify({ ok: false, error: "引擎转发失败：" + String(e) }), {
          status: 502,
          headers: { "content-type": "application/json; charset=utf-8" },
        });
      }
    }

    // 静态资源走 ASSETS（sw.js / _headers 这些照旧）
    return env.ASSETS.fetch(request);
  },
};
