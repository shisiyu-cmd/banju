# -*- coding: utf-8 -*-
"""从一个 1024 主图生成所有平台的图标。

为什么要有这个脚本
------------------
图标曾散在几处：PWA（web/public/icons）、商店（1024 主图）；
（Android / 桌面端壳已删，只在显式传 --android / --tauri 时才会生成。）
手工导出容易漏，而且尺寸/命名一旦不统一，就会显示默认图标。

用法
----
    python -X utf8 tools/make_icons.py                      # 默认读 data/icon/icon-1024.png
    python -X utf8 tools/make_icons.py --source xxx.png

产出
----
    web/public/icons/             icon-512 / icon-192 / apple-touch-icon(180) / favicon-32
    app/icons/icon-1024.png       商店用主图（原样保存）
"""

from __future__ import annotations

import argparse
import os
import sys

from PIL import Image, ImageDraw

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
DEFAULT_SRC = os.path.join(ROOT, "data", "icon", "icon-1024.png")

# Android 各密度的启动图标尺寸
ANDROID_SIZES = {
    "mipmap-mdpi": 48,
    "mipmap-hdpi": 72,
    "mipmap-xhdpi": 96,
    "mipmap-xxhdpi": 144,
    "mipmap-xxxhdpi": 192,
}

# 自适应图标前景层：108dp 画布，内容占中间 66%（安全区）
ADAPTIVE = {"mipmap-mdpi": 108, "mipmap-hdpi": 162, "mipmap-xhdpi": 216,
            "mipmap-xxhdpi": 324, "mipmap-xxxhdpi": 432}

TAURI = ["32x32.png", "128x128.png", "128x128@2x.png", "icon.png"]


def draw_master(size: int = 1024) -> Image.Image:
    """按 logo.svg 的画法重绘一张**满幅**主图（没有透明圆角）。

    为什么不直接用截图：SVG 的四个角是透明的，截图会露出页面底色，
    做成图标就是脏边。系统自己会给图标加圆角（iOS 圆角矩形、Android 遮罩），
    所以主图应该是满幅的、边缘是渐变的。
    """
    k = size / 512.0                      # SVG 是 512 画布
    # 1) 对角渐变底
    grad = Image.new("RGB", (size, size))
    px = grad.load()
    c0, c1 = (61, 90, 254), (124, 108, 255)     # #3d5afe → #7c6cff
    for y in range(size):
        for x in range(size):
            t = (x + y) / (2.0 * size - 2.0)
            px[x, y] = (int(c0[0] + (c1[0] - c0[0]) * t),
                        int(c0[1] + (c1[1] - c0[1]) * t),
                        int(c0[2] + (c1[2] - c0[2]) * t))
    im = grad.convert("RGBA")

    # 2) 气泡：圆角矩形 + 左下角的尖
    bubble = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    d = ImageDraw.Draw(bubble)
    box = [int(120 * k), int(141 * k), int(392 * k), int(367 * k)]
    d.rounded_rectangle(box, radius=int(54 * k), fill=(255, 255, 255, 255))
    d.polygon([(int(154 * k), int(367 * k)),
               (int(120 * k), int(407 * k)),
               (int(120 * k), int(367 * k))], fill=(255, 255, 255, 255))

    # 3) 右半边半透明：先把整体降到 42%，再把左半边盖回纯白
    faded = bubble.copy()
    alpha = faded.split()[3].point(lambda a: int(a * 0.42))
    faded.putalpha(alpha)
    im = Image.alpha_composite(im, faded)

    solid = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    solid.paste(bubble, (0, 0), bubble)
    left = Image.new("L", (size, size), 0)
    ImageDraw.Draw(left).rectangle([0, 0, int(256 * k), size], fill=255)
    left = Image.composite(left, Image.new("L", (size, size), 0), bubble.split()[3])
    solid.putalpha(left)
    im = Image.alpha_composite(im, solid)

    # 4) 右边那个点
    dot = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    r = int(19 * k)
    cx, cy = int(335 * k), int(241 * k)
    ImageDraw.Draw(dot).ellipse([cx - r, cy - r, cx + r, cy + r],
                                fill=(255, 255, 255, 235))
    im = Image.alpha_composite(im, dot)
    return im


def rounded(im: Image.Image, radius_ratio: float) -> Image.Image:
    """把方图裁成圆角（Android 的圆形图标用椭圆遮罩）。"""
    size = im.size[0]
    mask = Image.new("L", (size, size), 0)
    d = ImageDraw.Draw(mask)
    r = int(size * radius_ratio)
    d.rounded_rectangle([0, 0, size - 1, size - 1], radius=r, fill=255)
    out = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    out.paste(im, (0, 0), mask)
    return out


