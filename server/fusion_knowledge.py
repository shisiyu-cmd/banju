# -*- coding: utf-8 -*-
"""知识系统：加载 FC/CP/T/K，并提供 K 层检索。

职责边界
--------
这个模块**只负责查**，不负责决定发什么给模型。
「哪些文本能出门」由 fusion_member_policy.project_selected() 管。
所以这里返回的 K 原文计入 `internal`，调用方要自觉不外发。

检索两级
--------
1. dense  —— bge-m3 短语向量（需要 Ollama）。启动时探活一次，
             不可用就自动降级，后面的请求不会每次都超时。
2. sparse —— 字符 2-gram + IDF 余弦，纯 Python，永远可用。

两条路径返回同样的结构 [{id, text, scene, score}]，分数各自归一化到 0..1，
调用方不需要知道现在是哪条路径在跑（但 /api/health 会告诉你）。
"""

from __future__ import annotations

import io
import json
import math
import os
import re
import threading
import time
from collections import Counter

import fusion_config as cfg

PUNCT_RE = re.compile(r"[\s，。、；：！？“”‘’（）《》…—\-·,.!?;:\"'()\[\]{}<>/\\|~`@#$%^&*+=]+")
WORD_RE = re.compile(r"[a-z0-9]+")
HAN_RE = re.compile(r"[\u4e00-\u9fff]")

_lock = threading.Lock()
_state = {
    "loaded": False,
    "error": None,
    "fc": {},
    "cp": {},
    "theory": {},
    "k": [],
    "k_by_id": {},
    "map": {},
    "backend": "none",
    "dense_ok": False,
    "vectors": None,
    "idf": {},
    "svecs": [],
    "last_probe": 0.0,
}


# ---------------------------------------------------------------- 文本工具
# 同义归一：词袋检索最大的漏检来源是「同一件事的另一种说法」。
# 这里把常见变体折成知识库里真正在用的那个词，查询与文档两侧都走同一张表，
# 所以 IDF 也必须用归一后的语料重建（tools/build_k_index.py）。
ALIAS = (
    ("已读不回", "不回消息"),
    ("一直不回", "不回消息"),
    ("没回我", "不回消息"),
    ("不回我", "不回消息"),
    ("约她出来", "邀约"),
    ("叫她出来", "邀约"),
    ("约出来", "邀约"),
    ("约她", "邀约"),
    ("不知道聊什么", "冷场"),
    ("聊不下去", "冷场"),
    ("没话题", "冷场"),
    ("没话聊", "冷场"),
    ("闹脾气", "情绪"),
    ("她生气", "情绪"),
    ("生气了", "情绪"),
    ("挽回她", "挽回"),
    ("复合", "挽回"),
    ("告白", "表白"),
    ("异地恋", "异地"),
    ("跨城", "异地"),
    ("试探我", "试探"),
)
_ALIAS = tuple(sorted(ALIAS, key=lambda kv: -len(kv[0])))


def normalize(text):
    t = (text or "").lower().strip()
    for a, b in _ALIAS:
        if a in t:
            t = t.replace(a, b)
    return PUNCT_RE.sub(" ", t)


def tokens(text):
    t = normalize(text)
    out = []
    for chunk in t.split():
        if WORD_RE.fullmatch(chunk):
            out.append(chunk)
            continue
        han = HAN_RE.findall(chunk)
        if han:
            out.extend(han)
            if len(han) > 1:
                out.extend(han[i] + han[i + 1] for i in range(len(han) - 1))
    return out


# ---------------------------------------------------------------- 加载
def _read(path, default=None):
    try:
        with io.open(path, encoding="utf-8") as fh:
            return json.load(fh)
    except FileNotFoundError:
        return default


