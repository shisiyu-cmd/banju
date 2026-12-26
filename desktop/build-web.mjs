import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const DESKTOP_DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(DESKTOP_DIR, "..");
const WEB_DIR = path.join(ROOT_DIR, "web");
const WEB_DIST = path.join(WEB_DIR, "dist");
const OUT_DIST = path.join(DESKTOP_DIR, "web-dist");

const BUILD_ENV = {
  ...process.env,
  MRW_REMOTE: "1",
  VITE_API_BASE: process.env.VITE_API_BASE || "https://banju.example.com",
  VITE_TURNSTILE_SITE_KEY: process.env.VITE_TURNSTILE_SITE_KEY || "YOUR_TURNSTILE_SITE_KEY",
};

function runNode(scriptPath, args, cwd) {
  execFileSync(process.execPath, [scriptPath, ...args], {
    cwd,
    env: BUILD_ENV,
    stdio: "inherit",
  });
}

function collectProbes() {
  const out = [];
  const bundlePath = path.join(
    ROOT_DIR,
    "plugin",
    "skills",
    "material-library",
    "references",
    "knowledge",
    "_bundle.json",
  );
  if (fs.existsSync(bundlePath)) {
    const data = JSON.parse(fs.readFileSync(bundlePath, "utf8"));
    for (const e of (data.entries || []).slice(0, 400)) {
      const t = String(e?.text || "").trim();
      if (t.length >= 16) {
        out.push(["knowledge", t.slice(0, 20)]);
        if (out.length >= 3) break;
      }
    }
  }
  const playbookPath = path.join(ROOT_DIR, "data", "distill", "playbook.client.json");
  if (fs.existsSync(playbookPath)) {
    const pb = JSON.parse(fs.readFileSync(playbookPath, "utf8"));
    const walk = (node, depth = 0) => {
      if (depth > 4 || out.length >= 6) return;
      if (typeof node === "string" && node.length >= 16) {
        out.push(["playbook", node.slice(0, 20)]);
      } else if (Array.isArray(node)) {
        for (const item of node.slice(0, 5)) walk(item, depth + 1);
      } else if (node && typeof node === "object") {
        for (const val of Object.values(node)) walk(val, depth + 1);
      }
    };
    walk(pb);
  }
  return out;
}

function verifyDesktopBundlePrivacy() {
  const assetsDir = path.join(OUT_DIST, "assets");
  const jsFiles = fs.readdirSync(assetsDir).filter((f) => f.endsWith(".js")).sort();
  const blobs = jsFiles.map((f) => [f, fs.readFileSync(path.join(assetsDir, f), "utf8")]);
  const probes = collectProbes();
  if (!probes.length) {
    throw new Error("未找到隐私校验探针样本");
  }
  let leaked = 0;
  for (const [kind, needle] of probes) {
    const hit = blobs.find(([, content]) => content.includes(needle));
    if (hit) {
      console.error(`FOUND [${kind}] ${JSON.stringify(needle)} -> ${hit[0]}`);
      leaked += 1;
    } else {
      console.log(`absent [${kind}] ${JSON.stringify(needle)}`);
    }
  }
  console.log(`desktop web-dist leaked probes: ${leaked} of ${probes.length}`);
  if (leaked > 0) {
    throw new Error(`桌面前端产物检测到核心语料泄露 (${leaked}/${probes.length})`);
  }
}

function copyDirRecursive(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  for (const ent of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, ent.name);
    const d = path.join(dest, ent.name);
    if (ent.isDirectory()) copyDirRecursive(s, d);
    else fs.copyFileSync(s, d);
  }
}

console.log("[desktop] building remote web bundle...");
runNode(path.join(WEB_DIR, "node_modules", "typescript", "bin", "tsc"), ["--noEmit", "-p", "tsconfig.json"], WEB_DIR);
runNode(path.join(WEB_DIR, "node_modules", "vite", "bin", "vite.js"), ["build"], WEB_DIR);

fs.rmSync(OUT_DIST, { recursive: true, force: true });
copyDirRecursive(WEB_DIST, OUT_DIST);
console.log(`[desktop] copied web/dist -> desktop/web-dist`);

verifyDesktopBundlePrivacy();
