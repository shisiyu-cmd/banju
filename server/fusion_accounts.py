# -*- coding: utf-8 -*-
"""账号、配额与鉴权。

一个本地产品为什么还要账号
--------------------------
1. 配额。模型调用是真金白银，没有配额就等于把 API key 交给每个用户。
2. 隔离。多个人用同一台机器时，聊天记录和短期线索不能串。
3. 台账。/api/admin/ledger 要能按人算账，才谈得上商业化。

鉴权用一个不重的方案
--------------------
密码 PBKDF2-SHA256（20 万轮 + 每人随机 salt 存在库里），
登录后拿到随机 token 存在 sessions 表，请求带 `X-Token`。
每次请求都查库验证，不做进程内缓存 —— 代价小，避免 token 失效后还能用。

配额
----
每人每天 DAILY_FREE 次（默认 20），按「生成了话术的成功调用」计数。
判断为「不回」的那一轮不计次：没调模型，不该算钱。
"""

from __future__ import annotations

import hashlib
import hmac
import os
import secrets
import sqlite3
import threading
import time

import fusion_config as cfg

_lock = threading.Lock()

SCHEMA = """
PRAGMA journal_mode=WAL;
PRAGMA busy_timeout=8000;

CREATE TABLE IF NOT EXISTS users (
  id        INTEGER PRIMARY KEY AUTOINCREMENT,
  name      TEXT UNIQUE NOT NULL,
  pw_hash   TEXT NOT NULL,
  pw_salt   TEXT NOT NULL,
  plan      TEXT NOT NULL DEFAULT 'free',
  quota     INTEGER NOT NULL DEFAULT 20,
  is_admin  INTEGER NOT NULL DEFAULT 0,
  created   REAL NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  token     TEXT PRIMARY KEY,
  user_id   INTEGER NOT NULL,
  created   REAL NOT NULL,
  seen      REAL NOT NULL
);

CREATE TABLE IF NOT EXISTS usage (
  id        INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id   INTEGER NOT NULL,
  day       TEXT NOT NULL,
  n         INTEGER NOT NULL DEFAULT 0,
  UNIQUE(user_id, day)
);

CREATE TABLE IF NOT EXISTS conversations (
  id        INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id   INTEGER NOT NULL,
  name      TEXT NOT NULL,
  created   REAL NOT NULL,
  seen      REAL NOT NULL,
  -- sort：手动排序（长按拖动）。NULL = 还没排过，按 seen 兜底。
  sort      REAL,
  UNIQUE(user_id, name)
);

CREATE TABLE IF NOT EXISTS messages (
  id        INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id   INTEGER NOT NULL,
  conv_id   INTEGER NOT NULL,
  role      TEXT NOT NULL,
  text      TEXT NOT NULL,
  ts        REAL NOT NULL
);

CREATE TABLE IF NOT EXISTS clues (
  id        INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id   INTEGER NOT NULL,
  conv_id   INTEGER NOT NULL,
  kind      TEXT NOT NULL,
  text      TEXT NOT NULL,
  ts        REAL NOT NULL
);

-- 每一轮完整结论。messages 存的是「说了什么」，turns 存的是「当时怎么判的」——
-- 切回来能原样复原那张四段卡，不用重新跑一遍模型（也没法重跑：模型输出不幂等）。
CREATE TABLE IF NOT EXISTS turns (
  id        INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id   INTEGER NOT NULL,
  conv_id   INTEGER NOT NULL,
  her_text  TEXT NOT NULL,
  payload   TEXT NOT NULL,
  ts        REAL NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_msg_conv ON messages(conv_id, ts);
CREATE INDEX IF NOT EXISTS idx_turn_conv ON turns(conv_id, ts);
CREATE INDEX IF NOT EXISTS idx_clue_conv ON clues(conv_id, ts);
"""


def _conn():
    cfg.ensure_dirs()
    c = sqlite3.connect(cfg.DB_PATH, timeout=10)
    c.row_factory = sqlite3.Row
    c.execute("PRAGMA busy_timeout=8000")
    return c


DEFAULT_PIN = "admin1234"


def _pin_path():
    return os.path.join(cfg.RUNTIME_DIR, "admin-password.txt")


def _save_pin(pw):
    """把初始口令写到 data/runtime/admin-password.txt（仅本人可读）。"""
    try:
        cfg.ensure_dirs()
        path = _pin_path()
        with open(path, "w", encoding="utf-8") as f:
            f.write(pw + "\n")
        try:
            os.chmod(path, 0o600)
        except OSError:
            pass
        return path
    except OSError:
        return ""


