# -*- coding: utf-8 -*-
"""账号类接口：登录、登出、当前用户、导出、注销。"""

from __future__ import annotations

import json

import fusion_accounts as accounts
import fusion_config as cfg
import fusion_ledger_crypto as ledger
import fusion_web_context as ctx

from api.core import json_ok, err, _auth, route, _client_ip
import fusion_limits as limits
import fusion_model as model
import time

@route("POST", "/api/login")
def api_login(h, q, body):
    name = (body.get("name") or "").strip()
    pw = body.get("password") or ""
    ip = _client_ip(h)
    lock = limits.login_blocked(name, ip)
    if lock:
        return err("登录失败次数太多，请 %d 秒后再试" % lock, 429)
    token, e = accounts.login(name, pw)
    if e:
        limits.login_failed(name, ip)
        return err(e, 401)
    limits.login_ok(name, ip)
    u = accounts.user_by_token(token)
    resp = json_ok({"ok": True, "token": token, "user": accounts.public(u)})
    return resp

@route("POST", "/api/logout")
def api_logout(h, q, body):
    tok = h.headers.get("X-Token") or body.get("token") or ""
    if tok:
        accounts.logout(tok)
    return json_ok({"ok": True})

@route("GET", "/api/me")
def api_me(h, q, body):
    u, e = _auth(h, q)
    if e:
        return e
    left_ok, left = accounts.can_use(u)
    return json_ok({"ok": True, "user": accounts.public(u), "left": left,
                    "provider": model.probe()[0] if model.probe() else None,
                    "model_error": (model.unavailable_reason()
                                    if not model.probe() else None)})

@route("GET", "/api/me/export")
def api_me_export(h, q, body):
    """导出我的全部数据（《个保法》第十五条：查阅、复制）。

    返回 JSON 附件而不是直接吐在页面上：用户要的是「能拿走的一份」，
    浏览器会按 Content-Disposition 存成文件。
    """
    u, e = _auth(h, q)
    if e:
        return e
    data = {
        "exported_at": time.strftime("%Y-%m-%d %H:%M:%S"),
        "user": {k: v for k, v in accounts.public(u).items()},
        "usage_today": accounts.used_today(u["id"]),
        "quota": accounts.quota_of(u),
        **ctx.export_user(u["id"]),
    }
    raw = json.dumps(data, ensure_ascii=False, indent=1).encode("utf-8")
    name = "mrw-export-%s.json" % time.strftime("%Y%m%d-%H%M%S")
    h.send_response(200)
    h.send_header("Content-Type", "application/json; charset=utf-8")
    h.send_header("Content-Disposition", 'attachment; filename="%s"' % name)
    h.send_header("Content-Length", str(len(raw)))
    h.send_header("Cache-Control", "no-store")
    h.end_headers()
    h.wfile.write(raw)
    h._export_bytes = len(raw)
    return None

@route("DELETE", "/api/me")
def api_me_delete(h, q, body):
    """删除我的账号和全部数据（《个保法》第四十七条：删除权）。

    要带密码：删除是不可逆的，光有一个可能被别人拿到的 token 不该够。
    删完把该用户的所有会话一并作废。
    """
    u, e = _auth(h, q)
    if e:
        return e
    pw = (body.get("password") or "").strip()
    if not pw:
        return err("删除账号需要输入密码确认", 400)
    fresh, login_err = accounts.login(u["name"], pw)
    if login_err:
        return err("密码不对", 401)
    if fresh:
        accounts.logout(fresh)
    purged = ctx.purge_user(u["id"])
    accounts.purge_user(u["id"])
    return json_ok({"ok": True, "deleted": purged})
