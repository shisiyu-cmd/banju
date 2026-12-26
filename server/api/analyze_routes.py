# -*- coding: utf-8 -*-
"""分析接口：一次性返回 + SSE 流式。"""

from __future__ import annotations

import json
import time
import traceback

import fusion_config as cfg
import fusion_limits as limits
import fusion_obs as obs
import fusion_pipeline as pipeline
import fusion_web_context as ctx

from api.core import json_ok, err, _auth, MAX_BODY, route, _client_ip
import fusion_accounts as accounts

class _SSE(object):
    """极简 SSE 写入器。

    为什么用 chunked：服务是 HTTP/1.1 keep-alive，不写 Content-Length 又不分块的话，
    客户端不知道响应什么时候结束，会一直挂着。分块是唯一既流式又不破坏长连接的做法。

    为什么不用 EventSource：它只能发 GET，带不了请求体。这里用 fetch + ReadableStream
    读同样的 `event:`/`data:` 格式，前端只多十几行。
    """

    def __init__(self, h):
        self.h = h
        self.dead = False
        h._sse_status = 200
        h.send_response(200)
        h.send_header("Content-Type", "text/event-stream; charset=utf-8")
        h.send_header("Cache-Control", "no-store")
        h.send_header("Connection", "keep-alive")
        # nginx 默认会把响应缓冲起来，流式就变成「最后一次性吐出来」
        h.send_header("X-Accel-Buffering", "no")
        h.send_header("Transfer-Encoding", "chunked")
        h.end_headers()

    def event(self, name, data):
        payload = "event: %s\ndata: %s\n\n" % (
            name, json.dumps(data, ensure_ascii=False))
        raw = payload.encode("utf-8")
        self._write(("%x\r\n" % len(raw)).encode("ascii"))
        self._write(raw)
        self._write(b"\r\n")

    def _write(self, raw):
        """客户端断开时不要抛 —— 用户切走标签页是常态，不是错误。"""
        try:
            self.h.wfile.write(raw)
            self.h.wfile.flush()
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
            self.dead = True

    def close(self):
        if getattr(self, "dead", False):
            return
        self._write(b"0\r\n\r\n")

def _ts_of(body):
    """请求里的「现在」：优先 now，其次 ts。

    为什么要有这个：v22 的时机（when）要按「她这条消息是什么时候发的」算窗口，
    以前这里不传 ts，pipeline 只能拿 None → 用服务器本机时钟，
    于是不管前端说什么时间，回出来的永远是「现在 22 点」。
    只接受 "YYYY-MM-DD HH:MM[:SS]" 字符串或 unix 数字，别的当没传。
    """
    v = body.get("now")
    if v in (None, ""):
        v = body.get("ts")
    if isinstance(v, str):
        return v.strip()[:19] or None
    if isinstance(v, (int, float)) and not isinstance(v, bool):
        return v
    return None


def _facts_of(body):
    """客户端带上来的「她以前说过的事」。

    无状态模式下服务端不存事实，所以这段记忆跟着请求走。
    只认 {text, kind} 这两个字段，别的丢掉 —— 客户端不该能塞任意结构进来。
    """
    raw = body.get("facts") or []
    if not isinstance(raw, list):
        return []
    out = []
    for f in raw[:8]:
        if isinstance(f, dict) and str(f.get("text") or "").strip():
            out.append({"text": str(f["text"])[:80],
                        "kind": str(f.get("kind") or "event")[:16],
                        "valid_from": f.get("valid_from")})
    return out


@route("POST", "/api/analyze")
def api_analyze(h, q, body):
    u, e = _auth(h, q)
    if e:
        return e
    text = (body.get("text") or "").strip()
    if not text:
        return err("她的话不能为空")
    if len(text) > 2000:
        return err("单条不超过 2000 字")
    allow, wait = limits.hit("analyze|" + _client_ip(h),
                             cfg.RATE_LIMIT, cfg.RATE_WINDOW)
    if not allow:
        return err("请求太频繁，等 %d 秒再试" % wait, 429)
    ok, left = accounts.can_use(u)
    if not ok:
        return err("今天的次数用完了，明天再来，或者找管理员加配额", 429,
                   quota=accounts.quota_of(u))
    context = body.get("context") or []
    if isinstance(context, str):
        context = [x for x in context.split("\n") if x.strip()]
    conv = (body.get("conv") or "默认").strip()[:40]
    try:
        out = pipeline.analyze(text, context=context, conv=conv,
                              user_id=u["id"], with_model=True,
                              memory=body.get("memory"), ts=_ts_of(body),
                              facts_in=_facts_of(body))
    except ValueError as exc:
        # 参数类问题（比如档案里粘了课程原文）是用户能修的，给 400 而不是 500
        return err(str(exc), 400)
    except Exception as exc:
        traceback.print_exc()
        return err("分析失败：%s" % exc, 500)
    # 没有调模型的那一轮不计次
    if (out.get("generation") or {}).get("scripts"):
        accounts.consume(u["id"], 1)
    out["quota"] = {"limit": accounts.quota_of(u),
                    "used": accounts.used_today(u["id"]),
                    "left": accounts.can_use(u)[1]}
    return json_ok(out)

@route("POST", "/api/analyze/stream")
def api_analyze_stream(h, q, body):
    """流式分析：先给判断和回不回，再逐字给那句话。

    事件：`meta`（判断/回不回）→ `start`（模型开始）→ `delta`（增量）
        → `done`（完整结果）→ `quota`（额度）→ `error`（可选）→ 连接结束。
    """
    u, e = _auth(h, q)
    if e:
        return e
    text = (body.get("text") or "").strip()
    if not text:
        return err("她的话不能为空")
    if len(text) > 2000:
        return err("单条不超过 2000 字")
    allow, wait = limits.hit("analyze|" + _client_ip(h),
                             cfg.RATE_LIMIT, cfg.RATE_WINDOW)
    if not allow:
        return err("请求太频繁，等 %d 秒再试" % wait, 429)
    ok, _left = accounts.can_use(u)
    if not ok:
        return err("今天的次数用完了，明天再来，或者找管理员加配额", 429,
                   quota=accounts.quota_of(u))

    context = body.get("context") or []
    if isinstance(context, str):
        context = [x for x in context.split("\n") if x.strip()]
    conv = (body.get("conv") or "默认").strip()[:40]

    sse = _SSE(h)
    try:
        for ev, payload in pipeline.analyze_stream(
                text, context=context, conv=conv, user_id=u["id"],
                memory=body.get("memory"), facts_in=_facts_of(body),
                ts=_ts_of(body),
                alive=lambda: not sse.dead):
            if sse.dead:
                # 浏览器已经走了。再往下写只会一次次撞 BrokenPipe，
                # 而生成器那边会在下一个 delta 看到 alive() 为假自行收手。
                break
            sse.event(ev, payload if isinstance(payload, (dict, list))
                      else {"text": payload})
            if ev == "done" and (payload.get("generation") or {}).get("scripts"):
                accounts.consume(u["id"], 1)
        if sse.dead:
            return None
        sse.event("quota", {"limit": accounts.quota_of(u),
                            "used": accounts.used_today(u["id"]),
                            "left": accounts.can_use(u)[1]})
    except Exception as exc:
        traceback.print_exc()
        try:
            sse.event("error", {"error": "分析失败：%s" % exc})
        except Exception:
            pass
    finally:
        try:
            sse.close()
        except Exception:
            pass
    return None
