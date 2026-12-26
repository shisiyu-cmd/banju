# -*- coding: utf-8 -*-
"""把 K 层 163 条原则的标签，从「我编的 8 个场景」换成语料原生的 10 个 stage。

为什么换
--------
原来的标签是「这条原则被提炼进哪个 .md 文件」，不是「它适用于哪个阶段」。
`attract`（吸引）、`test`（试探）在语料里根本没有对应阶段，只能借 online/offline
的原料；`base`（7,139 段，占 67%）没有归宿。用自己编的标签衡量检索，
等于拿错答案对答案 —— 留一法 recall@1 只有 32.5% 有一半是这个原因。

怎么标
------
语料里的 10 个 stage 是课程自己的章节结构，每段 chunk 都带标签，可验证。
这里让模型按这 10 个阶段给每条原则打 1-3 个标签，并指定一个 primary。

流程
----
    python tools/relabel_k.py --dry-run --limit 10   # 先看 10 条效果
    python tools/relabel_k.py --review 40            # 全量标，并出人工抽查表
"""

from __future__ import annotations

import argparse
import io
import json
import os
import random
import re
import sys
import time
from collections import Counter

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
sys.path.insert(0, HERE)

import build_knowledge as BK  # noqa: E402

try:
    sys.stdout.reconfigure(encoding="utf-8")
except Exception:
    pass

SRC = BK.SRC
CONF = os.path.join(ROOT, "config.local.json")

SYS = """你在给一批「聊天方法论原则」打阶段标签。阶段来自课程本身的章节结构，
一共 10 个：

%s

**最容易搞混的四组，先记住边界：**

- `connect` 只指「从陌生人到有联系方式」这一步（拿号、加微信、留下联系方式）。
  **不是**「拉近关系」「建立信任」「加深了解」—— 那些按实际场合归 online/offline。
- `close` 只指「一次互动的结束」（道别、分开、离场、结束这次见面或这次聊天）。
  **不是**「把关系确定下来」「把结果拿到手」。
- `offline` 只指「线下见面的现场」。约人、发定位、定时间这类准备动作归 online。
- `base` 只给「讲怎么想、怎么判断，任何场合都成立」的原则。
  只要触发条件里出现了具体场合（搭讪、见面、聊天、亲密、分手），就必须标那个场合。

**判断顺序**：先看这条原则的「当…时」里发生的是**什么场合**，就标那个场合；
只有确实没有场合、纯讲观念的才给 base。

任务：给下面这条原则打 **1-2 个**阶段标签，并指定一个 primary。

规则：
1. primary 必须是 stages 里的第一个。
2. 优先给具体阶段，别用 base 兜底。
3. 除了 base，其余阶段的标签数量应当克制 —— 大多数原则只属于一个阶段。
4. 只输出一行 JSON，不要解释：{"stages":["..."],"primary":"..."}
"""


def load_key():
    try:
        with io.open(CONF, encoding="utf-8") as fh:
            return (json.load(fh).get("deepseek_api_key") or "").strip()
    except Exception:
        return ""


def read_entries():
    out = []
    for name in sorted(os.listdir(SRC)):
        if not re.match(r"^k_\d+\.json$", name):
            continue
        with io.open(os.path.join(SRC, name), encoding="utf-8") as fh:
            out.extend(json.load(fh))
    out.sort(key=lambda e: e["id"])
    return out


def write_entries(entries):
    shards = [entries[i:i + 50] for i in range(0, len(entries), 50)]
    for n, sh in enumerate(shards, 1):
        BK._dump(os.path.join(SRC, "k_%03d.json" % n), sh)
    return len(shards)


def build_user(text, prior=None):
    """只给原则原文，**不透露它现在被标成什么**。

    上一版会把旧标签当「参考」塞进去。问题是旧标签本身就是偏的
    （connect 25%、close 18%），给模型看见等于让它确认偏斜 ——
    重标的意义就没了。要改就盲标。
    """
    return "原则：%s" % text


