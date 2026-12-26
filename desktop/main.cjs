const {
  app,
  autoUpdater: nativeAutoUpdater,
  BrowserWindow,
  Tray,
  Menu,
  globalShortcut,
  ipcMain,
  nativeImage,
  nativeTheme,
  shell,
  clipboard,
  desktopCapturer,
  screen,
} = require("electron");
const http = require("node:http");
const https = require("node:https");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { WeChatDockBridge } = require("./wechat-dock.cjs");
const { classifyWeChatTitle } = require("./wechat-filter.cjs");
const { createWindowsUpdates } = require("./windows-updates.cjs");
const { detectAgents, generateViaAgent, testAgentConnection } = require("./agent-bridge.cjs");

const WEB_ROOT = path.join(__dirname, "web-dist");
const PORTS = [18799, 18800];
const SHORTCUT = "CommandOrControl+Shift+B";
const SHORTCUT_PASTE = "CommandOrControl+Shift+V";
const SHORTCUT_WECHAT = "CommandOrControl+Shift+S";
const RELEASES_API = "https://banju.example.com/download/latest.json";
const RELEASES_PAGE = "https://banju.example.com/#desktop";
const DOCK_WIDTH = 440;

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".wasm": "application/wasm",
  ".onnx": "application/octet-stream",
  ".txt": "text/plain; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
};

let server = null;
let serverOrigin = "http://127.0.0.1:18799";
let mainWin = null;
let tray = null;
let quitting = false;
let dockEnabled = false;
let dockTimer = null;
let dockTickBusy = false;
let lastDockBoundsKey = "";
let watchEnabled = false;
let watchTimer = null;
let watchTickBusy = false;
let lastWatchDigest = "";
const wechatBridge = new WeChatDockBridge();

function iconPathForWindow() {
  const file = process.platform === "win32" ? "icon.ico" : "icon.png";
  const p = path.join(__dirname, "assets", file);
  return fs.existsSync(p) ? p : path.join(__dirname, "assets", "icon.png");
}

function createStaticServer() {
  const handler = (req, res) => {
    const reqPath = decodeURIComponent(String(req.url || "/").split("?")[0]);
    const cleanRel = reqPath === "/" ? "index.html" : reqPath.replace(/^\/+/, "");
    let full = path.resolve(WEB_ROOT, cleanRel);
    if (!full.startsWith(path.resolve(WEB_ROOT))) {
      res.writeHead(403);
      res.end("Forbidden");
      return;
    }
    if (!fs.existsSync(full) || fs.statSync(full).isDirectory()) {
      full = path.join(WEB_ROOT, "index.html");
    }
    const ext = path.extname(full).toLowerCase();
    res.setHeader("Content-Type", MIME[ext] || "application/octet-stream");
    res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
    res.setHeader("Cache-Control", ext === ".html" ? "no-cache" : "public, max-age=31536000, immutable");
    fs.createReadStream(full).pipe(res);
  };

  return new Promise((resolve, reject) => {
    const tryListen = (idx) => {
      if (idx >= PORTS.length) {
        reject(new Error("18799/18800 端口均被占用，无法启动半句桌面本地服务"));
        return;
      }
      const port = PORTS[idx];
      const srv = http.createServer(handler);
      srv.once("error", (err) => {
        if (err && err.code === "EADDRINUSE") {
          tryListen(idx + 1);
        } else {
          reject(err);
        }
      });
      srv.listen(port, "127.0.0.1", () => {
        server = srv;
        serverOrigin = `http://127.0.0.1:${port}`;
        resolve(serverOrigin);
      });
    };
    tryListen(0);
  });
}

function focusWindow() {
  if (!mainWin) return;
  if (mainWin.isMinimized()) mainWin.restore();
  if (!mainWin.isVisible()) mainWin.show();
  mainWin.focus();
}

function toggleWindow() {
  if (!mainWin) {
    createWindow();
    return;
  }
  if (mainWin.isVisible() && mainWin.isFocused()) {
    mainWin.hide();
  } else {
    focusWindow();
  }
}

function parseSemver(v) {
  return String(v || "")
    .replace(/^v/i, "")
    .split(".")
    .map((n) => parseInt(n, 10) || 0);
}

