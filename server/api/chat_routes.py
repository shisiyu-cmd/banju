# -*- coding: utf-8 -*-
"""会话类接口：会话列表、历史、改名、删除、线索、解析、OCR、反馈。"""

from __future__ import annotations

import json
import time

import fusion_config as cfg
import fusion_facts as facts
import fusion_feedback as feedback
import fusion_memory as memory
import fusion_model as model
import fusion_paste as paste
import fusion_web_context as ctx

from api.core import json_ok, err, _auth, MAX_BODY, route, _client_ip
import fusion_limits as limits
import fusion_providers as providers

MAX_IMAGE_B64 = 6 * 1024 * 1024      # 约 4.5MB 原图，够截图了

@route("GET", "/api/conversations")
def api_convs(h, q, body):
    u, e = _auth(h, q)
    if e:
        return e
    if cfg.STATELESS:
        # 会话列表在浏览器里，服务端不知道有哪些会话
        return json_ok({"ok": True, "items": []})
    return json_ok({"ok": True, "items": ctx.list_convs(u["id"])})

@route("POST", "/api/facts/extract")
def api_facts_extract(h, q, body):
    """从几句对话里抽事实，**不落库**。

    无状态模式下事实存在浏览器，服务端只负责「抽」这一步 ——
    抽需要模型和规则，客户端做不了。抽完由客户端自己保存。
    """
    u, e = _auth(h, q)
    if e:
        return e
    texts = body.get("texts") or []
    if isinstance(texts, str):
        texts = [texts]
    texts = [str(x)[:500] for x in texts if str(x).strip()][-6:]
    if not texts:
        return json_ok({"ok": True, "facts": []})

    got = []
    try:
        got = facts.extract_rules(texts)
    except Exception:
        got = []
    # 规则抽不到再问一次模型（可能慢；失败就算了，不影响主链路）
    if not got and cfg.USE_FACTS:
        try:
            fid_store = facts.extract(0, 0, None, texts)
            got = [{"kind": "event", "text": x.get("text") or ""}
                   for x in (fid_store or []) if x.get("text")]
            facts.clear(0, 0)
        except Exception:
            got = []
    out = [{"kind": f.get("kind") or "event",
            "text": (f.get("text") or "")[:80],
            "valid_from": time.time()} for f in got if f.get("text")]
    return json_ok({"ok": True, "facts": out})


@route("GET", "/api/facts")
def api_facts(h, q, body):
    """这段关系的长期记忆（事实）。include_expired=1 时连失效的一起给。"""
    u, e = _auth(h, q)
    if e:
        return e
    if cfg.STATELESS:
        return json_ok({"ok": True, "items": []})
    conv = (q.get("conv") or ["默认"])[0]
    row = ctx.ensure_conv(u["id"], conv)
    include = (q.get("include_expired") or ["0"])[0] == "1"
    items = facts.list_facts(u["id"], row["id"], include_expired=include, limit=200)
    return json_ok({"ok": True, "items": items})


@route("DELETE", "/api/facts")
def api_facts_clear(h, q, body):
    u, e = _auth(h, q)
    if e:
        return e
    conv = (q.get("conv") or ["默认"])[0]
    row = ctx.ensure_conv(u["id"], conv)
    facts.clear(u["id"], row["id"])
    return json_ok({"ok": True})


@route("GET", "/api/history")
def api_history(h, q, body):
    u, e = _auth(h, q)
    if e:
        return e
    if cfg.STATELESS:
        # 服务端不存对话：历史在浏览器里，这里只回一个空壳让老客户端不炸
        return json_ok({"ok": True, "messages": [], "clues": [], "turns": [],
                        "state": {}})
    name = (q.get("conv") or ["默认"])[0]
    conv = ctx.ensure_conv(u["id"], name)
    rounds = ctx.turns(u["id"], conv["id"], limit=60)
    return json_ok({"ok": True,
                    "messages": ctx.history(u["id"], conv["id"], limit=30),
                    "clues": ctx.clues(u["id"], conv["id"]),
                    "turns": rounds,
                    # 这段关系的状态：情绪/吸引的当前值、走向、聊了几轮
                    "state": memory.from_turns(rounds[-memory.HISTORY_TURNS:])})

