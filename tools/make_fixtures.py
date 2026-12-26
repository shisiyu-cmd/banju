# -*- coding: utf-8 -*-
"""生成内核移植用的对拍样本。

为什么要有它
------------
把 Python 内核用 TypeScript 重写一遍，最大的风险不是写不出来，是**写歪了**：
某个正则差一个字符、某个阈值差 0.01，用户看到的是「它变笨了」，但测试全绿。

所以先固定一份「参考答案」：把真实输入喂给 Python，把**每一层的中间结果**
都存下来。TS 版本逐字段对齐，才算移植成功。

用法
----
    python -X utf8 tools/make_fixtures.py            # 写到 data/fixtures/kernel.json
    python -X utf8 tools/make_fixtures.py --real 200  # 再从真实聊天里抽 200 条

产出结构
--------
    {"version": 1, "cases": [
        {"id": "...", "text": "...", "context": [...], "history": [...],
         "type": {"type": "B", "confidence": 0.71},
         "signals": {...}, "temp": "温", "attract": "中", ...
         "intent": "...", "subtext": {...}, "gate": {...},
         "blocks": [{"name": "判断", "body": "..."}, ...]}
    ]}
"""

from __future__ import annotations
import os
os.environ.setdefault("MRW_NOW_HOUR", "20")
os.environ.setdefault("TZ", "CST-8" if os.name == "nt" else "Asia/Shanghai")

import argparse
import json
import random
import sqlite3
import sys
import time
if hasattr(time, "tzset"):
    time.tzset()

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
sys.path.insert(0, os.path.join(ROOT, "server"))

import fusion_config as cfg              # noqa: E402

# 导师做法检索：客户端走字面路径，所以对拍时也把 Python 的语义混合关掉，
# 否则两边比的是两种检索。反馈权重同理（客户端没有历史反馈库）。
cfg.USE_MENTOR = True

import fusion_distilled as _distill   # noqa: E402
import fusion_feedback as _feedback   # noqa: E402

_distill._vec = lambda: None          # 关掉 LSA 语义混合
_feedback.weight = lambda _id: 1.0    # 关掉历史反馈加权
import fusion_intent as intent_mod      # noqa: E402
import fusion_pipeline as pipeline      # noqa: E402
import fusion_render as render          # noqa: E402
import fusion_subtext as subtext_mod    # noqa: E402
import fusion_runtime as runtime        # noqa: E402
import runtime.scoring as _scoring      # noqa: E402

# 间隔是「现在 - 上次互动」，不固定住的话每次生成都不一样的数字，
# 对拍就永远对不上（而且会被误判成移植错误）。
#
# 这里必须是**常量**而不是 time.time()：CI 要比对「重新生成的夹具」和仓库里的
# 那一份，每跑一次都变的文件会让这道闸门永远亮红灯。
FIXED_NOW = 1762500000.0      # 2025-11-07 14:00 UTC，写死只为可复现


class _FixedDateTime(_scoring.datetime.__class__ if False else object):
    pass


def _pin_now():
    """把 runtime.scoring 里的 datetime.now() 钉在 FIXED_NOW 上。"""
    import datetime as _dt

    class _DT(_dt.datetime):
        @classmethod
        def now(cls, tz=None):
            return _dt.datetime.fromtimestamp(FIXED_NOW, tz)

    _scoring.datetime = _DT


_pin_now()
from runtime import affect_clf          # noqa: E402
from runtime import type_clf            # noqa: E402

