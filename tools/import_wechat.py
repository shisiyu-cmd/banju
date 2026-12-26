# -*- coding: utf-8 -*-
"""把微信导出记录导进工作台，变成「记忆」。

数据来源
--------
bot/wechat_export_win/export/chat_private.json（或 chat_export*.json）
每条消息：conversation / conversation_name / is_self / time / text

导入后得到三样东西
------------------
1. messages 表：她的和你的原话，带真实时间 —— 上下文、间隔判断都能用
2. turns 表：她的话落成回合，会话状态（温度/吸引走势）能算
3. facts 表：按规则抽出来的事实（她妈催婚、她喜欢火锅…）

**默认只导一对一私聊**，跳过群聊、公众号、文件传输助手。

用法：
    python -X utf8 tools/import_wechat.py --dry-run          # 先看会导什么
    python -X utf8 tools/import_wechat.py                    # 导入
    python -X utf8 tools/import_wechat.py --conv 杨天梅 --tail 500
    python -X utf8 tools/import_wechat.py --force            # 覆盖已导入的会话
"""

from __future__ import annotations

import argparse
import collections
import io
import json
import os
import shutil
import sys
import time

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
sys.path.insert(0, os.path.join(ROOT, "server"))

import fusion_accounts as accounts  # noqa: E402
import fusion_config as cfg  # noqa: E402
import fusion_facts as facts  # noqa: E402
import fusion_web_context as ctx  # noqa: E402

DEFAULT_SOURCE = os.path.join(ROOT, "..", "bot", "wechat_export_win", "export",
                              "chat_private.json")

SKIP_NAMES = {"文件传输助手", "微信团队", "微信支付", "订阅号", "服务通知"}


def load(path):
    with io.open(path, encoding="utf-8") as fh:
        return json.load(fh)


def group(rows):
    """按会话分组，并算出每个会话的基本信息。"""
    convs = collections.OrderedDict()
    for m in rows:
        cid = m.get("conversation")
        if not cid:
            continue
        conv = convs.setdefault(cid, {
            "id": cid,
            "name": (m.get("conversation_name") or cid).strip(),
            "type": m.get("conversation_type"),
            "is_person": m.get("is_person"),
            "items": [],
        })
        conv["items"].append(m)
    return convs


def usable(conv, min_msgs):
    name = conv["name"]
    if conv["type"] not in (1, None):
        return False, "群聊/服务号"
    if name in SKIP_NAMES or name.endswith("助手"):
        return False, "系统会话"
    if conv["id"].startswith("gh_"):
        return False, "公众号"
    if len(conv["items"]) < min_msgs:
        return False, "消息太少"
    return True, ""


def pick(convs, args):
    ok = []
    for conv in convs.values():
        good, _ = usable(conv, args.min_msgs)
        if good and (not args.conv or conv["name"] == args.conv):
            ok.append(conv)
    ok.sort(key=lambda c: -len(c["items"]))
    if args.limit:
        ok = ok[: args.limit]
    return ok


