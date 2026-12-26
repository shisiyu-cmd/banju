# -*- coding: utf-8 -*-
"""把服务端已有的对话导出成本地备份文件（banju.bundle）。

为什么需要
----------
3.15 之后服务端不再写对话，但**之前**写进去的记录还在库里：
一共 1.5 万条消息。这些数据现在应该交给用户自己保管。

用法
----
    python -X utf8 tools/export_server_history.py            # 默认导出到桌面
    python -X utf8 tools/export_server_history.py --out x.json

导出的文件可以直接在网页侧栏「导入」。
"""

from __future__ import annotations

import argparse
import json
import os
import sqlite3
import sys
import time

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "server"))

import fusion_accounts as accounts          # noqa: E402
import fusion_config as cfg                 # noqa: E402


def export(user_name="admin", min_msgs=2):
    accounts.init()
    u = accounts.get_user_by_name(user_name)
    if not u:
        raise SystemExit("没有这个用户：%s" % user_name)

    c = sqlite3.connect(cfg.DB_PATH)
    c.row_factory = sqlite3.Row
    convs = c.execute(
        "SELECT id, name FROM conversations WHERE user_id=? ORDER BY "
        "(sort IS NULL), sort ASC, seen DESC", (u["id"],)).fetchall()

    out = []
    for conv in convs:
        msgs = c.execute(
            "SELECT role, text, ts FROM messages WHERE conv_id=? ORDER BY ts",
            (conv["id"],)).fetchall()
        hers = [m for m in msgs if m["role"] == "her"]
        if len(hers) < min_msgs:
            continue

        turns = []
        for m in hers:
            turns.append({
                "id": "m%d" % (abs(hash((conv["id"], m["ts"], m["text"]))) % 10**12),
                "ts": m["ts"],
                "her": m["text"],
                "blocks": [],
                "historical": True,
                "generation": {"scripts": [], "provider": "", "method": "",
                               "methods": [], "usage": {}, "cost": 0.0,
                               "ms": 0, "error": None},
            })

        # 真正生成过话术的回合：从 turns 表补上依据
        for t in c.execute(
                "SELECT ts, her_text, payload FROM turns WHERE conv_id=?",
                (conv["id"],)).fetchall():
            for tr in turns:
                if tr["her"] == t["her_text"]:
                    try:
                        payload = json.loads(t["payload"] or "{}")
                    except Exception:
                        payload = {}
                    tr["blocks"] = payload.get("blocks") or []
                    tr["generation"] = payload.get("generation") or tr["generation"]
                    tr["historical"] = False
                    break

        facts = [{"id": f["id"], "text": f["text"], "kind": f["kind"],
                  "valid_from": f["valid_from"]}
                 for f in c.execute(
                     "SELECT * FROM facts WHERE conv_id=? ORDER BY created",
                     (conv["id"],)).fetchall()
                 if not f["valid_to"]]

        out.append({"name": conv["name"], "turns": turns, "facts": facts})

    c.close()
    return {
        "format": "banju.bundle",
        "version": 1,
        "exported_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "app": "banju",
        "conversations": out,
    }


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--user", default="admin")
    ap.add_argument("--out", default="")
    ap.add_argument("--min-msgs", type=int, default=2)
    args = ap.parse_args()

    bundle = export(args.user, args.min_msgs)
    n_turns = sum(len(c["turns"]) for c in bundle["conversations"])
    n_facts = sum(len(c["facts"]) for c in bundle["conversations"])

    out = args.out or os.path.join(
        os.path.expanduser("~"), "Desktop",
        "半句-服务端记录-%s.json" % time.strftime("%Y%m%d-%H%M"))
    os.makedirs(os.path.dirname(out), exist_ok=True)
    with open(out, "w", encoding="utf-8") as f:
        json.dump(bundle, f, ensure_ascii=False, indent=1)

    size = os.path.getsize(out) / 1024 / 1024
    print("会话 %d 个 | 回合 %d 条 | 事实 %d 条 | %.1f MB"
          % (len(bundle["conversations"]), n_turns, n_facts, size))
    print("已写出:", out)
    print()
    print("下一步：打开 半句 → 侧栏底部「导入」→ 选这个文件。")


if __name__ == "__main__":
    main()
