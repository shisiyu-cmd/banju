#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Distill, validate, deduplicate, and ingest Markdown notes into the K-layer."""

from __future__ import annotations

import argparse
import glob
import io
import json
import os
import re
import subprocess
import sys
import time
import urllib.request
from collections import Counter
from concurrent.futures import ThreadPoolExecutor, as_completed

import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
sys.path.insert(0, HERE)

import build_knowledge as BK  # noqa: E402
import expand_k as EK  # noqa: E402
import value_policy as VP  # noqa: E402

K_DIR = BK.SRC
K_NPZ = os.path.join(ROOT, "data", "k_index.npz")
WRANGLER_CFG = os.path.join(ROOT, ".wrangler-cfg", ".wrangler", "config", "default.toml")
CF_ACCOUNT_ID = os.environ.get("CLOUDFLARE_ACCOUNT_ID", "YOUR_CLOUDFLARE_ACCOUNT_ID")
RELAY_URL = "https://banju-relay.example.workers.dev/api/relay"
NODE_BIN = os.environ.get(
    "MRW_NODE",
    r"%USERPROFILE%\AppData\Local\Doubao\User Data\sandbox_runtime\bases\fa694f517e5995233c80a9a8db5212c2\node\node.exe",
)
CACHE_PATH = os.path.join(ROOT, ".tmp", "ingest_md_deep_cache.jsonl")
SUMMARY_PATH = os.path.join(ROOT, ".tmp", "ingest_deep_summary.txt")

META_WORDS = ("老师", "课程", "视频", "原文", "章节", "博主", "直播间", "频道", "主播", "视频号")
ENG_ABBR = re.compile(r"\b(?:SOI|IOI|NPC|PUA|ROI|ASD|alpha|beta|high\s*value)\b", re.I)
PRIORITY_ORDER = [
    "recover", "conflict", "close", "connect", "longterm",
    "approach", "online", "offline", "td", "base",
]
ALLOWED_BASE_SCENES = ("attract", "test", "emotion", "online", "date", "opening")

SYS_PROMPT = """你是社交方法论知识库资深提炼员。请对给定长篇笔记做**深度穷尽式提炼**，拆解出 14 到 22 条互不重复、颗粒度足够细、直接可执行的 K 层原则。

覆盖要求（必须全面吃透全文五个部分，不能只摘总览）：
1. 核心方法论总览中的每一条底层逻辑与心态校准；
2. 关键概念深度拆解里的具体信号识别、心理机制、语气差异（如试探乞求 vs 笃定引导）与操作界限；
3. 实战阶段推进 / 对话案例复盘里的分步应对（如初次推辞、二次拒绝、敏感试探、转场台阶、延迟回复等具体微场景）；
4. 常见误区对照表里的「典型错误表现 -> 客观校准方向」逐条转化为可执行原则；
5. 复盘自检清单中未重复覆盖的关键维度。

严格格式与红线：
1. 每条必须是纯中文一句可执行原则，句式优先「当【具体情景/对手反应/常见误区】时，【具体做法与边界】」，长度 18 到 56 个汉字。
2. 禁止出现任何阿拉伯数字（0-9）、英文缩写（如 SOI/IOI/NPC/PUA/ROI/ASD/alpha/beta/high value）、课程术语（如 三板斧/废物测试/废测/进挪/展示面/打压/推拉/框架/得吃/收号）。
3. 禁止元叙述（老师/课程/视频/原文/章节/博主/直播间/频道/主播），禁止把人当「目标/资源/选项」或出现「蹲守/引流/粉丝量/转账/包养/死缠」等越界表述。
4. 只输出严格 JSON 数组，不要任何解释、编号或 Markdown：
[{"text":"当……时，……","stages":["online"],"scene":"online"}]
5. stages 从以下 10 个选 1-2 个（优先选具体阶段，只有真正跨阶段底层心态才选 base）：
approach(搭讪接近), connect(建立联系), online(线上聊天), offline(线下见面), td(亲密升级), close(收尾道别), longterm(长期关系), conflict(冲突处理), recover(挽回修复), base(通用原则)。
6. scene 从以下 8 个选 1 个：opening, online, attract, date, test, emotion, close, boundary。"""


