"""从「聊天长截图 OCR」里挖可发短句（以前的素材里最值钱的一批）。

来源：bot/data/fangongzi_img/*.json 的 text（50 张微信长截图，~8.7k 行真实对话）。
做法：机械过滤（时间戳/广告/名片）+ 6–35 字 + 按文件分层抽样 + 去重 → 候选池。
输出：data/distill/examples.chat.candidates.json
跑法：bot_env\\Scripts\\python.exe tools\\mine_chat_examples.py [--per-file 12]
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
SRC = os.path.join(ROOT, "bot", "data", "fangongzi_img")
OUT = os.path.join(PROJ, "data", "distill", "examples.chat.candidates.json")

NOISE = re.compile(r"^\d{1,2}:\d{2}$|月.{0,3}日|VX|vx|梵公子|你已添加|撤回|名片|红包|转账|"
                   r"语音|通话|^\d+\"?$|台球|酒店|俱乐部|★★★★|营业|电话|详情|相册|地铁|"
                   r"^[0-9\s:.,%/>|★-]+$")
PERSON = re.compile(r"[你我她他吧吗呢啊呀的了吗嘛]")
# 明显是 OCR 把一条消息切断的半句
TAIL_SPLIT = re.compile(r"(本|所|结|的|了|就|在|和|跟|是|说|要|把|给|个|这|那|上|下)$")
OPEN_END = re.compile(r"[，,、：:（(]$")


def clean(s: str) -> str:
    s = s.replace("\u3000", " ").strip()
    s = re.sub(r"\s+", " ", s)
    s = re.sub(r"^[，,、。.！!？?；;：:\-—…]+", "", s)
    return s.strip()


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--per-file", type=int, default=12)
    ap.add_argument("--seed", type=int, default=7)
    args = ap.parse_args()
    random.seed(args.seed)

    raw = 0
    picked: list[dict] = []
    for path in sorted(glob.glob(os.path.join(SRC, "*.json"))):
        with open(path, encoding="utf-8") as fh:
            doc = json.load(fh)
        rows = []
        for line in (doc.get("text") or "").split("\n"):
            raw += 1
            s = clean(line)
            if not s or NOISE.search(s):
                continue
            if not (6 <= len(s) <= 35):
                continue
            if not PERSON.search(s):
                continue
            if TAIL_SPLIT.search(s) or OPEN_END.search(s):     # 被 OCR 切断的半句
                continue
                continue
            rows.append(s)
        # 同一张图里重复的句子很多（两边对话来回），先在本图内去重
        seen, uniq = set(), []
        for s in rows:
            k = re.sub(r"[\s，,。！？?！·、：:；;…]+", "", s)
            if k in seen:
                continue
            seen.add(k)
            uniq.append(s)
        picked.extend({"text": s, "img": doc.get("id"), "src": "chat"} for s in random.sample(
            uniq, min(args.per_file, len(uniq))))

    seen, out = set(), []
    for it in picked:
        k = re.sub(r"[\s，,。！？?！·、：:；;…]+", "", it["text"])
        if k in seen:
            continue
        seen.add(k)
        out.append(it)
    for i, it in enumerate(out, 1):
        it["id"] = "CX%04d" % i

    with open(OUT, "w", encoding="utf-8") as fh:
        json.dump({"version": 1, "raw_lines": raw, "count": len(out), "items": out},
                  fh, ensure_ascii=False, indent=1)
    print(f"扫描 {raw} 行 → 候选 {len(out)} 条 → {OUT}")
    for it in out[:15]:
        print(" ", it["id"], it["text"])
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
