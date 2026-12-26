# -*- coding: utf-8 -*-
"""开话题（对齐 social-wingman v23 的 open 子命令）。

她还没说话，或者上一轮已经收尾了 —— 这时候不是「怎么回」，是「该不该开、开什么」。

判三件事：

    该不该开   深夜/深夜前不开；我连发 ≥2 条不开；1 小时内刚说过话不开
    开什么     ① 我的一句（主语是我）② 我们的梗（内部梗/欠账）③ 钩子（给她台阶接）
    什么时候   用 when.decide 的窗口，不给「现在几点」这种废话

返回结构化 dict，渲染层再决定怎么显示。
"""
from __future__ import annotations

import os
import sys
from datetime import datetime

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import fusion_when as when

NIGHT_BUCKETS = ("深夜", "深夜前")


def _hours_since(ts, now):
    if not ts:
        return None
    try:
        t = ts if isinstance(ts, datetime) else datetime.strptime(str(ts)[:16].replace("T", " "), "%Y-%m-%d %H:%M")
    except Exception:
        return None
    return round((now - t).total_seconds() / 3600.0, 1)


def _invest_level(rec):
    """她最近的投入度：最近 8 条她的话，平均字数。"""
    lines = []
    for x in (rec.get("ctx") or []):
        s = str(x or "")
        if s.strip().startswith("她"):
            body = s.split("：", 1)[-1] if "：" in s else s.split(":", 1)[-1]
            lines.append(body.strip())
    recent = [x for x in lines[-8:] if x]
    if not recent:
        return {"level": "未知", "avg": None, "count": 0}
    avg = round(sum(len(x) for x in recent) / float(len(recent)), 1)
    level = "高" if (avg >= 9 and len(recent) >= 3) else ("中" if (avg >= 5 or len(recent) >= 3) else "低")
    return {"level": level, "avg": avg, "count": len(recent)}


def _subject_hint(a, rec):
    reply = (a or {}).get("reply") or {}
    if reply.get("should") is False:
        return {"advice": "我们", "why": "她这条是收尾，别接着问她；用「我们」把画面拉回两个人"}
    if int(rec.get("mine_streak") or 0) >= 2:
        return {"advice": "我们", "why": "你已经连发，先说一件自己的事，别加问句"}
    her = str((a or {}).get("text") or "")
    if len(her) <= 3:
        return {"advice": "我", "why": "她只给了几个字，主语用「我」，给她一个可以接的东西"}
    return {"advice": "接她的", "why": "她刚给了内容，先接住再把话收回到自己身上"}


def advise(a=None, rec=None, now=None, her=""):
    """返回 {can_open, reasons, window, subject, invest, mine, hook, cap, inside}。"""
    a = a or {}
    rec = rec or {}
    now = when._now_obj(now) if not isinstance(now, datetime) else now

    reasons = []
    bucket = _bucket(now.hour)
    try:
        dec = when.decide(rec, now=now, her=her)
        wline = when.line(rec, now=now)
    except Exception:
        dec, wline = {}, ""
    verdict = str((dec or {}).get("verdict") or "")
    if bucket in NIGHT_BUCKETS:
        reasons.append("%s：今天到此为止，别在半夜开新话题" % bucket)

    streak = int(rec.get("mine_streak") or 0)
    if streak >= 2 and rec.get("last_speaker") == "我":
        reasons.append("你已经连发 %d 条，她还没回：这时候再开只会更沉" % streak)

    since = _hours_since(rec.get("last_ts"), now)
    if since is not None and since < 1:
        reasons.append("上一次互动才 %.1f 小时前：等一等，不用急着开" % since)

    invest = _invest_level(rec)
    subject = _subject_hint(a, rec)

    mine = []
    if subject["advice"] in ("我", "我们"):
        mine.append("说一件今天真实发生的小事（有画面、不求和、不要安慰）")
    else:
        mine.append("先接住她刚说的那件事，再补一句自己的近况")
    inside = rec.get("inside") or (rec.get("memory") or {}).get("inside") or []
    if inside:
        mine.append("用你们自己的梗带一句：%s" % str(inside[-1])[:30])
    else:
        mine.append("造一个「我们」的小梗：给她留个位置，让她来加入")
    mine.append("留个钩子不追问：一句陈述句收尾，让她有台阶接")

    try:
        import fusion_model as model
        cap = model.script_cap(len(str(her or "")))
    except Exception:
        cap = 30
    cap = min(int(cap or 30), 30)

    return {
        "can_open": not reasons,
        "reasons": reasons,
        "window": wline,
        "bucket": bucket,
        "subject": subject,
        "invest": invest,
        "mine": mine,
        "inside": inside,
        "cap": cap,
    }


def _bucket(hour):
    if hour < 7:
        return "深夜"
    if hour < 9:
        return "早上"
    if hour < 12:
        return "上午"
    if hour < 14:
        return "午休"
    if hour < 18:
        return "下午"
    if hour < 23:
        return "晚上"
    return "深夜前"


def lines(res):
    out = ["【该不该开】%s" % ("可以开" if res["can_open"] else "先别开"),
           "【什么时候】%s" % (res.get("window") or ""),
           "【开什么】"]
    for i, x in enumerate(res["mine"], 1):
        out.append("  %d. %s" % (i, x))
    out.append("【主体】%s —— %s" % (res["subject"]["advice"], res["subject"]["why"]))
    out.append("【硬约束】主话术 ≤%d 字；不用问号；只说你真做过的事" % res["cap"])
    if res["reasons"]:
        out.insert(1, "  理由：%s" % "；".join(res["reasons"]))
    return out
