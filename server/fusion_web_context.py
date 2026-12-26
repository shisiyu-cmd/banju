# -*- coding: utf-8 -*-
"""记忆系统：会话历史 + 短期线索。

两种记忆，两种寿命
------------------
会话历史  她说过的话都在库里，只取最近 N 条喂给上下文。长期保存，但只读窗口。
短期线索  从对话里抽出来的「有时效的事实」（明天要加班、周五生日）。
          过期就不该再用 —— 用一条上周的「明天」当上下文比没有上下文更糟，
          所以每条线索带 ts，超过 CLUE_TTL_DAYS 天直接不返回。

线索抽取故意做得很窄
--------------------
只抽「我 + 时间/事件」这种模式，宁可漏也不乱抽。
抽错一条线索，模型会拿一个不存在的事实去接话，比不接更差。
"""

from __future__ import annotations

import re
import time

import fusion_accounts as accounts
import fusion_config as cfg

# 时间词 + 事件词，两条同时出现才算一条线索
TIME_WORDS = ["明天", "后天", "今天", "今晚", "昨天", "周[一二三四五六日天]",
              "星期[一二三四五六日天]", "下周", "这周", "周末", "月底",
              "月初", "下个月", "生日", "\\d+[点时]", "\\d+号"]
EVENT_WORDS = ["加班", "开会", "面试", "考试", "出差", "搬家", "看病",
               "体检", "聚餐", "吃饭", "看电影", "生日", "出差", "上课",
               "回家", "放假", "旅游", "健身", "报名", "见客户"]

TIME_RE = [re.compile(w) for w in TIME_WORDS]
EVENT_RE = [re.compile(w) for w in EVENT_WORDS]


def _conn():
    return accounts._conn()


def _ensure_sort_column():
    """老库没有 sort 列，启动时补上（SQLite 的 ADD COLUMN 是幂等的）。"""
    c = _conn()
    try:
        cols = [r[1] for r in c.execute("PRAGMA table_info(conversations)")]
        if "sort" not in cols:
            c.execute("ALTER TABLE conversations ADD COLUMN sort REAL")
            c.commit()
    finally:
        c.close()


def ensure_conv(user_id, name):
    name = (name or "默认").strip()[:40] or "默认"
    c = _conn()
    try:
        now = time.time()
        # 新会话排最前：sort 取当前最小值 - 1。只在新插入时算，
        # ON CONFLICT 那条分支不碰 sort（改名字不该改顺序）。
        c.execute("INSERT INTO conversations(user_id,name,created,seen,sort)"
                  " VALUES(?,?,?,?,"
                  "  COALESCE((SELECT MIN(sort) FROM conversations WHERE user_id=?),0)-1)"
                  " ON CONFLICT(user_id,name) DO UPDATE SET seen=?",
                  (user_id, name, now, now, user_id, now))
        c.commit()
        row = c.execute("SELECT * FROM conversations WHERE user_id=? AND name=?",
                        (user_id, name)).fetchone()
        return dict(row)
    finally:
        c.close()


def list_convs(user_id):
    c = _conn()
    try:
        _ensure_sort_column()
        rows = c.execute(
            "SELECT * FROM conversations WHERE user_id=?"
            " ORDER BY (sort IS NULL), sort ASC, seen DESC LIMIT 50",
            (user_id,)).fetchall()
        return [dict(r) for r in rows]
    finally:
        c.close()


def add_message(user_id, conv_id, role, text, ts=None):
    c = _conn()
    try:
        ts = ts or time.time()
        c.execute("INSERT INTO messages(user_id,conv_id,role,text,ts)"
                  " VALUES(?,?,?,?,?)", (user_id, conv_id, role, text, ts))
        c.execute("UPDATE conversations SET seen=? WHERE id=?", (ts, conv_id))
        c.commit()
    finally:
        c.close()


def history(user_id, conv_id, limit=8, before=None):
    """最近 limit 条，按时间正序返回。"""
    c = _conn()
    try:
        rows = c.execute("SELECT role,text,ts FROM messages WHERE conv_id=?"
                         " ORDER BY ts DESC LIMIT ?", (conv_id, limit)).fetchall()
        out = [dict(r) for r in reversed(rows)]
        if before:
            out = [r for r in out if r["ts"] < before]
        return out
    finally:
        c.close()


def last_activity(user_id, conv_id, exclude_last=False):
    """上次互动时间戳，用来算间隔。"""
    c = _conn()
    try:
        if exclude_last:
            rows = c.execute("SELECT ts FROM messages WHERE conv_id=?"
                             " ORDER BY ts DESC LIMIT 2", (conv_id,)).fetchall()
            return rows[1]["ts"] if len(rows) > 1 else None
        row = c.execute("SELECT MAX(ts) ts FROM messages WHERE conv_id=?",
                        (conv_id,)).fetchone()
        return row["ts"] if row and row["ts"] else None
    finally:
        c.close()