def init():
    cfg.ensure_dirs()
    with _lock:
        c = _conn()
        try:
            c.executescript(SCHEMA)
            c.commit()
            row = c.execute("SELECT COUNT(*) n FROM users").fetchone()
            if row["n"] == 0:
                # 不再用 admin1234：默认口令等于没有口令。随机生成、落盘、打印一次。
                pw = cfg.ADMIN_PIN or secrets.token_urlsafe(9)
                admin = create_user("admin", pw, admin=True)
                # 管理员默认给 pro 档：自己调界面时被 20 次额度卡住很蠢，
                # 而且额度是给外部用户防滥用的，不是给自己设障碍。
                c.execute("UPDATE users SET plan='pro' WHERE id=?", (admin["id"],))
                c.commit()
                if not cfg.ADMIN_PIN:
                    path = _save_pin(pw)
                    print(" 初始管理员：admin / %s" % pw)
                    if path:
                        print(" 口令已写入 %s（用完可以删掉这个文件）" % path)
            else:
                # 老库里可能还是 admin1234。没显式给 MRW_ADMIN_PIN 就换掉。
                u = c.execute("SELECT * FROM users WHERE name='admin'").fetchone()
                if (u and not cfg.ADMIN_PIN
                        and _check(DEFAULT_PIN, u["pw_hash"], u["pw_salt"])):
                    pw = secrets.token_urlsafe(9)
                    pw_hash, salt = _hash(pw)
                    c.execute("UPDATE users SET pw_hash=?, pw_salt=? WHERE id=?",
                              (pw_hash, salt, u["id"]))
                    c.commit()
                    path = _save_pin(pw)
                    print(" ! 管理员还是默认口令，已换掉：admin / %s" % pw)
                    if path:
                        print("   新口令写在 %s" % path)
        finally:
            c.close()


# --------------------------------------------------------------- 密码
def _hash(pw, salt=None):
    salt = salt or secrets.token_hex(16)
    dk = hashlib.pbkdf2_hmac("sha256", pw.encode("utf-8"),
                             bytes.fromhex(salt), 200000)
    return dk.hex(), salt


def _check(pw, pw_hash, salt):
    dk, _ = _hash(pw, salt)
    return hmac.compare_digest(dk, pw_hash)


# --------------------------------------------------------------- 用户
def create_user(name, pw, admin=False, quota=None, conn=None):
    name = (name or "").strip()
    if not name or len(name) > 32:
        raise ValueError("用户名 1-32 字")
    if not pw or len(pw) < 6:
        raise ValueError("密码至少 6 位")
    own = conn is None
    c = conn or _conn()
    try:
        pw_hash, salt = _hash(pw)
        c.execute("INSERT INTO users(name,pw_hash,pw_salt,plan,quota,is_admin,created)"
                  " VALUES(?,?,?,?,?,?,?)",
                  (name, pw_hash, salt, "free",
                   int(quota if quota is not None else cfg.DAILY_FREE),
                   1 if admin else 0, time.time()))
        if own:
            c.commit()
        return get_user_by_name(name, conn=c)
    except sqlite3.IntegrityError:
        raise ValueError("用户名已存在")
    finally:
        if own:
            c.close()


def get_user_by_name(name, conn=None):
    own = conn is None
    c = conn or _conn()
    try:
        row = c.execute("SELECT * FROM users WHERE name=?", (name,)).fetchone()
        return dict(row) if row else None
    finally:
        if own:
            c.close()


def get_user(uid):
    c = _conn()
    try:
        row = c.execute("SELECT * FROM users WHERE id=?", (uid,)).fetchone()
        return dict(row) if row else None
    finally:
        c.close()


def _tok_hash(token):
    """会话 token 在库里只存哈希。

    原来存明文：数据库文件一旦被拷走（U 盘、备份、云同步），
    里面每一条 session 都是可以直接用的凭证。
    查询是按 token 精确匹配的，所以哈希之后功能不变。
    """
    return hashlib.sha256((token or "").encode("utf-8")).hexdigest()


def migrate_token_hash():
    """把历史明文 token 就地改成哈希。已迁移过则什么都不做。"""
    c = _conn()
    try:
        rows = c.execute("SELECT token FROM sessions").fetchall()
        todo = [r["token"] for r in rows if len(r["token"] or "") != 64]
        for old in todo:
            c.execute("UPDATE sessions SET token=? WHERE token=?",
                      (_tok_hash(old), old))
        if todo:
            c.commit()
        return len(todo)
    finally:
        c.close()


