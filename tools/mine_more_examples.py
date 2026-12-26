"""扩例句库：从旧素材里再挖一批「男生能直接发出去」的短句。

两个来源（都不新造素材）：
  A) bot/data/fangongzi_img 的微信长截图 OCR —— 上次每图只抽 12 行，这次抽 40 行；
  B) bot/data/testcorpus 的中文对话样本（LCCC / personal_dialog / mmchat 的抽样 JSON）——
     取每条对话的**最后一句**当候选（它是对上一句的回应），上一句留作 context。

输出：data/distill/examples.more.candidates.json
跑法：bot_env\\Scripts\\python.exe tools\\mine_more_examples.py [--ocr 40] [--lccc 700]
"""
from __future__ import annotations

import argparse
import glob
import json
import os
import random
import re

HERE = os.path.dirname(os.path.abspath(__file__))
PROJ = os.path.dirname(HERE)
ROOT = os.path.dirname(PROJ)
IMG = os.path.join(ROOT, "bot", "data", "fangongzi_img")
TC = os.path.join(ROOT, "bot", "data", "testcorpus")
OUT = os.path.join(PROJ, "data", "distill", "examples.more.candidates.json")

NOISE = re.compile(r"^\d{1,2}:\d{2}$|月.{0,3}日|VX|vx|梵公子|你已添加|撤回|名片|红包|转账|"
                   r"语音|通话|^\d+\"?$|台球|酒店|俱乐部|★★★★|营业|电话|详情|相册|地铁|"
                   r"^[0-9\s:.,%/>|★-]+$|http|www\.|@\w")
PERSON = re.compile(r"[你我她他吧吗呢啊呀的了吗嘛]")
TAIL_SPLIT = re.compile(r"(本|所|结|的|了|就|在|和|跟|是|说|要|把|给|个|这|那|上|下)$")
OPEN_END = re.compile(r"[，,、：:（(]$")
# 只想要能直接发出去的陈述句：问句、纯应答、纯表情、口音词堆叠都不要
STOP_ONLY = re.compile(r"^(嗯+|哦+|啊+|哈+|呵+|呃+|额+|好+|行+|对+|是+|在+|收到|谢谢|晚安|早安|再见|拜拜|没事|可以|没问题|不知道|？+|\?+)[。.!！~～…]*$")
CJK = re.compile(r"[\u4e00-\u9fff]")


def deseg(s: str) -> str:
    """personal_dialog 是分词版（「你 最近 过 自己 的」），把汉字之间的空格去掉。"""
    s = s or ""
    if " " not in s:
        return s.strip()
    out, i = [], 0
    while i < len(s):
        ch = s[i]
        if ch == " " and 0 < i < len(s) - 1 and CJK.match(s[i - 1]) and CJK.match(s[i + 1]):
            i += 1
            continue
        out.append(ch)
        i += 1
    return "".join(out).strip()


def clean(s: str) -> str:
    s = deseg(s).replace("\u3000", " ")
    s = re.sub(r"\s+", " ", s)
    s = re.sub(r"^[，,、。.！!？?；;：:\-—…\"]+", "", s)
    return s.strip()


def usable(s: str) -> bool:
    if not (6 <= len(s) <= 30):
        return False
    if NOISE.search(s) or not PERSON.search(s):
        return False
    if TAIL_SPLIT.search(s) or OPEN_END.search(s):
        return False
    if STOP_ONLY.match(s):
        return False
    if s.endswith(("？", "?")):          # 例句库要陈述句，问句由规则层负责
        return False
    if s.count("，") + s.count("。") >= 3:
        return False
    return True


def key(s: str) -> str:
    return re.sub(r"[\s，,。！？?!·、：:；;…~～\"'“”]+", "", s)


def from_ocr(per_file: int, rnd: random.Random) -> list[dict]:
    out: list[dict] = []
    for path in sorted(glob.glob(os.path.join(IMG, "*.json"))):
        with open(path, encoding="utf-8") as fh:
            doc = json.load(fh)
        rows, seen = [], set()
        for line in (doc.get("text") or "").split("\n"):
            s = clean(line)
            if not usable(s):
                continue
            k = key(s)
            if k in seen:
                continue
            seen.add(k)
            rows.append(s)
        if not rows:
            continue
        out.extend({"text": s, "src": "ocr", "img": doc.get("id")}
                   for s in rnd.sample(rows, min(per_file, len(rows))))
    return out


def _iter_dialogs(path: str):
    """三种样本格式：list[list[str]]（LCCC/mmchat）、list[{dialog:[[..],[..]]}]（personal_dialog）。"""
    with open(path, encoding="utf-8") as fh:
        doc = json.load(fh)
    for row in doc:
        if isinstance(row, list):
            lines = [x for x in row if isinstance(x, str)]
        elif isinstance(row, dict):
            d = row.get("dialog") or []
            lines = []
            for turn in d:
                if isinstance(turn, list) and turn and isinstance(turn[0], str):
                    lines.append(turn[0])
            if len(lines) < 2:
                continue
        else:
            continue
        if len(lines) >= 2:
            yield lines


def from_lccc(want: int, rnd: random.Random) -> list[dict]:
    files = [
        os.path.join(TC, "lccc_large.jsonl.gz.sample.json"),
        os.path.join(TC, "mmchat_lccc_filtered_dialog_lccc_flt.jsonl.gz.sample.json"),
        os.path.join(TC, "dialogues_train.jsonl.gz.sample.json"),
    ]
    pool: list[dict] = []
    per_file = max(1, want // max(1, len(files)))
    for path in files:
        if not os.path.exists(path):
            continue
        rows: list[dict] = []
        for lines in _iter_dialogs(path):
            cand = clean(lines[-1])
            if not usable(cand):
                continue
            ctx = clean(lines[-2])
            if len(ctx) < 2:
                continue
            rows.append({"text": cand, "src": "lccc", "ctx": ctx})
        rnd.shuffle(rows)
        pool.extend(rows[:per_file])
        print(f"  {os.path.basename(path)}: 命中 {len(rows)} → 取 {min(per_file, len(rows))}")
    return pool


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--ocr", type=int, default=40)
    ap.add_argument("--lccc", type=int, default=700)
    ap.add_argument("--seed", type=int, default=11)
    args = ap.parse_args()
    rnd = random.Random(args.seed)

    ocr = from_ocr(args.ocr, rnd)
    print(f"OCR 侧候选 {len(ocr)}")
    lc = from_lccc(args.lccc, rnd)
    print(f"LCCC 侧候选 {len(lc)}")

    seen, out = set(), []
    for it in ocr + lc:
        k = key(it["text"])
        if not k or k in seen:
            continue
        seen.add(k)
        out.append(it)
    for i, it in enumerate(out, 1):
        it["id"] = "MX%04d" % i

    with open(OUT, "w", encoding="utf-8") as fh:
        json.dump({"version": 1, "count": len(out), "items": out}, fh, ensure_ascii=False, indent=1)
    print(f"候选合计 {len(out)} 条 → {OUT}")
    for it in out[:15]:
        print(" ", it["id"], it["src"], it["text"])
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