def load(force=False):
    """读知识库。缺文件不炸，只记 error，让服务能起来并自报问题。"""
    with _lock:
        if _state["loaded"] and not force:
            return _state
        _state["error"] = None
        try:
            know = cfg.KNOW_DIR
            cap = os.path.join(know, "capabilities")
            _state["fc"] = {}
            _state["cp"] = {}
            for name in sorted(os.listdir(cap)) if os.path.isdir(cap) else []:
                if not name.endswith(".json"):
                    continue
                obj = _read(os.path.join(cap, name))
                if not obj:
                    continue
                code = name[:-5]
                if code.startswith("FC"):
                    _state["fc"][code] = obj
                elif code.startswith("CP"):
                    _state["cp"][code] = obj
            th = os.path.join(know, "theories")
            _state["theory"] = {}
            for name in sorted(os.listdir(th)) if os.path.isdir(th) else []:
                if name.endswith(".json"):
                    obj = _read(os.path.join(th, name))
                    if obj:
                        _state["theory"][name[:-5]] = obj

            kdir = os.path.join(know, "k")
            entries = []
            for name in sorted(os.listdir(kdir)) if os.path.isdir(kdir) else []:
                if re.match(r"^k_\d+\.json$", name):
                    entries.extend(_read(os.path.join(kdir, name), []) or [])
            entries.sort(key=lambda e: e["id"])
            _state["k"] = entries
            _state["k_by_id"] = {e["id"]: e for e in entries}
            _state["map"] = _read(os.path.join(know, "fusion-capability-map.json"), {}) or {}

            meta = _read(cfg.K_INDEX_JSON, {}) or {}
            ids = meta.get("ids") or [e["id"] for e in entries]
            if ids != [e["id"] for e in entries]:
                _state["error"] = "索引与原则条数不一致，请重跑 tools/build_k_index.py"
            _state["idf"] = (meta.get("sparse") or {}).get("idf") or {}
            _state["svecs"] = (meta.get("sparse") or {}).get("vecs") or []
            _state["vectors"] = None
            if meta.get("backend") == "dense" and os.path.exists(cfg.K_INDEX_NPZ):
                try:
                    import numpy as np
                    _state["vectors"] = np.load(cfg.K_INDEX_NPZ)["vectors"]
                    _state["backend"] = "dense"
                except Exception as exc:
                    _state["error"] = "dense 索引读取失败，降级 sparse：%s" % exc
                    _state["backend"] = "sparse"
            else:
                _state["backend"] = "sparse"
            _state["loaded"] = True
        except Exception as exc:  # 让服务仍然能起来
            _state["error"] = "知识库加载失败：%s" % exc
            _state["loaded"] = True
        return _state


def warm():
    """启动时探一次 dense 后端，让 /api/health 报的 backend 是真的。

    不做这一步的话，健康检查会一直显示 dense 索引存在但没探活过，
    排查「为什么检索变慢了」时容易看错。
    """
    load()
    return _probe_dense(force=True)


def stats():
    s = load()
    by_stage = Counter(e.get("primary") for e in s["k"])
    by_scene = Counter(e.get("scene") for e in s["k"])
    return {
        "principles": len(s["k"]),
        "by_stage": dict(by_stage),
        "by_scene": dict(by_scene),
        "taxonomy": "corpus-stages",
        "stages": len(s["map"].get("stages") or {}),
        "fc": len(s["fc"]),
        "cp": len(s["cp"]),
        "theory": len(s["theory"]),
        "hints": sum(len(f.get("hints") or []) for f in s["fc"].values()),
        "backend": s["backend"],
        "dense_available": bool(s["dense_ok"]),
        "error": s["error"],
    }


# ---------------------------------------------------------------- 检索
def _session():
    import requests
    if not hasattr(_state, "_sess"):
        pass
    sess = _state.get("_sess")
    if sess is None:
        sess = requests.Session()
        sess.trust_env = False
        _state["_sess"] = sess
    return sess


def _probe_dense(force=False):
    """探活向量服务。

    两个坑都在这里踩过：
    1. 服务没起来时，每次检索都等一个超时 —— 整条链被拖慢十倍。
       失败之后 5 分钟内不再探（负缓存）。
    2. 超时给太长（4 秒）等于每个请求都卡 4 秒。本机服务，1.2 秒足够。
    """
    if _state["backend"] != "dense" or _state["vectors"] is None:
        return False
    now = time.time()
    if _state["dense_ok"] and now - _state["last_probe"] < 60:
        return True
    if not force:
        # 成功过：5 秒内复用；失败过：5 分钟内一律不再试
        window = 5 if _state["dense_ok"] else 300
        if now - _state["last_probe"] < window:
            return _state["dense_ok"]
    _state["last_probe"] = now
    try:
        r = _session().post(cfg.EMBED_URL + "/api/embed",
                            json={"model": cfg.EMBED_MODEL, "input": ["ping"]},
                            timeout=1.2)
        _state["dense_ok"] = r.status_code == 200
    except Exception:
        _state["dense_ok"] = False
    return _state["dense_ok"]


def _embed_query(text):
    r = _session().post(cfg.EMBED_URL + "/api/embed",
                        json={"model": cfg.EMBED_MODEL, "input": [text]},
                        timeout=20)
    r.raise_for_status()
    v = r.json()["embeddings"][0]
    n = math.sqrt(sum(x * x for x in v)) or 1.0
    return [x / n for x in v]


def _hit(e, score):
    """统一命中结构。

    K 层条目现在带 stages/primary（语料原生阶段），scene 是从 primary 反推的
    兼容字段。检索、路由、评测都只认 stages，别再拿 scene 当标签用。
    """
    return {"id": e["id"], "text": e["text"], "score": score,
            "stages": list(e.get("stages") or []),
            "primary": e.get("primary") or (e.get("stages") or ["base"])[0],
            "scene": e.get("scene") or "online"}


def _search_dense(q, k):
    import numpy as np
    vec = np.asarray(_embed_query(q), dtype="float32")
    mat = _state["vectors"]
    scores = mat @ vec
    idx = np.argsort(-scores)[:k]
    return [_hit(_state["k"][int(i)], round(float(scores[i]), 4)) for i in idx]