def login(name, pw):
    u = get_user_by_name(name)
    if not u or not _check(pw, u["pw_hash"], u["pw_salt"]):
        return None, "用户名或密码不对"
    token = secrets.token_urlsafe(24)
    c = _conn()
    try:
        now = time.time()
        c.execute("INSERT INTO sessions(token,user_id,created,seen) VALUES(?,?,?,?)",
                  (_tok_hash(token), u["id"], now, now))
        c.commit()
    finally:
        c.close()
    return token, None


def logout(token):
    c = _conn()
    try:
        c.execute("DELETE FROM sessions WHERE token=?", (_tok_hash(token),))
        c.commit()
    finally:
        c.close()


def user_by_token(token):
    """校验会话 token。

    会话有**闲置过期**：超过 cfg.SESSION_TTL_DAYS 天没用过就作废。
    之前 token 永不过期 —— 换设备、借同学电脑登一次，那个 token 就一直是有效凭证，
    找到了就能一直用。过期是低成本、高收益的一步。
    """
    if not token:
        return None
    h = _tok_hash(token)
    c = _conn()
    try:
        row = c.execute("SELECT s.user_id, s.token, s.seen FROM sessions s"
                        " WHERE token=?", (h,)).fetchone()
        if not row:
            return None
        ttl = float(getattr(cfg, "SESSION_TTL_DAYS", 30)) * 86400.0
        seen = float(row["seen"] or 0)
        if ttl > 0 and (time.time() - seen) > ttl:
            c.execute("DELETE FROM sessions WHERE token=?", (h,))
            c.commit()
            return None
        c.execute("UPDATE sessions SET seen=? WHERE token=?", (time.time(), h))
        c.commit()
        u = c.execute("SELECT * FROM users WHERE id=?", (row["user_id"],)).fetchone()
        return dict(u) if u else None
    finally:
        c.close()


# --------------------------------------------------------------- 配额
def today():
    return time.strftime("%Y-%m-%d")


def used_today(uid):
    c = _conn()
    try:
        row = c.execute("SELECT n FROM usage WHERE user_id=? AND day=?",
                        (uid, today())).fetchone()
        return int(row["n"]) if row else 0
    finally:
        c.close()


def quota_of(u):
    q = u.get("quota")
    if q is None:
        q = cfg.DAILY_FREE
    if u.get("plan") == "pro":
        return max(int(q), 500)
    return int(q)


def can_use(u):
    left = quota_of(u) - used_today(u["id"])
    return left > 0, max(0, left)


def consume(uid, n=1):
    c = _conn()
    try:
        c.execute("INSERT INTO usage(user_id,day,n) VALUES(?,?,?)"
                  " ON CONFLICT(user_id,day) DO UPDATE SET n=n+?",
                  (uid, today(), n, n))
        c.commit()
    finally:
        c.close()


def set_quota(uid, quota=None, plan=None):
    c = _conn()
    try:
        if quota is not None:
            c.execute("UPDATE users SET quota=? WHERE id=?", (int(quota), uid))
        if plan is not None:
            c.execute("UPDATE users SET plan=? WHERE id=?", (str(plan), uid))
        c.commit()
    finally:
        c.close()


def list_users():
    c = _conn()
    try:
        rows = c.execute("SELECT id,name,plan,quota,is_admin,created FROM users"
                         " ORDER BY id").fetchall()
        out = []
        for r in rows:
            d = dict(r)
            d["used_today"] = used_today(d["id"])
            out.append(d)
        return out
    finally:
        c.close()


def public(u):
    """能发给前端看的用户字段。密码哈希永远不出去。"""
    if not u:
        return None
    return {"id": u["id"], "name": u["name"], "plan": u["plan"],
            "is_admin": bool(u["is_admin"]),
            "quota": quota_of(u), "used_today": used_today(u["id"])}

def purge_user(uid, conn=None):
    """彻底删除一个用户：会话、用量、账号。返回各表删除行数。

    删账号是不可逆操作，所以这里一次删干净 —— 留半条会话 token 或半行用量，
    「已删除」就是假的。
    """
    own = conn is None
    c = conn or _conn()
    try:
        out = {}
        cur = c.execute("DELETE FROM sessions WHERE user_id=?", (uid,))
        out["sessions"] = cur.rowcount
        cur = c.execute("DELETE FROM usage WHERE user_id=?", (uid,))
        out["usage"] = cur.rowcount
        cur = c.execute("DELETE FROM users WHERE id=?", (uid,))
        out["users"] = cur.rowcount
        if own:
            c.commit()
        return out
    finally:
        if own:
            c.close()

