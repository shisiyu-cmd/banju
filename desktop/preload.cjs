const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("banjuDesktop", {
  isDesktop: true,
  platform: process.platform,
  getAlwaysOnTop: () => ipcRenderer.invoke("banju:get-always-on-top"),
  toggleAlwaysOnTop: () => ipcRenderer.invoke("banju:toggle-always-on-top"),
  onAlwaysOnTopChange: (cb) => {
    if (typeof cb !== "function") return () => {};
    const handler = (_event, val) => cb(Boolean(val));
    ipcRenderer.on("banju:always-on-top-changed", handler);
    return () => ipcRenderer.removeListener("banju:always-on-top-changed", handler);
  },
  readClipboard: () => ipcRenderer.invoke("banju:read-clipboard"),
  hideWindow: () => ipcRenderer.invoke("banju:hide-window"),
  getWeChatDockState: () => ipcRenderer.invoke("banju:wechat-dock-state"),
  toggleWeChatDock: () => ipcRenderer.invoke("banju:wechat-dock-toggle"),
  onWeChatDockChange: (cb) => {
    if (typeof cb !== "function") return () => {};
    const handler = (_event, val) => cb(Boolean(val));
    ipcRenderer.on("banju:wechat-dock-changed", handler);
    return () => ipcRenderer.removeListener("banju:wechat-dock-changed", handler);
  },
  getWeChatWatchState: () => ipcRenderer.invoke("banju:wechat-watch-state"),
  toggleWeChatWatch: () => ipcRenderer.invoke("banju:wechat-watch-toggle"),
  onWeChatWatchChange: (cb) => {
    if (typeof cb !== "function") return () => {};
    const handler = (_event, val) => cb(Boolean(val));
    ipcRenderer.on("banju:wechat-watch-changed", handler);
    return () => ipcRenderer.removeListener("banju:wechat-watch-changed", handler);
  },
  captureWeChat: (opts) => ipcRenderer.invoke("banju:wechat-capture", opts || {}),
  focusWeChat: () => ipcRenderer.invoke("banju:wechat-focus"),
  onTriggerWeChatCapture: (cb) => {
    if (typeof cb !== "function") return () => {};
    const handler = () => cb();
    ipcRenderer.on("banju:trigger-wechat-capture", handler);
    return () => ipcRenderer.removeListener("banju:trigger-wechat-capture", handler);
  },
  getVersion: () => ipcRenderer.invoke("banju:get-version"),
  checkUpdate: () => ipcRenderer.invoke("banju:check-update"),
  downloadUpdate: () => ipcRenderer.invoke("banju:download-update"),
  installUpdate: () => ipcRenderer.invoke("banju:install-update"),
  onUpdateStatus: (cb) => {
    if (typeof cb !== "function") return () => {};
    const handler = (_event, status) => cb(status);
    ipcRenderer.on("banju:update-status", handler);
    return () => ipcRenderer.removeListener("banju:update-status", handler);
  },
  onQuickPaste: (cb) => {
    if (typeof cb !== "function") return () => {};
    const handler = (_event, text) => cb(String(text || ""));
    ipcRenderer.on("banju:quick-paste", handler);
    return () => ipcRenderer.removeListener("banju:quick-paste", handler);
  },
  openExternal: (url) => ipcRenderer.invoke("banju:open-external", String(url || "")),
  writeClipboard: (text) => ipcRenderer.invoke("banju:write-clipboard", String(text || "")),
  detectAgents: () => ipcRenderer.invoke("banju:agent-detect"),
  agentGenerate: (config, packet) => ipcRenderer.invoke("banju:agent-generate", config || {}, packet || {}),
  testAgent: (config) => ipcRenderer.invoke("banju:agent-test", config || {}),
});
