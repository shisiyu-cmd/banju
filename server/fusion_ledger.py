# -*- coding: utf-8 -*-
"""账本校准（对齐 social-wingman v23 scripts/ledger.py）。

v20 只记了总量：我 N 条、她 M 条、字数比 1.1。总量看不出走势——
一个聊了三个月的对象和一个聊了三天的对象，失衡 1.1 完全是两回事。

v22 补三件事：

    会话切分    按 6 小时断点把时间线切成一段段对话（一次「聊起来」）
    首发延迟    我发之后，她多久回第一条 —— 这个数比「她回了几个字」诚实得多
    趋势对比    前半段 vs 后半段：字数、条数、提问、延迟是升还是降

数据来源（按优先级）：
    1. rec["timeline"]  调用方直接给的时间线（API / 测试）
    2. state 里的消息表  conversation 的消息带 ts，直接切
    3. ctx 里内嵌的时间戳  '她：刚睡醒 @ 2026-11-15 20:05'
没有时间线就只回总量，并明说「没有时间线，切不出会话」—— 不猜。
"""
from __future__ import annotations

import os
import re
import sys
from datetime import datetime

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

GAP_H = 6.0          # 超过 6 小时算另一次会话
SHORT = 3            # 少于 3 条消息的会话算「试探」，不计入走势

_TS_RE = re.compile(r"@\s*(\d{4}-\d{1,2}-\d{1,2}[ T]\d{1,2}:\d{2})")
_SPEAKER_RE = re.compile(r"^\s*(我|她)\s*[:：]")


# ---------------------------------------------------------------- 工具

def _t(s):
    if isinstance(s, datetime):
        return s
    try:
        return datetime.strptime(str(s)[:16].replace("T", " ").replace("/", "-"),
                                 "%Y-%m-%d %H:%M")
    except Exception:
        return None


def _from_ctx(rec):
    """ctx 行里内嵌 @ 时间戳 → 时间线。没有戳的行直接跳过（不按顺序猜时间）。"""
    out = []
    for line in (rec.get("ctx") or []):
        s = str(line or "")
        m = _TS_RE.search(s)
        d = _t(m.group(1)) if m else None
        if not d:
            continue
        who = None
        sm = _SPEAKER_RE.match(s)
        if sm:
            who = "her" if sm.group(1) == "她" else "me"
        if not who:
            continue
        body = s[sm.end():]
        body = _TS_RE.sub("", body).strip()
        out.append({"at": d, "who": who, "n": len(body)})
    return out


def _from_db(name, conv_id=None, user_id=None, limit=600):
    """从消息表读时间线。name 是会话名（= 对象名）。"""
    try:
        import fusion_web_context as ctx
        import fusion_accounts as accounts
    except Exception:
        return []
    try:
        c = accounts._conn()
        try:
            if conv_id is None:
                if user_id is None:
                    return []
                row = c.execute("SELECT id FROM conversations WHERE user_id=? AND name=?",
                                (user_id, name)).fetchone()
                if not row:
                    return []
                conv_id = row["id"]
            rows = c.execute("SELECT role,text,ts FROM messages WHERE conv_id=?"
                             " ORDER BY ts ASC LIMIT ?", (conv_id, limit)).fetchall()
        finally:
            c.close()
    except Exception:
        return []
    out = []
    for r in rows:
        d = datetime.fromtimestamp(float(r["ts"])) if r["ts"] else None
        if not d:
            continue
        role = "her" if str(r["role"]) in ("her", "她", "assistant") else "me"
        out.append({"at": d, "who": role, "n": len(str(r["text"] or ""))})
    return out


def timeline(rec=None, conv_id=None, user_id=None):
    """时间线：[{at, who, n}]。三条来源按优先级取第一条非空的。"""
    rec = rec or {}
    tl = rec.get("timeline") or []
    out = []
    for x in tl:
        d = _t(x.get("t") or x.get("at"))
        if d:
            out.append({"at": d, "who": x.get("who"), "n": int(x.get("n") or 0)})
    if not out:
        name = rec.get("name") or rec.get("_name") or ""
        out = _from_db(name, conv_id=conv_id, user_id=user_id) if name else []
    if not out:
        out = _from_ctx(rec)
    out.sort(key=lambda x: x["at"])
    return out


# ---------------------------------------------------------------- 切分

