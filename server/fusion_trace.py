# -*- coding: utf-8 -*-
"""决策记录（对齐 social-wingman v23 的 trace 子命令）。

每轮分析落一条 JSONL，用来回答「昨天那句为什么判她不想回」——
不是日志（logs 是给人翻的），是**可回放的结构化记录**：

    {"at", "conv", "her", "type", "temp", "attract", "stage",
     "should", "gate", "scripts", "vet", "when", "steps", "risk"}

存 `data/runtime/traces.jsonl`，按需截断（默认保留最近 2000 条）。
"""
from __future__ import annotations

import json
import os
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import fusion_config as cfg

MAX_LINES = 2000


def path():
    cfg.ensure_dirs()
    return os.path.join(cfg.RUNTIME_DIR, "traces.jsonl")


def log(entry):
    """追加一条。失败不抛（记录丢了不该拖垮一轮分析）。"""
    try:
        row = dict(entry or {})
        row.setdefault("at", time.strftime("%Y-%m-%d %H:%M:%S"))
        p = path()
        with open(p, "a", encoding="utf-8") as f:
            f.write(json.dumps(row, ensure_ascii=False, default=str) + "\n")
        _trim(p)
        return row
    except Exception:
        return None


def _trim(p):
    try:
        if os.path.getsize(p) < MAX_LINES * 900:
            return
        with open(p, encoding="utf-8") as f:
            lines = f.readlines()
        if len(lines) <= MAX_LINES:
            return
        with open(p, "w", encoding="utf-8") as f:
            f.writelines(lines[-MAX_LINES:])
    except Exception:
        pass


def recent(n=20):
    try:
        with open(path(), encoding="utf-8") as f:
            lines = f.readlines()
    except Exception:
        return []
    out = []
    for ln in lines[-int(n):]:
        try:
            out.append(json.loads(ln))
        except Exception:
            continue
    return out


def summary(entry):
    """把一轮分析压成一条可读记录（写 log 用）。"""
    a = entry or {}
    return {
        "conv": a.get("conv") or "",
        "her": (a.get("text") or "")[:60],
        "type": (a.get("type") or {}).get("code") if isinstance(a.get("type"), dict) else a.get("type"),
        "temp": a.get("temp"),
        "attract": a.get("attract"),
        "stage": (a.get("stage") or {}).get("name") if isinstance(a.get("stage"), dict) else a.get("stage"),
        "should": ((a.get("reply") or {}).get("should") if isinstance(a.get("reply"), dict) else None),
        "gate": (a.get("gate") or {}).get("reason") if isinstance(a.get("gate"), dict) else None,
        "when": a.get("when_line"),
        "steps_ok": ((a.get("steps") or {}).get("ok") if isinstance(a.get("steps"), dict) else None),
        "risk": ((a.get("risk") or {}).get("level") if isinstance(a.get("risk"), dict) else None),
        "scripts": (a.get("scripts") or [])[:3] if isinstance(a.get("scripts"), list) else [],
    }