# ---------------------------------------------------------------- 固定语料
# 手挑的：覆盖每一种类型、每一种意图、以及历史上踩过的坑（回归价值高）。
CURATED = [
    # A 接梗
    ("哈哈哈笑死", []),
    ("你怎么这么拽", []),
    ("咬你哦", []),
    ("我去，你还会这个", []),
    ("哼", []),
    # B 分享
    ("我今天去吃了那家火锅，超好吃", []),
    ("刚开完会，累死了", []),
    ("我朋友说那家店换了老板", []),
    ("我明天要去上海出差三天", []),
    # C 求认同
    ("你是不是对每个女生都这么好", []),
    ("你觉得我怎么样", []),
    ("我对你来说算什么", []),
    ("你猜我想说什么", []),
    # D 认真
    ("我觉得我们不合适", []),
    ("你能不能别每次都这样", []),
    ("你总是这样，我有点失望", []),
    ("算了，不聊了", []),
    ("这样我很难受", []),
    # E 收尾
    ("哦", []),
    ("嗯嗯", []),
    ("好的", []),
    ("谢谢", []),
    ("晚安", []),
    ("那行吧", []),
    ("哈哈", []),
    # 提问
    ("你明天有空吗", []),
    ("在吗", []),
    ("几点见面", []),
    ("你住在哪", []),
    ("为什么你老是不回我", []),
    # 邀约
    ("那周六见吧", []),
    ("你要不要出来玩", []),
    # 停联
    ("以后别联系我了", []),
    ("我们分手吧", []),
    ("别再烦我", []),
    # 潜台词 / 收尾其实在等你留
    ("那你忙吧", []),
    ("行吧，你去吧", []),
    ("我先睡了", []),
    ("哦，那你玩吧", []),
    # 废物测试
    ("你几个女朋友", []),
    ("你行不行啊", []),
    ("帮我改个备注", []),
    ("你不是说今天晚上陪我吗", []),
    # 家庭压力
    ("我妈又催我结婚了", []),
    ("家里安排相亲，烦死了", []),
    # 纠错
    ("我说错了，是周四不是周五", []),
    ("刚才说错了，是下周", []),
    # 表情 / 噪声
    ("[流泪]", []),
    ("[偷笑][偷笑]", []),
    ("你已添加对方为好友", []),
    # 长文本
    ("今天被领导骂了一个小时，特别累，想找个地方安静一下", []),
    ("最近工作压力好大，天天加班到十一点，周末也没得休息", []),
    # 带上下文的情感场景
    ("你是不是太累了", []),
    ("扫地很累的", []),
]

# 潜台词与冲突修复的专用样本：这些只有配上文才看得懂
SUBTEXT_CASES = [
    ("你忙吧", ["我：我这周都在赶方案"]),
    ("那你忙吧", ["我：今天要加班"]),
    ("行吧", ["我：我晚点回你"]),
    ("没事", ["我：我忘了"]),
    ("算了", ["我：今天开会走不开"]),
    ("随便", []),
    ("都行", []),
    ("你定", []),
    ("在干嘛", []),
    ("好无聊", []),
    ("睡了吗", []),
    ("明天再说吧", ["她：你昨天放我鸽子"]),
    ("哦", ["她：你昨天放我鸽子"]),
    ("行吧", ["她：你昨天又迟到了"]),
    ("我们算什么关系", []),
    ("你最近怎么都不找我", []),
    ("她回了个嗯就没下文了", []),
    ("我妈又催我了", []),
    ("到家了", []),
    ("我先睡了", []),
]

CONTEXTS = [
    [],
    ["你昨天怎么没回我"],
    ["你昨天怎么没回我", "我临时有点事"],
    ["在吗", "在", "你最近忙吗"],
]


def _history_variants():
    """几组「上文」，用来覆盖 context_ttl / 间隔判断的分支。"""
    now = time.time()
    return [
        [],
        [{"role": "her", "text": "你昨天怎么没回我", "ts": now - 3600}],
        [{"role": "her", "text": "在吗", "ts": now - 7200},
         {"role": "me", "text": "在", "ts": now - 7100},
         {"role": "her", "text": "你最近忙吗", "ts": now - 7000}],
        [{"role": "her", "text": "那我们周六见吧", "ts": now - 86400 * 3}],
    ]


