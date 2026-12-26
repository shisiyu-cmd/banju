# -*- coding: utf-8 -*-
"""把 version.json 同步到所有需要版本号的地方。

现在只有一个来源：`version.json`。改完跑这个脚本，各处一起变：

    server/fusion_config.py        VERSION = "x.y.z"
    web/package.json               version
    web/package-lock.json          version + packages[""].version
    desktop/package.json           version
    desktop/package-lock.json      version + packages[""].version
    web/public/sw.js               CACHE_VERSION
    worker/src/index.ts            Worker 本地 fallback VERSION
    worker/src/turn.ts              D1 话术缓存 CACHE_VER
    worker/wrangler.toml           banju-api [vars].VERSION
    deploy/worker/wrangler.toml    banju-relay [vars].VERSION

（Android / Capacitor 壳已于 2026-11-13 删除；桌面端 Tauri 壳已于 2026-12-02 删除。）
"""

from __future__ import annotations

import io
import json
import os
import re
import sys

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))


def patch(path: str, pattern: str, repl: str) -> bool:
    if not os.path.exists(path):
        print("  跳过（不存在）: %s" % os.path.relpath(path, ROOT))
        return False
    text = io.open(path, encoding="utf-8").read()
    new, n = re.subn(pattern, repl, text, count=1, flags=re.M)
    if not n:
        print("  !! 没匹配到: %s" % os.path.relpath(path, ROOT))
        return False
    if new != text:
        io.open(path, "w", encoding="utf-8", newline="\n").write(new)
    try:
        shown = os.path.relpath(path, ROOT)
    except ValueError:                 # 跨盘符（D:\dev 的构建目录）
        shown = path
    print("  ok: %s" % shown)
    return True


def main():
    meta = json.load(io.open(os.path.join(ROOT, "version.json"), encoding="utf-8"))
    v = str(meta["version"]).strip()
    print("版本 %s" % v)
    ok = True

    ok = patch(os.path.join(ROOT, "server", "fusion_config.py"),
               r'^VERSION = ".*"$', 'VERSION = "%s"' % v) and ok

    # 只改根包版本，保留原有格式和全部依赖条目。
    for app in ("web", "desktop"):
        for filename in ("package.json", "package-lock.json"):
            path = os.path.join(ROOT, app, filename)
            ok = patch(path, r'^(  "version": ")[^"]+(")', rf'\g<1>{v}\2') and ok
            if filename == "package-lock.json":
                ok = patch(path, r'(^    "": \{\n(?:      "name": [^\n]+\n)?      "version": ")[^"]+(")',
                           rf'\g<1>{v}\2') and ok

    # Service Worker 的缓存壳版本：跟着发布号走，旧哈希资源才会被清掉
    ok = patch(os.path.join(ROOT, "web", "public", "sw.js"),
               r'const CACHE_VERSION = "[^"]*";',
               'const CACHE_VERSION = "%s";' % v) and ok

    # banju-api 的公开 VERSION 与源码 fallback；/api/health 优先读 env.VERSION。
    ok = patch(os.path.join(ROOT, "worker", "wrangler.toml"),
               r'^VERSION = ".*"$', 'VERSION = "%s"' % v) and ok
    ok = patch(os.path.join(ROOT, "worker", "src", "index.ts"),
               r'^const VERSION = ".*";$', 'const VERSION = "%s";' % v) and ok

    # 生成规则/过滤器有变化时必须同步缓存版本，避免14天D1旧结果继续命中。
    ok = patch(os.path.join(ROOT, "worker", "src", "turn.ts"),
               r'^const CACHE_VER = ".*";$', 'const CACHE_VER = "%s";' % v) and ok

    # 账号/relay Worker 同属一个发布版本；该文件不是 /api/health 的主版本来源。
    ok = patch(os.path.join(ROOT, "deploy", "worker", "wrangler.toml"),
               r'^VERSION = ".*"$', 'VERSION = "%s"' % v) and ok

    if not ok:
        print("\n版本同步失败：至少一个必需位置没有更新。")
        sys.exit(1)
    print("\n完成。发布前运行：node worker/build.mjs；cd web && npm run build")


if __name__ == "__main__":
    main()
