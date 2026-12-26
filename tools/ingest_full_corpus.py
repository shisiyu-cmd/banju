#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Merge distilled full-corpus K items (<=4450) and wash/upgrade playbook.json."""

from __future__ import annotations

import hashlib
import io
import json
import os
import re
import sys
from collections import Counter, defaultdict

import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
sys.path.insert(0, HERE)

import build_knowledge as BK  # noqa: E402
import expand_k as EK  # noqa: E402
import ingest_knowledge_md as IK  # noqa: E402
import value_policy as VP  # noqa: E402

CACHE_PATH = os.path.join(ROOT, ".tmp", "ingest_full_corpus_cache.jsonl")
CAND_NPZ = os.path.join(ROOT, ".tmp", "full_corpus_cand_vecs.npz")
SUMMARY_PATH = os.path.join(ROOT, ".tmp", "ingest_full_summary.txt")
PB_PATH = os.path.join(ROOT, "data", "distill", "playbook.json")
PB_CLIENT = os.path.join(ROOT, "data", "distill", "playbook.client.json")

PB_REDLINE = re.compile(
    r"有钱.*拉长线|急于索取|让她花钱|转钱|要钱|骗财|骗色|拒绝.*继续推进|强行推进"
)
HAN_RE = re.compile(r"[\u4e00-\u9fff]")


def bigrams(text: str) -> set[str]:
    han = HAN_RE.findall(text or "")
    return {han[i] + han[i + 1] for i in range(len(han) - 1)}


def load_cached_corpus() -> tuple[list[dict], list[tuple[str, dict]]]:
    docs: dict[str, dict] = {}
    for line in io.open(CACHE_PATH, encoding="utf-8"):
        if not line.strip():
            continue
        row = json.loads(line)
        docs[row["doc_id"]] = row
    k_items, pb_items = [], []
    for did, row in docs.items():
        src = did.split("::", 1)[0]
        k_items.extend(row.get("k_items") or [])
        for r in row.get("pb_rules") or []:
            pb_items.append((src, r))
    return k_items, pb_items


def load_or_embed(texts: list[str], cf_tok: str) -> np.ndarray:
    digest = hashlib.sha1("\n".join(texts).encode("utf-8")).hexdigest()
    if os.path.exists(CAND_NPZ):
        z = np.load(CAND_NPZ, allow_pickle=False)
        if str(z.get("sha1", "")) == digest and z["vectors"].shape[0] == len(texts):
            print(f"Reusing cached candidate embeddings: {z['vectors'].shape}", flush=True)
            return z["vectors"].astype(np.float32)
    vecs = IK.embed_bge_m3(texts, cf_tok)
    np.savez_compressed(CAND_NPZ, vectors=vecs.astype(np.float32), sha1=np.array(digest))
    return vecs


def wash_playbook(pb_items: list[tuple[str, dict]], k_entries: list[dict] | None = None) -> tuple[int, int, int, int]:
    pb = json.load(io.open(PB_PATH, encoding="utf-8"))
    orig_rules = pb.get("rules") or []
    phrases = pb.get("phrases") or []
    kept_rules, grams_list = [], []
    dropped_old = 0

    k8 = set()
    for e in (k_entries or []):
        t = str(e.get("text") or "")
        for i in range(max(0, len(t) - 7)):
            k8.add(t[i:i + 8])

    def has_k_overlap(txt: str) -> bool:
        return any(txt[i:i + 8] in k8 for i in range(max(0, len(txt) - 7))) if k8 else False

    def is_clean(txt: str) -> bool:
        if any(w in txt for w in EK.REJECT):
            return False
        if VP.STRICT_DENY.search(txt) or PB_REDLINE.search(txt):
            return False
        return not has_k_overlap(txt)

    def add_rule(when: str, do: str, skels: list[str], stage: str, src: str, avoid: str, check_dup: bool) -> bool:
        txt = f"{when} {do} {avoid} " + " ".join(str(s) for s in skels)
        if not when or not do or not is_clean(txt):
            return False
        bg = bigrams(when + do)
        if check_dup and bg:
            for prev in grams_list:
                inter = len(bg & prev)
                union = len(bg | prev)
                if union and inter / union >= 0.72:
                    return False
        grams_list.append(bg)
        kept_rules.append({
            "when": when[:36], "do": do[:56],
            "skeletons": [str(s).strip() for s in skels if str(s).strip()][:2],
            "avoid": avoid[:36],
            "stage": stage if stage in BK.STAGES else "online",
            "src": src, "id": f"D{len(kept_rules) + 1:04d}",
        })
        return True

    for r in orig_rules:
        if not add_rule(
            str(r.get("when") or "").strip(), str(r.get("do") or "").strip(),
            r.get("skeletons") or [], str(r.get("stage") or "online"),
            str(r.get("src") or "old"), str(r.get("avoid") or "").strip(), False,
        ):
            dropped_old += 1

    added_new, dropped_new = 0, 0
    for src, r in pb_items:
        if len(kept_rules) >= 1800:
            break
        if add_rule(
            str(r.get("when") or "").strip(), str(r.get("do") or "").strip(),
            r.get("skeletons") or [], str(r.get("stage") or "online"),
            src, str(r.get("avoid") or "").strip(), True,
        ):
            added_new += 1
        else:
            dropped_new += 1

    io.open(PB_PATH, "w", encoding="utf-8", newline="\n").write(
        json.dumps({"rules": kept_rules, "phrases": phrases}, ensure_ascii=False, indent=1) + "\n"
    )
    client_rules = [
        [r["id"], r["when"], r["do"], r["skeletons"], r["stage"], r["avoid"]]
        for r in kept_rules
    ]
    io.open(PB_CLIENT, "w", encoding="utf-8", newline="\n").write(
        json.dumps({"rules": client_rules, "phrases": phrases[:400]}, ensure_ascii=False, separators=(",", ":"))
    )
    return len(orig_rules), dropped_old, added_new, len(kept_rules)