def parse(raw):
    m = re.search(r"\{.*\}", raw or "", re.S)
    if not m:
        return None
    try:
        obj = json.loads(m.group(0))
    except ValueError:
        return None
    stages = [s for s in (obj.get("stages") or []) if s in BK.STAGES]
    primary = (obj.get("primary") or "").strip()
    if not stages:
        return None
    if primary not in stages:
        primary = stages[0]
    # primary 放到第一位，去重保序
    stages = [primary] + [s for s in stages if s != primary]
    return stages[:3], primary


def _session():
    """每个线程一个 Session。

    单次调用要塞 600 字左右的 system prompt，实测每次 6-7 秒；
    其中握手就占 1-2 秒。复用连接 + 6 路并发能把 163 条压到 3 分钟内。
    Session 不保证线程安全，所以按线程隔离。
    """
    import threading
    import requests
    local = getattr(_session, "_local", None)
    if local is None:
        local = threading.local()
        _session._local = local
    s = getattr(local, "s", None)
    if s is None:
        s = requests.Session()
        s.trust_env = False
        local.s = s
    return s


def call(api_key, system, user, retries=1):
    """单次调用。超时 30 秒、失败重试 1 次。

    重标是「可重跑」的活，不值得为了一条卡 3 分钟：
    早先的版本 timeout=60 + retries=2，API 抖动时 14 条试跑要跑 10 分钟，
    全量 698 条根本等不到结果。
    """
    s = _session()
    for attempt in range(retries + 1):
        try:
            r = s.post("https://api.deepseek.com/chat/completions",
                       headers={"Authorization": "Bearer " + api_key,
                                "Content-Type": "application/json"},
                       json={"model": "deepseek-chat",
                             "messages": [{"role": "system", "content": system},
                                          {"role": "user", "content": user}],
                             "temperature": 0,
                             "max_tokens": 80},
                       timeout=30)
            if r.status_code >= 400:
                raise RuntimeError("HTTP %s %s" % (r.status_code, r.text[:120]))
            return r.json()["choices"][0]["message"]["content"].strip()
        except Exception:
            if attempt >= retries:
                return None
            time.sleep(1.0)
    return None


def probe(api_key):
    """开工前先探一次活。

    API 挂着的时候不该硬跑 —— 会白白烧掉每一条的 60 秒超时，
    还会让「失败率过高」的保护逻辑误触发。
    """
    raw = call(api_key, "只回答一个字。", "回答：好", retries=1)
    return bool(raw)


def call_ollama(system, user, model, retries=1):
    """本地 Ollama 打标。

    为什么要有这条路：DeepSeek 抖动时重标就跑不下去（实测连续 503 超过 40 分钟）。
    本地模型免费、稳定，代价是判断力差一点 —— 所以用 `format: json` 强制结构化，
    并且跑完必须看分布和指标，不对就回滚（备份在 data/backup_k_*）。

    qwen2.5:7b 实测会把一半条目判成 base（base 不投票，等于静默废掉知识票），
    14b 才可用。默认用 14b。
    """
    import requests
    s = requests.Session()
    s.trust_env = False
    payload = {"model": model,
               "messages": [{"role": "system", "content": system},
                            {"role": "user", "content": user}],
               "stream": False, "format": "json", "options": {"temperature": 0}}
    for attempt in range(retries + 1):
        try:
            r = s.post("http://127.0.0.1:11434/api/chat", json=payload, timeout=180)
            if r.status_code >= 400:
                raise RuntimeError("HTTP %s" % r.status_code)
            return (r.json().get("message") or {}).get("content") or ""
        except Exception:
            if attempt >= retries:
                return None
            time.sleep(1.0)
    return None


def probe_ollama(model):
    import requests
    try:
        s = requests.Session()
        s.trust_env = False
        tags = s.get("http://127.0.0.1:11434/api/tags", timeout=5).json()
        names = [t.get("name") for t in tags.get("models") or []]
        return any((n or "").startswith(model.split(":")[0]) for n in names)
    except Exception:
        return False


