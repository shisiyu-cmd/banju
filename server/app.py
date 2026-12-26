# -*- coding: utf-8 -*-
"""本地 HTTP 服务：静态前端 + JSON API。只用标准库。

为什么不用 Flask
----------------
用户机器上不一定装了 Flask，而 faiss/flask 装不上导致整个东西跑不起来，
是这个项目反复踩过的坑。标准库的 ThreadingHTTPServer 足够，
启动零依赖，`python server/app.py` 就能用。

并发
----
每个请求一个线程。SQLite 侧开了 WAL + busy_timeout，写冲突会等而不是报错。
模型调用是阻塞的，但它在自己的线程里，不会挡住静态资源。

结构
----
这个文件只留服务器本身（Handler / serve / main）。
接口实现都在 api/ 包里，按领域分模块，import 时自动注册到 ROUTES。
"""

from __future__ import annotations

import json
import os
import re
import socket
import sys
import time
import traceback
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import unquote, urlparse, parse_qs

HERE = os.path.dirname(os.path.abspath(__file__))
if HERE not in sys.path:
    sys.path.insert(0, HERE)

import fusion_config as cfg
import fusion_model as model
import fusion_knowledge as kb
import fusion_accounts as accounts
import fusion_obs as obs

from api.core import ROUTES, MAX_BODY, MAX_IMAGE_B64, _client_ip, guest_enabled
from api.static_site import serve_static, static_root

# import 即注册。顺序不重要，路由表是列表。
import api.analyze_routes      # noqa: F401,E402
import api.admin_routes        # noqa: F401,E402
import api.auth_routes         # noqa: F401,E402
import api.chat_routes         # noqa: F401,E402
import api.provider_routes     # noqa: F401,E402
import api.relay_routes        # noqa: F401,E402
import api.system_routes       # noqa: F401,E402
import api.skill_routes        # noqa: F401,E402

# 显式覆盖位：None = 跟环境变量 MRW_GUEST；测试会把它设成 bool
GUEST = None

# 即使 Content-Length 在允许范围内，也不能让慢速客户端无限占住一个请求线程。
BODY_READ_TIMEOUT = 30.0

try:
    sys.stdout.reconfigure(encoding="utf-8")
except Exception:
    pass