function isNewerVersion(latest, current) {
  const a = parseSemver(latest);
  const b = parseSemver(current);
  for (let i = 0; i < Math.max(a.length, b.length, 3); i++) {
    const x = a[i] || 0;
    const y = b[i] || 0;
    if (x !== y) return x > y;
  }
  return false;
}

function checkForUpdates() {
  const current = app.getVersion();
  return new Promise((resolve) => {
    const req = https.get(
      RELEASES_API,
      {
        headers: { "User-Agent": `BanjuDesktop/${current}`, Accept: "application/vnd.github+json" },
        timeout: 5000,
      },
      (res) => {
        if (res.statusCode !== 200) {
          res.resume();
          resolve({ current, latest: current, hasUpdate: false, url: RELEASES_PAGE });
          return;
        }
        let body = "";
        res.on("data", (c) => {
          if (body.length < 65536) body += c;
        });
        res.on("end", () => {
          try {
            const j = JSON.parse(body);
            const tag = String(j.tag_name || "").replace(/^v/i, "").trim();
            const url = typeof j.html_url === "string" && /^https:\/\//i.test(j.html_url) ? j.html_url : RELEASES_PAGE;
            resolve({
              current,
              latest: tag || current,
              hasUpdate: Boolean(tag && isNewerVersion(tag, current)),
              url,
            });
          } catch {
            resolve({ current, latest: current, hasUpdate: false, url: RELEASES_PAGE });
          }
        });
      },
    );
    req.on("timeout", () => {
      req.destroy();
      resolve({ current, latest: current, hasUpdate: false, url: RELEASES_PAGE });
    });
    req.on("error", () => {
      resolve({ current, latest: current, hasUpdate: false, url: RELEASES_PAGE });
    });
  });
}

function quickPasteFromClipboard() {
  if (!mainWin) createWindow();
  focusWindow();
  const clip = String(clipboard.readText() || "").trim();
  if (!clip) return;
  const sendNow = () => {
    if (mainWin && !mainWin.isDestroyed()) {
      mainWin.webContents.send("banju:quick-paste", clip.slice(0, 1200));
    }
  };
  if (mainWin.webContents.isLoading()) {
    mainWin.webContents.once("did-finish-load", () => setTimeout(sendNow, 150));
  } else {
    sendNow();
  }
}

function syncDockPosition(rect) {
  if (!mainWin || mainWin.isDestroyed() || !rect || !rect.found) return;
  if (rect.minimized) {
    if (mainWin.isVisible()) mainWin.hide();
    lastDockBoundsKey = "min";
    return;
  }
  const dipRect =
    rect.coords === "dip" || !screen.screenToDipRect
      ? { x: Math.round(rect.left), y: Math.round(rect.top), width: Math.round(rect.width), height: Math.round(rect.height) }
      : screen.screenToDipRect(mainWin, {
          x: Math.round(rect.left),
          y: Math.round(rect.top),
          width: Math.round(rect.width),
          height: Math.round(rect.height),
        });

  const disp = screen.getDisplayMatching(dipRect);
  const wa = disp.workArea;
  const targetH = Math.max(600, Math.min(wa.height, dipRect.height));
  const targetW = Math.min(DOCK_WIDTH, Math.max(400, wa.width - 40));
  let targetX = dipRect.x + dipRect.width + 6;
  if (targetX + targetW > wa.x + wa.width) {
    // 右侧放不下就自动贴到微信左侧，左侧也放不下则贴屏幕右边缘
    targetX = dipRect.x - targetW - 6;
    if (targetX < wa.x) targetX = wa.x + wa.width - targetW;
  }
  const targetY = Math.max(wa.y, Math.min(dipRect.y, wa.y + wa.height - targetH));
  const key = `${Math.round(targetX)},${Math.round(targetY)},${Math.round(targetW)},${Math.round(targetH)}`;
  if (!mainWin.isVisible()) mainWin.showInactive();
  if (key !== lastDockBoundsKey) {
    lastDockBoundsKey = key;
    mainWin.setBounds({
      x: Math.round(targetX),
      y: Math.round(targetY),
      width: Math.round(targetW),
      height: Math.round(targetH),
    });
  }
}