def get_relay_token() -> str:
    env = dict(os.environ)
    env["XDG_CONFIG_HOME"] = os.path.join(ROOT, ".wrangler-cfg")
    env["CLOUDFLARE_ACCOUNT_ID"] = CF_ACCOUNT_ID
    out = subprocess.check_output(
        [
            NODE_BIN,
            os.path.join(ROOT, "node_modules", "wrangler", "bin", "wrangler.js"),
            "d1", "execute", "banju", "--remote", "-c", "deploy/worker/wrangler.toml",
            "--json", "--command", "SELECT token FROM users WHERE name='qa-eval-eec14e' LIMIT 1;",
        ],
        cwd=ROOT, env=env, text=True, encoding="utf-8",
    )
    return str(json.loads(out)[0]["results"][0]["token"])


def get_cf_oauth() -> str:
    cfg = io.open(WRANGLER_CFG, encoding="utf-8").read()
    m = re.search(r'oauth_token\s*=\s*"([^"]+)"', cfg)
    if not m:
        raise RuntimeError("Missing oauth_token in .wrangler-cfg")
    return m.group(1)


def _parse_json_items(raw: str) -> list[dict]:
    i, j = raw.find("["), raw.rfind("]")
    if i >= 0 and j > i:
        try:
            arr = json.loads(raw[i:j + 1])
            return [x for x in arr if isinstance(x, dict)]
        except Exception:
            pass
    # Salvage complete JSON objects if response was truncated near max_tokens
    items: list[dict] = []
    decoder = json.JSONDecoder()
    pos = max(0, i)
    while pos < len(raw):
        idx = raw.find("{", pos)
        if idx < 0:
            break
        try:
            obj, end = decoder.raw_decode(raw, idx)
            if isinstance(obj, dict):
                items.append(obj)
            pos = end
        except Exception:
            pos = idx + 1
    return items


def call_relay(relay_tok: str, name: str, md_text: str) -> list[dict]:
    user_msg = f"文件名：{name}\n\n请深度提炼 14 到 22 条互不重复的原则（覆盖五个全部章节）：\n{md_text[:8000]}"
    payload = {
        "model": "deepseek-v4.1-flash",
        "temperature": 0.3,
        "max_tokens": 3600,
        "thinking": {"type": "disabled"},
        "messages": [
            {"role": "system", "content": SYS_PROMPT},
            {"role": "user", "content": user_msg},
        ],
    }
    best: list[dict] = []
    for attempt in range(3):
        headers = {
            "Content-Type": "application/json",
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36",
            "x-banju-token": relay_tok,
            "x-banju-round": f"ingest-deep-{abs(hash(name)) % 1000000}-{attempt}-{int(time.time())}",
        }
        try:
            req = urllib.request.Request(
                RELAY_URL, data=json.dumps(payload).encode("utf-8"), headers=headers, method="POST"
            )
            with urllib.request.urlopen(req, timeout=90) as r:
                raw = json.loads(r.read().decode("utf-8"))["choices"][0]["message"]["content"]
            parsed = _parse_json_items(raw)
            if len(parsed) > len(best):
                best = parsed
            if len(best) >= 6:
                return best
        except Exception:
            pass
        time.sleep(1.5 * (attempt + 1))
    return best


def validate_entry(raw: dict, drops: Counter) -> dict | None:
    text = re.sub(r"\s+", "", str(raw.get("text") or "").strip())
    if not (12 <= len(text) <= 60):
        drops["length"] += 1
        return None
    if re.search(r"\d", text):
        drops["digit"] += 1
        return None
    if ENG_ABBR.search(text):
        drops["eng_abbr"] += 1
        return None
    low = text.lower()
    if any(w.lower() in low for w in EK.BANNED):
        drops["banned_term"] += 1
        return None
    if any(w in text for w in EK.REJECT):
        drops["reject_redline"] += 1
        return None
    if any(w in text for w in META_WORDS):
        drops["meta_word"] += 1
        return None
    if VP.reason({"id": "NEW", "text": text}) is not None:
        drops["value_policy"] += 1
        return None
    stages = [s for s in (raw.get("stages") or []) if s in BK.STAGES][:3]
    if not stages:
        drops["no_stage"] += 1
        return None
    primary = stages[0]
    if primary != "base":
        scene = BK.STAGE_TO_SCENE.get(primary, "online")
    else:
        cand_scene = str(raw.get("scene") or "attract")
        scene = cand_scene if cand_scene in ALLOWED_BASE_SCENES else "attract"
    if scene not in BK.SCENES:
        scene = "online"
    return {"text": text, "stages": stages, "primary": primary, "scene": scene}


