# -*- coding: utf-8 -*-
"""从 web/public/icons/icon-512.png 生成桌面端图标 assets/icon.png 与 assets/icon.ico。"""
from __future__ import annotations

import pathlib
import shutil
import sys

ROOT = pathlib.Path(__file__).resolve().parent
SRC = ROOT.parent / "web" / "public" / "icons" / "icon-512.png"
ASSETS = ROOT / "assets"


def main() -> int:
    if not SRC.exists():
        print(f"missing source icon: {SRC}", file=sys.stderr)
        return 1
    ASSETS.mkdir(parents=True, exist_ok=True)
    png_out = ASSETS / "icon.png"
    ico_out = ASSETS / "icon.ico"
    shutil.copy2(SRC, png_out)

    from PIL import Image

    img = Image.open(png_out).convert("RGBA")
    img.save(
        ico_out,
        format="ICO",
        sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)],
    )
    print(f"generated {png_out.name} ({png_out.stat().st_size} B) and {ico_out.name} ({ico_out.stat().st_size} B)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
