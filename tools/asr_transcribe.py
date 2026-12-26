#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""asr_transcribe.py —— 批量把音视频转成中文文本（faster-whisper，可断点续跑）。

设计要点
- **可续跑**：输出目录里已有同名 .txt 就跳过（`--force` 覆盖），中途 Ctrl+C 也不丢已完成的文件。
- **逐文件落盘**：每转完一个立刻写 .txt + .json（带时间戳分段），不攒到最后。
- **GPU 优先**：默认 `--device auto`，能用 CUDA 就用 float16（本机 RTX 4070 约 15–20× 实时），
  不可用自动退回 CPU int8（约 3× 实时）。
- **安静**：不打印每一段文字，只打印进度行，日志另写 `--log`。

用法
    python -X utf8 tools/asr_transcribe.py "D:\\梵公子\\2021梵公子私教内部课（无水印）" --out data/asr/fangongzi
    python -X utf8 tools/asr_transcribe.py "D:\\梵公子" --out data/asr/fangongzi --limit-sec 120   # 先试 2 分钟
    python -X utf8 tools/asr_transcribe.py "D:\\梵公子" --out data/asr/fangongzi --device cpu --threads 8

输出
    <out>/<相对路径>.txt    纯文本（分段用换行连接，没有时间戳）
    <out>/<相对路径>.json   {"src":..., "sec":..., "elapsed":..., "model":..., "segments":[...]}
"""
from __future__ import annotations

import argparse
import json
import os
import sys
import time

EXT = {".mp4", ".mkv", ".avi", ".mov", ".flv", ".wmv", ".ts", ".m4v", ".rmvb", ".webm", ".mp3", ".m4a", ".wav"}
DEFAULT_MODEL = os.path.expanduser(
    r"~\.cache\huggingface\hub\models--mobiuslabsgmbh--faster-whisper-large-v3-turbo"
    r"\snapshots\0a363e9161cbc7ed1431c9597a8ceaf0c4f78fcf")


def find_media(root: str) -> list[str]:
    out: list[str] = []
    for dirpath, _d, files in os.walk(root):
        for fn in files:
            if os.path.splitext(fn)[1].lower() in EXT:
                out.append(os.path.join(dirpath, fn))
    out.sort()
    return out


def load_model(model_path: str, device: str, threads: int):
    from faster_whisper import WhisperModel
    if device in ("auto", "cuda"):
        try:
            m = WhisperModel(model_path, device="cuda", compute_type="float16")
            return m, "cuda/float16"
        except Exception as e:  # cuDNN/cuBLAS 缺失等
            if device == "cuda":
                raise
            print(f"· CUDA 不可用（{type(e).__name__}: {str(e)[:90]}），回退 CPU")
    m = WhisperModel(model_path, device="cpu", compute_type="int8", cpu_threads=threads)
    return m, f"cpu/int8/{threads}线程"


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("root")
    ap.add_argument("--out", required=True)
    ap.add_argument("--model", default=DEFAULT_MODEL)
    ap.add_argument("--device", default="auto", choices=["auto", "cpu", "cuda"])
    ap.add_argument("--threads", type=int, default=8)
    ap.add_argument("--limit-sec", type=float, default=0, help="只转每个文件的前 N 秒（试跑用）")
    ap.add_argument("--force", action="store_true", help="已有输出也重转")
    ap.add_argument("--log", default="")
    args = ap.parse_args()

    root = os.path.abspath(args.root)
    out_root = os.path.abspath(args.out)
    if not os.path.exists(root):
        print("路径不存在：", root)
        return 2
    os.makedirs(out_root, exist_ok=True)
    log_path = args.log or os.path.join(out_root, "_progress.log")

    def log(line: str) -> None:
        print(line, flush=True)
        with open(log_path, "a", encoding="utf-8") as f:
            f.write(line + "\n")

    if os.path.isfile(root):  # 允许直接传单个文件
        files = [root]
        root = os.path.dirname(root)
    else:
        files = find_media(root)
    log(f"# 开始 {time.strftime('%Y-%m-%d %H:%M:%S')}  根目录 {root}")
    log(f"# 待处理 {len(files)} 个文件")

    model, dev = load_model(args.model, args.device, args.threads)
    log(f"# 模型 {os.path.basename(os.path.dirname(os.path.dirname(args.model)))}  设备 {dev}")

    done = skipped = failed = 0
    t_all = time.time()
    for i, src in enumerate(files, 1):
        rel = os.path.relpath(src, root)
        dst_txt = os.path.join(out_root, rel + ".txt")
        dst_json = os.path.join(out_root, rel + ".json")
        os.makedirs(os.path.dirname(dst_txt), exist_ok=True)
        if os.path.exists(dst_txt) and not args.force:
            skipped += 1
            log(f"[{i}/{len(files)}] 跳过（已有） {rel}")
            continue
        t0 = time.time()
        try:
            segs, info = model.transcribe(
                src, language="zh", vad_filter=True, beam_size=5,
                condition_on_previous_text=False,
                clip_timestamps=None if not args.limit_sec else f"0,{args.limit_sec}",
            )
            parts, rows = [], []
            for s in segs:
                txt = (s.text or "").strip()
                if not txt:
                    continue
                parts.append(txt)
                rows.append({"t": round(s.start, 2), "text": txt})
            with open(dst_txt, "w", encoding="utf-8") as f:
                f.write("\n".join(parts) + "\n")
            with open(dst_json, "w", encoding="utf-8") as f:
                json.dump({"src": src, "rel": rel, "sec": round(info.duration, 1),
                           "elapsed": round(time.time() - t0, 1), "model": args.model,
                           "device": dev, "segments": rows}, f, ensure_ascii=False)
            done += 1
            el = time.time() - t0
            speed = (info.duration / el) if el > 0 else 0
            log(f"[{i}/{len(files)}] 完成 {rel}  音频 {info.duration/60:.1f} 分 / 用时 {el/60:.1f} 分"
                f" ({speed:.1f}×)  {len(parts)} 段")
        except Exception as e:  # noqa: BLE001
            failed += 1
            log(f"[{i}/{len(files)}] 失败 {rel}  {type(e).__name__}: {str(e)[:160]}")

    all_min = (time.time() - t_all) / 60
    log(f"# 结束 完成 {done} / 跳过 {skipped} / 失败 {failed} / 总计 {all_min:.1f} 分钟")
    log(f"# 输出目录 {out_root}")
    return 0 if failed == 0 else 1


if __name__ == "__main__":
    sys.exit(main())