def _search_sparse(q, k):
    toks = tokens(q)
    if not toks:
        return []
    tf = Counter(toks)
    idf = _state["idf"]
    v = {w: (1 + math.log(c)) * idf.get(w, 0.0) for w, c in tf.items()}
    norm = math.sqrt(sum(x * x for x in v.values())) or 1.0
    v = {w: x / norm for w, x in v.items()}
    scored = []
    for i, dv in enumerate(_state["svecs"]):
        if not dv:
            continue
        s = sum(x * dv.get(w, 0.0) for w, x in v.items())
        if s > 0:
            scored.append((s, i))
    scored.sort(reverse=True)
    return [_hit(_state["k"][i], round(min(1.0, float(s)), 4))
            for s, i in scored[:k]]


def _rrf(lists, k=60):
    """倒数排名融合（Reciprocal Rank Fusion）。

    只吃名次，不吃分数。这是关键：我们的 dense 首尾分差中位数只有 0.0157，
    sparse 是 0~1 的词权重和，两套分数量纲完全不同 —— 任何加权求和都得先归一化，
    而归一化又会被离群值带偏。RRF 直接绕开这个问题。

    RRF(d) = Σ 1 / (k + rank)
    """
    score, pool = {}, {}
    for hits in lists:
        for rank, h in enumerate(hits, 1):
            hid = h["id"]
            score[hid] = score.get(hid, 0.0) + 1.0 / (k + rank)
            pool.setdefault(hid, h)
    order = sorted(score.items(), key=lambda kv: -kv[1])
    out = []
    for hid, sc in order:
        hit = dict(pool[hid])
        hit["score"] = round(sc, 5)
        hit["fused"] = "rrf"
        out.append(hit)
    return out


def search(query, k=6, scenes=None, exclude=None):
    """检索 K 层。scenes 给定时只留在这些场景对应的 stage 上的条目。

    返回 (hits, backend)。hits 里带原文，外发前必须过 project_selected。

    scenes → stages 是一对多：一个场景跨几个阶段。命中只要和这些阶段**有交集**
    就算相关 —— 这正是多标签标签体系的意义：一条原则同时属于 online 和 td 时，
    走 date 场景也该被检索到。

    backend 可能是 dense / sparse / rrf。rrf 表示两路都跑了并融合。
    """
    s = load()
    query = (query or "").strip()
    if not query or not s["k"]:
        return [], "none"
    # exclude 可以是单个 id 也可以是一串 id。
    # 直接 set("K0001") 会变成 {'K','0','1'} —— 静默失效，留一法评测直接失真。
    if isinstance(exclude, str):
        exclude = [exclude]
    skip = set(exclude or ())
    pool = k + len(skip)
    want_stages = None
    if scenes:
        s2s = scene_to_stages()
        want_stages = set()
        for sc in scenes:
            want_stages.update(s2s.get(sc) or [])
        pool = max(pool * 4, 16)

    dense_hits, sparse_hits = [], []
    if _probe_dense() and getattr(cfg, "KNOWLEDGE_HYBRID", 1):
        try:
            dense_hits = _search_dense(query, pool)
        except Exception:
            _state["dense_ok"] = False
            dense_hits = []
        try:
            sparse_hits = _search_sparse(query, pool)
        except Exception:
            sparse_hits = []
        hits = _rrf([dense_hits, sparse_hits]) if (dense_hits and sparse_hits) \
            else (dense_hits or sparse_hits)
        backend = "rrf" if (dense_hits and sparse_hits) else (
            "dense" if dense_hits else "sparse")
    else:
        # 关掉融合或 dense 不可用时：老路径，dense 优先、失败退 sparse
        hits, backend = [], "none"
        if _probe_dense():
            try:
                hits = _search_dense(query, pool)
                backend = "dense"
            except Exception:
                _state["dense_ok"] = False
                hits = []
        if not hits:
            hits = _search_sparse(query, pool)
            backend = "sparse"

    if skip:
        hits = [h for h in hits if h["id"] not in skip]
    if want_stages:
        keep = [h for h in hits if want_stages & set(h["stages"])]
        hits = keep or hits
    return hits[:k], backend


def fc(code):
    return load()["fc"].get(code)


def cp(code):
    return load()["cp"].get(code)


def theory(code):
    return load()["theory"].get(code)


def principle(kid):
    return load()["k_by_id"].get(kid)


def fc_of_scene():
    return load()["map"].get("fc_of_scene") or {}


def cp_of_scene():
    return load()["map"].get("cp_of_scene") or {}


def scenes():
    return load()["map"].get("scenes") or {}


def stages():
    """语料原生的 10 个阶段。K 层的标签就是这一套。"""
    return load()["map"].get("stages") or {}


def scene_to_stages():
    return load()["map"].get("scene_to_stages") or {}


def stage_to_scene():
    return load()["map"].get("stage_to_scene") or {}


def stats_by_stage():
    from collections import Counter
    return dict(Counter(e.get("primary") for e in load()["k"]))