function setWeChatDock(enable) {
  const next = Boolean(enable) && wechatBridge.isSupported();
  dockEnabled = next;
  lastDockBoundsKey = "";
  if (dockTimer) {
    clearInterval(dockTimer);
    dockTimer = null;
  }
  if (dockEnabled) {
    if (mainWin && !mainWin.isDestroyed() && !mainWin.isAlwaysOnTop()) {
      mainWin.setAlwaysOnTop(true, "floating");
      mainWin.webContents.send("banju:always-on-top-changed", true);
    }
    const tick = async () => {
      if (!dockEnabled || dockTickBusy) return;
      dockTickBusy = true;
      try {
        const rect = await wechatBridge.getBounds();
        if (rect && rect.found) syncDockPosition(rect);
      } finally {
        dockTickBusy = false;
      }
    };
    void tick();
    dockTimer = setInterval(() => void tick(), 480);
  }
  if (mainWin && !mainWin.isDestroyed()) {
    mainWin.webContents.send("banju:wechat-dock-changed", dockEnabled);
  }
  updateTrayMenu();
  return { enabled: dockEnabled, supported: wechatBridge.isSupported() };
}

/**
 * 静默伴侣模式（#4B）：用户开启后，每 4.5 秒低频检查 PC 微信右侧聊天区像素摘要；
 * 仅在检测到真实内容变化（新消息/切人）且非群聊/非最小化时，静默通知界面出 1 句局势判断（0 写话术额度消耗）。
 */
function setWeChatWatch(enable) {
  const next = Boolean(enable) && wechatBridge.isSupported();
  watchEnabled = next;
  lastWatchDigest = "";
  if (watchTimer) {
    clearInterval(watchTimer);
    watchTimer = null;
  }
  if (watchEnabled) {
    if (!dockEnabled) setWeChatDock(true);
    const poll = async () => {
      if (!watchEnabled || watchTickBusy || !mainWin || mainWin.isDestroyed()) return;
      watchTickBusy = true;
      try {
        const cap = await captureWeChatAndSend(false, false);
        if (!cap || !cap.ok || !cap.bodyDataUrl) return;
        const digest = crypto.createHash("sha1").update(cap.bodyDataUrl).digest("hex");
        if (!lastWatchDigest) {
          lastWatchDigest = digest;
          return;
        }
        if (digest !== lastWatchDigest) {
          lastWatchDigest = digest;
          mainWin.webContents.send("banju:trigger-wechat-capture");
        }
      } catch {
        /* 静默容错，不打扰用户 */
      } finally {
        watchTickBusy = false;
      }
    };
    void poll();
    watchTimer = setInterval(() => void poll(), 4500);
  }
  if (mainWin && !mainWin.isDestroyed()) {
    mainWin.webContents.send("banju:wechat-watch-changed", watchEnabled);
  }
  updateTrayMenu();
  return { enabled: watchEnabled, supported: wechatBridge.isSupported() };
}