@route("POST", "/api/conversations/reorder")
def api_conv_reorder(h, q, body):
    """长按拖动后的顺序：按数组下标写 sort。"""
    u, e = _auth(h, q)
    if e:
        return e
    names = body.get("order") or []
    ok, n = ctx.reorder_convs(u["id"], names)
    if not ok:
        return err("顺序为空", 400)
    return json_ok({"ok": True, "updated": n,
                    "items": ctx.list_convs(u["id"])})


@route("POST", "/api/conversations/rename")
def api_conv_rename(h, q, body):
    """重命名会话。会话名是用户对这段关系的称呼，改名字不该丢消息。"""
    u, e = _auth(h, q)
    if e:
        return e
    ok, why = ctx.rename_conv(u["id"], body.get("from"), body.get("to"))
    if not ok:
        return err(why or "重命名失败", 400)
    return json_ok({"ok": True, "items": ctx.list_convs(u["id"])})

@route("DELETE", "/api/conversations")
def api_conv_delete(h, q, body):
    """删除会话及其消息、线索。不可撤销。"""
    u, e = _auth(h, q)
    if e:
        return e
    name = (q.get("conv") or [""])[0] or (body.get("conv") or "")
    name = str(name).strip()
    if not name:
        return err("要删哪个会话？")
    got = ctx.delete_conv(u["id"], name)
    if got is None:
        return err("找不到这个会话", 404)
    return json_ok({"ok": True, "deleted": got, "items": ctx.list_convs(u["id"])})

@route("POST", "/api/clues/clear")
def api_clues_clear(h, q, body):
    u, e = _auth(h, q)
    if e:
        return e
    conv = ctx.ensure_conv(u["id"], (body.get("conv") or "默认").strip())
    ctx.clear_clues(u["id"], conv["id"])
    return json_ok({"ok": True})

@route("POST", "/api/parse")
def api_parse(h, q, body):
    """把微信 / 抖音复制出来的一大段解析成对话行。

    放在服务端而不是前端，是因为解析规则要跟着客户端的复制格式变；
    规则只有一份、改一次只发一次后端，比前端各存一份要稳。
    """
    u, e = _auth(h, q)
    if e:
        return e
    raw = str(body.get("text") or "")[:20000]
    got = paste.parse(raw, source=body.get("source") or "auto",
                      me_marks=body.get("me_marks") or [])
    return json_ok({"ok": True, **got})

@route("POST", "/api/ocr")
def api_ocr(h, q, body):
    """识别聊天截图，返回和 /api/parse 同构的对话行。

    图片只在内存里过一次：**不落盘、不写日志、不进数据库**。
    真正看到图的是用户自己配的那个能看图的模型。
    """
    u, e = _auth(h, q)
    if e:
        return e
    allow, wait = limits.hit("ocr|" + _client_ip(h), cfg.RATE_LIMIT, cfg.RATE_WINDOW)
    if not allow:
        return err("请求太频繁，等 %d 秒再试" % wait, 429)

    data_url = str(body.get("image") or "")
    if not data_url.startswith("data:image/"):
        return err("只接受图片（data:image/...）")
    if len(data_url) > MAX_IMAGE_B64:
        return err("图片太大了（上限约 4.5MB），截小一点再传")

    item = providers.vision_ready()
    if item is None:
        return err("还没有能看图的模型：点右上角模型名，加一个支持图片的模型"
                   "（gpt-4o / qwen-vl / gemini 这类），并勾上「能看图」", 400)

    try:
        raw = model.ocr_image(item, data_url, session="mrw-ocr")
    except Exception as exc:
        return err(model.humanize_error("%s: %s" % (type(exc).__name__, exc)), 502)

    got = paste.parse(raw, source="auto")
    return json_ok({"ok": True, "provider": item.get("name"),
                    "raw": raw[:2000], **got})

@route("POST", "/api/feedback")
def api_feedback(h, q, body):
    u, e = _auth(h, q)
    if e:
        return e
    ids = body.get("ids") or []
    kind = body.get("kind")
    if kind not in ("copied", "retried"):
        return err("kind 只能是 copied 或 retried")
    if not isinstance(ids, list):
        return err("ids 必须是数组")
    feedback.bump([str(x) for x in ids][:8], kind)
    return json_ok({"ok": True, "stats": feedback.stats()})