def sessions(rec=None, gap_h=GAP_H, conv_id=None, user_id=None):
    """按断点切会话。每段给：起止、条数、谁先开口、谁收尾、她的字数、首发延迟。"""
    tl = timeline(rec, conv_id=conv_id, user_id=user_id)
    if not tl:
        return []
    groups, cur = [], [tl[0]]
    for prev, nxt in zip(tl, tl[1:]):
        if (nxt["at"] - prev["at"]).total_seconds() / 3600.0 > gap_h:
            groups.append(cur)
            cur = [nxt]
        else:
            cur.append(nxt)
    groups.append(cur)

    res = []
    for s in groups:
        her = [x for x in s if x["who"] == "her"]
        me = [x for x in s if x["who"] == "me"]
        first_reply = None
        for i, x in enumerate(s):
            if x["who"] == "me" and i + 1 < len(s):
                nxt = next((y for y in s[i + 1:] if y["who"] == "her"), None)
                if nxt:
                    first_reply = round((nxt["at"] - x["at"]).total_seconds() / 60.0, 1)
                break
        res.append({
            "start": s[0]["at"].strftime("%Y-%m-%d %H:%M"),
            "end": s[-1]["at"].strftime("%Y-%m-%d %H:%M"),
            "n": len(s), "her_n": len(her), "me_n": len(me),
            "her_chars": sum(x["n"] for x in her),
            "me_chars": sum(x["n"] for x in me),
            "started_by": s[0]["who"],
            "ended_by": s[-1]["who"],
            "first_reply_min": first_reply,
            "dur_min": round((s[-1]["at"] - s[0]["at"]).total_seconds() / 60.0, 1),
            "_at": s[0]["at"],
        })
    return res


def _slope(vals):
    """最小二乘斜率，按均值归一化：>0.15 上扬，<-0.15 下滑。"""
    vals = [float(v) for v in vals if v is not None]
    if len(vals) < 3:
        return None
    n = len(vals)
    mx = sum(range(n)) / float(n)
    my = sum(vals) / n
    den = sum((i - mx) ** 2 for i in range(n))
    if not den:
        return None
    k = sum((i - mx) * (v - my) for i, v in enumerate(vals)) / den
    base = abs(my) or 1.0
    return round(k / base, 3)


def _dir(k):
    if k is None:
        return "样本不够"
    if k >= 0.15:
        return "上扬"
    if k <= -0.15:
        return "下滑"
    return "持平"