def import_conv(user_id, conv, args):
    """导一段会话。返回 (导了几条, 抽了几条事实)。"""
    name = args.prefix + conv["name"] if args.prefix else conv["name"]
    row = ctx.ensure_conv(user_id, name)

    import fusion_config as _cfg
    _cfg.USE_FACTS = False      # 导入时不触发后台模型抽取，太慢也没必要

    # 已经导过就跳过：重复导入会把同一条消息存两遍，
    # 上下文里出现复读，间隔判断也会乱。
    existing = 0
    _c = ctx._conn()
    try:
        existing = _c.execute("SELECT COUNT(*) FROM messages WHERE conv_id=?",
                              (row["id"],)).fetchone()[0]
    finally:
        _c.close()
    if existing and not args.force:
        return -1, 0, row["id"]

    if args.force:
        c = ctx._conn()
        try:
            c.execute("DELETE FROM messages WHERE conv_id=?", (row["id"],))
            c.execute("DELETE FROM turns WHERE conv_id=?", (row["id"],))
            c.commit()
        finally:
            c.close()
        facts.clear(user_id, row["id"])

    items = conv["items"]
    if args.tail:
        items = items[-args.tail:]

    n_msg = 0
    her_texts = []
    last_ts = None
    # 批量写：每条都开一次连接，两万条要跑好几分钟
    conn = ctx._conn()
    try:
        batch = []
        for m in items:
            text = (m.get("text") or "").strip()
            if not text:
                continue
            ts = float(m.get("time") or 0)
            role = "me" if m.get("is_self") else "her"
            batch.append((user_id, row["id"], role, text[:2000], ts))
            n_msg += 1
            last_ts = ts or last_ts
            if role == "her":
                her_texts.append(text)
        conn.executemany(
            "INSERT INTO messages(user_id,conv_id,role,text,ts) VALUES(?,?,?,?,?)",
            batch)
        if last_ts:
            conn.execute("UPDATE conversations SET seen=? WHERE id=?", (last_ts, row["id"]))
        conn.commit()
    finally:
        conn.close()

    # 回合：只给最近若干条她的话。
    # 不能用空 payload —— 界面上会一直显示「判断中…」。
    # 这里跑一次**不调模型**的完整判断（规则+分类器，本地毫秒级），
    # 存下来的就是真实结论，只是没有生成的话术。
    import fusion_pipeline as pipeline
    recent = her_texts[-args.turns:]
    prev_ctx = []
    for text in recent:
        try:
            out = pipeline.analyze(text, context=prev_ctx[-4:], conv=name,
                                   user_id=user_id, ts=last_ts,
                                   with_model=False, persist=False)
            ctx.add_turn(user_id, row["id"], text, out)
        except Exception:
            ctx.add_turn(user_id, row["id"], text,
                         {"analysis": {}, "blocks": [], "generation": {}})
        prev_ctx.append(text)

    # 事实：规则抽取，从最近若干条里找
    n_fact = 0
    for text in her_texts[-args.fact_window:]:
        for f in facts.extract_rules([text]):
            fid, _ = facts.add(user_id, row["id"], f, now=last_ts)
            if fid:
                n_fact += 1

    # ensure_conv 每次都把 seen 刷成「现在」，导入完要把 seen 还原成
    # 真实最后一条消息的时间 —— 否则八天前的老聊天会排到最上面，像是刚聊过。
    if last_ts:
        conn = ctx._conn()
        try:
            conn.execute("UPDATE conversations SET seen=? WHERE id=?",
                         (last_ts, row["id"]))
            conn.commit()
        finally:
            conn.close()

    return n_msg, n_fact, row["id"]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--source", default=DEFAULT_SOURCE)
    ap.add_argument("--user", default="admin")
    ap.add_argument("--min-msgs", type=int, default=50)
    ap.add_argument("--limit", type=int, default=20, help="最多导几个会话，0=全部")
    ap.add_argument("--tail", type=int, default=2000, help="每个会话只导最后 N 条")
    ap.add_argument("--turns", type=int, default=40, help="生成多少个回合")
    ap.add_argument("--fact-window", type=int, default=500, help="从多少条里抽事实")
    ap.add_argument("--conv", default="", help="只导这个名字的会话")
    ap.add_argument("--prefix", default="", help="会话名前缀，比如 微信·")
    ap.add_argument("--force", action="store_true", help="覆盖已导入的会话")
    ap.add_argument("--dry-run", action="store_true")
    args = ap.parse_args()

    if not os.path.exists(args.source):
        print("找不到导出文件:", args.source)
        return 1

    print("读取 %s …" % os.path.basename(args.source))
    rows = load(args.source)
    convs = group(rows)
    chosen = pick(convs, args)

    total = sum(len(c["items"]) for c in chosen)
    print("文件里 %d 条消息 / %d 个会话；本次符合条件的 %d 个，共 %d 条"
          % (len(rows), len(convs), len(chosen), total))
    print()
    for c in chosen:
        n = len(c["items"])
        snipped = min(n, args.tail or n)
        print("  %-16s %6d 条 → 导入 %d 条" % (c["name"][:16], n, snipped))

    if args.dry_run:
        print("\n（dry-run，没有写入。去掉 --dry-run 就正式导入）")
        return 0

    accounts.init()
    c = accounts.get_user_by_name(args.user)
    if not c:
        print("用户不存在:", args.user)
        return 1
    # 导入前备份，出了问题能退回去
    backup = cfg.DB_PATH + ".bak-" + time.strftime("%Y%m%d-%H%M%S")
    shutil.copy2(cfg.DB_PATH, backup)
    print("\n数据库已备份 →", os.path.basename(backup))

    facts.init()
    print()
    for conv in chosen:
        t0 = time.time()
        n_msg, n_fact, cid = import_conv(c["id"], conv, args)
        if n_msg < 0:
            print("  - %-16s 已导入过，跳过（要覆盖加 --force）" % conv["name"][:16])
            continue
        print("  ✔ %-16s 消息 %5d | 事实 %3d | %.1fs"
              % (conv["name"][:16], n_msg, n_fact, time.time() - t0))
    print("\n完成。打开 http://127.0.0.1:8770/ 左侧就能看到这些会话。")
    return 0


if __name__ == "__main__":
    sys.exit(main())
