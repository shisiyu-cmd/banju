# -*- coding: utf-8 -*-
"""静态资源：带 hash 的产物走长缓存，index.html 不缓存。"""

from __future__ import annotations

import mimetypes
import os
import posixpath

from api.core import HERE, err
import fusion_config as cfg
from urllib.parse import unquote

BUILD_HINT = """<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8">
<title>前端还没构建</title><style>
body{background:#0f1115;color:#e8ecf3;font:15px/1.7 -apple-system,"Microsoft YaHei",sans-serif;
max-width:640px;margin:12vh auto;padding:0 24px}
code{background:#1b1f29;padding:2px 6px;border-radius:5px;font-family:Consolas,monospace}
h1{font-size:18px}
</style></head><body>
<h1>前端还没构建</h1>
<p>后端是好的，但 <code>web/dist</code> 不存在，所以没有页面可以给。</p>
<p>先跑一次构建（只需要 Node，装一次就够）：</p>
<p><code>双击 build-web.bat</code></p>
<p>或者手动：<code>cd web</code> → <code>npm install</code> → <code>npm run build</code></p>
<p>然后刷新这个页面。开发时也可以用 <code>npm run dev</code> 走 5173 端口热更新。</p>
</body></html>"""

def static_root():
    """构建产物目录；没构建过就返回 None。

    以前这里会静默退回旧版静态目录，结果「忘了 build」表现为页面能打开
    但功能是旧的 —— 比直接说「还没构建」难排查得多。现在不兜底了。
    """
    if os.path.isfile(os.path.join(cfg.WEB_DIST, "index.html")):
        return cfg.WEB_DIST
    return None

def _read_file(full):
    with open(full, "rb") as fh:
        return fh.read()

def _send_file(h, full, rel):
    ctype = mimetypes.guess_type(full)[0] or "application/octet-stream"
    if rel.endswith(".js"):
        ctype = "application/javascript; charset=utf-8"
    elif rel.endswith((".html", ".css", ".webmanifest", ".json")):
        ctype += "; charset=utf-8"
    data = _read_file(full)
    h.send_response(200)
    h.send_header("Content-Type", ctype)
    h.send_header("Content-Length", str(len(data)))
    # 带 hash 的构建产物可以长缓存，其余不缓存
    if rel.startswith("assets/"):
        h.send_header("Cache-Control", "public, max-age=31536000, immutable")
    else:
        h.send_header("Cache-Control", "no-cache")
    if hasattr(h, "_security_headers"):
        h._security_headers()
    h.end_headers()
    h.wfile.write(data)
    return None

def serve_static(h, path):
    if path in ("/", ""):
        path = "/index.html"
    root = static_root()
    rel = posixpath.normpath(unquote(path)).lstrip("/")
    if rel.startswith("..") or ":" in rel:
        return err("bad path", 400)
    # /api/ 不走单页回退：不存在的接口应该 404 JSON，
    # 回一个 HTML 页面会让调用方在 JSON.parse 那里炸，报错也看不出根因。
    if rel == "api" or rel.startswith("api/"):
        return err("接口不存在：/%s" % rel, 404)

    if root is None:
        data = BUILD_HINT.encode("utf-8")
        h.send_response(503)
        h.send_header("Content-Type", "text/html; charset=utf-8")
        h.send_header("Content-Length", str(len(data)))
        if hasattr(h, "_security_headers"):
            h._security_headers()
        h.end_headers()
        h.wfile.write(data)
        return None

    full = os.path.join(root, *rel.split("/"))
    if not os.path.abspath(full).startswith(os.path.abspath(root)):
        return err("bad path", 400)

    if os.path.isfile(full):
        return _send_file(h, full, rel)

    # 单页应用：没有扩展名的路径回 index.html（刷新深层路由不会 404）
    if "." not in rel.rsplit("/", 1)[-1]:
        index = os.path.join(root, "index.html")
        if os.path.isfile(index):
            return _send_file(h, index, "index.html")

    return err("not found", 404)


# ------------------------------------------------------------------ Handler
