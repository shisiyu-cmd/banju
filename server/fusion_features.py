# -*- coding: utf-8 -*-
"""特征层（v20，对齐 social-wingman v23 scripts/features.py）。

一个函数算出所有能算的东西，别处不许再各算各的。

特征分六组，前缀就是组名：

    sig_*   语言信号（来自 fusion_signals.extract，一字不改）
    time_*  时间：现在几点、距上次互动多久、她最活跃的时段对不对得上
    acct_*  账本：条数/字数/提问/emoji/谁先开口/失衡指数/首回中位数
    mem_*   记忆：欠账几笔、实体几个、禁忌几条
    qual_*  质量：自我重复率、她的长度趋势、她的各类表达率
    core_*  结论：总数

数据来源是一个「档案视图」dict（与 fusion_ledger 共用同一形状）：

    {"name", "ctx": ["她：…", "我：…"], "last_ts", "mine_streak",
     "memory": {...}, "loops": [...], "entities": {...},
     "ledger": {"active_hours": [24], "first_reply_h": [...], "sessions": [...]}}

纯标准库；fusion_signals 不可用时只有 sig_* 缺失，其余照算。
"""
from __future__ import annotations

import os
import re
import sys
from datetime import datetime

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

_SPEAKER_RE = re.compile(r"^\s*(我|她)\s*[:：]")
_EMOJI_RE = re.compile(r"\[[^\]]{1,8}\]|[\U0001F000-\U0001FAFF\u2600-\u27BF]")
_Q_RE = re.compile(r"[？?]|吗|呢|什么|怎么|为什么|哪|几[点时]|多少|是不是")


# ---------------------------------------------------------------- ctx 解析

def speaker_of(line):
    m = _SPEAKER_RE.match(str(line or ""))
    return m.group(1) if m else None


def body_of(line):
    s = str(line or "")
    m = _SPEAKER_RE.match(s)
    s = s[m.end():] if m else s
    return s.strip()


def hist_of(rec, her=""):
    """档案 ctx → fusion_signals 要的形状 [{role, text}]。"""
    out = []
    for line in (rec.get("ctx") or []):
        who = speaker_of(line)
        if not who:
            continue
        out.append({"role": "her" if who == "她" else "me", "text": body_of(line)})
    if her:
        out.append({"role": "her", "text": str(her)})
    return out


def _her_lines(rec):
    return [body_of(x) for x in (rec.get("ctx") or []) if speaker_of(x) == "她"]


def _my_lines(rec):
    return [body_of(x) for x in (rec.get("ctx") or []) if speaker_of(x) == "我"]


def _ledger(rec):
    return (rec or {}).get("ledger") or {}


# ---------------------------------------------------------------- 时间

_BUCKETS = [(0, 7, "深夜"), (7, 9, "早上"), (9, 12, "上午"),
            (12, 14, "午休"), (14, 18, "下午"), (18, 23, "晚上"), (23, 24, "深夜前")]


def bucket_of(hour):
    for a, b, name in _BUCKETS:
        if a <= hour < b:
            return name
    return "未知"


def _parse_ts(text):
    if isinstance(text, datetime):
        return text
    for fmt in ("%Y-%m-%d %H:%M", "%Y-%m-%d %H:%M:%S", "%Y-%m-%d"):
        try:
            return datetime.strptime(str(text)[:19].replace("T", " "), fmt)
        except Exception:
            continue
    return None


def _now_obj(now=None):
    """接受 None / datetime / "YYYY-MM-DD HH:MM" / unix 秒。"""
    if isinstance(now, datetime):
        return now
    if now is None:
        return datetime.now()
    if isinstance(now, (int, float)):
        return datetime.fromtimestamp(now)
    s = str(now).strip().replace("T", " ").replace("/", "-")
    for fmt in ("%Y-%m-%d %H:%M:%S", "%Y-%m-%d %H:%M", "%Y-%m-%d"):
        try:
            return datetime.strptime(s[:19], fmt)
        except Exception:
            continue
    return datetime.now()