def read_progress(path):
    """读已标好的条目。

    重标是长任务，API/本机随时可能中断。每标好一条就追加一行，
    重跑时跳过已标的 —— 不然 698 条每次都要从头再来。
    """
    done = {}
    if not os.path.exists(path):
        return done
    with io.open(path, encoding="utf-8") as fh:
        for line in fh:
            try:
                rec = json.loads(line)
            except ValueError:
                continue
            if rec.get("stages"):
                done[rec["id"]] = (rec["stages"], rec["primary"])
    return done


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--limit", type=int, default=0, help="只处理前 N 条（试跑）")
    ap.add_argument("--dry-run", action="store_true", help="只打印，不写文件")
    ap.add_argument("--review", type=int, default=0, help="额外导出 N 条抽查 CSV")
    ap.add_argument("--provider", choices=("deepseek", "ollama"),
                    default="deepseek", help="打标用哪家的模型")
    ap.add_argument("--model", default="qwen2.5:14b",
                    help="仅 --provider ollama 用；本地 qwen 已删除，需自行 ollama pull")
    ap.add_argument("--workers", type=int, default=6)
    args = ap.parse_args()

    api_key = load_key()
    if args.provider == "deepseek":
        if not api_key:
            print("config.local.json 里没有 deepseek_api_key")
            return 1
        if not args.dry_run and not probe(api_key):
            print("DeepSeek 现在不可用（连接失败或 5xx），先不跑。")
            print("本地 qwen 已删除；要改回本地先自行 ollama pull 一个模型")
            print("重标是可续跑的，已标好的不会重标。")
            return 2
    else:
        if not probe_ollama(args.model):
            print("Ollama 里没有 %s，先 ollama pull" % args.model)
            return 2
        print("用本地模型 %s 打标" % args.model)

    progress_path = os.path.join(ROOT, "data", "relabel_progress.jsonl")
    done = read_progress(progress_path)

    entries = read_entries()
    print("读入 %d 条原则" % len(entries))
    if done:
        print("续跑：已有 %d 条标好" % len(done))
    target = [e for e in entries if e["id"] not in done]
    if args.limit:
        target = target[: args.limit]
    print("待标 %d 条" % len(target))

    stage_desc = "\n".join("- %s：%s" % (k, v) for k, v in BK.STAGES.items())
    system = SYS % stage_desc

    before = {e["id"]: e.get("primary") or BK.stage_prior(e.get("scene", ""))[0]
              for e in entries}
    changed = failed = 0
    t0 = time.time()
    results = dict(done)

    def work(e):
        user = build_user(e["text"])
        # 解析失败也要重试：模型偶尔会多写一句话，把 JSON 包起来。
        # 只重试 HTTP 错误的话，这类「返回了但格式不对」会被当成失败直接沿用先验。
        for _ in range(3):
            raw = (call(api_key, system, user) if args.provider == "deepseek"
               else call_ollama(system, user, args.model))
            got = parse(raw) if raw else None
            if got:
                return e, got
        return e, None

    from concurrent.futures import ThreadPoolExecutor, as_completed
    os.makedirs(os.path.dirname(progress_path), exist_ok=True)
    with io.open(progress_path, "a", encoding="utf-8") as prog, \
            ThreadPoolExecutor(max_workers=max(1, args.workers)) as pool:
        futures = [pool.submit(work, e) for e in target]
        for i, fut in enumerate(as_completed(futures), 1):
            e, got = fut.result()
            if not got:
                failed += 1
                print("  [%3d/%d] %s 失败" % (i, len(target), e["id"]))
                continue
            stages, primary = got
            results[e["id"]] = (stages, primary)
            prog.write(json.dumps({"id": e["id"], "stages": stages,
                                   "primary": primary}, ensure_ascii=False) + "\n")
            prog.flush()
            if primary != before[e["id"]]:
                changed += 1
            if args.dry_run or args.limit:
                old = before[e["id"]]
                mark = "  " if primary == old else "→ "
                print("  [%3d/%d] %s %s %-9s %s" % (
                    i, len(target), e["id"], mark, primary, e["text"][:34]))
            elif i % 20 == 0:
                print("  %d/%d…" % (i, len(target)))

    print("\n用时 %.1fs | 主标签改变 %d | 失败 %d" % (
        time.time() - t0, changed, failed))

    if args.limit or args.dry_run:
        print("\n试跑模式，未写文件。")
        dist = Counter(v[1] for v in results.values())
        print("本次主标签分布:", dict(dist.most_common()))
        return 0

    # 失败率过高就别写：半套标签比不标更糟（新旧口径混在一起，
    # 分不清哪些是偏的）。标好的已经在进度文件里，续跑会接着用。
    if target and failed > 0.2 * len(target):
        print("\n失败率 %.0f%% 过高，不写回。已成功的 %d 条已存进度，重跑会续。"
              % (100.0 * failed / len(target), len(target) - failed))
        return 3

    # 写回
    before_map = {e["id"]: e.get("primary") for e in entries}
    changed_rows = []
    for e in entries:
        if e["id"] not in results:
            continue
        stages, primary = results[e["id"]]
        if primary != before_map.get(e["id"]):
            changed_rows.append((e["id"], before_map.get(e["id"]), primary, e["text"]))
        e["stages"] = stages
        e["primary"] = primary
        e["scene"] = BK.STAGE_TO_SCENE.get(primary, e.get("scene") or "online")
    n = write_entries(entries)
    print("已写回 %d 片" % n)

    # 重建索引元数据与汇总
    import subprocess
    for script in ("build_knowledge.py", "build_k_index.py"):
        print("\n→ %s" % script)
        subprocess.run([sys.executable, "-X", "utf8",
                        os.path.join(HERE, script)], check=False)

    dist = Counter(e["primary"] for e in entries)
    print("\n主标签分布:")
    for s in BK.STAGES:
        print("  %-9s %3d  %5.1f%%" % (s, dist[s], 100.0 * dist[s] / len(entries)))
    multi = sum(1 for e in entries if len(e["stages"]) > 1)
    print("多标签 %d 条（%.0f%%）" % (multi, 100.0 * multi / len(entries)))

    # 迁移矩阵：谁被改成了谁，一目了然
    trans = Counter((b or "?", p) for _, b, p, _ in changed_rows)
    print("\n主标签改动 top 10（旧 → 新）:")
    for (b, p), v in trans.most_common(10):
        print("  %-9s → %-9s %3d" % (b, p, v))

    path = os.path.abspath(os.path.join(HERE, "..", "experiments",
                                        "relabel_changes.csv"))
    with io.open(path, "w", encoding="utf-8", newline="\n") as fh:
        fh.write("id,old,new,text\n")
        for eid, old, new, text in changed_rows:
            fh.write('%s,%s,%s,"%s"\n' % (eid, old, new, text.replace('"', '""')))
    print("改动明细: %s（%d 条）" % (path, len(changed_rows)))

    if args.review:
        path = os.path.join(HERE, "..", "experiments", "relabel_review.csv")
        path = os.path.abspath(path)
        random.seed(20261103)
        sample = random.sample(entries, min(args.review, len(entries)))
        lines = ["id,primary,stages,text,合理吗(1/0)"]
        for e in sample:
            safe = e["text"].replace('"', '""')
            lines.append('%s,%s,"%s","%s",' % (
                e["id"], e["primary"], "|".join(e["stages"]), safe))
        with io.open(path, "w", encoding="utf-8", newline="\n") as fh:
            fh.write("\n".join(lines) + "\n")
        print("\n抽查表:", path)
    return 0


if __name__ == "__main__":
    sys.exit(main())
