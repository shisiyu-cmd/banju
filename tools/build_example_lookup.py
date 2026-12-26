# -*- coding: utf-8 -*-
"""把「例句库」压成一张前端能直接查的表（网站/桌面端都能用，不依赖本机 Ollama）。

思路
----
浏览器里没法跑 bge-m3，所以把语义检索搬到**构建期**：
1. 用真实语料里的用户话术当「标准问法」（截图 OCR、LCCC 清洗后的候选）；
2. 每条标准问法先用 bge-m3 找它最合适的例句（沿用 server/fusion_examples 的场景簇逻辑）；
3. 产出一张 `问法 → 例句` 的表 + 一份二字组 IDF。

运行时只做字面最近邻：她的原话 →（bigram+IDF）→ 最像的标准问法 → 取它的例句。
这样前端零依赖、零网络，效果接近语义检索。

产出
----
data/distill/examples.lookup.json
    {"version": 1, "count": N, "idf": {gram: w}, "items": [{"q": 标准问法, "ex": 例句, "sim": 语义分}]}
"""

from __future__ import annotations

import io
import json
import math
import re
import sys
from pathlib import Path

import numpy as np
import requests

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "server"))

import fusion_examples as ex  # noqa: E402

DISTILL = ROOT / "data" / "distill"
OUT = DISTILL / "examples.lookup.json"

OLLAMA = "http://127.0.0.1:11434"
MODEL = "bge-m3"
BATCH = 64

CJK = re.compile(r"[\u4e00-\u9fff]")


def embed_batch(texts: list[str]) -> np.ndarray:
    vecs: list[list[float]] = []
    for i in range(0, len(texts), BATCH):
        chunk = texts[i:i + BATCH]
        r = requests.post(OLLAMA + "/api/embed",
                          json={"model": MODEL, "input": chunk}, timeout=180)
        r.raise_for_status()
        vecs.extend(r.json()["embeddings"])
        print("  embed %d/%d" % (min(i + BATCH, len(texts)), len(texts)), flush=True)
    m = np.asarray(vecs, dtype=np.float32)
    m /= np.maximum(np.linalg.norm(m, axis=1, keepdims=True), 1e-8)
    return m


def grams(s: str) -> set[str]:
    s = re.sub(r"\s+", "", s)
    return {s[i:i + 2] for i in range(len(s) - 1)} if len(s) > 1 else {s}


def load_canonicals() -> list[str]:
    seen: dict[str, None] = {}

    def add(t: str) -> None:
        t = (t or "").strip()
        if not (2 <= len(t) <= 28):
            return
        if not CJK.search(t):
            return
        if ex.HOSTILE.search(t) or ex.ASKS.search(t):
            return
        seen.setdefault(t, None)

    for name in ("examples.more.candidates.json", "examples.chat.candidates.json"):
        p = DISTILL / name
        if not p.exists():
            continue
        d = json.load(io.open(p, encoding="utf-8"))
        for it in d.get("items") or []:
            add(it.get("text") or "")

    # 常见意图的补充问法（跟 EXPAND 对齐，保证高频场景一定能查到）
    for t in ["她半天不回消息", "她感冒了不想出来", "她问我做什么工作的", "她说睡觉了",
              "她说不想出门", "她说改天吧", "你在干嘛", "好无聊", "睡不着", "今天好累",
              "她说我们停在朋友这一层", "她说住酒店有点害怕", "她说不想太快",
              "她说她有男朋友", "我觉得我们不合适", "她问我在哪", "她发了个自拍",
              "她说最近有点忙", "周末有空吗", "今天加班到九点"]:
        add(t)
    return list(seen)


def best_example(qv: np.ndarray) -> dict | None:
    items = ex._state["items"]
    floor = ex.MIN_SIM
    if ex._state["scenes_ok"]:
        cs = ex._state["cent"] @ qv
        top = np.argsort(-cs)[:2]
        if float(cs[int(top[0])]) >= ex.SCENE_MIN:
            rows = np.where(np.isin(ex._state["assign"], top))[0]
            if len(rows):
                sims = ex._state["mat"][rows] @ qv
                low = min(ex.SCENE_FLOOR, floor)
                for idx in np.argsort(-sims)[:8]:
                    sim = float(sims[int(idx)])
                    if sim < low - 0.04:
                        break
                    t = items[int(rows[int(idx)])]["text"]
                    if ex.HOSTILE.search(t) or ex.ASKS.search(t):
                        continue
                    return {"ex": t, "sim": round(sim, 3)}
    sims = ex._state["mat"] @ qv
    for idx in np.argsort(-sims)[:8]:
        sim = float(sims[int(idx)])
        if sim < floor - 0.04:
            break
        t = items[int(idx)]["text"]
        if ex.HOSTILE.search(t) or ex.ASKS.search(t):
            continue
        return {"ex": t, "sim": round(sim, 3)}
    return None


def main() -> int:
    if not ex._load():
        print("例句库加载失败（bank/vectors 缺失或行数不符）", file=sys.stderr)
        return 1
    canon = load_canonicals()
    print("标准问法 %d 条" % len(canon), flush=True)

    vecs = embed_batch(canon)
    rows: list[dict] = []
    for i, q in enumerate(canon):
        hit = best_example(vecs[i])
        if hit:
            rows.append({"q": q, "ex": hit["ex"], "sim": hit["sim"]})
    print("有例句的标准问法 %d/%d" % (len(rows), len(canon)), flush=True)

    df: dict[str, int] = {}
    for r in rows:
        for g in grams(r["q"]):
            df[g] = df.get(g, 0) + 1
    n = len(rows)
    idf = {g: round(math.log((n + 1) / (c + 0.5)), 4) for g, c in df.items() if c >= 2}

    OUT.write_text(json.dumps({"version": 1, "count": len(rows), "idf": idf, "items": rows},
                              ensure_ascii=False, indent=0) + "\n", encoding="utf-8")
    print("-> %s (%.1f KB)" % (OUT, OUT.stat().st_size / 1024))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
