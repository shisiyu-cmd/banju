# -*- coding: utf-8 -*-
"""按 stage 分桶遍历课程语料，把 K 层从 163 条扩到约 700 条。

为什么不是「再跑一遍 distill_methodology.py」
------------------------------------------------
老脚本是 query-driven：8 个场景 × 3 个概括性问句 × 每题 6 段 = 读了 **144 段**，
占 10,580 段的 **1.4%**。拿概括性问句去检索，命中的必然是概述性段落，
所以出来的 163 条全是「连续索取信息会让对方有压力」这种正确但没法执行的话。
而且它一句话里要概括 8 段原文，只能抽共性 —— 动作被抽没了。

这里改成 corpus-driven：
1. 按语料自带的 `stages` 标签分桶，直接遍历 chunk，不再用问句抽样
2. 一条只写一个动作，必须落进「当…时，做…」
3. 每个 chunk 只读一次，多阶段标签自动继承（不重复读）

安全线（这三条比产量重要）
--------------------------
- BANNED_TERMS：出现课程专有名词就丢
- **原文重叠检测**：和它来源的那段 chunk 有 10 字以上连续重叠就丢
  （细粒度提炼最容易犯的错就是把人话改成书面语，看起来像原创）
- 长度 12–60 字；带数字的具体细节丢掉（「三秒内」「一米」）

用法
----
    python tools/expand_k.py --dry-run          # 只选桶、不调用模型
    python tools/expand_k.py --target-total 700 # 正式跑，可中断重跑
"""

from __future__ import annotations

import argparse
import ast
import io
import json
import math
import os
import re
import sys
import time
from collections import Counter, defaultdict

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
CHUNKS = r"%USERPROFILE%\Desktop\智能回复体\bot\data\index_unified\chunks.json"
PROGRESS = os.path.join(ROOT, "data", "expand_progress.jsonl")

# 每个阶段分多少条（加到现有 163 之上，合计约 700）
ALLOC = {
    "base": 90, "offline": 90, "approach": 85, "online": 80, "td": 45,
    "connect": 35, "close": 35, "longterm": 30, "conflict": 25, "recover": 20,
}

# 分桶优先级：越具体越先挑，避免 base 把好料全吃掉
BUCKET_ORDER = ["recover", "conflict", "longterm", "close", "td",
                "connect", "approach", "offline", "online", "base"]

BATCH = 6            # 一次喂几段原文
ASK_PER_BATCH = 9    # 一次要几条（实际会少一些）
WORKERS = 6

SYS = """你在从一段口播课程的文字里提炼**可执行的动作原则**。

对每一段原文，提炼出可以独立使用、能直接指导下一次操作的条目。

硬要求：
1. 每条只写**一个动作**，必须能填进这个句式：当【什么情况】时，做【什么动作】。
2. 20-38 字。不要写解释、不要写原因、不要写「因为」。
3. 去掉课程术语、人名、具体案例、地点、数字（如「三秒」「一米」「三板斧」）。
4. 抽象成通用表述，但**保留可执行的动作**——不要抽象成「要自信」这种空话。
5. 不要和下面给出的「已有条目」重复或近义改写。
6. 一段原文可能只够提炼 1 条，也可能 3 条；宁少不要凑。

输出严格 JSON 数组，不要任何解释文字：
[{"text":"当…时，…","stages":["online"]}]

stages 从这 10 个里选 1-2 个：approach connect online offline td close
longterm conflict recover base。优先给具体阶段，只有真正贯穿全程才给 base。

已有条目（不要重复）：
%s"""


# ------------------------------------------------------------------ 语料
def stages_of(x):
    s = x.get("stages")
    if isinstance(s, str):
        try:
            s = ast.literal_eval(s)
        except Exception:
            s = []
    return [t for t in (s or []) if t in BK.STAGES]


def load_chunks():
    with io.open(CHUNKS, encoding="utf-8") as fh:
        raw = json.load(fh)
    out = []
    for x in raw:
        text = (x.get("text") or "").strip()
        st = stages_of(x)
        if not text or not st:
            continue
        out.append({"id": x.get("id"), "text": text, "stages": st,
                    "module": x.get("module") or "", "chapter": x.get("chapter") or ""})
    return out


