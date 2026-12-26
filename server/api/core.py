# -*- coding: utf-8 -*-
"""路由骨架：路由表、鉴权、统一返回，以及进程级常量。

所有接口都是 (handler, query, body) -> (status, dict)，
body 由 Handler 提前读好并解析，接口里不再碰 socket。"""

from __future__ import annotations

import json
import os
import re
import sys

import fusion_accounts as accounts
import fusion_facts as facts
import fusion_config as cfg

HERE = os.path.dirname(os.path.abspath(__file__))
if HERE not in sys.path:
    sys.path.insert(0, HERE)

import fusion_accounts as accounts
import fusion_config as cfg
import fusion_knowledge as kb
import fusion_limits as limits
import fusion_feedback as feedback
import fusion_ledger_crypto as ledger
import fusion_memory as memory
import fusion_member_policy as policy
import fusion_model as model
import fusion_obs as obs
import fusion_paste as paste
import fusion_providers as providers
import fusion_pipeline as pipeline
import fusion_web_context as ctx

try:
    sys.stdout.reconfigure(encoding="utf-8")
except Exception:
    pass

def guest_enabled():
    """访客模式开关。

    每次调用都读环境变量 —— 测试会临时把 MRW_GUEST 设成 0 验证 401，
    如果只在 import 时算一次，reload app 也拿不到新值。
    """
    # 测试会直接改 app.GUEST 来切开关，尊重显式赋值
    mod = sys.modules.get("app")
    explicit = getattr(mod, "GUEST", None) if mod is not None else None
    if isinstance(explicit, bool):
        return explicit
    raw = (os.environ.get("MRW_GUEST", "1") or "1").strip().lower()
    return raw not in ("0", "false", "no")


# 兼容旧引用（模块级常量）；判断逻辑一律走 guest_enabled()
GUEST = guest_enabled()

MAX_BODY = 256 * 1024
# 上传截图单独放宽：一张手机截图 base64 后 200KB~2MB
MAX_IMAGE_B64 = 6 * 1024 * 1024


# ------------------------------------------------------------------ 工具

def json_ok(data, code=200):
    return code, data

def err(msg, code=400, **extra):
    body = {"ok": False, "error": msg}
    body.update(extra)
    return code, body

def _guest_user(handler=None):
    """访客身份。**按 IP 分开计额度**。

    以前所有人共用一个 `guest` 账号：一个脚本在凌晨把 20 次刷完，
    其他访客全天 429。额度是防滥用的，就必须按「谁在用」算。
    id 用 `guest:<ip>`，只写在 usage 表里，不往 users 表塞人。
    """
    ip = _client_ip(handler) if handler is not None else "unknown"
    return {"id": "guest:" + ip, "name": "guest", "plan": "free",
            "quota": cfg.DAILY_FREE, "is_admin": False, "pw_hash": "",
            "pw_salt": ""}

def _auth(handler, query):
    """返回 (user, error_response)。guest 模式没有 token 时自动给访客身份。

    token 只认 `X-Token` 和 cookie：**不再接受 `?token=`**。
    URL 会进 nginx access log、浏览器历史和 Referer，等于把凭证写进日志。
    """
    token = (handler.headers.get("X-Token")
             or _cookie_token(handler) or "").strip()
    if token:
        u = accounts.user_by_token(token)
        if u:
            handler._user_name = u.get("name")  # 日志里带上是谁，排查时省一步
            return u, None
        if not guest_enabled():
            return None, err("登录已失效", 401)
    if guest_enabled():
        u = _guest_user(handler)
        if u:
            handler._user_name = u.get("name")
            return u, None
    return None, err("需要登录", 401)

def _cookie_token(handler):
    raw = handler.headers.get("Cookie") or ""
    for part in raw.split(";"):
        k, _, v = part.strip().partition("=")
        if k == "mrw_token":
            return v
    return ""


# ------------------------------------------------------------------ 路由表

ROUTES = []

def route(method, pattern):
    def deco(fn):
        ROUTES.append((method, re.compile("^" + pattern + "$"), fn))
        return fn
    return deco


# ------------------------------------------------------------------ API

def _peer_ip(h):
    """TCP 对端地址。这个改不了（除非能改路由）。"""
    return (getattr(h, "client_address", None) or ("unknown", 0))[0]

def _local_direct(h):
    """是不是「站长在本机直接打开」。

    判据：对端是回环，且**没有任何反代头**。
    躲在 nginx 后面时一定会带 `X-Forwarded-For`，所以远端访客永远不满足这条。
    """
    if h is None:
        return False
    for k in ("X-Forwarded-For", "X-Real-IP", "Forwarded", "CF-Connecting-IP"):
        if (h.headers.get(k) or "").strip():
            return False
    return _peer_ip(h) in ("127.0.0.1", "::1", "localhost")

def _client_ip(h):
    """取客户端 IP。

    `X-Forwarded-For` 只有显式声明「我在反代后面」（MRW_TRUST_PROXY=1）才认，
    而且只认**最后一跳**。直连时这个头是调用方自己写的，信它等于让任何人
    换个 IP 就把限流和访客额度重置一遍。
    """
    if getattr(cfg, "TRUST_PROXY", False):
        fwd = (h.headers.get("X-Forwarded-For") or "").strip()
        if fwd:
            return fwd.split(",")[-1].strip() or "unknown"
    return _peer_ip(h)

def _admin_only(u, h=None):
    """改模型的权限。

    以前是 `is_admin or guest_enabled()` —— 访客模式默认开，等于**任何人**都能
    改供应商、把 base_url 指向自己的服务器。现在只有两种人：真管理员，
    以及在**本机直接**打开页面的站长（没有反代头、对端回环）。
    """
    if bool(u.get("is_admin")):
        return True
    return guest_enabled() and _local_direct(h)
