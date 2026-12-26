"""自我重复（对齐 social-wingman v22.1 的 scripts/selfrepeat.py）。

引擎侧的 `features.qual_self_repeat` 只有一个数（3-gram 重复率），
回答不了「我在重复哪个词」——而真正被识别的印象恰恰是具体的那个词：
每次都用「哈哈」开头、每次都拿「家里那只猫」当钩子、每次都「说真的」。

这里只做本地判定：不联网、不调模型。
    grams(text)       3-gram 集合（去标点、去空格）
    dup_grams(rec)    我说过的话里重复最多的 3-gram，带次数和在哪句里
    check(text, rec)  候选话术跟历史的重合度 + 具体撞了哪些 gram
"""
import re

STOP = set("的了是我你他她它不没在有就都也很还这那个一什么怎么就是 ")
PUNCT = re.compile(r"[\s，。,.!！?？~～、：:；;\"'“”‘’()（）\[\]【】…—-]+")


def clean(text):
    return PUNCT.sub("", str(text or ""))


def grams(text, n=3):
    s = clean(text)
    if len(s) < n:
        return set()
    return {s[i:i + n] for i in range(len(s) - n + 1)}


def mine(rec):
    """我发过的原话（从 ctx 里取）。"""
    out = []
    for line in (rec or {}).get("ctx") or []:
        s = str(line)
        if s.startswith("我"):
            body = re.sub(r"^我[：:]\s*", "", s)
            if body and not body.startswith("["):     # 表情包/撤回不算
                out.append(body)
    return out


def dup_grams(rec, top=8, min_hits=2):
    """我重复最多的 3-gram：跨句重复才算，同一句内部不算。"""
    cnt, where = {}, {}
    for i, line in enumerate(mine(rec)):
        for g in grams(line):
            if g in STOP or len(g) < 3:
                continue
            cnt[g] = cnt.get(g, 0) + 1
            where.setdefault(g, []).append(i)
    rows = [{"gram": g, "n": c, "lines": where[g]}
            for g, c in cnt.items() if c >= min_hits]
    rows.sort(key=lambda r: (-r["n"], r["gram"]))
    return rows[:top]


def check(text, rec, thresh=0.5):
    """候选话术的重合度：0..1 + 撞上的 gram。"""
    g = grams(text)
    if not g:
        return {"ratio": 0.0, "hits": [], "verdict": "无内容可查"}
    hist = set()
    for line in mine(rec):
        hist |= grams(line)
    hits = sorted(g & hist)
    ratio = round(len(hits) / float(len(g)), 2)
    if ratio >= 0.8:
        verdict = "几乎说过一遍了：换个说法或换个事"
    elif ratio >= thresh:
        verdict = "有半句重复：换成你自己的新细节"
    else:
        verdict = "没撞"
    return {"ratio": ratio, "hits": hits, "verdict": verdict}


def worst(scripts, rec):
    """一批候选里最该改的那条：重合度最高且 >= 0.5；都不撞返回 None。"""
    rows = []
    for s in scripts or []:
        r = check(s, rec)
        if r["ratio"] >= 0.5:
            rows.append((r["ratio"], s, r))
    if not rows:
        return None
    rows.sort(key=lambda x: -x[0])
    ratio, s, r = rows[0]
    return {"text": s, "ratio": ratio, "hits": r["hits"], "verdict": r["verdict"],
            "line": "跟你之前说的太重了（%.0f%%）：「%s」" % (ratio * 100, s)}


def report(rec):
    my = mine(rec)
    rows = dup_grams(rec)
    notes = []
    if not my:
        notes.append("档案里还没有我说过的话：先 obj --add")
    if rows:
        notes.append("重复最多的是「%s」（%d 次）" % (rows[0]["gram"], rows[0]["n"]))
    return {"lines": my, "n_lines": len(my), "top": rows, "notes": notes}


def lines(rep):
    out = ["— 自我重复 ————————————————————————————",
           "我说过 %d 句" % rep["n_lines"]]
    if rep["top"]:
        out.append("")
        for r in rep["top"]:
            out.append("  %-6s %d 次（第 %s 句）"
                       % (r["gram"], r["n"], ",".join(str(i + 1) for i in r["lines"])))
    if rep["notes"]:
        out.append("")
        for n in rep["notes"]:
            out.append("· " + n)
    return out
