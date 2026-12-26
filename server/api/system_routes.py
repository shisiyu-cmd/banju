# -*- coding: utf-8 -*-
"""系统类接口：健康检查、指标、知识库自检。"""

from __future__ import annotations

import json

import fusion_config as cfg
import fusion_knowledge as kb
import fusion_obs as obs

from api.core import json_ok, err, _auth, _admin_only, route
import fusion_ledger_crypto as ledger
import fusion_model as model
import fusion_pipeline as pipeline
import fusion_providers as providers
import time
from api.core import GUEST, guest_enabled

@route("GET", "/api/health")
def api_health(h, q, body):
    st = kb.stats()
    chain_ok, bad_at, total = ledger.verify()
    return json_ok({
        "ok": True,
        "version": cfg.VERSION,
        "privacy": cfg.PRIVACY,
        "guest_mode": guest_enabled(),
        "knowledge": st,
        "model_mode": ("forced:" + cfg.MODEL_PROVIDER) if model.forced_mode() else "auto",
        # 前端要区分「配好模型的」和「没配的」，所以把当前用的那条暴露出去
        "providers": model.probe(),
        "active_model": (providers.resolve() or {}).get("model") or "",
        "active_provider": (providers.resolve() or {}).get("name") or "",
        "deepseek_configured": bool(cfg.api_key()),
        "model_unavailable": model.unavailable_reason() if not model.probe() else None,
        "ledger": {"ok": chain_ok, "bad_at": bad_at, "records": total},
        "time": time.strftime("%Y-%m-%d %H:%M:%S"),
    })

@route("GET", "/api/metrics")
def api_metrics(h, q, body):
    """给人看的一份快照（管理面板 / 排查用）。"""
    u, e = _auth(h, q)
    if e:
        return e
    snap = obs.snapshot()
    st = kb.stats()
    snap["knowledge"] = {k: st[k] for k in
                         ("principles", "stages", "backend", "error")}
    snap["model"] = {"forced": bool(model.forced_mode()),
                      "providers": model.probe()}
    return json_ok({"ok": True, **snap})

@route("GET", "/metrics")
def api_prometheus(h, q, body):
    """Prometheus 文本格式，给抓取器用。

    和 /api/metrics 分开：一个是人能读的 JSON，一个是机器要的格式。
    混在一起的话，谁都得凑合。
    """
    data = obs.prometheus().encode("utf-8")
    h.send_response(200)
    h.send_header("Content-Type", "text/plain; version=0.0.4; charset=utf-8")
    h.send_header("Content-Length", str(len(data)))
    h.end_headers()
    h.wfile.write(data)
    return None

@route("GET", "/api/knowledge")
def api_knowledge(h, q, body):
    """知识层概况。strict 模式只给数量，不给原文。"""
    u, e = _auth(h, q)
    if e:
        return e
    st = kb.stats()
    out = {"ok": True, "stats": st,
           "scenes": {k: v for k, v in kb.scenes().items()},
           "stages": {k: v for k, v in kb.stages().items()},
           "scene_to_stages": kb.scene_to_stages(),
           "capabilities": [{"id": c, "name": (kb.fc(c) or {}).get("name"),
                            "goal": (kb.fc(c) or {}).get("goal")}
                           for c in sorted(kb.load()["fc"])],
           "privacy": cfg.PRIVACY}
    return json_ok(out)

@route("GET", "/api/explain")
def api_explain(h, q, body):
    """为什么这么判。strict 只给提示，owner 才给原则原文。"""
    u, e = _auth(h, q)
    if e:
        return e
    text = (q.get("text") or [""])[0].strip()
    if not text:
        return err("缺少 text")
    out = pipeline.analyze(text, with_model=False)
    return json_ok({"ok": True, "analysis": out["analysis"],
                    "routing": out["routing"], "selected": out["selected"],
                    "privacy": cfg.PRIVACY})


# ------------------------------------------------------------------ 静态