def time_features(rec, now=None):
    now = _now_obj(now)
    out = {"time_hour": now.hour, "time_weekday": now.weekday(),
           "time_bucket": bucket_of(now.hour),
           "time_is_night": 1 if now.hour < 7 or now.hour >= 23 else 0,
           "time_is_weekend": 1 if now.weekday() >= 5 else 0}
    last = _parse_ts(rec.get("last_ts") or "")
    if last:
        hours = (now - last).total_seconds() / 3600.0
        out["time_since_h"] = round(hours, 1)
        out["time_since_d"] = round(hours / 24.0, 1)
        out["time_hour_last"] = last.hour
        out["time_same_bucket"] = 1 if bucket_of(last.hour) == out["time_bucket"] else 0
    else:
        out.update({"time_since_h": None, "time_since_d": None,
                    "time_hour_last": None, "time_same_bucket": 0})
    hours = (_ledger(rec).get("active_hours") or rec.get("active_hours") or [0] * 24)
    peak = max(range(24), key=lambda h: hours[h]) if any(hours) else None
    out["time_her_peak_hour"] = peak
    out["time_at_peak"] = 1 if peak is not None and abs(peak - now.hour) <= 1 else 0
    out["time_hist_filled"] = 1 if any(hours) else 0
    return out


# ---------------------------------------------------------------- 账本


def acct_features(rec):
    hers, mines = _her_lines(rec), _my_lines(rec)
    led = _ledger(rec)
    me_n, her_n = len(mines), len(hers)
    me_c = sum(len(x) for x in mines)
    her_c = sum(len(x) for x in hers)
    out = {
        "acct_me_msgs": me_n, "acct_her_msgs": her_n,
        "acct_me_chars": me_c, "acct_her_chars": her_c,
        "acct_char_ratio": round(me_c / float(her_c), 2) if her_c else None,
        "acct_ratio": round(me_n / float(her_n), 2) if her_n else None,
        "acct_me_questions": sum(1 for x in mines if _Q_RE.search(x)),
        "acct_her_questions": sum(1 for x in hers if _Q_RE.search(x)),
        "acct_me_emojis": sum(len(_EMOJI_RE.findall(x)) for x in mines),
        "acct_her_emojis": sum(len(_EMOJI_RE.findall(x)) for x in hers),
    }
    out["acct_q_ratio"] = (round(out["acct_her_questions"] / float(out["acct_me_questions"]), 2)
                           if out["acct_me_questions"] else None)
    first = next((speaker_of(x) for x in (rec.get("ctx") or []) if speaker_of(x)), None)
    last = next((speaker_of(x) for x in reversed(rec.get("ctx") or []) if speaker_of(x)), None)
    out["acct_started_by"] = "me" if first == "我" else ("her" if first == "她" else None)
    out["acct_ended_by"] = "me" if last == "我" else ("her" if last == "她" else None)
    out["acct_mine_streak"] = int(rec.get("mine_streak") or 0)
    out["acct_imbalance"] = out["acct_char_ratio"]
    fr = led.get("first_reply_h") or []
    out["acct_first_reply_h"] = round(sum(fr) / len(fr), 2) if fr else None
    out["acct_sessions"] = len(led.get("sessions") or [])
    return out


# ---------------------------------------------------------------- 记忆


def mem_features(rec):
    open_loops = [x for x in (rec.get("loops") or []) if (x or {}).get("status") != "closed"]
    kinds = [x.get("type") for x in open_loops]
    ents = rec.get("entities") or {}
    mem = rec.get("memory") or {}
    taboo = str(mem.get("taboo") or "")
    oldest = 0
    for x in open_loops:
        t = _parse_ts(x.get("made_at") or "")
        if t:
            oldest = max(oldest, (datetime.now() - t).days)
    return {
        "mem_loops_open": len(open_loops),
        "mem_loop_promise": kinds.count("promise"),
        "mem_loop_unanswered": kinds.count("unanswered"),
        "mem_loop_wish": kinds.count("wish"),
        "mem_loop_oldest_d": oldest,
        "mem_people": len(ents.get("people") or {}),
        "mem_pets": len(ents.get("pets") or {}),
        "mem_places": len(ents.get("places") or {}),
        "mem_foods": len(ents.get("foods") or {}),
        "mem_taboo_items": len([x for x in re.split(r"[；;。\n]", taboo) if x.strip()]),
        "mem_has_profile": 1 if str(mem.get("profile") or "").strip() else 0,
        "mem_has_prefer": 1 if str(mem.get("prefer") or "").strip() else 0,
    }


# ---------------------------------------------------------------- 质量


def _ngrams(text, n=3):
    s = re.sub(r"\s+", "", str(text or ""))
    return {s[i:i + n] for i in range(max(0, len(s) - n + 1))}


