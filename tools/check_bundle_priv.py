# -*- coding: utf-8 -*-
"""核对线上构建产物里到底有没有语料 / 规则原文。"""
import json
import pathlib
import re
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
DIST = ROOT / "web" / "dist" / "assets"
BUNDLE = ROOT / "plugin" / "skills" / "material-library" / "references" / "knowledge" / "_bundle.json"
PLAYBOOK = ROOT / "data" / "distill" / "playbook.client.json"


def probes():
    out = []
    try:
        data = json.loads(BUNDLE.read_text(encoding="utf-8"))
        entries = data.get("entries") or []
        for e in entries[:400]:
            t = (e.get("text") or "").strip()
            if len(t) >= 16:
                out.append(("knowledge", t[:20]))
                if len(out) >= 3:
                    break
    except Exception as exc:  # noqa: BLE001
        print("bundle read failed:", exc)
    try:
        pb = json.loads(PLAYBOOK.read_text(encoding="utf-8"))
        def walk(node, depth=0):
            if depth > 4 or len(out) >= 6:
                return
            if isinstance(node, dict):
                for v in node.values():
                    walk(v, depth + 1)
            elif isinstance(node, list):
                for v in node[:5]:
                    walk(v, depth + 1)
            elif isinstance(node, str) and len(node) >= 16:
                out.append(("playbook", node[:20]))
        walk(pb)
    except Exception as exc:  # noqa: BLE001
        print("playbook read failed:", exc)
    return out


def main() -> int:
    files = sorted(DIST.glob("*.js"))
    blobs = {p.name: p.read_text(encoding="utf-8", errors="ignore") for p in files}
    total = sum(len(b) for b in blobs.values())
    print(f"dist js files: {len(files)}, total chars: {total:,}")
    missing = 0
    checked = probes()
    for kind, needle in checked:
        hits = [name for name, blob in blobs.items() if needle in blob]
        if hits:
            print(f"FOUND  [{kind}] {needle!r} -> {hits}")
            missing += 1
        else:
            print(f"absent [{kind}] {needle!r}")
    print("leaked probes:", missing, "of", len(checked))
    return 0 if missing == 0 and checked else 1


if __name__ == "__main__":
    sys.exit(main())