class Handler(BaseHTTPRequestHandler):
    server_version = "mrw/" + cfg.VERSION
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt, *args):
        sys.stderr.write("%s %s\n" % (time.strftime("%H:%M:%S"), fmt % args))

    def _security_headers(self):
        """每个响应都带上的安全头。

        这些不加密任何东西，但能挡掉一整类问题：
        - nosniff       别把 JSON 当脚本执行
        - DENY          不许被别的站点嵌 iframe（点劫持）
        - CSP           只允许同源脚本，挡住被注入的外部脚本
        - no-referrer   跳出去时不泄露地址
        """
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("X-Frame-Options", "DENY")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("Permissions-Policy",
                         "camera=(), microphone=(), geolocation=()")
        self.send_header(
            "Content-Security-Policy",
            "default-src 'self'; script-src 'self'; "
            "style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; "
            "font-src 'self' data:; connect-src 'self'; "
            "frame-ancestors 'none'; base-uri 'self'; form-action 'self'")
        if getattr(cfg, "TLS_ENABLED", False):
            self.send_header("Strict-Transport-Security",
                             "max-age=31536000; includeSubDomains")

    def _send(self, code, obj):
        data = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        if getattr(self, "close_connection", False):
            self.send_header("Connection", "close")
        self._security_headers()
        self.end_headers()
        self.wfile.write(data)

    def _read_body(self):
        # 本服务不支持 chunked 请求体。拒绝时关闭连接，否则未读的 chunk 会被
        # HTTP/1.1 的下一轮 request parser 当成请求行。
        if self.headers.get("Transfer-Encoding"):
            self.close_connection = True
            raise ValueError("不支持 Transfer-Encoding 请求体")

        lengths = self.headers.get_all("Content-Length", []) or []
        if len(lengths) > 1:
            self.close_connection = True
            raise ValueError("Content-Length 重复")
        if not lengths:
            return {}
        raw_length = str(lengths[0]).strip()
        if not raw_length.isdecimal():
            self.close_connection = True
            raise ValueError("Content-Length 无效")
        n = int(raw_length)
        if n == 0:
            return {}

        # 上传截图要单独放宽：一张手机截图 base64 之后 200KB~2MB，
        # 用全局 256KB 挡的话，/api/ocr 永远收不到图。
        limit = MAX_IMAGE_B64 if urlparse(self.path).path == "/api/ocr" else MAX_BODY
        if n > limit:
            # 不 drain：rfile.read(n) 会等待完整 Content-Length，攻击者只需声明
            # 大长度并停发 body 就能无限占用 ThreadingHTTPServer 的请求线程。
            self.close_connection = True
            raise ValueError("请求体太大（%d 字节，上限 %d）" % (n, limit))

        old_timeout = self.connection.gettimeout()
        self.connection.settimeout(BODY_READ_TIMEOUT)
        try:
            raw = self.rfile.read(n)
        except socket.timeout:
            self.close_connection = True
            raise ValueError("读取请求体超时")
        finally:
            self.connection.settimeout(old_timeout)
        if len(raw) != n:
            self.close_connection = True
            raise ValueError("请求体不完整")
        try:
            return json.loads(raw.decode("utf-8") or "{}")
        except Exception:
            raise ValueError("请求体不是合法 JSON")

    def _dispatch(self, method):
        t0 = time.time()
        parsed = urlparse(self.path)
        path = parsed.path
        query = parse_qs(parsed.query)
        self.rid = obs.new_request_id()
        self.send_header_stash = None
        try:
            body = self._read_body() if method in ("POST", "DELETE") else {}
        except ValueError as exc:
            self._log_request(method, path, 400, t0)
            return self._send(400, {"ok": False, "error": str(exc)})

        for m, rx, fn in ROUTES:
            if m != method:
                continue
            if not rx.match(path):
                continue
            try:
                got = fn(self, query, body)
            except Exception as exc:
                traceback.print_exc()
                self._log_request(method, path, 500, t0, note=str(exc)[:120])
                return self._send(500, {"ok": False, "error": "服务器内部错误", "request_id": self.rid})
            if got is None:
                # 流式接口自己写了响应（包括状态码），这里只记日志
                self._log_request(method, path,
                                  getattr(self, "_sse_status", 200), t0)
                return
            code, payload = got
            self._log_request(method, path, code, t0)
            return self._send(code, payload)

        if method == "GET":
            sent = serve_static(self, path)
            if sent is not None:
                code, payload = sent
                self._log_request(method, path, code, t0)
                return self._send(code, payload)
            return
        self._log_request(method, path, 404, t0)
        return self._send(404, {"ok": False, "error": "接口不存在：%s" % path})

    def _log_request(self, method, path, status, t0, note=None):
        ms = (time.time() - t0) * 1000.0
        try:
            user = getattr(self, "_user_name", None)
        except Exception:
            user = None
        try:
            obs.observe(method, path, int(status or 0), ms,
                               user=user, note=note)
        except Exception:
            pass

    def do_GET(self):
        self._dispatch("GET")

    def do_POST(self):
        self._dispatch("POST")

    def do_DELETE(self):
        self._dispatch("DELETE")

    def do_OPTIONS(self):
        self.send_response(204)
        self.send_header("Allow", "GET,POST,DELETE,OPTIONS")
        self.send_header("Content-Length", "0")
        self.end_headers()


TLS_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..",
                       "data", "tls")


