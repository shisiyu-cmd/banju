#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""一键发布：构建 → 自检 → 部署 → 线上核对。

为什么要有这个脚本 —— 下面四条命令以前都是手敲的，每一条都真的踩过：

1. **环境变量不跟人走**。pwsh 每次调用是独立进程，`VITE_API_BASE` 设在上一条命令里，
   下一条就没有；漏一次就产出「没有 API 地址」的页面并部署上线（2026-11-29 真发生过）。
2. **忘了 MRW_REMOTE=1**，产物会悄悄退回本机模式：`localmode` chunk 从 9.7KB 涨到 1.2MB，
   线上就带着离线内核跑了。现在构建后立刻检查这个体积。
3. **esbuild 往 %LOCALAPPDATA%\\Temp 写**，受限终端直接 `Access is denied`。
   脚本把 TEMP/TMP 指到仓库里的 `.tmp/`。
4. **部署顺序**：先 relay、再 Worker、最后 Pages。反了就是「页面已经发了、接口还是旧的」。

用法：

    python -X utf8 tools/release.py                # 全量：构建 + relay + worker + pages
    python -X utf8 tools/release.py --build-only   # 只构建和自检，不部署
    python -X utf8 tools/release.py --skip-relay --skip-worker   # 只发网站
    python -X utf8 tools/release.py --dry          # 只打印将执行的命令

