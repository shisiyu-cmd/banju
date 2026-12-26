# -*- coding: utf-8 -*-
"""把 MiSans（小米，可商用）与 Inter 的字形切片搬到 web/public/fonts/。

为什么要自己托管
----------------
`-apple-system` 只在苹果设备上生效；Windows 上中文会落到微软雅黑，拉丁文落到
Segoe UI —— 两套字形、两套字重，读起来就是「拼出来的」。MiSans 的骨架接近
苹方（低对比、笔画均匀、中宫略松），Inter 的拉丁与数字接近 SF Pro，两者叠在
一起就能在 Windows 上得到接近 macOS 的观感。

做法
----
MiSans 官方 npm 包已经把字体按 unicode-range 切成 56 片（浏览器只下载用到的
那几片），这里只做两件事：搬文件 + 把 CSS 里的相对路径改成 /fonts/...。
Inter 只要 latin 与 latin-ext 两片。

产物
----
web/public/fonts/fonts.css
web/public/fonts/misans/*.woff2
web/public/fonts/inter/*.woff2
"""

from __future__ import annotations

import re
import shutil
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
WEB = ROOT / "web"
NODE = WEB / "node_modules"
OUT = WEB / "public" / "fonts"


def pack_misans() -> int:
    src = NODE / "misans" / "lib" / "Normal"
    css = src / "MiSansVF.min.css"
    if not css.exists():
        print("缺 MiSans 包：npm i misans", flush=True)
        return 0
    dst = OUT / "misans"
    dst.mkdir(parents=True, exist_ok=True)
    text = css.read_text(encoding="utf-8")
    names = set(re.findall(r"url\('([^']+\.woff2)'\)", text))
    for name in names:
        shutil.copy2(src / name, dst / name)
    text = re.sub(r"url\('([^']+\.woff2)'\)", r"url('/fonts/misans/\1')", text)
    (OUT / "misans.css").write_text(text, encoding="utf-8")
    return len(names)


def pack_inter() -> int:
    src = NODE / "@fontsource-variable" / "inter"
    dst = OUT / "inter"
    dst.mkdir(parents=True, exist_ok=True)
    want = ["latin", "latin-ext"]
    blocks = []
    for name in want:
        f = src / "files" / f"inter-{name}-wght-normal.woff2"
        if not f.exists():
            continue
        shutil.copy2(f, dst / f.name)
        rng = re.search(
            r"/\* inter-%s-wght-normal \*/.*?unicode-range:\s*([^;]+);" % re.escape(name),
            (src / "wght.css").read_text(encoding="utf-8"),
            re.S,
        )
        blocks.append(
            "@font-face{font-family:'Inter';font-style:normal;font-display:swap;"
            "font-weight:100 900;"
            "src:url('/fonts/inter/%s') format('woff2-variations');"
            "unicode-range:%s}" % (f.name, rng.group(1).strip() if rng else "U+0-10FFFF")
        )
    (OUT / "inter.css").write_text("\n".join(blocks) + "\n", encoding="utf-8")
    return len(blocks)


def main() -> int:
    OUT.mkdir(parents=True, exist_ok=True)
    (OUT / "misans").mkdir(exist_ok=True)
    (OUT / "inter").mkdir(exist_ok=True)
    n1 = pack_misans()
    n2 = pack_inter()
    head = (OUT / "inter.css").read_text(encoding="utf-8")
    body = (OUT / "misans.css").read_text(encoding="utf-8")
    (OUT / "fonts.css").write_text(head + body, encoding="utf-8")
    size = sum(f.stat().st_size for f in OUT.rglob("*.woff2")) / 1024 / 1024
    print(f"fonts/ 就绪：MiSans {n1} 片 + Inter {n2} 片，共 {size:.2f} MB（按需加载）")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
