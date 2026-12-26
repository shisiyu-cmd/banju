# -*- coding: utf-8 -*-
"""端到端探针：直接打 HTTP 接口，验证真实链路（不是 import 函数）。

PowerShell 的 Invoke-WebRequest 会把中文 body 编成 ?，
所以用 urllib + 显式 utf-8，避免把编码问题误判成服务端 bug。

用法: python tools/probe_api.py [port]
"""

import json
import sys
import time
import urllib.request

PORT = sys.argv[1] if len(sys.argv) > 1 else "8770"
BASE = "http://127.0.0.1:%s" % PORT


def call(path, body=None, token=None, method=None):
    url = BASE + path
    data = None
    headers = {}
    if body is not None:
        data = json.dumps(body, ensure_ascii=False).encode("utf-8")
        headers["Content-Type"] = "application/json; charset=utf-8"
    if token:
        headers["X-Token"] = token
    req = urllib.request.Request(url, data=data, headers=headers,
                                method=method or ("POST" if data else "GET"))
    try:
        with urllib.request.urlopen(req, timeout=180) as r:
            return r.status, json.loads(r.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        try:
            return e.code, json.loads(e.read().decode("utf-8"))
        except Exception:
            return e.code, {"error": "non-json"}


CASES = [
    ("她的抱怨（B/D 混合）", "我今天被领导骂了一个小时，特别累", []),
    ("单字收尾", "哦", []),
    ("收尾但是在闹脾气", "哦", ["你今天怎么这么晚才回我", "刚忙完"]),
    ("明确停联", "别再联系我了", []),
    ("问时间", "明天几点见？", ["那就周六吧"]),
    ("被纠正", "我说错了，是周四不是周五", []),
    ("纯笑", "哈哈哈哈哈哈哈哈", []),
    ("废物测试", "你是不是对每个女生都这么好", []),
]


def main():
    print("=" * 70)
    st, h = call("/api/health")
    print("health", st, "| providers", h.get("providers"),
          "| kb", (h.get("knowledge") or {}).get("principles"),
          "| dense", (h.get("knowledge") or {}).get("dense_available"))

    # 用管理员身份跑，能看台账，也不会把访客的额度用光
    pin = __import__("os").environ.get("MRW_ADMIN_PIN", "admin1234")
    st, lg = call("/api/login", {"name": "admin", "password": pin})
    token = lg.get("token") if st == 200 else None
    if token:
        print("login admin ok")
    else:
        print("login admin failed:", lg)

    st, me = call("/api/me", token=token)
    print("me", st, me.get("user", {}).get("name"), "| left", me.get("left"))

    for i, (name, text, ctx) in enumerate(CASES):
        t0 = time.time()
        # 每个用例一个独立会话：共用一个会话会让上一题的「周四七点」跑到下一题的
        # 上下文里，看起来像模型答非所问，其实是记忆系统在正常工作。
        st, r = call("/api/analyze",
                     {"text": text, "context": ctx, "conv": "探针%02d" % i},
                     token=token)
        dt = int((time.time() - t0) * 1000)
        if st != 200:
            print("\n[%s] HTTP %s %s" % (name, st, r))
            continue
        a = r["analysis"]
        print("\n%s  (%d ms)" % ("-" * 60, dt))
        print("输入：%s%s" % (text, ("  +上文%d条" % len(ctx)) if ctx else ""))
        print(r["output"])
        print("类型 %s | 场景 %s | 系统 %s | 原则命中 %s"
              % (a["type"],
                 ",".join(r["routing"]["scene_names"]),
                 "".join(k[0].upper() for k, v in r["routing"]["systems"].items() if v["enabled"]),
                 (r["selected"]["k_evidence"] or {}).get("count")))
        gen = r.get("generation") or {}
        if gen:
            print("模型 %s | %s ms | 成本 %s | 错误 %s"
                  % (gen.get("provider"), gen.get("ms"), gen.get("cost"), gen.get("error")))

    st, led = call("/api/admin/ledger", token=token)
    print("\nledger", st, led)


if __name__ == "__main__":
    main()
