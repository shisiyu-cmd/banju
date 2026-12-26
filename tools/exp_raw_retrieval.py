"""A/B 实验：现有提示词 vs 现有提示词 + 1 段课程原文节选。

用途：回答「把原文检索放进服务器，话术会不会更好」。
两组只差一段 150 字原文，其余（状态、白名单、persona、长度上限 35、闸门）完全一致。

跑法： bot_env\\Scripts\\python.exe tools\\exp_raw_retrieval.py [--n 8] [--chars 150]
"""
from __future__ import annotations

import argparse
import json
import os
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
PROJ = os.path.dirname(HERE)
sys.path.insert(0, os.path.join(PROJ, "server"))

import numpy as np  # noqa: E402
import requests  # noqa: E402

import fusion_model as model  # noqa: E402
import fusion_pipeline as pipeline  # noqa: E402
import fusion_providers as providers  # noqa: E402

IDX_DIR = os.path.join(os.path.dirname(PROJ), "bot", "data", "index_unified")

SCENARIOS = [
    ("我这两天感冒了，不想出门", ["我：周末出来逛逛？"]),
    ("我觉得我们现在就是朋友", ["我：昨天聊得挺开心的"]),
    ("我们是不是太快了", ["我：那今晚我订个房间"]),
    ("住酒店我有点害怕", ["我：晚上别回去了"]),
    ("今天这套好看吗", ["她：刚下班拍的"]),
    ("你是做什么工作的呀", []),
    ("这周末有点忙，再看看", ["我：那周六下午？"]),
    ("我现在不想谈恋爱", ["我：我们认识也一个多月了"]),
]


def _load():
    import faiss

    # faiss 的 read_index 走窄字符 fopen，中文路径（用户名的中文）打不开 → 用内存反序列化
    with open(os.path.join(IDX_DIR, "course.faiss"), "rb") as fh:
        blob = np.frombuffer(fh.read(), dtype=np.uint8)
    idx = faiss.deserialize_index(blob)
    with open(os.path.join(IDX_DIR, "chunks.json"), encoding="utf-8") as fh:
        chunks = json.load(fh)
    return idx, chunks


def _embed(text: str) -> np.ndarray:
    r = requests.post("http://127.0.0.1:11434/api/embed",
                      json={"model": "bge-m3", "input": [text[:1200]]}, timeout=60)
    r.raise_for_status()
    v = np.asarray(r.json()["embeddings"][0], dtype="float32")
    n = float(np.linalg.norm(v)) or 1.0
    return v / n


def _top(idx, chunks, text, stages, k=12):
    v = _embed(text).reshape(1, -1)
    D, I = idx.search(v, k)
    for score, i in zip(D[0], I[0]):
        c = chunks[int(i)]
        st = str(c.get("stages") or "")
        if stages and not any(s in st for s in stages):
            continue
        return float(score), c
    return 0.0, None


def _bigrams(s: str) -> set:
    s = "".join(ch for ch in s if ch.strip())
    return {s[i:i + 2] for i in range(len(s) - 1)}


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--n", type=int, default=len(SCENARIOS))
    ap.add_argument("--chars", type=int, default=150)
    args = ap.parse_args()

    idx, chunks = _load()
    chain = model.probe()
    if not chain:
        print("NO PROVIDER:", model.unavailable_reason())
        return 2
    provider = chain[0]
    item = providers.resolve(provider) if provider != "stub" else None
    _m = item.get("model") if isinstance(item, dict) else getattr(item, "model", "?")
    print(f"provider={provider} model={_m}")

    rows = []
    for text, ctx in SCENARIOS[: args.n]:
        out = pipeline.analyze(text, context=ctx, with_model=False)
        analysis, selected = out["analysis"], out["selected"]
        base = model.build_prompt(analysis, selected, ctx)

        stages = list(selected.get("scenes") or [])
        score, chunk = _top(idx, chunks, text, stages)
        excerpt = (chunk or {}).get("text", "")[: args.chars]

        var = base
        if excerpt:
            var = base + "\n\n参考表达（课程原话节选，学它的口气和落点，不要照抄，别超过 35 字）：\n" + excerpt

        res = {}
        for tag, prompt in (("A 现有", base), ("B +原文", var)):
            t0 = time.time()
            try:
                raw, usage = model._call_provider(item, model.SYSTEM, prompt)
                method, script = model.parse(raw)
                gate = model.is_bad(script)
            except Exception as exc:  # noqa: BLE001
                method, script, gate, usage = "", f"<error {exc}>", "error", {}
            res[tag] = {"method": method, "script": script, "gate": gate,
                        "ms": int((time.time() - t0) * 1000), "usage": usage}

        ov = 0.0
        if excerpt and res["B +原文"]["script"]:
            g = _bigrams(res["B +原文"]["script"])
            eg = _bigrams(excerpt)
            ov = len(g & eg) / max(1, len(g))

        rows.append({"text": text, "chunk": (chunk or {}).get("title", ""),
                     "score": round(score, 3), "excerpt": excerpt,
                     "A": res["A 现有"], "B": res["B +原文"],
                     "overlap": round(ov, 3)})
        print("=" * 78)
        print(f"[{text}]  stage={stages}  原文命中={score:.3f} 《{rows[-1]['chunk']}》")
        print(f"  原文: {excerpt[:90]}…")
        print(f"  A 现有 : {res['A 现有']['script']}   ({len(res['A 现有']['script'])}字)")
        print(f"  B +原文: {res['B +原文']['script']}   ({len(res['B +原文']['script'])}字)  "
              f"闸门={res['B +原文']['gate']}  与原文二重覆盖率={ov:.2f}")
        sys.stdout.flush()

    okA = sum(1 for r in rows if not r["A"]["gate"] and r["A"]["script"])
    okB = sum(1 for r in rows if not r["B"]["gate"] and r["B"]["script"])
    same = sum(1 for r in rows if r["A"]["script"] == r["B"]["script"])
    avgA = sum(len(r["A"]["script"]) for r in rows) / max(1, len(rows))
    avgB = sum(len(r["B"]["script"]) for r in rows) / max(1, len(rows))
    print("=" * 78)
    print(f"过闸 A={okA}/{len(rows)}  B={okB}/{len(rows)}  完全相同={same}  "
          f"平均字数 A={avgA:.1f} B={avgB:.1f}  平均二重覆盖="
          f"{sum(r['overlap'] for r in rows) / max(1, len(rows)):.2f}")

    with open(os.path.join(HERE, "exp_raw_retrieval.out.json"), "w", encoding="utf-8") as fh:
        json.dump(rows, fh, ensure_ascii=False, indent=1)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
