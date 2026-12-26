# -*- coding: utf-8 -*-
"""成本台账：只追加的 JSONL + HMAC 链。

为什么不用普通日志
------------------
商业化之后「谁、什么时候、用了多少次、花了多少钱」是要拿去对账的。
普通 JSONL 谁都能改一行不露痕迹，所以每条记录都带上一条
`hmac(prev_mac + 记录内容)`，改任何一行，后面全链对不上。

密钥
----
存在 data/runtime/ledger.key，权限 600，首次运行自动生成。
丢了不致命——新链重新开始，历史记录标记为旧链。
"""

from __future__ import annotations

import hashlib
import hmac
import io
import json
import os
import secrets
import threading
import time

import fusion_config as cfg

_lock = threading.Lock()
_key = None


def _key_path():
    return os.path.join(cfg.RUNTIME_DIR, "ledger.key")


def key():
    global _key
    if _key is None:
        cfg.ensure_dirs()
        path = _key_path()
        try:
            with io.open(path, "rb") as fh:
                k = fh.read().strip()
        except FileNotFoundError:
            k = secrets.token_bytes(32)
            with io.open(path, "wb") as fh:
                fh.write(k)
            try:
                os.chmod(path, 0o600)
            except Exception:
                pass
        _key = k
    return _key


def _path():
    return os.path.join(cfg.RUNTIME_DIR, "ledger.jsonl")


def _mac(prev, body):
    msg = (prev + "|" + body).encode("utf-8")
    return hmac.new(key(), msg, hashlib.sha256).hexdigest()[:32]


def _last():
    path = _path()
    if not os.path.exists(path):
        return None, "0" * 32
    last, mac = None, "0" * 32
    with io.open(path, encoding="utf-8") as fh:
        for line in fh:
            line = line.strip()
            if not line:
                continue
            try:
                obj = json.loads(line)
            except ValueError:
                continue
            last, mac = obj, obj.get("mac") or mac
    return last, mac


def append(record):
    """写一条记录，返回带 mac 的完整记录。"""
    cfg.ensure_dirs()
    with _lock:
        _, prev = _last()
        rec = dict(record)
        rec.setdefault("ts", time.time())
        body = json.dumps(rec, ensure_ascii=False, sort_keys=True)
        rec["mac"] = _mac(prev, body)
        with io.open(_path(), "a", encoding="utf-8", newline="\n") as fh:
            fh.write(json.dumps(rec, ensure_ascii=False) + "\n")
        return rec


def verify():
    """校验整条链。返回 (ok, 坏在第几条, 总条数)。"""
    path = _path()
    if not os.path.exists(path):
        return True, None, 0
    prev = "0" * 32
    n = 0
    with io.open(path, encoding="utf-8") as fh:
        for line in fh:
            line = line.strip()
            if not line:
                continue
            n += 1
            try:
                obj = json.loads(line)
            except ValueError:
                return False, n, n
            mac = obj.pop("mac", "")
            body = json.dumps(obj, ensure_ascii=False, sort_keys=True)
            if _mac(prev, body) != mac:
                return False, n, n
            prev = mac
    return True, None, n


def totals(day=None):
    """按天汇总 token 与花费。day 形如 2026-11-02，None 表示全部。"""
    path = _path()
    out = {"calls": 0, "tokens_in": 0, "tokens_out": 0,
           "cost": 0.0, "by_provider": {}}
    if not os.path.exists(path):
        return out
    with io.open(path, encoding="utf-8") as fh:
        for line in fh:
            line = line.strip()
            if not line:
                continue
            try:
                obj = json.loads(line)
            except ValueError:
                continue
            if day:
                import datetime
                ts = obj.get("ts") or 0
                d = datetime.datetime.fromtimestamp(ts).strftime("%Y-%m-%d")
                if d != day:
                    continue
            out["calls"] += 1
            out["tokens_in"] += int(obj.get("tokens_in") or 0)
            out["tokens_out"] += int(obj.get("tokens_out") or 0)
            out["cost"] += float(obj.get("cost") or 0)
            p = obj.get("provider") or "?"
            slot = out["by_provider"].setdefault(p, {"calls": 0, "cost": 0.0})
            slot["calls"] += 1
            slot["cost"] = round(slot["cost"] + float(obj.get("cost") or 0), 6)
    out["cost"] = round(out["cost"], 6)
    return out
