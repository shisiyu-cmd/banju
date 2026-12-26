"""从《梵公子》逐字稿里捞「能当语感参考的短句」。

逐字稿在哪：`bot/data/fangongzi_transcripts`（108 份 txt + 同名 json，173 万字，
2026-10-30 用 `bot/transcribe.py` 转写，入口 `继续转写.bat`）。这份语料的文本里
没有说话人标签，所以只能按句子的形状筛：短、口语、不带教学口头禅、不带荤。

用途只有一个：给人看的候选池。真正上线的样例是 `worker/src/lexicon.ts` 里的
`REAL_LINES`（人工挑过的十几条），脚本不直接改代码。

    python tools/mine_transcripts.py                 # 打印候选
    python tools/mine_transcripts.py --out x.txt     # 另存一份
    python tools/mine_transcripts.py --dir DIR       # 换语料目录
"""

from __future__ import annotations

import argparse
import collections
import os
import re
import sys

DEFAULT_DIR = os.path.join(
    os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))),
    "bot",
    "data",
    "fangongzi_transcripts",
)

CJK = re.compile(r"[\u4e00-\u9fff]")
LATIN = re.compile(r"[A-Za-z]")
# 他讲课的口头禅，跟「怎么回她一句」无关
FILLER = re.compile(
    r"(对不对|知道吧|懂我意思|懂不懂|然后呢|兄弟们|哥们|比如说|我告诉你|我跟你讲|"
    r"大家|第一个|第二个|这个时候|首先|所以说|但是呢|明白吧|你知道|好不好|"
    r"是不是|对吧|然后|所以|这个妹子|来我们|看一下|给大家)"
)
# 荤的、以及涉及具体场所的，一律不进候选
BAN = re.compile(
    r"(开房|上床|睡你|脱|胸|奶|裸|射|硬|插|做爱|酒店|床|亲嘴|舌吻|摸|大腿|"
    r"内裤|套|炮|操|洗澡|光着|抱你|吻)"
)


def candidates(body: str, lo: int = 4, hi: int = 12) -> list[str]:
    out: list[str] = []
    for line in re.split(r"[\r\n]+", body):
        t = line.strip().strip("。，,.!！?？、")
        if not (lo <= len(t) <= hi):
            continue
        if not CJK.search(t) or LATIN.search(t):
            continue
        if FILLER.search(t) or BAN.search(t):
            continue
        out.append(t)
    return out


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--dir", default=DEFAULT_DIR)
    ap.add_argument("--out", default="")
    ap.add_argument("--min-count", type=int, default=1)
    args = ap.parse_args()

    if not os.path.isdir(args.dir):
        print(f"语料目录不存在：{args.dir}", file=sys.stderr)
        return 2

    files = sorted(f for f in os.listdir(args.dir) if f.lower().endswith(".txt"))
    counter: collections.Counter[str] = collections.Counter()
    chars = 0
    for name in files:
        path = os.path.join(args.dir, name)
        with open(path, encoding="utf-8", errors="replace") as fh:
            body = fh.read()
        chars += len(body)
        for t in candidates(body):
            counter[t] += 1

    header = [
        f"语料：{args.dir}",
        f"文件：{len(files)} 份 txt / {chars} 字",
        f"候选：{len(counter)} 条（去重后）",
        "",
        "== 出现 8 次以上 ==",
    ]
    hot = [f"{c:>4}  {t}" for t, c in counter.most_common() if c >= 8]
    body = [f"{c:>4}  {t}" for t, c in counter.most_common() if args.min_count <= c < 8]
    text = "\n".join(header + hot + ["", "== 其余（按次数降序，最多 300 条）=="] + body[:300]) + "\n"

    if args.out:
        with open(args.out, "w", encoding="utf-8") as fh:
            fh.write(text)
        print(f"写入 {args.out}（{len(text)} 字）")
    else:
        sys.stdout.write(text)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
