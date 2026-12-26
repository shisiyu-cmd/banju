# -*- coding: utf-8 -*-
"""管理接口：用户、配额、账本。"""

from __future__ import annotations

import json
import time

import fusion_accounts as accounts
import fusion_config as cfg
import fusion_ledger_crypto as ledger

from api.core import json_ok, err, _auth, _admin_only, route

@route("GET", "/api/admin/users")
def api_admin_users(h, q, body):
    u, e = _auth(h, q)
    if e:
        return e
    if not u.get("is_admin"):
        return err("只有管理员能看", 403)
    return json_ok({"ok": True, "items": accounts.list_users()})

@route("POST", "/api/admin/users")
def api_admin_create(h, q, body):
    u, e = _auth(h, q)
    if e:
        return e
    if not u.get("is_admin"):
        return err("只有管理员能建账号", 403)
    try:
        nu = accounts.create_user(body.get("name") or "",
                                  body.get("password") or "",
                                  admin=bool(body.get("admin")),
                                  quota=body.get("quota"))
    except ValueError as exc:
        return err(str(exc))
    return json_ok({"ok": True, "user": accounts.public(nu)})

@route("POST", "/api/admin/quota")
def api_admin_quota(h, q, body):
    u, e = _auth(h, q)
    if e:
        return e
    if not u.get("is_admin"):
        return err("只有管理员能改配额", 403)
    target = accounts.get_user_by_name((body.get("name") or "").strip())
    if not target:
        return err("没有这个用户", 404)
    accounts.set_quota(target["id"], quota=body.get("quota"), plan=body.get("plan"))
    return json_ok({"ok": True, "user": accounts.public(accounts.get_user(target["id"]))})

@route("GET", "/api/admin/ledger")
def api_admin_ledger(h, q, body):
    u, e = _auth(h, q)
    if e:
        return e
    if not u.get("is_admin"):
        return err("只有管理员能看台账", 403)
    day = (q.get("day") or [None])[0]
    ok, bad_at, total = ledger.verify()
    return json_ok({"ok": True, "chain_ok": ok, "bad_at": bad_at,
                    "records": total, "totals": ledger.totals(day)})