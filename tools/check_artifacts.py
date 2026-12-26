# -*- coding: utf-8 -*-
"""把一整套图标 + 签名产物整理到文档里要引用的位置。

（这个脚本只做复制与校验，真正的生成在 tools/make_icons.py。）
"""

import io
import os
import shutil

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))


def main():
    checks = [
        ("图标主图", os.path.join(ROOT, "data", "icon", "icon-1024.png")),
        ("PWA 512", os.path.join(ROOT, "web", "public", "icons", "icon-512.png")),
        ("Android 发布包", os.path.join(ROOT, "app", "build", "banju-release.apk")),
        ("Android 商店包", os.path.join(ROOT, "app", "build", "banju-release.aab")),
        ("签名证书", os.path.join(ROOT, "app", "keystore", "banju-release.jks")),
    ]
    for name, path in checks:
        ok = os.path.exists(path)
        size = "%.1f KB" % (os.path.getsize(path) / 1024) if ok else "-"
        print("%-14s %-6s %10s  %s" % (name, "有" if ok else "缺", size, path))


if __name__ == "__main__":
    main()
