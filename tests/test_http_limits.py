# -*- coding: utf-8 -*-
"""HTTP/1.1 请求体边界：超限/未完成请求必须快速失败并关闭连接。"""

from __future__ import annotations

import http.client
import json
import re
import socket
import threading
import unittest
from http.server import ThreadingHTTPServer

import _base  # noqa: F401 - 将测试数据目录隔离到临时目录
import app as webapp
from api.core import ROUTES


class TestHttpBodyLimits(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.httpd = ThreadingHTTPServer(("127.0.0.1", 0), webapp.Handler)
        cls.httpd.daemon_threads = True
        cls.port = cls.httpd.server_address[1]
        cls.thread = threading.Thread(target=cls.httpd.serve_forever, daemon=True)
        cls.thread.start()

    @classmethod
    def tearDownClass(cls):
        cls.httpd.shutdown()
        cls.httpd.server_close()

    def exchange(self, headers: bytes, body: bytes, timeout: float = 2.0) -> bytes:
        sock = socket.create_connection(("127.0.0.1", self.port), timeout=timeout)
        sock.settimeout(timeout)
        try:
            request = (
                b"POST /api/login HTTP/1.1\r\n"
                b"Host: 127.0.0.1\r\n"
                b"Connection: keep-alive\r\n"
                + headers
                + b"\r\n"
                + body
            )
            sock.sendall(request)
            chunks = []
            while True:
                part = sock.recv(4096)
                if not part:
                    break
                chunks.append(part)
            return b"".join(chunks)
        finally:
            sock.close()

    def assert_bad_and_closed(self, response: bytes):
        text = response.decode("latin-1")
        self.assertIn("HTTP/1.1 400", text)
        self.assertIn("Connection: close", text)

    def test_oversize_declared_body_rejected_without_drain(self):
        old_limit = webapp.MAX_BODY
        webapp.MAX_BODY = 64
        try:
            # 1MB is declared, but only one byte is sent. The server must not wait for
            # the declared body before returning 400.
            response = self.exchange(b"Content-Length: 1000000\r\n", b"x")
            self.assert_bad_and_closed(response)
            self.assertIn("请求体太大".encode("utf-8"), response)
        finally:
            webapp.MAX_BODY = old_limit

    def test_transfer_encoding_is_rejected_and_closed(self):
        response = self.exchange(
            b"Transfer-Encoding: chunked\r\n",
            b"1\r\nx\r\n0\r\n\r\n",
        )
        self.assert_bad_and_closed(response)
        self.assertIn("Transfer-Encoding".encode("utf-8"), response)

    def test_duplicate_content_length_is_rejected_and_closed(self):
        response = self.exchange(
            b"Content-Length: 1\r\nContent-Length: 1\r\n",
            b"x",
        )
        self.assert_bad_and_closed(response)
        self.assertIn("Content-Length".encode("utf-8"), response)

    def test_slow_incomplete_body_times_out_and_closes(self):
        old_limit = webapp.MAX_BODY
        old_timeout = webapp.BODY_READ_TIMEOUT
        webapp.MAX_BODY = 64
        webapp.BODY_READ_TIMEOUT = 0.1
        try:
            # Content-Length is under the size limit, but the body never completes.
            response = self.exchange(b"Content-Length: 16\r\n", b"x")
            self.assert_bad_and_closed(response)
            self.assertIn("超时".encode("utf-8"), response)
        finally:
            webapp.MAX_BODY = old_limit
            webapp.BODY_READ_TIMEOUT = old_timeout

    def test_internal_exception_is_redacted_from_response(self):
        def explode(handler, query, body):
            raise RuntimeError("private-path-sentinel")

        route = ("GET", re.compile(r"^/__audit_error$"), explode)
        ROUTES.insert(0, route)
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=2)
        try:
            conn.request("GET", "/__audit_error")
            response = conn.getresponse()
            payload = json.loads(response.read().decode("utf-8"))
            self.assertEqual(response.status, 500)
            self.assertEqual(payload["error"], "服务器内部错误")
            self.assertNotIn("private-path-sentinel", json.dumps(payload))
            self.assertTrue(payload.get("request_id"))
        finally:
            conn.close()
            ROUTES.remove(route)


if __name__ == "__main__":
    unittest.main()