# --------------------------------------------------------------- 线索
def extract_clues(text):
    """从一句她的话里抽线索。抽不到就返回空列表，不硬凑。"""
    text = (text or "").strip()
    if not text or len(text) > 200:
        return []
    hits_time = [p.pattern for p in TIME_RE if p.search(text)]
    hits_event = [p.pattern for p in EVENT_RE if p.search(text)]
    if not hits_time or not hits_event:
        return []
    snippet = text if len(text) <= 40 else text[:40]
    kind = "plan" if any(w in text for w in ("明天", "后天", "下周", "周末", "号")) else "fact"
    return [{"kind": kind, "text": snippet}]


def add_clues(user_id, conv_id, text, ts=None):
    out = []
    for clue in extract_clues(text):
        c = _conn()
        try:
            c.execute("INSERT INTO clues(user_id,conv_id,kind,text,ts)"
                      " VALUES(?,?,?,?,?)",
                      (user_id, conv_id, clue["kind"], clue["text"], ts or time.time()))
            c.commit()
        finally:
            c.close()
        out.append(clue)
    return out


def clues(user_id, conv_id, ttl_days=None):
    """未过期的线索，新→旧。"""
    ttl = ttl_days if ttl_days is not None else cfg.CLUE_TTL_DAYS
    cutoff = time.time() - ttl * 86400
    c = _conn()
    try:
        rows = c.execute("SELECT kind,text,ts FROM clues WHERE conv_id=?"
                         " AND ts>=? ORDER BY ts DESC LIMIT 8",
                         (conv_id, cutoff)).fetchall()
        out = []
        now = time.time()
        for r in rows:
            age = (now - r["ts"]) / 86400
            out.append({"kind": r["kind"], "text": r["text"],
                        "age_days": round(age, 1)})
        return out
    finally:
        c.close()


def clear_clues(user_id, conv_id):
    c = _conn()
    try:
        c.execute("DELETE FROM clues WHERE conv_id=? AND user_id=?",
                  (conv_id, user_id))
        c.commit()
    finally:
        c.close()


def purge_expired(ttl_days=None):
    """物理删除过期线索。默认 3 倍 TTL 才删，留一点回看的余地。"""
    ttl = (ttl_days if ttl_days is not None else cfg.CLUE_TTL_DAYS) * 3
    cutoff = time.time() - ttl * 86400
    c = _conn()
    try:
        n = c.execute("SELECT COUNT(*) n FROM clues WHERE ts<?", (cutoff,)).fetchone()["n"]
        c.execute("DELETE FROM clues WHERE ts<?", (cutoff,))
        c.commit()
        return int(n)
    finally:
        c.close()

def export_user(user_id):
    """导出某个用户的全部业务数据（《个人信息保护法》要求的「查阅、复制」）。

    关系档案不在这里：它只存在浏览器本地，服务端从来没有过。

    不导密码哈希和 salt：那不属于「个人信息副本」，导出去反而多一份泄露风险。
    """
    c = _conn()
    try:
        convs = [dict(r) for r in c.execute(
            "SELECT id,name,created,seen FROM conversations WHERE user_id=?"
            " ORDER BY id", (user_id,))]
        msgs = [dict(r) for r in c.execute(
            "SELECT conv_id,role,text,ts FROM messages WHERE user_id=?"
            " ORDER BY id", (user_id,))]
        cls = [dict(r) for r in c.execute(
            "SELECT conv_id,kind,text,ts FROM clues WHERE user_id=?"
            " ORDER BY id", (user_id,))]
        return {"conversations": convs, "messages": msgs, "clues": cls}
    finally:
        c.close()


def purge_user(user_id):
    """删除某个用户的全部数据。返回各表删除的行数。

    **表要跟 schema 同步加。** 加了 memories 表却忘了在这里删，就会留下
    「账号已删除但她的档案还在」的半条记录 —— 那是合规问题，不是小瑕疵。
    tests/test_compliance.py 里有一条断言专门盯着这件事。
    """
    c = _conn()
    try:
        out = {}
        for table in ("clues", "messages", "conversations"):
            cur = c.execute("DELETE FROM %s WHERE user_id=?" % table, (user_id,))
            out[table] = cur.rowcount
        c.commit()
        return out
    finally:
        c.close()

# --------------------------------------------------------------- 关系档案
MEM_FIELDS = ("profile", "stage", "taboo")
MEM_LIMIT = 400          # 每个字段上限，防止粘一整篇进来把 prompt 撑爆


def memory_block(mem):
    """把客户端带上来的档案压成一小段话，塞进给模型的提示里。

    **服务端不存储它。** 用户要求「记忆存在本地」，所以每轮由前端随请求带上，
    这里只负责格式化 + 交给审计，用完即弃。

    空字段不写 —— 占着位置会让模型以为「没有禁区」是个结论。
    """
    if not isinstance(mem, dict):
        return ""
    parts = []
    # 资料卡（结构化）：名字/年龄/MBTI/星座/喜欢/怎么认识。
    # 单列出来是因为模型对「她是谁」这类标签更敏感，混在长句里会被忽略。
    card = []
    for key, label in (("name", "名字"), ("age", "年龄"), ("mbti", "MBTI"),
                       ("zodiac", "星座"), ("likes", "喜欢"), ("met", "怎么认识")):
        val = str(mem.get(key) or "").strip()[:MEM_LIMIT]
        if val:
            card.append("%s %s" % (label, val))
    if card:
        parts.append("她的资料：" + "｜".join(card))
    for key, label in (("profile", "她是谁"), ("stage", "现在到哪一步"),
                       ("taboo", "不能碰")):
        val = str(mem.get(key) or "").strip()[:MEM_LIMIT]
        if val:
            parts.append("%s：%s" % (label, val))
    return "\n".join(parts)

