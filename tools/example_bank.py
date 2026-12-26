"""例句库（最终版）：只有「男生能直接发给女生」的短句。

两个来源：
  1) data/distill/mentor-1112.rules.json 的 skeletons —— 47 条人工写的句式骨架（每条的 stage 现成）；
  2) doc-011..013 的「原话」+ 38 张 OCR 里被标注为可发的句子（examples.keep.json），再过一道机械清洗。

输出：data/distill/examples.bank.json
跑法：bot_env\\Scripts\\python.exe tools\\example_bank.py
"""
from __future__ import annotations

import json
import os
import re

HERE = os.path.dirname(os.path.abspath(__file__))
PROJ = os.path.dirname(HERE)
DISTILL = os.path.join(PROJ, "data", "distill")
RULES = os.path.join(DISTILL, "mentor-1112.rules.json")
BANK = os.path.join(DISTILL, "examples.bank.json")
KEEP = os.path.join(DISTILL, "examples.keep.json")
RAW = os.path.join(DISTILL, "examples.bank.raw.json")
CHAT_KEEP = os.path.join(DISTILL, "examples.chat.keep.json")
MORE_KEEP = os.path.join(DISTILL, "examples.more.keep.json")
MORE_CAND = os.path.join(DISTILL, "examples.more.candidates.json")
SUPPLEMENT = os.path.join(DISTILL, "examples.supplement.json")

JUNK = re.compile(r"[/／<>＜＞]|\.\.\.|……|\\\\")


def norm(s: str) -> str:
    s = re.sub(r"\s+", "", s or "")
    s = re.sub(r"[，,、：:（）()「」『』\"'“”]", "", s)
    return s


def clean(s: str) -> str:
    s = re.sub(r"\s+", " ", (s or "").strip())
    s = re.sub(r"^[，,、。.！!？?；;：:\-—…/／]+", "", s)
    # 中文标点两侧不留空格：「好的好的 ， 等会就睡」→「好的好的，等会就睡」
    s = re.sub(r"\s*([，,、。！？；：])\s*", r"\1", s)
    return s.strip()


def usable(text: str) -> bool:
    if not (6 <= len(text) <= 24):        # 超过 24 字的「一句话」基本是转述，不是能发的话
        return False
    if JUNK.search(text):
        return False
    if re.search(r"(.)\1{2,}", text):     # 忙忙忙忙忙啊、哈哈哈哈啊 —— 复读噪声
        return False
    if re.search(r"[她他]", text):         # 出现第三人称 = 在转述别人的事，不是对她说的话
        return False
    if text.count("，") + text.count("。") >= 3:  # 太长太绕，不像一句能发的话
        return False
    return True


def main() -> int:
    items: list[dict] = []
    with open(RULES, encoding="utf-8") as fh:
        rules = json.load(fh)
    for r in (rules if isinstance(rules, list) else rules.get("rules") or []):
        for sk in r.get("skeletons") or []:
            s = clean(sk)
            if usable(s):
                items.append({"text": s, "stages": [r["stage"]], "src": "rule:" + r["id"]})

    if os.path.exists(KEEP):
        with open(KEEP, encoding="utf-8") as fh:
            keep = set(json.load(fh).get("keep") or [])
        if os.path.exists(RAW):
            with open(RAW, encoding="utf-8") as fh:
                raw = json.load(fh)
        else:  # 兼容：keep 直接对着当前 bank
            with open(BANK, encoding="utf-8") as fh:
                raw = json.load(fh)
        for it in raw.get("items", []):
            if it["id"] in keep:
                s = clean(it["text"])
                if usable(s):
                    items.append({"text": s, "stages": it.get("stages") or [], "src": it["src"]})

    # 聊天长截图 OCR 里标出来的真实消息（可发句子的主力来源）
    for path, src in ((CHAT_KEEP, "examples.chat.candidates.json"),):
        if not os.path.exists(path):
            continue
        with open(path, encoding="utf-8") as fh:
            chat_keep = set(json.load(fh).get("keep") or [])
        cand_path = os.path.join(DISTILL, src)
        if not os.path.exists(cand_path):
            continue
        with open(cand_path, encoding="utf-8") as fh:
            cand = json.load(fh)
        for it in cand.get("items", []):
            if it["id"] in chat_keep:
                s = clean(it["text"])
                if usable(s):
                    items.append({"text": s, "stages": [], "src": "chat"})

    # 扩库来源：LCCC 三份样本 + 剩余截图 OCR 里标成可发的句子
    if os.path.exists(MORE_KEEP) and os.path.exists(MORE_CAND):
        with open(MORE_KEEP, encoding="utf-8") as fh:
            more_keep = set(json.load(fh).get("keep") or [])
        with open(MORE_CAND, encoding="utf-8") as fh:
            cand = json.load(fh)
        for it in cand.get("items", []):
            if it["id"] in more_keep:
                s = clean(it["text"])
                if usable(s):
                    items.append({"text": s, "stages": [], "src": "more"})

    # 人工补丁：场景簇覆盖不到的少数场景（她不想太快 / 睡不着 / 住酒店），逐字来自 OCR
    # 这几句天生短（「我睡不着」4 字），所以放宽到 4 字起，其余仍走同一套垃圾过滤
    if os.path.exists(SUPPLEMENT):
        with open(SUPPLEMENT, encoding="utf-8") as fh:
            for it in (json.load(fh).get("items") or []):
                s = clean(it.get("text") or "")
                ok = usable(s) or (4 <= len(s) <= 24 and not JUNK.search(s))
                if ok:
                    items.append({"text": s, "stages": [], "src": it.get("src") or "supp"})

    seen, out = set(), []
    for it in items:
        k = norm(it["text"])
        if k in seen:
            continue
        seen.add(k)
        out.append(it)
    for i, it in enumerate(out, 1):
        it["id"] = "EX%04d" % i

    payload = {"version": 2, "count": len(out), "items": out}
    with open(BANK, "w", encoding="utf-8") as fh:
        json.dump(payload, fh, ensure_ascii=False, indent=1)
    print(f"例句库 v2：{len(out)} 条 → {BANK}")
    from collections import Counter
    print("来源", Counter(i["src"].split(":")[0] for i in out))
    for it in out[:12]:
        print(f"  {it['id']} [{','.join(it['stages']) or '-'}] {it['text']}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
