"""把已清洗的导师原话抽成「例句库」（≤35 字，可直接发的那种）。

来源两条：
  1) bot/data/docs/doc-011..013.txt —— 我整理过的「原话：」段；
  2) bot/data/moments_ocr/*.txt —— 38 张群聊长截图的 OCR（按行拼句）。

输出：半句开发/data/distill/examples.bank.json
跑法：bot_env\\Scripts\\python.exe tools\\build_example_bank.py [--show 20]
"""
from __future__ import annotations

import argparse
import glob
import json
import os
import re
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
PROJ = os.path.dirname(HERE)
ROOT = os.path.dirname(PROJ)
DOCS = os.path.join(ROOT, "bot", "data", "docs")
OCR = os.path.join(ROOT, "bot", "data", "moments_ocr")
OUT = os.path.join(PROJ, "data", "distill", "examples.bank.json")

MIN_LEN, MAX_LEN = 6, 35

STAGE_BY_DOC = {
    "doc-011": ["online", "offline", "connect"],
    "doc-012": ["offline", "close", "td"],
    "doc-013": ["td", "longterm", "base"],
}

QUOTE = re.compile(r"「([^」]{2,120})」")
SENT = re.compile(r"[^。！？；!?;]+[。！？；!?;]?")
CLOCK = re.compile(r"^\d{1,2}:\d{2}(:\d{2})?$")
NOISE = re.compile(r"(微信|Mikey|截图|水印|二维码|公众号|第\s*\d+\s*次|学员|课程|PDF|PPT|视频|直播|录屏|点赞|评论|转发)")
MUST = re.compile(r"[你我她他]")
BAD_TAIL = re.compile(r"[，,、：:（(「]$")
# 教学/分析口吻的词：这类句子是讲给学员听的，不能当「可发的说法」喂给模型
META = re.compile(r"(框架|废测|废物测试|测试|需求感|价值|推进|判断|动作|逻辑|策略|话术|邀约是|决策成本|赋格|展示面|IOI|ASD|一致性|吸引|兴趣|女生|妹子|兄弟|学员|导师|课程|案例|原理|本质|核心)")
# 像人话的标志：句末语气词 / 问句 / 第一二人称开头
SPEECH = re.compile(r"([吧吗呀啊呢嘛哦啦哈]|？|\?|^(我|你|那|就|行|好|别|先|要|来|走|给|等|这|今|明|后))")


def clean(s: str) -> str:
    s = s.strip().strip("　 ")
    s = re.sub(r"\s+", " ", s)
    s = re.sub(r"^[，,、。.！!？?；;：:\-—…]+", "", s)
    s = re.sub(r"[，,、：:（(]+$", "", s)
    return s.strip()


def ok(s: str) -> bool:
    if not (MIN_LEN <= len(s) <= MAX_LEN):
        return False
    if not MUST.search(s):
        return False
    if NOISE.search(s) or BAD_TAIL.search(s):
        return False
    if re.fullmatch(r"[\d\s:：>＞=＝\-—+＋/]+", s):
        return False
    # 纯 ASR 口水
    if s.count("那个") >= 2 or s.count("就是") >= 2:
        return False
    if META.search(s):
        return False
    if not SPEECH.search(s):
        return False
    return True


def from_docs() -> list[dict]:
    out = []
    for doc in ("doc-011", "doc-012", "doc-013"):
        path = os.path.join(DOCS, doc + ".txt")
        if not os.path.exists(path):
            continue
        with open(path, encoding="utf-8") as fh:
            text = fh.read()
        for quote in QUOTE.findall(text):
            for piece in SENT.findall(quote):
                s = clean(piece)
                if ok(s):
                    out.append({"text": s, "stages": STAGE_BY_DOC[doc], "src": doc})
    return out


def _join_ocr(lines: list[str]) -> list[str]:
    """OCR 是按视觉行切的：把短行拼回句子。"""
    buf = ""
    out = []
    for raw in lines:
        s = clean(raw)
        if not s or CLOCK.match(s) or NOISE.search(s):
            if buf:
                out.append(buf)
                buf = ""
            continue
        # 上一行以标点结尾 → 断开
        if buf and re.search(r"[。！？；!?;]$", buf):
            out.append(buf)
            buf = s
            continue
        if buf and len(buf) + len(s) > 42:
            out.append(buf)
            buf = s
            continue
        buf = (buf + s) if buf else s
    if buf:
        out.append(buf)
    return out


def from_ocr() -> list[dict]:
    out = []
    for path in sorted(glob.glob(os.path.join(OCR, "*.txt"))):
        with open(path, encoding="utf-8") as fh:
            lines = fh.read().splitlines()
        for sentence in _join_ocr(lines):
            for piece in SENT.findall(sentence):
                s = clean(piece)
                if ok(s):
                    out.append({"text": s, "stages": [], "src": "ocr"})
    return out


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--show", type=int, default=15)
    args = ap.parse_args()

    items = from_docs() + from_ocr()
    seen, bank = set(), []
    for it in items:
        key = re.sub(r"[\s，,。！？；：、!?;:…]+", "", it["text"])
        if key in seen:
            continue
        seen.add(key)
        bank.append(it)

    for i, it in enumerate(bank, 1):
        it["id"] = "EX%04d" % i

    payload = {"version": 1, "min": MIN_LEN, "max": MAX_LEN,
               "count": len(bank), "items": bank}
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    with open(OUT, "w", encoding="utf-8") as fh:
        json.dump(payload, fh, ensure_ascii=False, indent=1)

    by_src: dict[str, int] = {}
    for it in bank:
        by_src[it["src"]] = by_src.get(it["src"], 0) + 1
    lens = [len(it["text"]) for it in bank]
    print(f"例句库 {len(bank)} 条 → {OUT}")
    print("来源", by_src, "长度 中位", sorted(lens)[len(lens) // 2] if lens else 0,
          "均值", round(sum(lens) / max(1, len(lens)), 1))
    for it in bank[: args.show]:
        print(f"  {it['id']} [{','.join(it['stages']) or '-'}] {it['text']}  ({len(it['text'])}{it['src']})")
    return 0


if __name__ == "__main__":
    sys.exit(main())
