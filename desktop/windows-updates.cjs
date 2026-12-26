const path = require("node:path");
const { existsSync } = require("node:fs");

function createWindowsUpdates(updater, current, notify, executable = process.execPath) {
  // 安装器必须覆盖当前安装目录。旧版手动放进 Programs 的安装没有 NSIS 路径记录。
  const dir = path.dirname(executable);
  const programs = process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, "Programs", "半句");
  const manual = programs && dir.toLowerCase() === programs.toLowerCase() && path.basename(executable) === "半句.exe";
  const installed = existsSync(path.join(dir, "Uninstall " + path.basename(executable, ".exe") + ".exe"));
  if (manual || installed) updater.installDirectory = dir;
  updater.autoDownload = false;
  updater.autoInstallOnAppQuit = false;
  updater.allowPrerelease = false;
  updater.allowDowngrade = false;
  updater.disableWebInstaller = true;

  let state = { current, latest: current, status: "idle", percent: 0 };
  let pendingCheck;

  function set(status, fields = {}) {
    state = { ...state, status, retry: undefined, ...fields };
    notify(state);
    return state;
  }

  updater.on("download-progress", ({ percent }) => {
    if (state.status !== "downloading" || !Number.isFinite(percent)) return;
    const next = Math.max(state.percent, Math.min(100, Math.floor(percent)));
    if (next !== state.percent) set("downloading", { percent: next });
  });
  updater.on("error", () => {
    if (state.status === "installing") set("error", { retry: "install" });
    // 检查和下载的错误由对应 Promise 处理，避免重复通知。
  });

  return {
    check() {
      if (pendingCheck) return pendingCheck;
      if (["available", "downloading", "ready", "installing"].includes(state.status)) {
        return Promise.resolve(state);
      }
      set("checking");
      pendingCheck = Promise.resolve().then(() => updater.checkForUpdates()).then((result) => {
        if (!result) return set("error", { retry: "check" });
        if (!result.isUpdateAvailable) return set("idle", { latest: current, percent: 0 });
        return set("available", { latest: result.updateInfo.version, percent: 0 });
      }).catch(() => set("error", { retry: "check" })).finally(() => {
        pendingCheck = undefined;
      });
      return pendingCheck;
    },
    async download() {
      if (state.status !== "available" && state.retry !== "download") return state;
      set("downloading", { percent: 0 });
      try {
        const files = await updater.downloadUpdate();
        if (!files.length) return set("error", { retry: "download" });
        return set("ready", { percent: 100 });
      } catch {
        return set("error", { retry: "download" });
      }
    },
    install() {
      if (state.status !== "ready" && state.retry !== "install") return state;
      set("installing");
      try {
        updater.quitAndInstall(true, true);
      } catch {
        if (state.status === "installing") set("error", { retry: "install" });
      }
      return state;
    },
  };
}

module.exports = { createWindowsUpdates };
