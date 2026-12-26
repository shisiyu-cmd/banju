const { app } = require("electron");
const { autoUpdater } = require("electron-updater");
const { createWindowsUpdates } = require("./windows-updates.cjs");
const fs = require("node:fs");
const path = require("node:path");

const root = fs.readFileSync(path.join(__dirname, "root.txt"), "utf8");
const profile = path.join(root, "profile");
fs.mkdirSync(profile, { recursive: true });
app.setPath("userData", profile);
app.setPath("cache", profile);
const append = (data) => fs.appendFileSync(path.join(root, "run.jsonl"), JSON.stringify(data) + "\n");

app.whenReady().then(async () => {
  const version = app.getVersion();
  const saved = path.join(profile, "saved-message");
  if (version === "0.0.2") {
    append({ version, preserved: fs.readFileSync(saved, "utf8") === "fixture data" });
    app.quit();
    return;
  }
  fs.writeFileSync(saved, "fixture data");
  const updates = createWindowsUpdates(autoUpdater, version, (state) => append({ version, ...state }));
  if (autoUpdater.installDirectory !== path.dirname(process.execPath)) throw Error("missing NSIS install directory");
  const found = await updates.check();
  if (found.status !== "available" || found.latest !== "0.0.2") throw Error("new fixture release was not discovered");
  if ((await updates.download()).status !== "ready") throw Error("fixture download did not finish");
  if (process.env.BANJU_TEST_INSTALL === "1") {
    const result = updates.install();
    if (result.status !== "installing") throw Error("fixture install did not start");
    setTimeout(() => {
      append({ error: "fixture did not quit for the installer" });
      app.exit(1);
    }, 12000).unref();
  }
  else app.quit();
}).catch((error) => {
  append({ error: error.message });
  app.exit(1);
});