def circle(im: Image.Image) -> Image.Image:
    size = im.size[0]
    mask = Image.new("L", (size, size), 0)
    ImageDraw.Draw(mask).ellipse([0, 0, size - 1, size - 1], fill=255)
    out = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    out.paste(im, (0, 0), mask)
    return out


def save(im: Image.Image, path: str) -> None:
    os.makedirs(os.path.dirname(path), exist_ok=True)
    im.save(path, "PNG", optimize=True)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--source", default=DEFAULT_SRC)
    ap.add_argument("--draw", action="store_true", help="按 logo.svg 的画法重绘满幅主图")
    ap.add_argument("--android", default="", help="Android 工程根目录（可选）")
    ap.add_argument("--tauri", default="", help="桌面端图标目录（可选；桌面壳已删除）")
    args = ap.parse_args()

    if args.draw:
        master = draw_master(1024)
        save(master, DEFAULT_SRC)
        print("已重绘满幅主图 → %s" % DEFAULT_SRC)
    else:
        if not os.path.exists(args.source):
            sys.exit("找不到主图：%s\n用 --draw 重绘，或放一张 1024×1024 的 PNG" % args.source)
        master = Image.open(args.source).convert("RGBA")
        if master.size != (1024, 1024):
            master = master.resize((1024, 1024), Image.LANCZOS)
        print("主图 %s" % (master.size,))

    # ---- PWA ----
    pwa = os.path.join(ROOT, "web", "public", "icons")
    for name in ("icon-512.png", "icon-192.png", "apple-touch-icon.png", "favicon-32.png"):
        px = {"icon-512.png": 512, "icon-192.png": 192,
              "apple-touch-icon.png": 180, "favicon-32.png": 32}[name]
        art = rounded(master.resize((px, px), Image.LANCZOS), 0.225)
        save(art, os.path.join(pwa, name))
    print("PWA 图标 %d 个 → %s" % (4, pwa))

    # ---- 商店主图 ----
    save(master, os.path.join(ROOT, "app", "icons", "icon-1024.png"))
    print("商店主图 → app/icons/icon-1024.png")

    # ---- Android ----
    if args.android:
        for folder, px in ANDROID_SIZES.items():
            base = os.path.join(args.android, "app", "src", "main", "res", folder)
            if not os.path.isdir(base):
                continue
            square = master.resize((px, px), Image.LANCZOS)
            save(square, os.path.join(base, "ic_launcher.png"))
            save(circle(square), os.path.join(base, "ic_launcher_round.png"))
        for folder, px in ADAPTIVE.items():
            base = os.path.join(args.android, "app", "src", "main", "res", folder)
            if not os.path.isdir(base):
                continue
            # 前景层：透明底，图标缩到 62% 居中（避开系统裁切）
            fg = Image.new("RGBA", (px, px), (0, 0, 0, 0))
            inner = int(px * 0.62)
            art = master.resize((inner, inner), Image.LANCZOS)
            fg.paste(art, ((px - inner) // 2, (px - inner) // 2), art)
            save(fg, os.path.join(base, "ic_launcher_foreground.png"))
            bg = Image.new("RGBA", (px, px), (61, 90, 254, 255))
            save(bg, os.path.join(base, "ic_launcher_background.png"))
        print("Android 图标 → %s" % args.android)

    # ---- 桌面（可选）----
    if args.tauri:
        tauri_dir = args.tauri
        for name in TAURI:
            px = {"32x32.png": 32, "128x128.png": 128,
                  "128x128@2x.png": 256, "icon.png": 512}[name]
            save(master.resize((px, px), Image.LANCZOS), os.path.join(tauri_dir, name))
        # Windows .ico：多尺寸
        ico = master.resize((256, 256), Image.LANCZOS)
        save(ico, os.path.join(tauri_dir, "icon.ico.tmp.png"))
        ico.save(os.path.join(tauri_dir, "icon.ico"),
                 sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)])
        os.remove(os.path.join(tauri_dir, "icon.ico.tmp.png"))
        # macOS .icns
        try:
            master.resize((512, 512), Image.LANCZOS).save(
                os.path.join(tauri_dir, "icon.icns"), format="ICNS")
        except Exception as exc:
            print("  icns 生成失败（不影响 Windows/Android）：%s" % exc)
        print("桌面图标 → %s" % tauri_dir)


if __name__ == "__main__":
    main()
