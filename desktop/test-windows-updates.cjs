const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const { createWindowsUpdates } = require("./windows-updates.cjs");

test("Windows updater targets the existing manual installation only in its dedicated directory", () => {
  const manual = new EventEmitter();
  const previous = process.env.LOCALAPPDATA;
  try {
    process.env.LOCALAPPDATA = path.join(__dirname, "fixture");
    const dir = path.join(process.env.LOCALAPPDATA, "Programs", "半句");
    createWindowsUpdates(manual, "0.0.1", () => {}, path.join(dir, "半句.exe"));
    assert.equal(manual.installDirectory, dir);
    const unpacked = new EventEmitter();
    createWindowsUpdates(unpacked, "0.0.1", () => {}, path.join(__dirname, "win-unpacked", "半句.exe"));
    assert.equal(unpacked.installDirectory, undefined);
  } finally {
    if (previous === undefined) delete process.env.LOCALAPPDATA;
    else process.env.LOCALAPPDATA = previous;
  }
});

test("Windows updater waits for a download and user confirmation, including retries", async () => {
  const updater = new EventEmitter();
  const updates = [];
  let checks = 0;
  let downloads = 0;
  let installs = 0;
  updater.checkForUpdates = async () => {
    if (++checks === 1) throw new Error("network");
    return { isUpdateAvailable: true, updateInfo: { version: "3.46.1" } };
  };
  updater.downloadUpdate = async () => {
    updater.emit("download-progress", { percent: 42.8 });
    if (++downloads === 1) throw new Error("download interrupted");
    return ["cached.exe"];
  };
  updater.quitAndInstall = (silent, restart) => {
    assert.equal(silent && restart, true);
    if (++installs === 1) updater.emit("error", new Error("installer refused"));
  };

  const controller = createWindowsUpdates(updater, "3.46.0", (state) => updates.push(state));
  assert.equal(updater.autoDownload, false);
  assert.equal(updater.autoInstallOnAppQuit, false);
  assert.equal(controller.install().status, "idle");
  const checking = controller.check();
  assert.equal(controller.check(), checking);
  assert.equal((await checking).retry, "check");
  assert.equal((await controller.check()).status, "available");
  assert.equal(downloads, 0);
  assert.equal((await controller.download()).retry, "download");
  assert.equal((await controller.download()).status, "ready");
  assert.ok(updates.some(({ status, percent }) => status === "downloading" && percent === 42));
  assert.equal(installs, 0);
  assert.equal(controller.install().retry, "install");
  assert.equal(controller.install().status, "installing");
  assert.equal(controller.install().status, "installing");
  assert.equal(installs, 2);
});

test("Pages serves only release-backed Windows update assets and preserves byte ranges", async (t) => {
  const worker = readFileSync(path.join(__dirname, "../deploy/pages/_worker.js"), "utf8");
  const { default: pages } = await import("data:text/javascript;base64," + Buffer.from(worker).toString("base64"));
  const installer = "Banju-3.46.1-Windows-nsis.exe";
  let assets = [{ name: installer }];
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    calls.push(String(url));
    if (url.includes("/releases?per_page=10")) return Response.json([
      { tag_name: "v3.46.2", prerelease: true, assets: [{ name: "Banju-3.46.2-Windows-nsis.exe" }, { name: "latest.yml" }] },
      { tag_name: "v3.46.1", assets },
    ]);
    if (url.endsWith("/releases/latest")) return Response.json({ tag_name: "v3.46.0", assets: [] });
    if (url.endsWith("/latest.yml")) return new Response("version: 3.46.1");
    if (url.endsWith("/" + installer)) {
      assert.equal(new Headers(init.headers).get("range"), "bytes=0-2");
      return new Response("ABC", { status: 206, headers: { "content-range": "bytes 0-2/8", "accept-ranges": "bytes" } });
    }
    throw new Error("unexpected fetch");
  });
  const request = (filename, init) => pages.fetch(new Request("https://banju.example.com/download/" + filename, init), {});
  assert.equal((await request("windows/latest.yml")).status, 404);
  assets = [...assets, { name: "latest.yml" }];
  const manifest = await request("windows/latest.yml");
  assert.equal(manifest.status, 200);
  assert.equal(manifest.headers.get("cache-control"), "no-store");
  assert.equal(await manifest.text(), "version: 3.46.1");
  assert.match(calls.at(-1), /releases\/download\/v3\.46\.1\/latest\.yml$/);
  const range = await request("windows/" + installer, { headers: { range: "bytes=0-2" } });
  assert.equal(range.status, 206);
  assert.equal(range.headers.get("content-range"), "bytes 0-2/8");
  assert.equal(await range.text(), "ABC");
  assert.equal((await (await request("latest.json")).json()).tag_name, "v3.46.0");
  assert.equal((await request("windows/Banju-3.46.1-Windows-portable.exe")).status, 404);
});