def select_buckets(chunks, alloc, overgenerate=1.35):
    """按优先级给每个 stage 挑还没用过、且包含该 stage 的 chunk。

    一个 chunk 只会进一个桶：多标签由提炼结果自己携带，不需要读两遍。

    **排序要按「阶段纯度」**：一个 chunk 的 stage 标签越多，它越泛。
    试跑时按文件顺序挑，recover 桶挑回来的全是 approach+recover 的泛段落，
    结果提炼出「对视要自然」这种东西，还全被贴上了 recover 标签。
    所以同一桶内先挑标签少的（更聚焦），标签数相同再挑长的（信息多）。
    """
    used = set()
    buckets = {}
    for stage in BUCKET_ORDER:
        target = alloc.get(stage, 0)
        need_chunks = max(6, int(math.ceil(target * overgenerate)))
        cands = [(i, c) for i, c in enumerate(chunks)
                 if i not in used and stage in c["stages"]]
        cands.sort(key=lambda ic: (len(ic[1]["stages"]), -len(ic[1]["text"])))
        picked = []
        for i, c in cands[:need_chunks]:
            picked.append(c)
            used.add(i)
        buckets[stage] = picked
    return buckets


def batches(bucket_chunks, size=BATCH):
    return [bucket_chunks[i:i + size] for i in range(0, len(bucket_chunks), size)]


# ------------------------------------------------------------------ 校验
BANNED = BK.__dict__.get("BANNED_TERMS") or [
    "三板斧", "废物测试", "废测", "进挪", "展示面", "得吃", "收号",
    "迷男", "PUA", "打压", "推拉", "框架", "alpha", "课程里", "老师说",
    "视频里", "片段里", "这一节", "那节课",
]
DIGIT = re.compile(r"\d")

# 越界措辞的黑名单。**这是粗网，不是保证。**
#
# 为什么要有：语料里确实存在「被拒绝后继续争取」「保持厚脸皮」「转账换关系」
# 这类内容，它们是课程的一部分，但和产品写在契约里的红线直接冲突
# （见 references/personal.md：对方明确拒绝后应尊重界限）。
# 提炼把它们原样带出来过 —— 实测第一轮 29 条里就出现「保持厚脸皮持续表达意愿，
# 不中途放弃」，正好是契约禁止的那件事。
#
# 语义级冲突靠这张表拦不住，所以每轮还要人工过一遍 review CSV。
REJECT = [
    "厚脸皮", "持续表达", "反复争取", "继续争取", "死缠", "不中途放弃",
    "不断纠缠", "追到同意",
    "转账", "包养", "以身体交换", "用钱换",
    "未成年", "灌醉", "下药", "偷拍",
]


def overlap_with_source(text, sources, n=10):
    """条目和来源原文有没有 n 字以上的连续重叠。

    这是防「把人话改成书面语就当原创」的硬闸门。
    """
    for s in sources:
        for i in range(0, max(1, len(s) - n + 1)):
            if s[i:i + n] in text:
                return s[i:i + n]
    return None


def validate(text, sources, stages):
    t = (text or "").strip()
    if not (12 <= len(t) <= 60):
        return "长度"
    low = t.lower()
    for w in BANNED:
        if w.lower() in low:
            return "课程术语:%s" % w
    for w in REJECT:
        if w in t:
            return "越界措辞:%s" % w
    if DIGIT.search(t):
        return "含数字"
    for bad in ("老师", "课程", "视频", "原文", "章节"):
        if bad in t:
            return "元叙述"
    hit = overlap_with_source(t, sources)
    if hit:
        return "原文重叠:%s" % hit
    if not stages:
        return "无阶段"
    return None


# ------------------------------------------------------------------ 模型
def _session():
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


def api_key():
    with io.open(CONF, encoding="utf-8") as fh:
        return (json.load(fh).get("deepseek_api_key") or "").strip()


def call(system, user, retries=2):
    s = _session()
    for attempt in range(retries + 1):
        try:
            r = s.post("https://api.deepseek.com/chat/completions",
                       headers={"Authorization": "Bearer " + api_key(),
                                "Content-Type": "application/json"},
                       json={"model": "deepseek-chat",
                             "messages": [{"role": "system", "content": system},
                                          {"role": "user", "content": user}],
                             "temperature": 0.6,
                             "max_tokens": 900},
                       timeout=90)
            if r.status_code >= 400:
                raise RuntimeError("HTTP %s %s" % (r.status_code, r.text[:100]))
            return r.json()["choices"][0]["message"]["content"]
        except Exception:
            if attempt >= retries:
                return None
            time.sleep(2 * (attempt + 1))
    return None