def self_repeat(rec):
    """我自己跟自己重复的程度：0–1。"""
    lines = [x for x in _my_lines(rec) if len(re.sub(r"\s+", "", x)) >= 4]
    if len(lines) < 2:
        return 0.0, []
    grams = [_ngrams(x) for x in lines]
    dup = set()
    for i in range(len(grams)):
        for j in range(i + 1, len(grams)):
            dup |= (grams[i] & grams[j])
    total = set().union(*grams) if grams else set()
    return (round(len(dup) / float(len(total)), 2) if total else 0.0), sorted(dup)[:8]


def repeat_hit(text, rec):
    """某个候选话术跟我最近说过的话重复了几成（给 rank / vet 用）。"""
    g = _ngrams(text)
    if not g:
        return 0.0
    mine = set()
    for x in _my_lines(rec):
        mine |= _ngrams(x)
    return round(len(g & mine) / float(len(g)), 2)


def qual_features(rec):
    hers = [x for x in _her_lines(rec) if x]
    total = len(hers) or 1
    avg = sum(len(x) for x in hers) / float(total)
    half = max(1, len(hers) // 2)
    early = hers[:half] or [""]
    late = hers[-half:] or [""]
    e_avg = sum(len(x) for x in early) / float(len(early))
    l_avg = sum(len(x) for x in late) / float(len(late))
    rep, dup = self_repeat(rec)
    words = set()
    for x in hers:
        words |= set(re.findall(r"[\u4e00-\u9fa5]{2}", x))
    return {
        "qual_her_len_avg": round(avg, 1),
        "qual_her_len_early": round(e_avg, 1),
        "qual_her_len_late": round(l_avg, 1),
        "qual_her_len_trend": round(l_avg - e_avg, 1),
        "qual_topic_breadth": len(words),
        "qual_self_repeat": rep,
        "qual_self_repeat_grams": dup,
        "qual_her_emoji_rate": round(sum(1 for x in hers if _EMOJI_RE.search(x)) / float(total), 2),
        "qual_her_q_rate": round(sum(1 for x in hers if _Q_RE.search(x)) / float(total), 2),
        "qual_her_short_rate": round(sum(1 for x in hers if len(x) <= 3) / float(total), 2),
        "qual_her_exclaim_rate": round(sum(1 for x in hers if "！" in x or "!" in x) / float(total), 2),
        "qual_her_laugh_rate": round(sum(1 for x in hers if re.search(r"[哈嘿笑嘻]{2,}|233", x)) / float(total), 2),
        "qual_ctx_len": len(rec.get("ctx") or []),
    }


# ---------------------------------------------------------------- 全量


def _signals(hist, her):
    """fusion_signals 信号；不可用返回 (None, 原因)。"""
    try:
        import fusion_signals as S
        return (S.extract(hist, current=str(her)) if her else S.extract(hist)), ""
    except Exception as e:
        return None, "%s: %s" % (type(e).__name__, e)


def build(rec, her="", now=None, use_cache=True):
    """一次算出所有特征。`rec` 是档案视图 dict。"""
    rec = dict(rec or {})
    now = _now_obj(now)
    feat = {}
    hist = hist_of(rec, her="")
    sig, sig_err = _signals(hist, her)
    if sig:
        for k, v in sig.items():
            feat["sig_" + k] = v
    feat["sig_ok"] = 0 if sig_err else 1
    if sig_err:
        feat["sig_error"] = sig_err

    feat.update(time_features(rec, now))
    feat.update(acct_features(rec))
    feat.update(mem_features(rec))
    feat.update(qual_features(rec))
    feat["core_n"] = len([k for k in feat if not k.startswith("_")])
    return feat


GROUPS = {
    "sig_": "信号（她这句话本身的形状）",
    "time_": "时间（现在几点、隔了多久、对不对得上她的活跃）",
    "acct_": "账本（谁在投入、投了多少、失衡没有）",
    "mem_": "记忆（欠账、实体、禁忌）",
    "qual_": "质量（自我重复、她的长度趋势、各类表达率）",
    "core_": "汇总",
}


def groups(feat):
    """按前缀分组，给接口/页面用。"""
    out = {}
    for pref, title in GROUPS.items():
        items = {k: v for k, v in feat.items() if k.startswith(pref)}
        if items:
            out[title] = items
    return out