def run_case(text, context, history, last_activity=None):
    """跑一遍 prepare，把每一层的输出都摊平。"""
    st = pipeline.prepare(text, context=context, ts=last_activity,
                          with_model=False)
    a = st["a"]
    routed = st["routed"]
    sub = routed.get("subtext") or {}
    gate = a.get("gate") or {}

    sig = a.get("signals") or {}
    out = {
        "type": {"type": a.get("type"), "confidence": a.get("confidence")},
        "signals": {
            k: sig.get(k)
            for k in ("her_count", "my_count", "double_text", "questions",
                      "short_replies", "plans", "disclose", "withdraw",
                      "horsemen", "latency_median_h", "latency_last_h",
                      "emoji", "cold", "initiative")
            if k in sig
        },
        "temp": a.get("temp"),
        "attract": a.get("attract"),
        # 阶段：客户端 render 的「下一步」要按阶段决定能不能抛邀约（与 Python _no_invite 对齐）
        "stage": a.get("stage"),
        "tier": a.get("tier"),
        "interval_hours": a.get("interval_hours"),
        "stop_contact": a.get("stop_contact"),
        "message_function": a.get("message_function"),
        "context_need": a.get("context_need"),
        "intent": (a.get("intent") or {}).get("intent") if isinstance(a.get("intent"), dict) else a.get("intent"),
        "subtext": {k: sub.get(k) for k in ("kind", "label", "score")},
        "gate": gate,
        "reply": a.get("reply"),
        "selected_keys": sorted((st["selected"] or {}).keys()),
        "blocks": [{"name": n, "body": b} for n, b in (st.get("blocks") or [])],
        "full": {
            "type_reason": a.get("type_reason"),
            "features": a.get("features"),
            "temp_prior": a.get("temp_prior"),
            "temp_reason": a.get("temp_reason"),
            "attract_reason": a.get("attract_reason"),
            "attract_evidence": a.get("attract_evidence"),
            "cautions": a.get("cautions"),
            "reply": a.get("reply"),
            "signals": {k: v for k, v in (a.get("signals") or {}).items() if not k.startswith("has_")},
            "shit_test": a.get("shit_test"),
            "interval_desc": a.get("interval_desc"),
            "tier_action": a.get("tier_action"),
        },
    }
    # 意图：用上下文跑一遍（和 pipeline 里一致）
    i_name, i_hit = intent_mod.detect(text, history=context or None)
    # 潜台词：需要 analysis 里的 temp，用同一条的判断结果
    sub_hit = subtext_mod.detect(text, history=context or None,
                                 analysis={"temp": a.get("temp")})

    # 分类器单独的原始输出：TS 移植要逐位对齐
    t_type, t_prob = type_clf.predict(text)
    temp_pred = affect_clf.predict("temp", text, sig)
    attr_pred = affect_clf.predict("attract", text, sig)
    # runtime.analyze 的原始输出（还没被 pipeline 改过），
    # 用来和 TS 的 judge 逐字段对齐；
    # 上面那层（prepare）会额外改 signals.advance 与 reply，另算。
    base = runtime.analyze(text, context=context, last_activity=last_activity)

    # 四段输出：用「不调模型」的路径跑一遍，文案是确定性的，能逐字比
    try:
        full = pipeline.analyze(text, context=context, ts=last_activity,
                                with_model=False, persist=False)
        blocks_full = full.get("blocks") or []
        k_evidence = (full.get("selected") or {}).get("k_evidence") or {}
    except Exception:
        blocks_full, k_evidence = [], {}
    # 真正发给模型的那段 user message（不含系统提示词）
    try:
        import fusion_model as model_mod
        prompt_text = model_mod.build_prompt(st["a"], st["for_model"],
                                             st.get("ctx_in"), None)
    except Exception:
        prompt_text = ""
    # 知识检索：固定走 sparse（dense 需要 Ollama，结果不确定）
    import fusion_knowledge as kb_mod
    _orig_probe = kb_mod._probe_dense
    kb_mod._probe_dense = lambda force=False: False
    try:
        hits, backend = kb_mod.search(text, k=6)
        hits_scene, _ = kb_mod.search(text, k=6, scenes=["emotion", "online"])
    finally:
        kb_mod._probe_dense = _orig_probe
    # 白名单 / 审计 / k_evidence
    import fusion_member_policy as pol
    wl = pol.whitelist()
    # 导师做法检索：与 route 里的查询拼法一致
    import fusion_playbook as _pb
    _i_name, _ = intent_mod.detect(text, history=context or None)
    _q = (text or "") + " " + (text or "") + " " + intent_mod.SEARCH_TERMS.get(_i_name or "", "")
    _stage = (st.get("routed") or {}).get("scenes") or [None]
    _mhits = _distill.search(_q, stage=_stage[0], k=2)
    # 规则抽事实（客户端离线版要对齐这一层）
    import fusion_facts as _facts
    try:
        _got = _facts.extract_rules([text] + list(context or []))
    except Exception:
        _got = []
    out["facts_probe"] = [{"kind": f.get("kind"), "text": f.get("text")} for f in _got]

    out["mentor_query"] = _q
    out["mentor_stage"] = _stage[0]
    out["mentor_probe"] = [
        {"id": h["id"], "when": h["when"], "do": h["do"],
         "skeletons": h["skeletons"], "stage": h["stage"],
         "avoid": h.get("avoid") or "", "score": h["score"]}
        for h in _mhits
    ]

    out["policy_probe"] = {
        "whitelist_size": len(wl),
        "whitelist_sample": sorted(list(wl))[:20],
        "k_evidence": pol.k_evidence(
            [{"scene": h["scene"], "score": h["score"]} for h in hits],
            ["emotion", "online"],
        ),
        "audit_clean_len": len(pol.audit({"hints": ["给具体时间", "别解释苦衷"]})),
        "audit_dirty": len(pol.audit(
            {"x": pol._principle_pool()[0][:12]}
        )) > 0,
    }

    out["knowledge_probe"] = {
        "backend": backend,
        "hits": [{"id": h["id"], "score": h["score"], "stages": h["stages"],
                   "primary": h["primary"], "scene": h["scene"]} for h in hits],
        "hits_scene": [{"id": h["id"], "score": h["score"], "stages": h["stages"],
                         "primary": h["primary"], "scene": h["scene"]} for h in hits_scene],
    }

    out["prompt_text"] = prompt_text
    out["for_model"] = st.get("for_model")

    out["blocks_full"] = blocks_full
    out["k_evidence"] = k_evidence
    out["base_signals"] = base.get("signals")
    out["base_reply"] = base.get("reply")

    out["intent_probe"] = {"name": i_name, "hit": i_hit}
    out["subtext_probe"] = (
        None if not sub_hit else
        {"kind": sub_hit["kind"], "score": sub_hit["score"],
         "evidence": sub_hit["evidence"], "label": sub_hit["label"]}
    )
    out["clf"] = {
        "type": {"label": t_type, "prob": t_prob},
        "temp": {"label": temp_pred[0], "prob": temp_pred[1]},
        "attract": {"label": attr_pred[0], "prob": attr_pred[1]},
    }
    return out


