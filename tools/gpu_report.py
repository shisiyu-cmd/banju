# -*- coding: utf-8 -*-
"""一条命令看清「这活儿到底在不在 GPU 上跑」。

为什么要这个：Windows 上 Ollama 就算把模型全放进显存，日志里也只是
size_vram=…；而 RapidOCR / faiss / torch 各有各的开关。跑重活之前先看这页，
比事后发现「跑了 20 分钟其实在用 CPU」便宜得多。

用法：
    bot_env\\Scripts\\python.exe tools\\gpu_report.py
    bot_env\\Scripts\\python.exe tools\\gpu_report.py --bench
"""
from __future__ import annotations

import json
import os
import subprocess
import sys
import time

OLLAMA = os.environ.get("MRW_OLLAMA", "http://127.0.0.1:11434")


def _sh(cmd: list[str]) -> str:
    try:
        out = subprocess.run(cmd, capture_output=True, text=True, timeout=15)
        return (out.stdout or out.stderr).strip()
    except Exception as exc:  # noqa: BLE001
        return "不可用：%s" % exc


def gpu() -> None:
    print("== GPU ==")
    print(_sh(["nvidia-smi", "--query-gpu=name,memory.used,memory.total,utilization.gpu,power.draw,temperature.gpu",
               "--format=csv,noheader"]) or "（没有 nvidia-smi）")


def ollama() -> None:
    print("\n== Ollama（看 size_vram / size，比例 = 有多少层在显存里）==")
    try:
        import requests
        ps = requests.get(OLLAMA + "/api/ps", timeout=3).json()
    except Exception as exc:  # noqa: BLE001
        print("  不可达：%s" % exc)
        return
    models = ps.get("models") or []
    if not models:
        print("  当前没有常驻模型")
    for m in models:
        size = m.get("size") or 0
        vram = m.get("size_vram") or 0
        pct = (vram / size * 100) if size else 0
        print("  %-18s %5.1f%% 在显存  (%.2f / %.2f GB, ctx=%s)"
              % (m.get("name"), pct, vram / 1e9, size / 1e9, m.get("context_length")))


def others() -> None:
    print("\n== 其它推理栈 ==")
    try:
        import onnxruntime as ort
        print("  onnxruntime %s providers=%s" % (ort.__version__, ort.get_available_providers()))
    except Exception as exc:  # noqa: BLE001
        print("  onnxruntime 不可用：%s" % exc)
    try:
        import torch
        print("  torch %s cuda=%s (%s)" % (torch.__version__, torch.cuda.is_available(), torch.version.cuda))
    except Exception:  # noqa: BLE001
        print("  torch 未安装（没有本地训练/微调，只有推理）")
    try:
        import faiss
        print("  faiss %s（%s 版）" % (faiss.__version__, "GPU" if hasattr(faiss, "StandardGpuResources") else "CPU"))
    except Exception as exc:  # noqa: BLE001
        print("  faiss 不可用：%s" % exc)


def bench() -> None:
    print("\n== 向量化基准（同步跑 320 条，纯粹看吞吐）==")
    import requests
    texts = ["她说感冒了不想出门，我该怎么回第 %d 句" % i for i in range(320)]
    t = time.time()
    for i in range(0, 320, 32):
        r = requests.post(OLLAMA + "/api/embed", json={"model": "bge-m3", "input": texts[i:i + 32]}, timeout=120)
        r.raise_for_status()
    dur = time.time() - t
    print("  %.2fs，%.0f 条/秒" % (dur, 320 / dur))
    print("  同期 GPU：", _sh(["nvidia-smi", "--query-gpu=utilization.gpu,power.draw", "--format=csv,noheader"]))


def main() -> int:
    gpu()
    ollama()
    others()
    if "--bench" in sys.argv:
        bench()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