def embed_bge_m3(texts: list[str], cf_tok: str) -> np.ndarray:
    parts = []
    total_batches = (len(texts) + 39) // 40
    for bi, i in enumerate(range(0, len(texts), 40), 1):
        batch = texts[i:i + 40]
        data = None
        for attempt in range(3):
            try:
                req = urllib.request.Request(
                    f"https://api.cloudflare.com/client/v4/accounts/{CF_ACCOUNT_ID}/ai/run/@cf/baai/bge-m3",
                    data=json.dumps({"text": batch}).encode("utf-8"),
                    headers={"Authorization": f"Bearer {cf_tok}", "Content-Type": "application/json"},
                    method="POST",
                )
                with urllib.request.urlopen(req, timeout=30) as r:
                    data = json.loads(r.read().decode("utf-8"))["result"]["data"]
                break
            except Exception as e:
                print(f"  embed batch {bi}/{total_batches} retry {attempt+1}: {e}", flush=True)
                if attempt == 2:
                    raise
                time.sleep(1.5 * (2 ** attempt))
        if bi == 1 or bi % 5 == 0 or bi == total_batches:
            print(f"  embedded batch {bi}/{total_batches} ({i + len(batch)}/{len(texts)})", flush=True)
        parts.append(np.asarray(data, dtype=np.float32))
    arr = np.vstack(parts)
    norms = np.linalg.norm(arr, axis=1, keepdims=True)
    return arr / np.where(norms == 0, 1.0, norms)


def load_existing_k() -> list[dict]:
    entries = []
    for f in sorted(glob.glob(os.path.join(K_DIR, "k_*.json"))):
        entries.extend(json.load(io.open(f, encoding="utf-8")))
    entries.sort(key=lambda e: int(str(e["id"]).lstrip("K")))
    return entries


