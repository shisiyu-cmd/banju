# -*- coding: utf-8 -*-
"""模型供应商：增删改查、激活、拉模型列表、连通性测试。"""

from __future__ import annotations

import json

import fusion_config as cfg
import fusion_model as model
import fusion_providers as providers

from api.core import json_ok, err, _auth, _admin_only, _local_direct, route

@route("GET", "/api/providers")
def api_providers(h, q, body):
    """我的模型列表。**不返回 key**，只标 has_key。"""
    u, e = _auth(h, q)
    if e:
        return e
    data = providers.public()
    data["ok"] = True
    data["active_name"] = next(
        (it["name"] for it in data["items"] if it["id"] == data["active"]), "")
    return json_ok(data)

@route("POST", "/api/providers")
def api_provider_upsert(h, q, body):
    """新增/更新一条模型。只有管理员能改。"""
    u, e = _auth(h, q)
    if e:
        return e
    if not _admin_only(u, h):
        return err("只有管理员能改模型设置", 403)
    ok, got = providers.upsert(body or {}, allow_local=_local_direct(h))
    if not ok:
        return err(got, 400)
    model.probe._cache = None
    data = providers.public()
    return json_ok({"ok": True, "id": got, **data})

@route("POST", "/api/providers/active")
def api_provider_active(h, q, body):
    u, e = _auth(h, q)
    if e:
        return e
    if not _admin_only(u, h):
        return err("只有管理员能改模型设置", 403)
    ok, why = providers.set_active(str((body or {}).get("id") or ""))
    if not ok:
        return err(why, 400)
    model.probe._cache = None
    return json_ok({"ok": True, **providers.public()})

@route("POST", "/api/providers/models")
def api_provider_models(h, q, body):
    """拉某个端点支持的模型列表，让用户在里面挑，而不是手打模型名。

    编辑已有供应商时 api_key 可以留空 —— 用存着的那个。
    """
    u, e = _auth(h, q)
    if e:
        return e
    if not _admin_only(u, h):
        return err("只有管理员能改模型设置", 403)

    body = body or {}
    base_url = str(body.get("base_url") or "").strip()
    api_key = str(body.get("api_key") or "").strip()
    pid = str(body.get("id") or "").strip()
    if not api_key and pid:
        cur = providers.resolve(pid)
        if cur:
            api_key = cur.get("api_key") or ""
            base_url = base_url or cur.get("base_url") or ""

    models, why = providers.list_models(base_url, api_key, allow_local=_local_direct(h))
    if why:
        return err(why, 400)
    return json_ok({"ok": True, "models": models, "count": len(models)})

@route("POST", "/api/providers/test")
def api_provider_test(h, q, body):
    """连通性测试：真的发一次请求。"""
    u, e = _auth(h, q)
    if e:
        return e
    if not _admin_only(u, h):
        return err("只有管理员能改模型设置", 403)
    pid = str((body or {}).get("id") or "")
    item = providers.resolve(pid)
    if item is None:
        return err("这个模型还没填 key 或 base_url", 400)
    ok, detail = model.test_provider(item)
    return json_ok({"ok": ok, **detail})

@route("DELETE", "/api/providers")
def api_provider_delete(h, q, body):
    u, e = _auth(h, q)
    if e:
        return e
    if not _admin_only(u, h):
        return err("只有管理员能改模型设置", 403)
    pid = (q.get("id") or [""])[0] or str((body or {}).get("id") or "")
    ok, why = providers.remove(pid)
    if not ok:
        return err(why, 400)
    model.probe._cache = None
    return json_ok({"ok": True, **providers.public()})