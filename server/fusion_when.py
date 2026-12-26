"""发送时机（对齐 social-wingman v22.1 的 scripts/when.py）。

以前的版本只有一条固定曲线：按钟点判断「人这个点会不会看手机」。
skill 里的版本多三样东西，这里逐条搬过来：

    通用作息曲线（BASE）          人这个点会不会看手机
  + 她自己的活跃直方图            她历史消息落在哪些小时（rec["active_hours"]）
  + 会话重启收益                  她上次说话的时段，加一点点
  − 打扰惩罚                      凌晨、你已连发、你刚发过不到 1.5 小时

她自己的直方图样本少时按样本量打折（n/8），不假装知道她的作息：
只有两三条消息却按「她 22 点必在线」去发，那是拿假数据骗自己。

`line()` 的签名保持兼容：render 里 `when.line()` 不带参数也能用。
"""
import os
import time
from datetime import datetime, timedelta

# 通用作息：人这个时候看手机的概率（晚间双峰，凌晨几乎为零）
# 与 skill 的 scripts/when.py::BASE 逐项一致。
BASE = [
    0.06, 0.02, 0.01, 0.01, 0.01, 0.02, 0.05, 0.22,
    0.38, 0.44, 0.48, 0.52, 0.66, 0.56, 0.46, 0.46,
    0.52, 0.62, 0.78, 0.88, 1.00, 0.94, 0.80, 0.42,
]

NIGHT = set(range(0, 7))


def _now_obj(now=None):
    """now 允许 None / datetime / unix ts / "YYYY-MM-DD HH:MM" 字符串；另有 MRW_NOW_HOUR 用于测试钉死钟点。"""
    if isinstance(now, datetime):
        return now
    if isinstance(now, str):
        s = now.strip().replace("T", " ").replace("/", "-")
        for fmt in ("%Y-%m-%d %H:%M:%S", "%Y-%m-%d %H:%M", "%Y-%m-%d"):
            try:
                return datetime.strptime(s, fmt)
            except ValueError:
                continue
    if now is not None:
        try:
            return datetime.fromtimestamp(float(now))
        except (TypeError, ValueError):
            pass
    return datetime.now()


def _norm(hist):
    """归一化到 0–1，并给出样本量。"""
    hist = list(hist or [0] * 24)
    if len(hist) < 24:
        hist = hist + [0] * (24 - len(hist))
    top = max(hist) if hist else 0
    n = sum(hist)
    if not top:
        return [0.0] * 24, 0
    return [x / float(top) for x in hist], n


def _her_hist(rec, her_hist=None):
    if her_hist is not None:
        return her_hist
    rec = rec or {}
    return rec.get("active_hours") or [0] * 24


def scores(rec, now=None, her_hist=None):
    """逐小时打分，返回 (24 个分数, 依据 dict)。"""
    now = _now_obj(now)
    hn, n = _norm(_her_hist(rec, her_hist))
    # 样本量打折：3 条消息只给 37% 的话语权，8 条以上才全信
    w = min(1.0, n / 8.0)
    out = []
    for h in range(24):
        s = 0.55 * BASE[h] + 0.45 * hn[h] * w
        if h in NIGHT and hn[h] < 0.2:
            s -= 0.35                      # 凌晨且她从不凌晨说话 → 别发
        out.append(round(s, 3))
    # 会话重启收益：她上次说话的时段
    last_h = None
    ts = str((rec or {}).get("last_ts") or "")
    if len(ts) >= 13 and ts[11:13].isdigit():
        last_h = int(ts[11:13])
        out[last_h] = round(out[last_h] + 0.04, 3)
    return out, {"her_hist": hn, "sample": n, "weight": round(w, 2),
                 "last_hour": last_h}


def _window(sc, thr):
    """分数超过阈值的连续小时，返回最长的那一段 [start, end)（跨午夜也能算）。"""
    runs, cur = [], []
    for h in range(48):
        if sc[h % 24] >= thr:
            cur.append(h)
        else:
            if len(cur) >= 2:
                runs.append(list(cur))
            cur = []
    if len(cur) >= 2:
        runs.append(list(cur))
    if not runs:
        return None
    best = max(runs, key=len)
    if len(best) >= 24:                       # 整天都在阈值以上
        return [best[0] % 24, best[0] % 24]
    start = best[0] % 24
    end = (best[-1] % 24 + 1) % 24
    return [start, end]