def write_shards(all_entries: list[dict]) -> None:
    for f in glob.glob(os.path.join(K_DIR, "k_*.json")):
        os.remove(f)
    shards_meta = []
    for idx in range(0, len(all_entries), 50):
        chunk = all_entries[idx:idx + 50]
        fname = f"k_{idx // 50 + 1:03d}.json"
        io.open(os.path.join(K_DIR, fname), "w", encoding="utf-8", newline="\n").write(
            json.dumps(chunk, ensure_ascii=False, indent=1) + "\n"
        )
        shards_meta.append({"file": fname, "count": len(chunk), "range": [chunk[0]["id"], chunk[-1]["id"]]})

    by_stage = Counter(e["primary"] for e in all_entries)
    by_scene = Counter(e["scene"] for e in all_entries)
    index_obj = {
        "total": len(all_entries),
        "taxonomy": "corpus-stages",
        "stages": dict(BK.STAGES),
        "scenes": dict(BK.SCENES),
        "scene_to_stages": dict(BK.SCENE_TO_STAGES),
        "stage_to_scene": dict(BK.STAGE_TO_SCENE),
        "by_stage": dict(by_stage),
        "by_scene": dict(by_scene),
        "shards": shards_meta,
    }
    io.open(os.path.join(K_DIR, "index.json"), "w", encoding="utf-8", newline="\n").write(
        json.dumps(index_obj, ensure_ascii=False, indent=1) + "\n"
    )


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--source", required=True)
    ap.add_argument("--max-new", type=int, default=3000)
    ap.add_argument("--dup-old", type=float, default=0.86)
    ap.add_argument("--dup-new", type=float, default=0.87)
    args = ap.parse_args()

    os.makedirs(os.path.join(ROOT, ".tmp"), exist_ok=True)
    files = sorted(glob.glob(os.path.join(args.source, "*.md")))
    if not files:
        sys.exit(f"No .md files found in {args.source}")

    cached: dict[str, list[dict]] = {}
    if os.path.exists(CACHE_PATH):
        for line in io.open(CACHE_PATH, encoding="utf-8"):
            if not line.strip():
                continue
            row = json.loads(line)
            cached[row["file"]] = row["items"]

    todo = [f for f in files if os.path.basename(f) not in cached]
    print(f"Source files: {len(files)}, cached: {len(cached)}, todo: {len(todo)}", flush=True)

    failed_files: list[str] = []
    if todo:
        relay_tok = get_relay_token()
        with ThreadPoolExecutor(max_workers=6) as pool:
            futs = {
                pool.submit(call_relay, relay_tok, os.path.basename(f), io.open(f, encoding="utf-8").read()): os.path.basename(f)
                for f in todo
            }
            for fut in as_completed(futs):
                name = futs[fut]
                items = fut.result()
                cached[name] = items
                if items:
                    with io.open(CACHE_PATH, "a", encoding="utf-8", newline="\n") as fh:
                        fh.write(json.dumps({"file": name, "items": items}, ensure_ascii=False) + "\n")
                else:
                    failed_files.append(name)
                print(f"  distilled {name}: {len(items)} items", flush=True)
    if failed_files:
        print(f"WARNING: 0 items returned for {len(failed_files)} files: {failed_files}", flush=True)

    drops: Counter = Counter()
    valid: list[dict] = []
    seen_txt: set[str] = set()
    for f in files:
        for raw in cached.get(os.path.basename(f), []):
            item = validate_entry(raw, drops)
            if not item:
                continue
            if item["text"] in seen_txt:
                drops["exact_dup"] += 1
                continue
            seen_txt.add(item["text"])
            valid.append(item)

    print(f"Valid candidates: {len(valid)}, drops: {dict(drops)}", flush=True)
    existing = load_existing_k()
    existing_vecs = np.load(K_NPZ)["vectors"].astype(np.float32)
    ex_norms = np.linalg.norm(existing_vecs, axis=1, keepdims=True)
    existing_vecs = existing_vecs / np.where(ex_norms == 0, 1.0, ex_norms)
    if existing_vecs.shape[0] != len(existing):
        sys.exit(f"k_index.npz shape {existing_vecs.shape[0]} != existing {len(existing)}")

    cf_tok = get_cf_oauth()
    cand_vecs = embed_bge_m3([x["text"] for x in valid], cf_tok)
    sims_to_old = cand_vecs @ existing_vecs.T
    max_old = np.max(sims_to_old, axis=1)

    prio = {s: i for i, s in enumerate(PRIORITY_ORDER)}
    order = sorted(range(len(valid)), key=lambda i: (prio.get(valid[i]["primary"], 99), max_old[i]))

    kept: list[dict] = []
    kept_mat = np.empty((len(valid), existing_vecs.shape[1]), dtype=np.float32)
    kept_n = 0
    for idx in order:
        if kept_n >= args.max_new:
            drops["cap_limit"] += 1
            continue
        if float(max_old[idx]) >= args.dup_old:
            drops["dup_existing"] += 1
            continue
        vec = cand_vecs[idx]
        if kept_n:
            sim_new = float(np.max(kept_mat[:kept_n] @ vec))
            if sim_new >= args.dup_new:
                drops["dup_new"] += 1
                continue
        kept.append(valid[idx])
        kept_mat[kept_n] = vec
        kept_n += 1

    if len(existing) + kept_n > 4500:
        sys.exit(f"Total K {len(existing) + kept_n} exceeds 4500 safety cap (Vectorize free tier = 4882 @ 1024d)")

    max_id = max(int(str(e["id"]).lstrip("K")) for e in existing)
    new_entries = []
    for offset, item in enumerate(kept, 1):
        new_entries.append({
            "id": f"K{max_id + offset:04d}",
            "text": item["text"],
            "stages": item["stages"],
            "primary": item["primary"],
            "scene": item["scene"],
        })

    all_entries = existing + new_entries
    write_shards(all_entries)
    new_vecs = np.vstack([existing_vecs, kept_mat[:kept_n]]).astype(np.float32)
    np.savez_compressed(K_NPZ, vectors=new_vecs)

    stage_cnt = Counter(e["primary"] for e in new_entries)
    scene_cnt = Counter(e["scene"] for e in new_entries)
    lines = [
        f"Source files: {len(files)}",
        f"Raw extracted: {sum(len(cached.get(os.path.basename(f), [])) for f in files)}",
        f"Valid after rules: {len(valid)}",
        f"Kept new entries: {len(new_entries)} (total K: {len(existing)} -> {len(all_entries)})",
        f"Drops: {dict(drops)}",
        f"New by stage: {dict(stage_cnt)}",
        f"New by scene: {dict(scene_cnt)}",
        "",
        "Sample new entries:",
    ] + [f"  {e['id']} [{e['primary']}/{e['scene']}] {e['text']}" for e in new_entries[:25]]
    io.open(SUMMARY_PATH, "w", encoding="utf-8", newline="\n").write("\n".join(lines) + "\n")
    print("\n".join(lines[:7]), flush=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())