async function captureWeChatAndSend(forceBypassFilter = false, includeContacts = false) {
  if (!wechatBridge.isSupported()) {
    return { ok: false, error: "当前系统暂不支持微信窗口直读，可用 Ctrl/⌘+Shift+V 剪贴板速回" };
  }
  const info = await wechatBridge.inspectWithHeader();
  if (!info || !info.found) {
    if (info && info.permissionRequired === "accessibility") {
      return {
        ok: false,
        error: "需要在「系统设置 → 隐私与安全性 → 辅助功能」勾选半句，才能读取 Mac 微信窗口",
      };
    }
    return { ok: false, error: "未检测到运行中的微信窗口，请先打开微信聊天窗口" };
  }
  if (info.minimized) {
    return { ok: false, error: "微信当前已最小化，请先展开聊天窗口再读取" };
  }
  const headerTitle = String(info.header || "").trim();
  if (!forceBypassFilter && headerTitle) {
    const verdict = classifyWeChatTitle(headerTitle);
    if (verdict.blocked) {
      return {
        ok: false,
        filtered: true,
        category: verdict.category,
        label: verdict.label,
        reason: verdict.reason,
        title: headerTitle,
      };
    }
  }

  // 使用 Electron 标准 desktopCapturer 截屏并仅裁剪微信右侧聊天区（不含左侧联系人列表与底部输入框）
  const dipRect =
    info.coords === "dip" || !screen.screenToDipRect
      ? { x: Math.round(info.left), y: Math.round(info.top), width: Math.round(info.width), height: Math.round(info.height) }
      : screen.screenToDipRect(mainWin, {
          x: Math.round(info.left),
          y: Math.round(info.top),
          width: Math.round(info.width),
          height: Math.round(info.height),
        });

  const disp = screen.getDisplayMatching(dipRect);
  const sf = disp.scaleFactor || 1;
  const sources = await desktopCapturer.getSources({
    types: ["screen"],
    thumbnailSize: {
      width: Math.round(disp.size.width * sf),
      height: Math.round(disp.size.height * sf),
    },
  });
  const src =
    sources.find((s) => String(s.display_id) === String(disp.id)) ||
    sources[0];
  if (!src || src.thumbnail.isEmpty()) {
    return { ok: false, error: "屏幕截取失败，请检查系统屏幕录制权限" };
  }
  const img = src.thumbnail;
  const imgSize = img.getSize();
  const relLeft = Math.round((dipRect.x - disp.bounds.x) * sf);
  const relTop = Math.round((dipRect.y - disp.bounds.y) * sf);
  const wxW = Math.round(dipRect.width * sf);
  const wxH = Math.round(dipRect.height * sf);

  // PC 微信左侧会话列表宽约 300~335px（随缩放比例），顶部标题栏约 58px，底部输入框约 132px
  const sideSkip = Math.round(Math.min(340 * sf, wxW * 0.36));
  const topHeaderH = Math.round(58 * sf);
  const bottomComposeH = Math.round(132 * sf);

  const cropX = Math.max(0, Math.min(imgSize.width - 60, relLeft + sideSkip));
  const cropY = Math.max(0, Math.min(imgSize.height - 60, relTop + topHeaderH));
  const cropW = Math.max(60, Math.min(imgSize.width - cropX, relLeft + wxW - Math.round(14 * sf) - cropX));
  const cropH = Math.max(80, Math.min(imgSize.height - cropY, relTop + wxH - bottomComposeH - cropY));

  const bodyImg = img.crop({ x: cropX, y: cropY, width: cropW, height: cropH });
  const bodyDataUrl = bodyImg.toDataURL();

  // 如果 UIA 未能读到标题（如部分微信 4.0 界面），附带裁剪后的标题条给前端 OCR 补判群聊/公众号/企业号
  let headerDataUrl = "";
  if (!headerTitle) {
    const hY = Math.max(0, Math.min(imgSize.height - 30, relTop + Math.round(6 * sf)));
    const hH = Math.max(24, Math.min(imgSize.height - hY, Math.round(54 * sf)));
    const hW = Math.max(60, Math.min(imgSize.width - cropX, cropW - Math.round(60 * sf)));
    headerDataUrl = img.crop({ x: cropX, y: hY, width: hW, height: hH }).toDataURL();
  }

  // 可选：裁剪 PC 微信左侧会话联系人列表区，用于「桥接读取聊天对象」形成多选栏
  let contactsDataUrl = "";
  if (includeContacts) {
    const cX = Math.max(0, Math.min(imgSize.width - 80, relLeft + Math.round(56 * sf)));
    const cY = Math.max(0, Math.min(imgSize.height - 80, relTop + Math.round(62 * sf)));
    const cW = Math.max(100, Math.min(imgSize.width - cX, sideSkip - Math.round(60 * sf)));
    const cH = Math.max(120, Math.min(imgSize.height - cY, wxH - Math.round(70 * sf)));
    if (cW >= 100 && cH >= 120) {
      contactsDataUrl = img.crop({ x: cX, y: cY, width: cW, height: cH }).toDataURL();
    }
  }

  return {
    ok: true,
    title: headerTitle,
    bodyDataUrl,
    headerDataUrl,
    contactsDataUrl,
    bypassFilter: Boolean(forceBypassFilter),
  };
}