def main() -> int:
    raw_k, pb_items = load_cached_corpus()
    if "--wash-pb" in sys.argv:
        all_entries = IK.load_existing_k()
        orig_pb, drop_pb, add_pb, tot_pb = wash_playbook(pb_items, all_entries)
        print(f"Playbook washed against {len(all_entries)} K: orig={orig_pb}, dropped={drop_pb}, added={add_pb}, total={tot_pb}", flush=True)
        return 0
    drops: Counter = Counter()
    valid, seen = [], set()
    for raw in raw_k:
        item = IK.validate_entry(raw, drops)
        if not item:
            continue
        if item["text"] in seen:
            drops["exact_dup"] += 1
            continue
        seen.add(item["text"])
        valid.append(item)

    existing = IK.load_existing_k()
    existing_vecs = np.load(IK.K_NPZ)["vectors"].astype(np.float32)
    ex_norms = np.linalg.norm(existing_vecs, axis=1, keepdims=True)
    existing_vecs = existing_vecs / np.where(ex_norms == 0, 1.0, ex_norms)
    assert existing_vecs.shape[0] == len(existing), f"shape {existing_vecs.shape} != {len(existing)}"

    cf_tok = IK.get_cf_oauth()
    cand_vecs = load_or_embed([x["text"] for x in valid], cf_tok)
    max_old = np.max(cand_vecs @ existing_vecs.T, axis=1)

    buckets: dict[str, list[int]] = defaultdict(list)
    for i, item in enumerate(valid):
        buckets[item["primary"]].append(i)
    for st in buckets:
        buckets[st].sort(key=lambda i: max_old[i])

    cur_stage_cnt = Counter(e["primary"] for e in existing)
    stage_order = sorted(buckets.keys(), key=lambda s: cur_stage_cnt.get(s, 0))
    order: list[int] = []
    ptrs = {st: 0 for st in stage_order}
    while len(order) < len(valid):
        progressed = False
        for st in stage_order:
            p = ptrs[st]
            if p < len(buckets[st]):
                order.append(buckets[st][p])
                ptrs[st] = p + 1
                progressed = True
        if not progressed:
            break

    max_total = 4450
    max_new = max(0, max_total - len(existing))
    kept, kept_mat, kept_n = [], np.empty((max_new, existing_vecs.shape[1]), dtype=np.float32), 0
    for idx in order:
        if kept_n >= max_new:
            drops["cap_limit"] += 1
            continue
        if float(max_old[idx]) >= 0.85:
            drops["dup_existing"] += 1
            continue
        vec = cand_vecs[idx]
        if kept_n and float(np.max(kept_mat[:kept_n] @ vec)) >= 0.86:
            drops["dup_new"] += 1
            continue
        kept.append(valid[idx])
        kept_mat[kept_n] = vec
        kept_n += 1

    max_id = max(int(str(e["id"]).lstrip("K")) for e in existing)
    new_entries = [
        {"id": f"K{max_id + i:04d}", "text": it["text"], "stages": it["stages"], "primary": it["primary"], "scene": it["scene"]}
        for i, it in enumerate(kept, 1)
    ]
    all_entries = existing + new_entries
    IK.write_shards(all_entries)
    np.savez_compressed(IK.K_NPZ, vectors=np.vstack([existing_vecs, kept_mat[:kept_n]]).astype(np.float32))

    orig_pb, drop_pb, add_pb, tot_pb = wash_playbook(pb_items, all_entries)
    summary = [
        f"K raw={len(raw_k)}, valid={len(valid)}, kept_new={len(new_entries)}, total={len(all_entries)}",
        f"K drops={dict(drops)}",
        f"New stages={dict(Counter(e['primary'] for e in new_entries))}",
        f"All stages={dict(Counter(e['primary'] for e in all_entries))}",
        f"Playbook: orig={orig_pb}, dropped_redline={drop_pb}, added_new={add_pb}, total={tot_pb}",
    ] + [f"  {e['id']} [{e['primary']}/{e['scene']}] {e['text']}" for e in new_entries[:20]]
    io.open(SUMMARY_PATH, "w", encoding="utf-8", newline="\n").write("\n".join(summary) + "\n")
    print("\n".join(summary[:5]), flush=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())
