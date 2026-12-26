# -*- coding: utf-8 -*-
"""把 web/dist 打成一个可上传的 Pages 目录。

为什么需要这一步
----------------
`npm run build` 会把 `web/dist` 清空重写，所以不能把
Pages 专属文件直接放进去——每次构建都会被删掉。

这个脚本做三件事：
1. 建 `dist-pages/`
2. 拷 `web/dist/*`（含 vite 从 public/ 带过来的 `_headers`、`sw.js`、图标）
3. （已停止）不再拷 `deploy/pages/_worker.js`：站点是纯静态，转发只走 banju-relay

然后 `wrangler pages deploy dist-pages --project-name banju` 就能带上同源的
`/api/relay`。注意：deploy/pages/functions/ 是旧版 Functions 目录，已不参与
打包（纯静态；同源转发这条入口已在 3.44.6 拆掉）。
"""

from __future__ import annotations

import shutil
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DIST = ROOT / "web" / "dist"
WORKER = ROOT / "deploy" / "pages" / "_worker.js"
OUT = ROOT / "dist-pages"


def main() -> int:
    if not DIST.exists():
        print("先跑 cd web && npm run build", file=sys.stderr)
        return 1

    if OUT.exists():
        shutil.rmtree(OUT)
    OUT.mkdir(parents=True)

    for item in DIST.iterdir():
        dst = OUT / item.name
        if item.is_dir():
            shutil.copytree(item, dst)
        else:
            shutil.copy2(item, dst)

    # 拷 _worker.js：Pages Functions（高级模式）只做「同源转发」，自己不含任何 Key，
    # 也不碰上游 —— /api/* 原样转给 banju-api，/relay/* 原样转给 banju-relay，
    # 账号、额度、鉴权全在 Worker 那边照旧。
    # 为什么需要它：`*.workers.dev` 在大陆被 DNS 污染 + TCP 阻断，直连必失败；
    # `*.pages.dev` 可达，Pages → Worker 的 CF 内部 fetch 正常（2026-11-27 实测）。
    if WORKER.exists():
        shutil.copy2(WORKER, OUT / "_worker.js")

    total = sum(1 for _ in OUT.rglob("*") if _.is_file())
    print(f"dist-pages/ 就绪：{total} 个文件")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