function updateTrayMenu() {
  if (!tray) return;
  const pinned = Boolean(mainWin && mainWin.isAlwaysOnTop());
  const tpl = [
    { label: "打开半句 (Ctrl/⌘+Shift+B)", click: () => focusWindow() },
    { label: "剪贴板速回 (Ctrl/⌘+Shift+V)", click: () => quickPasteFromClipboard() },
  ];
  if (wechatBridge.isSupported()) {
    tpl.push({
      label: "读当前微信聊天 (Ctrl/⌘+Shift+S)",
      click: () => {
        focusWindow();
        if (mainWin && !mainWin.isDestroyed()) {
          mainWin.webContents.send("banju:trigger-wechat-capture");
        }
      },
    });
    tpl.push({
      label: "贴边吸附 PC 微信",
      type: "checkbox",
      checked: dockEnabled,
      click: () => setWeChatDock(!dockEnabled),
    });
    tpl.push({
      label: "静默伴侣（新消息自动判断）",
      type: "checkbox",
      checked: watchEnabled,
      click: () => setWeChatWatch(!watchEnabled),
    });
  }
  tpl.push(
    {
      label: "窗口置顶",
      type: "checkbox",
      checked: pinned,
      click: () => toggleAlwaysOnTop(),
    },
    { type: "separator" },
    {
      label: "退出半句",
      click: () => {
        quitting = true;
        app.quit();
      },
    },
  );
  tray.setContextMenu(Menu.buildFromTemplate(tpl));
}

function toggleAlwaysOnTop() {
  if (!mainWin) return false;
  const next = !mainWin.isAlwaysOnTop();
  mainWin.setAlwaysOnTop(next, "floating");
  mainWin.webContents.send("banju:always-on-top-changed", next);
  updateTrayMenu();
  return next;
}

function createWindow() {
  const dark = nativeTheme.shouldUseDarkColors;
  mainWin = new BrowserWindow({
    width: 1180,
    height: 780,
    minWidth: 420,
    minHeight: 640,
    title: "半句",
    icon: iconPathForWindow(),
    backgroundColor: dark ? "#000000" : "#f5f5f7",
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  mainWin.setMenuBarVisibility(false);
  mainWin.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url);
    return { action: "deny" };
  });
  mainWin.webContents.on("will-navigate", (e, url) => {
    if (!url.startsWith(serverOrigin) && /^https?:\/\//i.test(url)) {
      e.preventDefault();
      void shell.openExternal(url);
    }
  });

  mainWin.on("close", (e) => {
    if (!quitting && tray) {
      e.preventDefault();
      mainWin.hide();
    }
  });

  mainWin.on("closed", () => {
    mainWin = null;
  });

  void mainWin.loadURL(`${serverOrigin}/#/app`);
}

function createTray() {
  const rawIcon = nativeImage.createFromPath(path.join(__dirname, "assets", "icon.png"));
  const icon = rawIcon.resize({ width: process.platform === "darwin" ? 18 : 20 });
  tray = new Tray(icon);
  tray.setToolTip("半句 · 临场回复工作台");
  tray.on("click", () => toggleWindow());
  updateTrayMenu();
}