def calibrate(rec=None, name=None, conv_id=None, user_id=None):
    """一份校准报告：总量 + 会话 + 趋势 + 结论。"""
    rec = rec or {}
    name = name or rec.get("name") or rec.get("_name") or ""
    tl = timeline(rec, conv_id=conv_id, user_id=user_id)
    sess = sessions(rec, conv_id=conv_id, user_id=user_id)
    real = [s for s in sess if s["n"] >= SHORT]

    hers = [x for x in (rec.get("ctx") or []) if _SPEAKER_RE.match(str(x or ""))
            and _SPEAKER_RE.match(str(x)).group(1) == "她"]
    mines = [x for x in (rec.get("ctx") or []) if _SPEAKER_RE.match(str(x or ""))
             and _SPEAKER_RE.match(str(x)).group(1) == "我"]
    if tl:
        me_n = sum(1 for x in tl if x["who"] == "me")
        her_n = sum(1 for x in tl if x["who"] == "her")
    else:
        me_n, her_n = len(mines), len(hers)

    stats = {
        "msgs": {"me": me_n, "her": her_n},
        "sessions": len(sess),
        "sessions_real": len(real),
        "avg_len": round(sum(s["n"] for s in real) / float(len(real)), 1) if real else None,
        "her_share": None,
        "first_reply_med": None,
        "started_by_her": None,
        "ended_by_her": None,
        "gaps_h": [],
    }
    if tl:
        tot = sum(x["n"] for x in tl)
        stats["her_share"] = round(sum(x["n"] for x in tl if x["who"] == "her") / float(tot or 1), 2)
    if real:
        lat = sorted(s["first_reply_min"] for s in real if s["first_reply_min"] is not None)
        if lat:
            mid = len(lat) // 2
            stats["first_reply_med"] = lat[mid] if len(lat) % 2 else round((lat[mid - 1] + lat[mid]) / 2.0, 1)
        stats["started_by_her"] = round(sum(1 for s in real if s["started_by"] == "her") / float(len(real)), 2)
        stats["ended_by_her"] = round(sum(1 for s in real if s["ended_by"] == "her") / float(len(real)), 2)
    for prev, nxt in zip(tl, tl[1:]):
        gap = round((nxt["at"] - prev["at"]).total_seconds() / 3600.0, 1)
        if gap > GAP_H:
            stats["gaps_h"].append(gap)

    trend = {}
    if len(real) >= 4:
        half = len(real) // 2
        early, late = real[:half], real[half:]
        for key in ("her_chars", "her_n", "n"):
            a = sum(s[key] for s in early) / float(len(early))
            b = sum(s[key] for s in late) / float(len(late))
            k = _slope([s[key] for s in real])
            trend[key] = {"early": round(a, 1), "late": round(b, 1), "k": k, "dir": _dir(k)}
        la = [s["first_reply_min"] for s in real if s["first_reply_min"] is not None]
        if len(la) >= 3:
            k = _slope(la)
            trend["first_reply_min"] = {"k": k, "dir": ("变慢" if (k or 0) >= 0.15 else
                                                       "变快" if (k or 0) <= -0.15 else "持平")}

    notes = []
    if not tl:
        notes.append("没有时间线（老档案）：切不出会话，也不判走势——先攒几条带时间的消息")
    if stats["first_reply_med"] is not None:
        m = stats["first_reply_med"]
        if m <= 10:
            notes.append("首发延迟中位 %.0f 分钟：她基本是看到就回" % m)
        elif m <= 120:
            notes.append("首发延迟中位 %.0f 分钟：她隔一会儿回，正常" % m)
        else:
            notes.append("首发延迟中位 %.0f 分钟（%.1f 小时）：她回你这事优先级不高"
                         % (m, m / 60.0))
    if stats["started_by_her"] is not None and stats["started_by_her"] < 0.2 and len(real) >= 3:
        notes.append("她主动开场的会话只有 %.0f%%：这条线一直是你在推" % (stats["started_by_her"] * 100))
    if trend.get("her_n") and trend["her_n"]["dir"] == "下滑":
        notes.append("她的条数在往下走（%.1f → %.1f）：别加码，先降频"
                     % (trend["her_n"]["early"], trend["her_n"]["late"]))
    if trend.get("first_reply_min") and trend["first_reply_min"]["dir"] == "变慢":
        notes.append("她回得越来越慢：这是最靠前的降温信号，比字数先变")
    if stats["her_share"] is not None and stats["her_share"] < 0.35:
        notes.append("她的消息只占 %.0f%%：你给的多，她接的少" % (stats["her_share"] * 100))

    return {"name": name, "stats": stats, "trend": trend, "notes": notes,
            "timeline_n": len(tl)}


def lines(rep):
    s = rep["stats"]
    out = ["— 账本校准：%s —————————————————" % rep["name"],
           "消息 %d 条（我 %d / 她 %d）· 会话 %d 段（够长的 %d 段）· 时间线 %d 条"
           % (s["msgs"]["me"] + s["msgs"]["her"], s["msgs"]["me"], s["msgs"]["her"],
              s["sessions"], s["sessions_real"], rep["timeline_n"])]
    if s["avg_len"]:
        out.append("平均一段 %.1f 条" % s["avg_len"])
    if s["first_reply_med"] is not None:
        out.append("首发延迟中位 %s 分钟" % s["first_reply_med"])
    if s["started_by_her"] is not None:
        out.append("她开场 %d%% · 她收尾 %d%%"
                   % (round(s["started_by_her"] * 100), round(s["ended_by_her"] * 100)))
    if s["gaps_h"]:
        out.append("会话间隔中位 %.1f 小时（最长 %.1f）"
                   % (sorted(s["gaps_h"])[len(s["gaps_h"]) // 2], max(s["gaps_h"])))
    if rep["trend"]:
        out.append("")
        for k, v in rep["trend"].items():
            if "early" in v:
                out.append("  %-16s %.1f → %.1f  %s（k=%s）"
                           % (k, v["early"], v["late"], v["dir"], v["k"]))
            else:
                out.append("  %-16s %s（k=%s）" % (k, v["dir"], v["k"]))
    if rep["notes"]:
        out.append("")
        for n in rep["notes"]:
            out.append("· " + n)
    return out