def parse(raw):
    if not raw:
        return []
    i, j = raw.find("["), raw.rfind("]")
    if i < 0 or j <= i:
        return []
    try:
        arr = json.loads(raw[i:j + 1])
    except ValueError:
        return []
    out = []
    for x in arr if isinstance(arr, list) else []:
        if not isinstance(x, dict):
            continue
        text = (x.get("text") or "").strip()
        stages = [s for s in (x.get("stages") or []) if s in BK.STAGES]
        if text:
            out.append((text, stages))
    return out


# ------------------------------------------------------------------ 去重
def embed(texts):
    import requests
    s = requests.Session()
    s.trust_env = False
    out = []
    for t in texts:
        r = s.post("http://127.0.0.1:11434/api/embed",
                   json={"model": "bge-m3", "input": [t]}, timeout=60)
        r.raise_for_status()
        v = r.json()["embeddings"][0]
        n = math.sqrt(sum(x * x for x in v)) or 1.0
        out.append([x / n for x in v])
    return out


def dedupe(cands, existing, threshold=0.90):
    """和已有条目、以及候选之间去重。返回保留的候选。

    为什么用 embedding 而不是字面比对：模型很容易把「当对方冷淡时不要追问」
    和「她不热络的时候别继续发消息」写成两条，字面差很远，意思一模一样。
    """
    if not cands:
        return []
    vecs = embed([c[0] for c in cands] + [e["text"] for e in existing])
    n = len(cands)
    keep, kept_vecs = [], []
    for i, (text, stages) in enumerate(cands):
        v = vecs[i]
        dup = any(sum(a * b for a, b in zip(v, ev)) >= threshold
                  for ev in vecs[n:])
        if not dup:
            dup = any(sum(a * b for a, b in zip(v, kv)) >= threshold
                      for kv in kept_vecs)
        if not dup:
            keep.append((text, stages))
            kept_vecs.append(v)
    return keep


# ------------------------------------------------------------------ 主流程
def load_existing():
    out = []
    for name in sorted(os.listdir(SRC)):
        if re.match(r"^k_\d+\.json$", name):
            with io.open(os.path.join(SRC, name), encoding="utf-8") as fh:
                out.extend(json.load(fh))
    out.sort(key=lambda e: e["id"])
    return out


def write_all(entries):
    shards = [entries[i:i + 50] for i in range(0, len(entries), 50)]
    for n, sh in enumerate(shards, 1):
        BK._dump(os.path.join(SRC, "k_%03d.json" % n), sh)
    return len(shards)