function registerUpdateHandlers() {
  const windowsInstalled = app.isPackaged && process.platform === "win32" && !process.env.PORTABLE_EXECUTABLE_FILE;
  const windowsUpdates = windowsInstalled
    ? createWindowsUpdates(require("electron-updater").autoUpdater, app.getVersion(), (status) => {
        if (mainWin && !mainWin.isDestroyed()) mainWin.webContents.send("banju:update-status", status);
      })
    : null;
  // electron-updater 发出事件后才退出，避免「关闭到托盘」拦住安装。
  if (windowsUpdates) nativeAutoUpdater.on("before-quit-for-update", () => { quitting = true; });
  const isWorkbench = (event) => {
    const frame = event.senderFrame;
    return event.sender === mainWin?.webContents && frame && frame === event.sender.mainFrame && URL.canParse(frame.url) &&
      new URL(frame.url).origin === serverOrigin;
  };
  ipcMain.handle("banju:check-update", (event) => {
    if (isWorkbench(event)) return windowsUpdates ? windowsUpdates.check() : checkForUpdates();
  });
  ipcMain.handle("banju:download-update", (event) => {
    if (isWorkbench(event)) return windowsUpdates?.download();
  });
  ipcMain.handle("banju:install-update", (event) => {
    if (isWorkbench(event)) return windowsUpdates?.install();
  });
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on("second-instance", () => focusWindow());

  app.whenReady().then(async () => {
    await createStaticServer();
    registerUpdateHandlers();
    createWindow();
    createTray();

    globalShortcut.register(SHORTCUT, () => toggleWindow());
    globalShortcut.register(SHORTCUT_PASTE, () => quickPasteFromClipboard());
    if (wechatBridge.isSupported()) {
      globalShortcut.register(SHORTCUT_WECHAT, () => {
        focusWindow();
        if (mainWin && !mainWin.isDestroyed()) {
          mainWin.webContents.send("banju:trigger-wechat-capture");
        }
      });
    }

    ipcMain.handle("banju:get-always-on-top", () => Boolean(mainWin && mainWin.isAlwaysOnTop()));
    ipcMain.handle("banju:toggle-always-on-top", () => toggleAlwaysOnTop());
    ipcMain.handle("banju:read-clipboard", () => String(clipboard.readText() || "").trim().slice(0, 6000));
    ipcMain.handle("banju:hide-window", () => {
      if (mainWin && !mainWin.isDestroyed() && !mainWin.isAlwaysOnTop()) {
        mainWin.hide();
        return true;
      }
      return false;
    });
    ipcMain.handle("banju:wechat-dock-state", () => ({
      enabled: dockEnabled,
      supported: wechatBridge.isSupported(),
    }));
    ipcMain.handle("banju:wechat-dock-toggle", () => setWeChatDock(!dockEnabled));
    ipcMain.handle("banju:wechat-watch-state", () => ({
      enabled: watchEnabled,
      supported: wechatBridge.isSupported(),
    }));
    ipcMain.handle("banju:wechat-watch-toggle", () => setWeChatWatch(!watchEnabled));
    ipcMain.handle("banju:wechat-capture", (_evt, opts) =>
      captureWeChatAndSend(Boolean(opts && opts.bypassFilter), Boolean(opts && opts.includeContacts)),
    );
    ipcMain.handle("banju:wechat-focus", () => wechatBridge.focusWeChat());
    ipcMain.handle("banju:get-version", () => app.getVersion());
    ipcMain.handle("banju:open-external", async (_evt, url) => {
      if (/^https?:\/\//i.test(url)) await shell.openExternal(url);
    });
    const isLocalWorkbench = (event) => {
      const frame = event?.senderFrame;
      return (
        event?.sender === mainWin?.webContents &&
        frame &&
        frame === event.sender.mainFrame &&
        URL.canParse(frame.url) &&
        new URL(frame.url).origin === serverOrigin
      );
    };
    ipcMain.handle("banju:write-clipboard", (event, text) => {
      if (!isLocalWorkbench(event)) return false;
      clipboard.writeText(String(text || "").slice(0, 24000));
      return true;
    });
    ipcMain.handle("banju:agent-detect", (event) => {
      if (!isLocalWorkbench(event)) return { ok: false, clis: [], ollama: { running: false, baseUrl: "", models: [] }, lmStudio: { running: false, baseUrl: "", models: [] }, desktopApps: [] };
      return detectAgents();
    });
    ipcMain.handle("banju:agent-generate", async (event, config, packet) => {
      if (!isLocalWorkbench(event)) return { ok: false, error: "来源未授权" };
      try {
        return await generateViaAgent(config, packet, (txt) => clipboard.writeText(String(txt || "")));
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err || "Agent 调用失败") };
      }
    });
    ipcMain.handle("banju:agent-test", async (event, config) => {
      if (!isLocalWorkbench(event)) return { ok: false, error: "来源未授权" };
      try {
        return await testAgentConnection(config);
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err || "连通测试失败") };
      }
    });

    app.on("activate", () => {
      if (!mainWin) createWindow();
      else focusWindow();
    });
  });

  app.on("before-quit", () => {
    quitting = true;
    if (dockTimer) {
      clearInterval(dockTimer);
      dockTimer = null;
    }
    if (watchTimer) {
      clearInterval(watchTimer);
      watchTimer = null;
    }
    wechatBridge.dispose();
    globalShortcut.unregisterAll();
    if (server) {
      server.close();
      server = null;
    }
  });

  app.on("window-all-closed", () => {
    if (process.platform !== "darwin" && quitting) {
      app.quit();
    }
  });
}