def real_texts(limit=200, db=None):
    """从真实聊天记录里抽，覆盖真实分布。"""
    # 默认只跑固定用例。LIMIT 0 仍会校验表结构，负值在 SQLite 中还会解除上限。
    if limit <= 0:
        return []
    path = db or cfg.DB_PATH
    if not os.path.exists(path):
        return []
    c = sqlite3.connect(path)
    try:
        rows = c.execute(
            "SELECT text FROM messages WHERE role='her' AND length(text) BETWEEN 2 AND 60 "
            "ORDER BY RANDOM() LIMIT ?", (limit,)).fetchall()
        return [r[0] for r in rows if r[0] and r[0].strip()]
    finally:
        c.close()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--real", type=int, default=0)
    ap.add_argument("--out", default=os.path.join(ROOT, "data", "fixtures", "kernel.json"))
    args = ap.parse_args()

    cases = []
    idx = 0
    # 上次互动时间：覆盖「正常 / 偏慢 / 冷 / 凉了」四个档
    now = FIXED_NOW
    TIME_POINTS = [None, now - 2 * 3600, now - 10 * 3600,
                   now - 30 * 3600, now - 100 * 3600]

    for text, _ in CURATED:
        for ctx in CONTEXTS[:2]:
            for last in TIME_POINTS:
                idx += 1
                try:
                    exp = run_case(text, ctx, [], last_activity=last)
                except Exception as exc:              # 单条失败不该中断整份样本
                    print("  跳过 %r: %s" % (text[:20], exc))
                    continue
                cases.append({
                    "id": "c%03d" % idx,
                    "text": text,
                    "context": ctx,
                    "last_activity": last,
                    "now": FIXED_NOW,
                    "expected": exp,
                })

    for text, ctx in SUBTEXT_CASES:
        idx += 1
        try:
            exp = run_case(text, ctx, [], last_activity=None)
        except Exception as exc:
            print("  跳过 %r: %s" % (text[:20], exc))
            continue
        cases.append({"id": "s%03d" % idx, "text": text,
                      "context": ctx, "last_activity": None,
                      "now": FIXED_NOW,
                      "expected": exp})

    for text in real_texts(args.real):
        idx += 1
        last = now - random.choice([1, 5, 20, 50, 120]) * 3600
        try:
            exp = run_case(text, [], [], last_activity=last)
        except Exception:
            continue
        cases.append({"id": "r%03d" % idx, "text": text, "context": [],
                      "last_activity": last, "now": FIXED_NOW,
                      "expected": exp})

    data = {
        "version": 1,
        # 固定值：夹具要能被 diff 比较，不能带「生成时间」这种每次都变的东西
        "generated_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(FIXED_NOW)),
        "kernel_version": cfg.VERSION,
        "cases": cases,
    }
    os.makedirs(os.path.dirname(args.out), exist_ok=True)
    with open(args.out, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=1)

    size = os.path.getsize(args.out) / 1024
    print("样本 %d 条 → %s (%.0f KB)" % (len(cases), args.out, size))
    types = {}
    for c in cases:
        t = c["expected"]["type"]["type"]
        types[t] = types.get(t, 0) + 1
    print("类型分布:", dict(sorted(types.items(), key=lambda kv: -kv[1])))


if __name__ == "__main__":
    main()
