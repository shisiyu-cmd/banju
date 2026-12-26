# -*- coding: utf-8 -*-
"""长期记忆：把「她说过的事」变成可以查的事实。

为什么不用回原文
----------------
现在的上下文只带最近两小时、最后几条。三天前她说「我妈催我」，
今天她又提「又催了」，系统不知道这两个是同一件事 —— 因为它只在读原文。

这一层把对话压成**事实**：谁、什么、关于什么、什么时候。
原文仍然在 turns 表里，事实是索引。

三条设计
--------
1. **失效而非删除**（学 Graphiti）：同一个「谁+什么」出现新说法时，
   旧的打上 valid_to，不删。这样能回答「她什么时候改口的」。
2. **睡眠期抽取**（学 Letta 的 sleep-time compute）：
   抽取放在分析请求**之外**的线程里做，不占用户等待时间。
3. **检索三因子**：语义相似 + 时间衰减 + 同实体加权。
   只按时间排序会漏掉「她上个月说过」的关键信息，只按语义会翻出陈年旧事。
"""

from __future__ import annotations

import io
import json
import math
import os
import re
import sqlite3
import sys
import threading
import time

import fusion_config as cfg

DB_PATH = None          # 延迟取，测试里可以替换
_LOCK = threading.Lock()

CJK = re.compile(r"[\u4e00-\u9fff]")

KINDS = ("preference", "event", "person", "plan", "boundary", "state")


def _db():
    import fusion_accounts as accounts  # 复用同一个 DB 路径
    return sqlite3.connect(cfg.DB_PATH, timeout=10)


def init():
    c = _db()
    try:
        c.execute("""CREATE TABLE IF NOT EXISTS facts (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            user_id INTEGER NOT NULL,
            conv_id INTEGER NOT NULL,
            kind TEXT,
            subject TEXT,
            predicate TEXT,
            object TEXT,
            text TEXT,
            confidence REAL DEFAULT 0.6,
            source_turn INTEGER,
            valid_from REAL,
            valid_to REAL,
            created REAL
        )""")
        c.execute("""CREATE INDEX IF NOT EXISTS idx_facts_scope
                     ON facts(user_id, conv_id, valid_to)""")
        c.commit()
    finally:
        c.close()


# ------------------------------------------------------------------ 写入
def add(user_id, conv_id, fact, source_turn=None, now=None):
    """写入一条事实；同一个 (subject, predicate) 的旧事实自动失效。

    返回 (新 id, 被失效的旧 id 列表)。
    """
    now = now or time.time()
    subject = (fact.get("subject") or "").strip()[:20]
    predicate = (fact.get("predicate") or "").strip()[:20]
    obj = (fact.get("object") or "").strip()[:40]
    text = (fact.get("text") or "").strip()[:80]
    if not text and not obj:
        return None, []
    if not text:
        text = "%s%s%s" % (subject, predicate, obj)

    invalidated = []
    c = _db()
    try:
        if subject and predicate:
            rows = c.execute(
                "SELECT id, object FROM facts WHERE user_id=? AND conv_id=?"
                " AND valid_to IS NULL AND subject=? AND predicate=?",
                (user_id, conv_id, subject, predicate)).fetchall()
            for old_id, old_obj in rows:
                if (old_obj or "").strip() == obj:
                    # 完全一样：不新建、不失效，直接复用
                    c.close()
                    return old_id, []
                c.execute("UPDATE facts SET valid_to=? WHERE id=?", (now, old_id))
                invalidated.append(old_id)
        cur = c.execute(
            """INSERT INTO facts(user_id, conv_id, kind, subject, predicate, object,
                                 text, confidence, source_turn, valid_from, valid_to, created)
               VALUES(?,?,?,?,?,?,?,?,?,?,NULL,?)""",
            (user_id, conv_id, (fact.get("kind") or "event")[:16], subject,
             predicate, obj, text, float(fact.get("confidence") or 0.6),
             source_turn, now, now))
        c.commit()
        return cur.lastrowid, invalidated
    finally:
        c.close()


def list_facts(user_id, conv_id, include_expired=False, limit=100):
    c = _db()
    c.row_factory = sqlite3.Row
    try:
        q = ("SELECT * FROM facts WHERE user_id=? AND conv_id=?"
             + ("" if include_expired else " AND valid_to IS NULL")
             + " ORDER BY valid_from DESC LIMIT ?")
        return [dict(r) for r in c.execute(q, (user_id, conv_id, limit))]
    finally:
        c.close()