代理账号：`deploy/SECRETS.local.md` 里没有 Cloudflare API Token，用的是 wrangler 的
OAuth 登录态。本机可用的是 `.tmp/xdg2/.wrangler/config/default.toml`（脚本默认指这里，
可用 `MRW_XDG_CONFIG_HOME` 覆盖）；账号 ID 同理，用 `CLOUDFLARE_ACCOUNT_ID` 覆盖。
"""

from __future__ import annotations

import argparse
import io
import json
import os
import re
import shutil
import subprocess
import sys
import time

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
WEB = os.path.join(ROOT, "web")
TMP = os.path.join(ROOT, ".tmp")

SITE_ORIGIN = "https://banju.example.com"
API_BASE = "https://banju-api.example.workers.dev"
TURNSTILE_KEY = "YOUR_TURNSTILE_SITE_KEY"
PAGES_PROJECT = "banju"
PAGES_BRANCH = "main"


# ---------------------------------------------------------------- 基础工具

STEP = 0


def say(title: str) -> None:
    global STEP
    STEP += 1
    print("\n== %d. %s" % (STEP, title), flush=True)


def run(cmd, cwd=None, env=None, capture=False, check=True):
    shown = " ".join(cmd) if isinstance(cmd, list) else cmd
    print("   $ %s" % shown, flush=True)
    if DRY:
        return ""
    t0 = time.time()
    got = subprocess.run(
        cmd,
        cwd=cwd or ROOT,
        env=env or build_env(),
        shell=isinstance(cmd, str),
        stdout=subprocess.PIPE if capture else None,
        stderr=subprocess.STDOUT if capture else None,
        text=True,
        encoding="utf-8",
        errors="replace",
    )
    if capture:
        out = got.stdout or ""
        for line in out.splitlines():
            if line.strip():
                print("     " + line.rstrip(), flush=True)
    print("   -> exit %d（%.1fs）" % (got.returncode, time.time() - t0), flush=True)
    if check and got.returncode != 0:
        sys.exit("   失败：%s" % shown)
    return got.stdout or ""


def build_env() -> dict:
    env = dict(os.environ)
    env["TEMP"] = env["TMP"] = os.path.join(TMP, "tmp")
    os.makedirs(env["TEMP"], exist_ok=True)
    env["MRW_REMOTE"] = "1"
    # 同源模式：前端只打 /api/* 和 /relay/*（由 Pages _worker.js 反代给 Worker），浏览器全程不碰 *.workers.dev
    env["MRW_SAME_ORIGIN"] = "1"
    env["VITE_API_BASE"] = ""
    env["VITE_TURNSTILE_SITE_KEY"] = TURNSTILE_KEY
    env["PYTHONIOENCODING"] = "utf-8"
    node_dir = os.path.dirname(NODE)
    env["PATH"] = node_dir + os.pathsep + env.get("PATH", "")
    env["XDG_CONFIG_HOME"] = os.environ.get("MRW_XDG_CONFIG_HOME", os.path.join(TMP, "xdg2"))
    env["CLOUDFLARE_ACCOUNT_ID"] = os.environ.get(
        "CLOUDFLARE_ACCOUNT_ID", "YOUR_CLOUDFLARE_ACCOUNT_ID"
    )
    return env


def find_node() -> str:
    # .tools/ 既可能在仓库里，也可能在仓库旁边（本机就是 ..\\.tools\\node\\node.exe）
    roots = [ROOT, os.path.abspath(os.path.join(ROOT, ".."))]
    cands = [os.environ.get("MRW_NODE")]
    for base in roots:
        cands += [
            os.path.join(base, ".tools", "node", "node.exe"),
            os.path.join(base, ".tools", "node", "node"),
        ]
    for cand in cands:
        if cand and os.path.exists(cand):
            return cand
    got = shutil.which("node")
    if got:
        return got
    sys.exit("找不到 node：放到 .tools/node/ 或用 MRW_NODE 指定")


def version() -> str:
    meta = json.load(io.open(os.path.join(ROOT, "version.json"), encoding="utf-8"))
    return str(meta["version"]).strip()


# ---------------------------------------------------------------- 各步

def check_version(v: str) -> bool:
    """版本号该在的文件里都在？少一处就是漏同步。"""
    places = [
        ("server/fusion_config.py", r'^VERSION = "%s"' % re.escape(v)),
        ("worker/wrangler.toml", r'VERSION = "%s"' % re.escape(v)),
        ("deploy/worker/wrangler.toml", r'VERSION = "%s"' % re.escape(v)),
        ("worker/src/index.ts", r'^const VERSION = "%s";' % re.escape(v)),
        ("worker/src/turn.ts", r'^const CACHE_VER = "%s";' % re.escape(v)),
        ("web/public/sw.js", r'^const CACHE_VERSION = "%s";' % re.escape(v)),
    ]
    bad = []
    for rel, pat in places:
        path = os.path.join(ROOT, rel)
        if not os.path.exists(path):
            bad.append(rel)
            continue
        text = io.open(path, encoding="utf-8").read()
        if not re.search(pat, text, re.M):
            bad.append(rel)
    for app in ("web", "desktop"):
        for filename in ("package.json", "package-lock.json"):
            rel = app + "/" + filename
            with io.open(os.path.join(ROOT, rel), encoding="utf-8") as f:
                data = json.load(f)
            if data.get("version") != v or (filename == "package-lock.json" and
                    data.get("packages", {}).get("", {}).get("version") != v):
                bad.append(rel)
    if bad:
        print("   !! 版本不一致（%s）：%s" % (v, ", ".join(bad)))
        print("      修法：python -X utf8 tools/sync_version.py")
        return False
    print("   版本 %s：%d 处一致" % (v, len(places) + 6))
    return True


def build() -> None:
    say("类型检查 tsc --noEmit")
    run([NODE, os.path.join(WEB, "node_modules", "typescript", "bin", "tsc"), "--noEmit", "-p", "tsconfig.json"], cwd=WEB)

    say("构建前端（远程模式）")
    run([NODE, os.path.join(WEB, "node_modules", "vite", "bin", "vite.js"), "build"], cwd=WEB)

    say("产物自检")
    assets = os.path.join(WEB, "dist", "assets")
    names = sorted(os.listdir(assets)) if os.path.isdir(assets) else []
    blobs = []
    for n in names:
        if n.endswith(".js"):
            with io.open(os.path.join(assets, n), encoding="utf-8", errors="replace") as f:
                blobs.append((n, f.read()))
    joined = "\n".join(t for _, t in blobs)

    problems = []
    if API_BASE in joined:
        problems.append("前端产物里仍残留 workers.dev 直连地址（应走同源 /api）")
    if TURNSTILE_KEY not in joined:
        problems.append("产物里没有 Turnstile 站点键")
    if "cv.Mat" in joined:
        problems.append("opencv 又被打进来了（OCR 应该只剩 onnxruntime）")
    local = [n for n, _ in blobs if n.startswith("localmode-")]
    for n in local:
        size = os.path.getsize(os.path.join(assets, n))
        if size > 64 * 1024:
            problems.append("localmode 体积 %.0fKB，疑似退回了本机模式" % (size / 1024))
    main = [n for n, _ in blobs if n.startswith("index-")]
    for n in main:
        size = os.path.getsize(os.path.join(assets, n))
        print("   主包 %s %.1f KB" % (n, size / 1024))
    for n in local:
        print("   本机模式 chunk %s %.1f KB" % (n, os.path.getsize(os.path.join(assets, n)) / 1024))
    if problems:
        sys.exit("   自检失败：\n     - " + "\n     - ".join(problems))
    print("   自检通过")

    say("打包 Pages（tools/pack_pages.py）")
    run([sys.executable, "-X", "utf8", os.path.join(ROOT, "tools", "pack_pages.py")])


def wrangler(args: list) -> str:
    entry = os.path.join(ROOT, "node_modules", "wrangler", "bin", "wrangler.js")
    return run([NODE, entry] + args, capture=True)


def deploy_relay() -> None:
    say("部署 relay（banju-relay）")
    wrangler(["deploy", "-c", "deploy/worker/wrangler.toml"])


def deploy_worker() -> None:
    say("重建 Worker 产物（worker/build.mjs）")
    run([NODE, os.path.join(ROOT, "worker", "build.mjs")])
    say("部署 Worker（banju-api）")
    wrangler(["deploy", "-c", "worker/wrangler.toml"])


def deploy_pages() -> None:
    say("部署 Pages（banju）")
    wrangler([
        "pages", "deploy", "dist-pages",
        "--project-name", PAGES_PROJECT,
        "--branch", PAGES_BRANCH,
        "--commit-dirty=true",
    ])


def verify() -> None:
    say("线上核对")
    if DRY:
        return
    import urllib.request

    def fetch(url: str) -> str:
        req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0 release-check"})
        with urllib.request.urlopen(req, timeout=20) as r:
            return r.read().decode("utf-8", "replace")

    v = version()
    health = json.loads(fetch(API_BASE + "/api/health"))
    ok_api = str(health.get("version")) == v
    print("   worker health：version=%s engine=%s -> %s" % (
        health.get("version"), health.get("engine"), "OK" if ok_api else "不一致"))

    sw = fetch("https://banju.pages.dev/sw.js")
    ok_sw = ('CACHE_VERSION = "%s"' % v) in sw
    print("   pages sw.js：%s -> %s" % (
        re.search(r'CACHE_VERSION = "[^"]+"', sw).group(0) if "CACHE_VERSION" in sw else "缺",
        "OK" if ok_sw else "不一致"))

    # 额外探测主域名（若刚切换 DNS 尚未生效则仅打印提示，不阻塞发布）
    try:
        custom_h = json.loads(fetch(SITE_ORIGIN + "/api/health"))
        print("   %s/api/health：version=%s -> %s" % (
            SITE_ORIGIN, custom_h.get("version"), "OK" if str(custom_h.get("version")) == v else "不一致"))
    except Exception as exc:
        print("   %s/api/health：暂不可达（%s）" % (SITE_ORIGIN, exc))

    if not (ok_api and ok_sw):
        sys.exit("   线上核对没通过：先别急着写 DEPLOYED.md")


def main() -> None:
    global NODE, DRY
    ap = argparse.ArgumentParser(description="构建 + 自检 + 部署 + 线上核对")
    ap.add_argument("--build-only", action="store_true", help="只构建和自检")
    ap.add_argument("--skip-relay", action="store_true")
    ap.add_argument("--skip-worker", action="store_true")
    ap.add_argument("--skip-pages", action="store_true")
    ap.add_argument("--skip-version-check", action="store_true")
    ap.add_argument("--no-verify", action="store_true", help="跳过线上核对")
    ap.add_argument("--dry", action="store_true", help="只打印命令")
    args = ap.parse_args()

    NODE = find_node()
    DRY = args.dry
    os.makedirs(TMP, exist_ok=True)
    v = version()
    print("半句发布：版本 %s" % v)
    print("node: %s" % NODE)
    if DRY:
        print("（--dry：只打印，不执行）")

    if not args.skip_version_check and not check_version(v):
        raise SystemExit("版本检查未通过，已停止构建和发布")

    build()
    if args.build_only:
        print("\n完成（只构建）")
        return

    if not args.skip_relay:
        deploy_relay()
    if not args.skip_worker:
        deploy_worker()
    if not args.skip_pages:
        deploy_pages()
    if not args.no_verify:
        verify()

    print("\n完成。记得把这次部署写进 deploy/DEPLOYED.md（含 Version ID 与回滚点）。")


NODE = ""
DRY = False

if __name__ == "__main__":
    main()