def decide(rec, now=None, her="", her_hist=None):
    """能不能发、什么时候发。返回 dict，给 next_step 和 brief 共用。"""
    explicit = now is not None
    now = _now_obj(now)
    pin = os.environ.get("MRW_NOW_HOUR")
    # 只有调用方没指定时间时才让环境变量钉钟（parity 用）；显式传了 datetime
    # 还去覆盖，会让「同输入同输出」的对拍失效。
    if not explicit and pin and pin.isdigit():
        now = now.replace(hour=int(pin) % 24, minute=0, second=0, microsecond=0)
    rec = rec or {}
    sc, basis = scores(rec, now, her_hist=her_hist)
    peak = max(range(24), key=lambda h: sc[h])
    worst = min(range(24), key=lambda h: sc[h])
    thr = sc[peak] * 0.86
    win = _window(sc, thr)
    cur = sc[now.hour]

    since_h = None
    ts = str(rec.get("last_ts") or "")
    try:
        since_h = round((now - datetime.strptime(ts, "%Y-%m-%d %H:%M"))
                        .total_seconds() / 3600.0, 1)
    except Exception:
        pass
    streak = int(rec.get("mine_streak") or 0)
    last_speaker = rec.get("last_speaker")

    reasons, verdict = [], ""
    if streak >= 2:
        verdict = "别发"
        reasons.append("你已经连发 %d 条她没回：再发就是等她，不是聊" % streak)
    elif since_h is not None and since_h < 1.5:
        verdict = "等一下"
        reasons.append("上一条才 %.1f 小时前：现在补第二条会显得你一直盯着屏幕" % since_h)
    elif cur >= thr:
        verdict = "现在可以发"
        reasons.append("现在 %d 点在她/大多数人的活跃段（%.2f，峰值 %.2f）"
                       % (now.hour, cur, sc[peak]))
    elif now.hour in NIGHT:
        verdict = "别发"
        reasons.append("%d 点：这个点发出去，她明天看到的第一条是个半夜找你的人" % now.hour)
    else:
        w0, w1 = (win if win else (peak, (peak + 2) % 24))
        delta = (w0 - now.hour) % 24
        if delta <= 3:
            verdict = "等 %d 小时（%02d 点后）" % (delta, w0)
        else:
            verdict = "今晚别发（下一个窗口 %02d–%02d 点）" % (w0, w1)
        reasons.append("现在 %d 点分数 %.2f，窗口在 %02d–%02d 点"
                       % (now.hour, cur, w0, w1))

    if basis["sample"] < 5:
        reasons.append("她的作息只攒了 %d 条消息：这版按通用曲线算，样本够了会自动更准"
                       % basis["sample"])
    if peak in NIGHT:
        reasons.append("注意：她的历史显示 %d 点也在活动" % peak)

    w0, w1 = (win if win else (peak, (peak + 2) % 24))
    delta = (w0 - now.hour) % 24
    until = 0 if cur >= thr else delta
    return {
        "now": now.strftime("%Y-%m-%d %H:%M"),
        "hour": now.hour,
        "verdict": verdict,
        "score_now": round(cur, 3),
        "window": win,
        "peak": peak,
        "peak_score": sc[peak],
        "worst": worst,
        "worst_score": sc[worst],
        "hours_until": until,
        "since_h": since_h,
        "mine_streak": streak,
        "last_speaker": last_speaker,
        "sample": basis["sample"],
        "reasons": reasons,
        "scores": sc,
        "basis": basis,
    }


def line(rec=None, now=None):
    """给 render 用的一行小结，前缀「时机：」。

    兼容旧调用 `when.line()` / `when.line(now)`：第一个位置参数是 datetime 时
    当作 now，是 dict 时当作档案。
    """
    if isinstance(rec, datetime) or isinstance(rec, (int, float)):
        rec, now = {}, rec
    d = decide(rec or {}, now)
    bits = [d["verdict"]]
    if d.get("window"):
        bits.append("窗口 %02d–%02d 点" % (d["window"][0], d["window"][1]))
    if d.get("since_h") is not None:
        bits.append("距上一条 %.1f 小时" % d["since_h"])
    return "时机：" + " · ".join(bits) + "｜" + d["reasons"][0]


def score(hour):
    """兼容旧接口：固定曲线的单点分数。"""
    return round(BASE[int(hour) % 24], 2)


def peak():
    return max(range(24), key=lambda h: BASE[h])
