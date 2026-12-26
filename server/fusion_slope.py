"""投入曲线（对齐 social-wingman v22.1 的 scripts/slope.py）。

总量回答「是什么」，斜率回答「在往哪走」。失衡 1.1 在「越来越热」和
「越来越冷」两条线里是完全相反的两件事：她第一段打 40 个字、最后一段 3 个字，
总量仍然好看，但这段已经结束了。

站点这边的数据来源跟 skill 不同，所以入口不同、判定逻辑逐字照搬：
    rec["timeline"]   每段一条 {start, n, her_n, me_n, her_chars, me_chars,
                              first_reply_min, started_by}
没有 timeline 时给「没有会话记录」，不拿 ctx 猜时间戳（猜出来的斜率是假数据）。
"""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

MIN_SESSIONS = 4        # 少于 4 段不算斜率
K_UP, K_DOWN = 0.15, -0.15
SHORT = 3               # 少于 3 条消息的会话算试探，不计入走势


def series(rec):
    """逐段序列：只保留够长的会话（>= SHORT 条）。

    timeline 有两种形状，都认：
      · 会话段  {start, n, her_n, her_chars, ...}   —— 直接可用
      · 原始消息 {t, who, n}                        —— 先用 ledger 切会话
    之前只认前者，传原始消息时每一句都当成一段，算出来全是 0。
    """
    tl = (rec or {}).get("timeline") or []
    if tl and "who" in tl[0]:
        import fusion_ledger as ledger
        tl = ledger.sessions({"timeline": tl})
    out = []
    for s in tl:
        n = int(s.get("n") or 0)
        if n < SHORT:
            continue
        her_chars = int(s.get("her_chars") or 0)
        me_chars = int(s.get("me_chars") or 0)
        tot = her_chars + me_chars
        out.append({
            "at": s.get("start") or "",
            "her_n": int(s.get("her_n") or 0), "me_n": int(s.get("me_n") or 0),
            "her_chars": her_chars, "me_chars": me_chars,
            "ratio": round(her_chars / float(tot or 1), 2),
            "latency": s.get("first_reply_min"),
            "started_by": s.get("started_by") or "me",
        })
    return out


def fit(vals):
    """斜率 + 方向。返回 {k, dir}；样本不够给 None。"""
    vals = [float(v) for v in vals if v is not None]
    if len(vals) < MIN_SESSIONS:
        return {"k": None, "dir": "样本不够", "n": len(vals)}
    n = len(vals)
    mx = sum(range(n)) / float(n)
    my = sum(vals) / n
    den = sum((i - mx) ** 2 for i in range(n))
    k = 0.0 if not den else sum((i - mx) * (v - my) for i, v in enumerate(vals)) / den
    base = abs(my) or 1.0
    k = round(k / base, 3)
    d = "上扬" if k >= K_UP else ("下滑" if k <= K_DOWN else "持平")
    return {"k": k, "dir": d, "n": n}


def curve(rec, name=""):
    """曲线报告：序列 + 四条斜率 + 0–100 曲线分 + 预警。"""
    pts = series(rec)
    out = {"name": name or (rec or {}).get("name") or "",
           "points": pts, "n": len(pts),
           "slopes": {}, "level": None, "warning": None, "notes": []}
    if len(pts) < MIN_SESSIONS:
        out["notes"].append("会话不够（%d 段，要 %d 段才看斜率）：先聊起来，别急着判趋势"
                            % (len(pts), MIN_SESSIONS))
        return out

    out["slopes"] = {
        "her_n": fit([p["her_n"] for p in pts]),
        "her_chars": fit([p["her_chars"] for p in pts]),
        "ratio": fit([p["ratio"] for p in pts]),
        "latency": fit([p["latency"] for p in pts]),
    }
    lat = out["slopes"]["latency"]
    if lat["k"] is not None:      # 延迟的斜率方向是反的：变大=变冷
        lat["dir"] = "变慢" if lat["k"] >= K_UP else ("变快" if lat["k"] <= K_DOWN else "持平")

    # 曲线分：最近 3 段 vs 前面 3 段，按她条数/字数占比两项。
    # 先按各自段数取均值再比 —— 除以固定 3 会让「只有 1 段可比」被压成 1/3。
    last, prev = pts[-3:], pts[:-3][-3:]
    if prev:
        a = sum(p["her_n"] for p in prev) / float(len(prev))
        b = sum(p["her_n"] for p in last) / float(len(last))
        r = sum(p["ratio"] for p in last) / float(len(last))
        score = 50.0 + (b - a) * 12.0 + (r - 0.5) * 40.0
        out["level"] = int(max(0, min(100, round(score))))

    s = out["slopes"]
    if s["her_n"]["dir"] == "下滑" and (s["latency"]["dir"] == "变慢" or s["ratio"]["dir"] == "下滑"):
        out["warning"] = "线在凉：她越说越少，还越回越慢"
    elif s["her_n"]["dir"] == "下滑":
        out["warning"] = "她的话在变少：别加码，先降频等她一句"
    elif s["latency"]["dir"] == "变慢":
        out["warning"] = "她回得越来越慢：这是最靠前的降温信号"
    elif s["her_n"]["dir"] == "上扬" and s["ratio"]["dir"] != "下滑":
        out["warning"] = None
        out["notes"].append("她的条数在涨：可以往前推一步，别一直原地聊")
    if pts[-1]["her_n"] == 0:
        out["notes"].append("上一段全是你在说：下一段等她开，或者拎一件真事再开")
    if all(p["started_by"] == "me" for p in pts[-3:]):
        out["notes"].append("最近 3 段都是你开场：先停两天，让她来找你一次")
    return out


def line(rep):
    """给 brief 用的一行（不带「曲线」前缀，调用方自己加标题）。"""
    pts = rep["points"]
    if not pts:
        return "没有会话记录（先 obj --add 攒时间线）"
    tail = "%d 段 · 她 %d→%d 条 · 占比 %.2f→%.2f" % (
        rep["n"], pts[0]["her_n"], pts[-1]["her_n"], pts[0]["ratio"], pts[-1]["ratio"])
    if rep["level"] is None:
        return tail + " · 段数不够不判趋势"
    lv = "升温" if rep["level"] >= 60 else ("在凉" if rep["level"] <= 40 else "平")
    warn = ("｜" + rep["warning"]) if rep["warning"] else ""
    return "%s（%d/100）· %s%s" % (lv, rep["level"], tail, warn)


def lines(rep):
    out = ["— 投入曲线：%s ————————————————————" % rep["name"]]
    if rep["points"]:
        out.append("段  时间                 她条  她字  占比  首发延迟")
        for i, p in enumerate(rep["points"], 1):
            lat = "—" if p["latency"] is None else "%.0f 分" % p["latency"]
            out.append("%-3d %-19s %-5d %-5d %-5.2f %s"
                       % (i, p["at"], p["her_n"], p["her_chars"], p["ratio"], lat))
    if rep["slopes"]:
        out.append("")
        for k, v in rep["slopes"].items():
            out.append("  %-10s %-6s k=%s（n=%d）" % (k, v["dir"], v["k"], v["n"]))
    if rep["level"] is not None:
        out.append("")
        out.append("曲线分 %d/100（最近 3 段 vs 前 3 段）" % rep["level"])
    if rep["warning"]:
        out.append("预警：" + rep["warning"])
    if rep["notes"]:
        out.append("")
        for n in rep["notes"]:
            out.append("· " + n)
    return out
