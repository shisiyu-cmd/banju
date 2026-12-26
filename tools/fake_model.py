# -*- coding: utf-8 -*-
"""假的 OpenAI 兼容端点：真机联调时不花真钱、不受限流。

为什么要有它
------------
真机测试「生成话术」这一步要调模型厂商：要么占用户的额度，要么被限流
（429 是常态）。这个假端点只做三件事：

  1. 收下 /v1/chat/completions，把请求体原样存一份（方便检查提示词对不对）
  2. 回一条格式正确、能过质量闸门的「方法 / 话术」
  3. 什么都不花

配合 adb reverse，手机上的 http://127.0.0.1:9900 就打到这里：

    adb reverse tcp:9900 tcp:9900
    python -X utf8 tools/fake_model.py --port 9900

然后在 App 设置里把地址填成 http://127.0.0.1:9900，Key 随便填。
"""

from __future__ import annotations

import argparse
import json
import os
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
LOG_DIR = os.path.join(ROOT, "data", "runtime", "fake_model")
_lock = threading.Lock()
_count = [0]

# 几条轮换的话术，避免每次都一样（也顺便测「换个说法」）
REPLIES = [
    ("别急着解释，先接住她的情绪",
     "行，那就先忙你的，我晚上再来找你"),
    ("把话题往前推一步，别停在原地",
     "听你这么说我也松了口气，周末有空一起吃饭吧"),
    ("她在试探你，别急着表态",
     "我没什么想法，你想怎么安排都行，听你的"),
    ("给个具体的时间和动作，别问开放式问题",
     "那就周六下午，我带你去个地方，你只管跟着走"),
]


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt, *args):        # 静音默认日志
        pass

    def _cors(self):
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Headers", "*")
        self.send_header("Access-Control-Allow-Methods", "POST, OPTIONS, GET")

    def do_OPTIONS(self):
        self.send_response(204)
        self._cors()
        self.send_header("Content-Length", "0")
        self.end_headers()

    def do_GET(self):
        if self.path.rstrip("/").endswith("/models"):
            ids = ["fake-model", "fake-model-mini", "fake-reasoner", "fake-vision"]
            body = json.dumps({"data": [{"id": i, "object": "model"} for i in ids]}).encode()
            self.send_response(200)
            self._cors()
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        self.send_response(404)
        self._cors()
        self.send_header("Content-Length", "0")
        self.end_headers()

    def do_POST(self):
        n = int(self.headers.get("Content-Length") or 0)
        raw = self.rfile.read(n) if n else b""
        try:
            payload = json.loads(raw.decode("utf-8"))
        except Exception:
            payload = {"_raw": raw.decode("utf-8", "replace")}

        with _lock:
            _count[0] += 1
            idx = _count[0]
        os.makedirs(LOG_DIR, exist_ok=True)
        with open(os.path.join(LOG_DIR, "request-%03d.json" % idx), "w",
                  encoding="utf-8") as f:
            json.dump({"at": time.time(), "body": payload}, f, ensure_ascii=False, indent=1)

        method, script = REPLIES[(idx - 1) % len(REPLIES)]
        content = "方法：%s\n话术：%s" % (method, script)
        print("[#%d] %s" % (idx, script), flush=True)

        body = json.dumps({
            "id": "chatcmpl-fake-%d" % idx,
            "object": "chat.completion",
            "created": int(time.time()),
            "model": payload.get("model") or "fake-model",
            "choices": [{
                "index": 0,
                "message": {"role": "assistant", "content": content},
                "finish_reason": "stop",
            }],
            "usage": {"prompt_tokens": 800, "completion_tokens": 40, "total_tokens": 840},
        }).encode("utf-8")

        self.send_response(200)
        self._cors()
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--port", type=int, default=9900)
    ap.add_argument("--host", default="127.0.0.1")
    args = ap.parse_args()
    srv = ThreadingHTTPServer((args.host, args.port), Handler)
    print("假模型端点在跑：http://%s:%d" % (args.host, args.port))
    print("手机端配合：adb reverse tcp:%d tcp:%d" % (args.port, args.port))
    print("请求记录写到：%s" % LOG_DIR)
    srv.serve_forever()


if __name__ == "__main__":
    main()