def write_review(entries):
    """把扩充出来的条目导成 CSV，给人工过一遍。

    自动校验只能拦「明确的错」（长度、术语、原文重叠、越界措辞），
    拦不住「语义上和红线冲突但措辞干净」的条目。这一列留给人填。
    """
    added = [e for e in entries if int(e["id"][1:]) > 163]
    if not added:
        return None
    path = os.path.join(ROOT, "experiments", "expand_review.csv")
    lines = ["id,primary,stages,text,保留吗(1/0),备注"]
    for e in added:
        safe = e["text"].replace('"', '""')
        lines.append('%s,%s,"%s","%s",,' % (
            e["id"], e.get("primary") or "", "|".join(e.get("stages") or []), safe))
    with io.open(path, "w", encoding="utf-8", newline="\n") as fh:
        fh.write("\n".join(lines) + "\n")
    return path, len(added)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--target-total", type=int, default=700)
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--overgenerate", type=float, default=1.35,
                    help="多生成多少倍，抵消校验和去重的损耗")
    ap.add_argument("--max-batches", type=int, default=0,
                    help="只跑前 N 批（试质量用；进度会写进 progress，正式跑会接着来）")
    ap.add_argument("--recheck", action="store_true",
                    help="不调模型，只用当前规则复查已扩充的条目并剔除违规项")
    ap.add_argument("--review", action="store_true",
                    help="把扩充出来的条目导出成 CSV，供人工过一遍")
    ap.add_argument("--retry-rounds", type=int, default=1,
                    help="空转重试轮数。API 抖动时设大一点，它会一直续跑")
    ap.add_argument("--retry-wait", type=int, default=60,
                    help="两轮之间等多久（秒）")
    ap.add_argument("--no-rebuild", action="store_true",
                    help="写完不重建索引（默认会重建）")
    args = ap.parse_args()

    existing = load_existing()

    if args.recheck:
        base = [e for e in existing if int(e["id"][1:]) <= 163]
        added = [e for e in existing if int(e["id"][1:]) > 163]
        kept, dropped = [], []
        for e in added:
            why = validate(e["text"], [], e.get("stages") or [])
            (dropped if why else kept).append((e, why))
        print("复查新增 %d 条：保留 %d，剔除 %d" % (len(added), len(kept), len(dropped)))
        for e, why in dropped:
            print("  剔除 %s [%s] %s" % (e["id"], why, e["text"][:40]))
        entries = base + [e for e, _ in kept]
        n = write_all(entries)
        print("写回 %d 条 / %d 片" % (len(entries), n))
        if args.review:
            got = write_review(entries)
            if got:
                print("抽查表:", got[0], "(%d 条)" % got[1])
        return 0

    need = max(0, args.target_total - len(existing))
    print("现有 %d 条，目标 %d 条，需新增约 %d 条" % (
        len(existing), args.target_total, need))
    if need <= 0:
        print("已达标，不用扩。")
        return 0

    scale = need / float(sum(ALLOC.values()))
    alloc = {k: max(3, int(round(v * scale))) for k, v in ALLOC.items()}
    print("分桶配额:", alloc)

    chunks = load_chunks()
    buckets = select_buckets(chunks, alloc)
    total_batches = 0
    for st in BUCKET_ORDER:
        b = batches(buckets[st])
        total_batches += len(b)
        print("  %-9s 选中 %4d 段 → %3d 批" % (st, len(buckets[st]), len(b)))
    print("合计 %d 批（每批 %d 段，要 %d 条）" % (total_batches, BATCH, ASK_PER_BATCH))

    if args.dry_run:
        sample = buckets["offline"][:3]
        for c in sample:
            print("\n  样例 chunk [%s]: %s" % (c["stages"], c["text"][:60]))
        print("\n试跑模式，未调用模型。")
        return 0

    os.makedirs(os.path.dirname(PROGRESS), exist_ok=True)
    done = set()
    cands = []
    if os.path.exists(PROGRESS):
        with io.open(PROGRESS, encoding="utf-8") as fh:
            for line in fh:
                try:
                    rec = json.loads(line)
                except ValueError:
                    continue
                # 空批次不进 done：API 抖动时那批会被写成 items=[]，
                # 要是算作「已完成」，这次失败就永久丢掉了，续跑也不会补。
                if rec.get("items"):
                    done.add(rec["key"])
                    cands.extend((x["text"], x["stages"]) for x in rec["items"])
        print("续跑：已完成 %d 批，已有候选 %d 条" % (len(done), len(cands)))

    # 已有条目的简述，喂给模型防重复（只给 40 条，别把 prompt 撑爆）
    digest = "\n".join("- " + e["text"] for e in existing[-40:])
    system = SYS % digest

    def pending():
        out = []
        for st in BUCKET_ORDER:
            for bi, batch in enumerate(batches(buckets[st])):
                key = "%s-%03d" % (st, bi)
                if key not in done:
                    out.append((key, st, batch))
        return out

    tasks = pending()
    print("待处理 %d 批" % len(tasks))
    if args.max_batches:
        tasks = tasks[: args.max_batches]
        print("  只跑前 %d 批（试质量）" % len(tasks))
    if not tasks and not cands:
        return 0

    def work(task):
        key, st, batch = task
        body = "\n\n".join("【原文%d】%s" % (i + 1, c["text"][:600])
                           for i, c in enumerate(batch))
        # 不在 prompt 里说「这批属于哪个阶段」。
        # 试跑时这么干过：桶的标签会锚定模型，把「对视要自然」也标成 recover，
        # 而 recover 只是采样用的桶，不是这批原文的真实阶段。
        # 阶段由模型自己判断，桶只负责采样配额。
        user = "%s\n\n请提炼。" % body
        raw = call(system, user)
        items = []
        sources = [c["text"] for c in batch]
        batch_stages = set()
        for c in batch:
            batch_stages.update(c["stages"])
        for text, stages in parse(raw):
            # 模型没给阶段时才用桶兜底（正常情况不该发生）
            if not stages:
                stages = [st] + [s for s in sorted(batch_stages)
                                 if s != st and s != "base"][:1]
            stages = stages[:2]
            why = validate(text, sources, stages)
            if why:
                continue
            items.append({"text": text, "stages": stages, "primary": stages[0],
                          "src": [c["id"] for c in batch]})
        return key, items

    from concurrent.futures import ThreadPoolExecutor, as_completed
    t0 = time.time()

    def run_round(round_tasks):
        """跑一批任务，返回本轮新增候选数。"""
        n = 0
        with ThreadPoolExecutor(max_workers=WORKERS) as pool:
            futures = [pool.submit(work, t) for t in round_tasks]
            with io.open(PROGRESS, "a", encoding="utf-8") as prog:
                for i, fut in enumerate(as_completed(futures), 1):
                    try:
                        key, items = fut.result()
                    except Exception as exc:
                        print("  批次异常: %s" % exc)
                        continue
                    prog.write(json.dumps({"key": key, "items": items},
                                          ensure_ascii=False) + "\n")
                    prog.flush()
                    if items:
                        done.add(key)
                        cands.extend((x["text"], x["stages"]) for x in items)
                        n += len(items)
                    if i % 10 == 0:
                        print("  %d/%d 批，本轮 %d 条" % (i, len(round_tasks), n))
        return n

    rounds = max(1, args.retry_rounds)
    for rnd in range(1, rounds + 1):
        if not tasks:
            break
        print("\n第 %d/%d 轮，%d 批" % (rnd, rounds, len(tasks)))
        got = run_round(tasks)
        print("  本轮 +%d 条，累计候选 %d 条" % (got, len(cands)))
        tasks = pending()
        if args.max_batches:
            break
        if not tasks:
            break
        if got == 0 and rnd < rounds:
            print("  本轮颗粒无收（大概率是 API 不可用），等 %d 秒再试"
                  % args.retry_wait)
            time.sleep(args.retry_wait)

    print("\n生成 %d 条候选，用时 %.0fs" % (len(cands), time.time() - t0))

    # 去重（对已有 + 候选之间）
    print("去重中（embedding 相似度 > 0.90 视为重复）…")
    seen = set()
    uniq = []
    for text, stages in cands:
        if text in seen:
            continue
        seen.add(text)
        uniq.append((text, stages))
    keep = dedupe(uniq, existing)

    # 落盘前**再校验一次**，不能只信生成时那一遍。
    # 进度文件是跨次追加的：早先几批是在 REJECT 名单还不存在时生成的，
    # 续跑时它们会被原样读回 cands，于是越界措辞绕过校验进了库
    # （实测：K0193「转账」、K0194「厚脸皮」就是这么漏进去的）。
    before = len(keep)
    clean = []
    import value_policy as VP
    for text, stages in keep:
        if validate(text, [], stages):
            continue
        # 价值观策略（C 类狩猎式 / E 类引流营销）也在这里执行。
        # 只用第一层措辞黑名单：点名删除的条目是已有数据的 id，新条目还没有 id。
        if VP.STRICT_DENY.search(text):
            continue
        clean.append((text, stages))
    keep = clean
    print("落盘前复查：%d → %d 条（丢掉 %d）" % (before, len(keep), before - len(keep)))
    print("去重后 %d 条（丢 %d）" % (len(keep), len(uniq) - len(keep)))

    keep = keep[:need]
    nxt = max(int(e["id"][1:]) for e in existing) + 1
    added = []
    for i, (text, stages) in enumerate(keep):
        eid = "K%04d" % (nxt + i)
        added.append({"id": eid, "text": text, "stages": stages,
                      "primary": stages[0] if stages else "base",
                      "scene": BK.STAGE_TO_SCENE.get(stages[0] if stages else "base",
                                                     "online")})
    entries = existing + added
    n = write_all(entries)
    print("写入 %d 条 / %d 片（新增 %d）" % (len(entries), n, len(added)))

    dist = Counter(e["primary"] for e in entries)
    print("\n新分布:")
    for s in BK.STAGES:
        print("  %-9s %3d" % (s, dist[s]))

    # 写完必须重建索引，否则新条目检索不到（索引里还是旧的条数，
    # fusion_knowledge 会报「索引与原则条数不一致」，检索退化成只覆盖老条目）。
    if not args.no_rebuild:
        import subprocess
        for script in ("build_knowledge.py", "build_k_index.py"):
            print("\n→ %s" % script)
            subprocess.run([sys.executable, "-X", "utf8",
                            os.path.join(HERE, script)], check=False)

    if args.review:
        got = write_review(entries)
        if got:
            print("\n抽查表: %s（%d 条，最后一列留给人工填）" % got)
    return 0


if __name__ == "__main__":
    sys.exit(main())
