# -*- coding: utf-8 -*-
"""生成 PWA 图标。没有图标就装不成 PWA，所以用代码画，不留外部依赖。

画的是一个对话气泡里的一条横线 —— 意思是「一句话」。
"""

from __future__ import annotations

import os

from PIL import Image, ImageDraw

HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(HERE, "web", "icons")

BG = (17, 19, 24)
ACCENT = (76, 141, 255)


def draw(size):
    img = Image.new("RGB", (size, size), BG)
    d = ImageDraw.Draw(img)
    p = size / 512.0

    # 圆角气泡
    box = (64 * p, 96 * p, 448 * p, 384 * p)
    d.rounded_rectangle(box, radius=72 * p, fill=ACCENT)
    # 气泡尾巴
    d.polygon([(150 * p, 380 * p), (150 * p, 448 * p), (232 * p, 380 * p)],
              fill=ACCENT)
    # 里面的一条横线
    d.rounded_rectangle((144 * p, 216 * p, 368 * p, 254 * p),
                        radius=19 * p, fill=BG)
    return img


def main():
    os.makedirs(OUT, exist_ok=True)
    for size in (192, 512):
        path = os.path.join(OUT, "icon-%d.png" % size)
        draw(size).save(path, "PNG", optimize=True)
        print("wrote", path)


if __name__ == "__main__":
    main()