def _wrap_tls(httpd):
    """把已绑定的 server socket 套上 TLS。证书优先取 --cert/--key，
    否则用 tools/make_cert.py 生成的 data/tls/{cert,key}.pem。"""
    import ssl
    crt = getattr(cfg, "TLS_CERT", "") or os.path.join(TLS_DIR, "cert.pem")
    key = getattr(cfg, "TLS_KEY", "") or os.path.join(TLS_DIR, "key.pem")
    if not (os.path.exists(crt) and os.path.exists(key)):
        raise SystemExit("找不到证书 %s / %s\n先生成: python -X utf8 tools/make_cert.py"
                         % (crt, key))
    ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    ctx.minimum_version = ssl.TLSVersion.TLSv1_2
    ctx.load_cert_chain(crt, key)
    httpd.socket = ctx.wrap_socket(httpd.socket, server_side=True)
    cfg.TLS_ENABLED = True
    return "https"


class _Server(ThreadingHTTPServer):
    """Windows 上不要 SO_REUSEADDR。

    标准库默认开它，而 Windows 的语义是「别的进程可以抢同一个端口」——
    于是两个 app.py 能同时 bind 8770，新起的那个改的代码永远不生效，
    请求落到哪个进程看运气。宁可第二个启动时直接报端口占用。
    """

    allow_reuse_address = os.name != "nt"
    daemon_threads = True


def serve(host=None, port=None):
    accounts.init()
    from api.core import facts as _facts
    _facts.init()
    kb.warm()
    st = kb.stats()
    host = host or cfg.HOST
    port = int(port or cfg.PORT)
    try:
        httpd = _Server((host, port), Handler)
    except OSError as exc:
        print(" ! 绑定 %s:%d 失败：%s" % (host, port, exc))
        print("   已经有实例在跑？先关掉它，否则改的代码不会生效。")
        raise SystemExit(2)
    scheme = "http"
    if getattr(cfg, "TLS_ENABLED", False):
        scheme = _wrap_tls(httpd)
    url = "%s://%s:%d/" % (scheme, "127.0.0.1" if host in ("0.0.0.0", "") else host, port)
    print("=" * 58)
    print(" 半句 v%s   %s" % (cfg.VERSION, url))
    print(" 隐私模式 %s | 知识 %d 条原则 / %d 个能力 / 检索 %s"
          % (cfg.PRIVACY, st["principles"], st["fc"], st["backend"]))
    front = ("Vite 产物 %s" % cfg.WEB_DIST) if static_root() else \
        "未构建（cd web && npm install && npm run build）"
    print(" 前端 %s" % front)
    print(" 模型 %s | 访客模式 %s"
          % (model.probe()[0] if model.probe() else "不可用",
             "开" if guest_enabled() else "关"))
    if not model.probe():
        print(" ! 模型后端不可用：%s" % model.unavailable_reason())
        print("   判断照常能做，但不会生成话术。")
    if st.get("error"):
        print(" ! 知识库提示：%s" % st["error"])
    print("=" * 58)
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        print("\n已停止")
    finally:
        httpd.server_close()
    return httpd


def main(argv=None):
    argv = argv or sys.argv[1:]
    host, port = None, None
    i = 0
    while i < len(argv):
        a = argv[i]
        if a in ("--host", "-H") and i + 1 < len(argv):
            host = argv[i + 1]
            i += 2
        elif a in ("--port", "-p") and i + 1 < len(argv):
            port = argv[i + 1]
            i += 2
        elif a in ("--tls",):
            cfg.TLS_ENABLED = True
            i += 1
        elif a == "--cert" and i + 1 < len(argv):
            cfg.TLS_CERT = argv[i + 1]
            cfg.TLS_ENABLED = True
            i += 2
        elif a == "--key" and i + 1 < len(argv):
            cfg.TLS_KEY = argv[i + 1]
            cfg.TLS_ENABLED = True
            i += 2
        elif a in ("--help", "-h"):
            print("用法: python server/app.py [--host 127.0.0.1] [--port 8770]"
                  " [--tls | --cert cert.pem --key key.pem]")
            print("环境变量见 server/fusion_config.py 文件头")
            return
        else:
            i += 1
    serve(host, port)


if __name__ == "__main__":
    main()