def clear(user_id, conv_id=None):
    c = _db()
    try:
        if conv_id is None:
            c.execute("DELETE FROM facts WHERE user_id=?", (user_id,))
        else:
            c.execute("DELETE FROM facts WHERE user_id=? AND conv_id=?",
                      (user_id, conv_id))
        c.commit()
    finally:
        c.close()


# ------------------------------------------------------------------ 检索
def _bigrams(s):
    s = "".join(CJK.findall(s or ""))
    return {s[i:i + 2] for i in range(len(s) - 1)}


def _semantic(query, text):
    """二元组 + 单字两层相似度。

    只用二元组会漏掉「她喜欢吃火锅」和「今天吃什么好」这种
    只共享一个常用字的句子；只用单字又太松。两层加权折中。
    """
    q = "".join(CJK.findall(query or ""))
    t = "".join(CJK.findall(text or ""))
    if not q or not t:
        return 0.0

    def jac(x, y):
        if not x or not y:
            return 0.0
        return len(x & y) / math.sqrt(len(x) * len(y))

    bg = jac({q[i:i + 2] for i in range(len(q) - 1)},
             {t[i:i + 2] for i in range(len(t) - 1)})
    ug = jac(set(q), set(t))
    return 0.65 * bg + 0.35 * ug


def search(user_id, conv_id, query, k=4, now=None):
    """三因子打分：语义 0.55 / 时间 0.25 / 同实体 0.20。"""
    now = now or time.time()
    facts = list_facts(user_id, conv_id, limit=200)
    if not facts:
        return []
    scored = []
    for f in facts:
        blob = " ".join(str(f.get(x) or "") for x in
                        ("text", "subject", "predicate", "object"))
        sem = _semantic(query, blob)
        age_days = max(0.0, (now - (f.get("valid_from") or now)) / 86400.0)
        recency = math.exp(-age_days / 30.0)          # 30 天半衰
        ent = 1.0 if (f.get("subject") and f["subject"] in (query or "")) else 0.0
        score = 0.55 * sem + 0.25 * recency + 0.20 * ent
        if sem < 0.02 and not ent:
            continue
        scored.append((score, f))
    scored.sort(key=lambda kv: -kv[0])
    out = []
    for score, f in scored[:k]:
        out.append({"text": f.get("text"), "kind": f.get("kind"),
                    "valid_from": f.get("valid_from"), "score": round(score, 3)})
    return out


def render(facts, now=None):
    """把检索到的事实写成给模型的几行。带时间，模型才知道新旧。"""
    now = now or time.time()
    lines = []
    for f in facts:
        ts = f.get("valid_from") or now
        days = int((now - ts) / 86400.0)
        when = "今天" if days <= 0 else ("昨天" if days == 1 else "%d 天前" % days)
        lines.append("- %s（%s说过）" % (f.get("text"), when))
    return lines




# ------------------------------------------------------------------ 规则抽取（离线兜底）
# 模型抽不出来时（限流/超时/返回垃圾）不能什么都没有。
# 这几条是从真实输入里长出来的高频事实，按句式抽，精度优先。
_RULES = [
    # 家里催：她妈催婚、她爸催工作
    (re.compile(r"(我妈|我爸妈|我爸|家里|家里人|亲戚).{0,4}(催|念|说|问)"),
     lambda m, s: {"kind": "person", "subject": "她" + ("妈" if "妈" in m.group(1) else ("爸" if "爸" in m.group(1) else "家")),
                   "predicate": "催", "object": ("婚" if "婚" in s else "事"),
                   "text": ("她妈在催婚" if ("妈" in m.group(1) and "婚" in s) else
                            ("她家里在催" if "婚" not in s else "她家里在催婚")),
                   "confidence": 0.7}),
    # 她喜欢 / 不喜欢 X
    (re.compile(r"(我)?(?:很|挺|超|特别|特)?(喜欢|讨厌|不喜欢|受不了)([^，。！？,.!?]{1,10})"),
     # 抽的永远是**她**说的话：她嘴里的「我」就是她，不能标成「我」——
     # 那会让系统以为这是用户的偏好，提示里就写错了主语。
     lambda m, s: {"kind": "preference", "subject": "她",
                   "predicate": ("喜欢" if m.group(2) == "喜欢" else "讨厌"),
                   "object": m.group(3).strip(),
                   "text": "%s%s%s" % ("她",
                                          "喜欢" if m.group(2) == "喜欢" else "讨厌",
                                          m.group(3).strip()),
                   "confidence": 0.6}),
    # 计划：周末一起去 X
    (re.compile(r"(明天|周末|周六|周日|下周|晚上).{0,4}(一起|去|看|见)([^，。！？,.!?]{1,8})"),
     lambda m, s: {"kind": "plan", "subject": "我们", "predicate": "计划",
                   "object": m.group(0)[:20], "text": "提到%s" % m.group(0)[:20],
                   "confidence": 0.5}),
]