def rename_conv(user_id, old, new):
    """重命名会话。返回 (ok, error)。

    会话名是用户对这段关系的称呼（「小林」「相亲对象」），改个名字不该丢消息，
    所以是 UPDATE 而不是「新建 + 复制」。
    """
    old = (old or "").strip()
    new = (new or "").strip()[:40]
    if not old or not new:
        return False, "名字不能为空"
    if old == new:
        return True, None
    c = _conn()
    try:
        row = c.execute("SELECT id FROM conversations WHERE user_id=? AND name=?",
                        (user_id, new)).fetchone()
        if row:
            return False, "已经有同名会话了"
        cur = c.execute("UPDATE conversations SET name=? WHERE user_id=? AND name=?",
                        (new, user_id, old))
        c.commit()
        if cur.rowcount == 0:
            return False, "找不到这个会话"
        return True, None
    finally:
        c.close()


def delete_conv(user_id, name):
    """删除会话及其消息、线索。返回各表删除行数。"""
    c = _conn()
    try:
        row = c.execute("SELECT id FROM conversations WHERE user_id=? AND name=?",
                        (user_id, name)).fetchone()
        if not row:
            return None
        cid = row["id"]
        out = {}
        for table in ("clues", "messages"):
            cur = c.execute("DELETE FROM %s WHERE conv_id=?" % table, (cid,))
            out[table] = cur.rowcount
        cur = c.execute("DELETE FROM conversations WHERE id=?", (cid,))
        out["conversations"] = cur.rowcount
        c.commit()
        return out
    finally:
        c.close()

# ------------------------------------------------------------------ 回合
TURN_LIMIT = 200


def add_turn(user_id, conv_id, her_text, payload):
    """存一轮完整结论。

    payload 只留界面要复原的部分（四段 + 判断摘要 + 用了哪个模型），
    不要把 routing.systems 那一大坨也塞进去 —— 那是给「这一轮怎么判的」
    展开面板用的，重放时用不上，存了只会让库变大。
    """
    import json as _json
    slim = {
        "blocks": payload.get("blocks") or [],
        "analysis": {
            "type": (payload.get("analysis") or {}).get("type"),
            "temp": (payload.get("analysis") or {}).get("temp"),
            "attract": (payload.get("analysis") or {}).get("attract"),
            "reply": (payload.get("analysis") or {}).get("reply") or {},
            # 推进门槛也要存：切回会话时界面上的「情绪✓ 吸引✗」靠它复原
            "gate": (payload.get("analysis") or {}).get("gate") or {},
        },
        "generation": {
            "provider": (payload.get("generation") or {}).get("provider"),
            "scripts": (payload.get("generation") or {}).get("scripts") or [],
            "error": (payload.get("generation") or {}).get("error"),
            "rejected": (payload.get("generation") or {}).get("rejected"),
        },
        "elapsed_ms": payload.get("elapsed_ms"),
    }
    c = _conn()
    try:
        c.execute("INSERT INTO turns(user_id,conv_id,her_text,payload,ts)"
                  " VALUES(?,?,?,?,?)",
                  (user_id, conv_id, her_text[:500],
                   _json.dumps(slim, ensure_ascii=False), time.time()))
        c.commit()
    finally:
        c.close()


def turns(user_id, conv_id, limit=TURN_LIMIT):
    """按时间正序返回这个会话的回合，最多 limit 条。"""
    import json as _json
    c = _conn()
    try:
        rows = c.execute(
            "SELECT id,her_text,payload,ts FROM turns WHERE conv_id=? AND user_id=?"
            " ORDER BY id DESC LIMIT ?", (conv_id, user_id, limit)).fetchall()
        out = []
        for r in reversed(rows):
            try:
                data = _json.loads(r["payload"])
            except ValueError:
                continue
            out.append({"id": r["id"], "her": r["her_text"], "ts": r["ts"],
                        **data})
        return out
    finally:
        c.close()



def reorder_convs(user_id, names):
    """按给定顺序写入 sort。返回 (ok, 实际写了几条)。

    names 里没提到的会话不动 —— 前端可能只拖了可见的一部分。
    """
    _ensure_sort_column()
    names = [str(n).strip()[:40] for n in (names or []) if str(n).strip()]
    if not names:
        return False, 0
    c = _conn()
    try:
        n = 0
        for i, name in enumerate(names):
            cur = c.execute(
                "UPDATE conversations SET sort=? WHERE user_id=? AND name=?",
                (float(i), user_id, name))
            n += cur.rowcount
        c.commit()
        return True, n
    finally:
        c.close()