# ------------------------------------------------------------------ 睡眠期抽取
_QUEUE = []
_WORKER = None
_QLOCK = threading.Lock()


def enqueue(user_id, conv_id, turn_id, messages):
    """把一轮对话塞进抽取队列。线程不启动也能用（只入队不处理）。"""
    if not cfg.USE_FACTS:
        return False
    with _QLOCK:
        _QUEUE.append({"user_id": user_id, "conv_id": conv_id,
                       "turn_id": turn_id, "messages": messages,
                       "at": time.time()})
        _ensure_worker()
    return True


def _ensure_worker():
    global _WORKER
    if _WORKER and _WORKER.is_alive():
        return
    _WORKER = threading.Thread(target=_worker, daemon=True)
    _WORKER.start()


def _worker():
    while True:
        with _QLOCK:
            job = _QUEUE.pop(0) if _QUEUE else None
        if not job:
            time.sleep(2.0)
            continue
        try:
            extract(job["user_id"], job["conv_id"], job["turn_id"], job["messages"])
        except Exception as exc:
            # 限流/过载可以再试一次，其他错误直接放弃 —— 绝不影响主链路。
            # 重试排到队尾，不阻塞后面的活。
            tries = job.get("tries", 0) + 1
            if tries < 2 and ("429" in str(exc) or "overload" in str(exc).lower()):
                job["tries"] = tries
                with _QLOCK:
                    _QUEUE.append(job)
                time.sleep(5.0)
            else:
                sys.stderr.write("[facts] 抽取放弃: %s\n" % str(exc)[:120])


def extract(user_id, conv_id, turn_id, messages, client=None):
    """抽事实：先规则（0ms），再用模型补充（可能慢、可能失败）。

    顺序有讲究：规则先落库，意味着**即使模型不可用也已经记住了**；
    模型抽到的作为补充去重合并。反过来先等模型，遇到限流就一条都记不下。
    """
    import fusion_model as model
    import fusion_providers as providers

    base = extract_rules(messages)
    added = _write(user_id, conv_id, turn_id, base)

    text = "\n".join(messages[-4:])
    prompt = ("从下面的聊天里提取**她**透露的事实，最多 3 条。\n"
              "只提她说过的、可复用的事（喜好、经历、人物、计划、边界、状态），"
              "不要提寒暄。\n"
              "输出严格 JSON：{\"facts\":[{\"kind\":\"preference|event|person|plan|boundary|state\","
              "\"subject\":\"她|她妈|我们|我\",\"predicate\":\"喜欢|讨厌|提到|计划|不能\","
              "\"object\":\"具体内容\",\"text\":\"一句人话\",\"confidence\":0.0-1.0}]}\n\n"
              "聊天：\n" + text)

    if client is not None:
        try:
            raw = client(prompt)
        except Exception:
            return added          # 注入的抽取器失败，规则结果已在库里
    else:
        item = providers.resolve("p-opencode-go-4432")
        if not item:
            return added
        try:
            _raw, usage = model._call_provider(
                item, "你是信息提取器，只输出 JSON。", prompt, "mrw-facts")
            raw = _raw
        except Exception:
            return added          # 模型挂了，规则抽到的已经在库里

    data = None
    s = (raw or "").strip().replace("```json", "").replace("```", "").strip()
    i, j = s.find("{"), s.rfind("}")
    if i >= 0 and j > i:
        try:
            data = json.loads(s[i:j + 1])
        except Exception:
            data = None
    if not isinstance(data, dict):
        return []

    items = [f for f in (data.get("facts") or [])[:3] if isinstance(f, dict)]
    return added + _write(user_id, conv_id, turn_id, items)


def extract_rules(messages):
    """离线规则抽取：按句式抓高频事实。"""
    # 用句号分隔：直接拼接会让正则跨过两条消息的边界，
    # 抽出「提到要明天要去上海出差三天你昨…」这种半句垃圾。
    text = "。".join(str(m) for m in messages[-4:])
    out = []
    for pat, build in _RULES:
        m = pat.search(text)
        if not m:
            continue
        try:
            f = build(m, text)
        except Exception:
            continue
        if f.get("object") and f.get("text"):
            out.append(f)
        if len(out) >= 3:
            break
    return out


def _write(user_id, conv_id, turn_id, items):
    added = []
    for f in items[:3]:
        fid, invalid = add(user_id, conv_id, f, source_turn=turn_id)
        if fid:
            added.append({"id": fid, "text": f.get("text"), "invalidated": invalid})
    return added
