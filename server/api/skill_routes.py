# -*- coding: utf-8 -*-
"""skill 能力端点（v23 对齐）：体检 / 开话题 / 特征 / 账本 / 回放 / 决策记录。

这一组端点的定位：**把引擎的判断过程摊开**。
分析接口只给结论，这里给「为什么」——
一句候选话术为什么不能发（31 项检查）、现在该不该主动开话题（时机 + 三段式）、
她的 116 项特征各自是什么值、这段关系切成了几段会话、走势往哪走、
17 条历史局面现在还对几条、昨天那一轮当时是怎么判的。

全部走本地计算，不调模型、不扣额度。
"""
from __future__ import annotations

import re
import time
import traceback

import fusion_config as cfg
import fusion_eval as feval
import fusion_features as features
import fusion_ledger as ledger
import fusion_open as opener
import fusion_pipeline as pipeline
import fusion_refusal as refusal
import fusion_trace as trace
import fusion_vet as vet
import fusion_steps as steps

from api.core import ROUTES, json_ok, err, route, _auth

# 回放一次要跑 17 条判断链（约几百毫秒），结果缓存 10 分钟：
# 前端在页面上反复看的时候不该每次都重算。
_EVAL_CACHE = {"at": 0.0, "rep": None}


def _ctx_of(body):
    ctx = body.get("context") or []
    if isinstance(ctx, str):
        ctx = [x for x in ctx.split("\n") if x.strip()]
    return [str(x) for x in ctx][:40]


def _now_of(body):
    v = body.get("now") or body.get("ts")
    return v if v else None


def _prep(body):
    """跑一遍判断层（不调模型），返回 (a, rec)。"""
    her = (body.get("text") or body.get("her") or "").strip()
    ctx = _ctx_of(body)
    st = pipeline.prepare(her or "在吗", context=ctx, conv=(body.get("conv") or "默认")[:40],
                          with_model=False, ts=_now_of(body),
                          memory=body.get("memory"))
    return st.get("a") or {}, st.get("rec") or {}


@route("POST", "/api/skill/vet")
def api_skill_vet(h, q, body):
    """体检：给一段完整输出（text）或几条候选话术（scripts）。"""
    u, e = _auth(h, q)
    if e:
        return e
    try:
        text = body.get("text") or ""
        scripts = body.get("scripts") or []
        if isinstance(scripts, str):
            scripts = [x for x in scripts.split("\n") if x.strip()]
        if text:
            rep = vet.validate_text(text, body.get("context") or [])
            pass
        else:
            if not scripts:
                return err("要么给 text（整段输出），要么给 scripts（候选话术）")
            rec = {}
            prep = body.get("prepare")
            if prep:
                a, rec = _prep(body)
                rec = dict(rec, **{"mine_streak": (a.get("rec") or {}).get("mine_streak") or 0})
            cap = body.get("cap") or 30
            rep = vet.validate_scripts(scripts, rec, her=body.get("her") or "", cap=cap)
        if hasattr(rep, "as_dict"):
            rep = rep.as_dict()
        rep["lines"] = vet.lines(rep)
        return json_ok({"ok": True, "report": rep})
    except Exception as exc:
        traceback.print_exc()
        return err("体检失败：%s" % exc, 500)


@route("POST", "/api/skill/open")
def api_skill_open(h, q, body):
    """开话题：现在该不该主动开、开什么（我的一句 / 我们的梗 / 钩子）。"""
    u, e = _auth(h, q)
    if e:
        return e
    try:
        a, rec = _prep(body)
        her = (body.get("text") or body.get("her") or "").strip()
        res = opener.advise(a, rec, now=_now_of(body) or None, her=her)
        res["lines"] = opener.lines(res)
        return json_ok({"ok": True, "open": res})
    except Exception as exc:
        traceback.print_exc()
        return err("开话题判断失败：%s" % exc, 500)


@route("POST", "/api/skill/refusal")
def api_skill_refusal(h, q, body):
    """推进被拒的归因：ASD / 误区 / 阶段 / 节奏 / 真拒 —— 以及这一句该怎么调。"""
    u, e = _auth(h, q)
    if e:
        return e
    try:
        a, rec = _prep(body)
        her = (body.get("text") or body.get("her") or "").strip()
        res = refusal.assess(rec, her=her, a=a, when=a.get("when"))
        res["lines"] = refusal.text_lines(res)
        return json_ok({"ok": True, "refusal": res})
    except Exception as exc:
        traceback.print_exc()
        return err("归因失败：%s" % exc, 500)


@route("POST", "/api/skill/features")
def api_skill_features(h, q, body):
    """特征：116 项 / 6 组，按组返回（signal / time / acct / mem / qual / summary）。"""
    u, e = _auth(h, q)
    if e:
        return e
    try:
        her = (body.get("text") or body.get("her") or "").strip()
        a, rec = _prep(body)
        feat = a.get("features_full") or features.build(rec, her=her, now=_now_of(body))
        groups = features.groups(feat)
        want = body.get("group")
        if want:
            hit = [v for k, v in groups.items() if want in k]
            return json_ok({"ok": True, "group": want, "features": hit[0] if hit else {}})
        return json_ok({"ok": True, "count": len(feat), "features": feat, "groups": groups})
    except Exception as exc:
        traceback.print_exc()
        return err("特征计算失败：%s" % exc, 500)


@route("POST", "/api/skill/ledger")
def api_skill_ledger(h, q, body):
    """账本：会话切分、她的投入、走势。"""
    u, e = _auth(h, q)
    if e:
        return e
    try:
        a, rec = _prep(body)
        rep = a.get("ledger") or ledger.calibrate(rec, body.get("conv") or "默认")
        return json_ok({"ok": True, "ledger": rep, "lines": ledger.lines(rep)})
    except Exception as exc:
        traceback.print_exc()
        return err("账本计算失败：%s" % exc, 500)


@route("GET", "/api/skill/eval")
def api_skill_eval(h, q, body):
    """历史回放：17 条真实局面，现在还对几条（缓存 10 分钟）。"""
    u, e = _auth(h, q)
    if e:
        return e
    try:
        limit = int((body or {}).get("limit") or 0) or None
        now = time.time()
        if limit is None and _EVAL_CACHE["rep"] and now - _EVAL_CACHE["at"] < 600:
            rep = _EVAL_CACHE["rep"]
        else:
            rep = feval.run(limit=limit)
            if limit is None:
                _EVAL_CACHE.update({"at": now, "rep": rep})
        return json_ok({"ok": True, "eval": rep, "lines": feval.lines(rep)})
    except Exception as exc:
        traceback.print_exc()
        return err("回放失败：%s" % exc, 500)


@route("GET", "/api/skill/trace")
def api_skill_trace(h, q, body):
    """决策记录：最近 N 轮当时是怎么判的。"""
    u, e = _auth(h, q)
    if e:
        return e
    try:
        n = int((body or {}).get("n") or 20)
        rows = trace.recent(max(1, min(n, 200)))
        return json_ok({"ok": True, "n": len(rows), "traces": rows})
    except Exception as exc:
        traceback.print_exc()
        return err("读取决策记录失败：%s" % exc, 500)


@route("POST", "/api/skill/rank")
def api_skill_rank(h, q, body):
    """给候选话术打分排序（引擎自己的打分器，不调模型）。"""
    u, e = _auth(h, q)
    if e:
        return e
    try:
        import fusion_rank as ranker
        scripts = body.get("scripts") or []
        if isinstance(scripts, str):
            scripts = [x for x in scripts.split("\n") if x.strip()]
        if not scripts:
            return err("给 scripts（候选话术，一行一条）")
        her = body.get("text") or body.get("her") or ""
        cap = int(body.get("cap") or 30)
        hist = body.get("context") or []
        mem = body.get("memory") or ""
        if isinstance(mem, dict):
            mem = " ".join(str(v) for v in mem.values())
        rows = ranker.rank(scripts, her=her, cap=cap, history=hist, memory=mem)
        return json_ok({"ok": True, "ranked": rows})
    except Exception as exc:
        traceback.print_exc()
        return err("打分失败：%s" % exc, 500)


@route("POST", "/api/skill/plan")
def api_skill_plan(h, q, body):
    """三步剧本：该推到哪一步、每一步的判据、失败怎么退。"""
    u, e = _auth(h, q)
    if e:
        return e
    try:
        a, rec = _prep(body)
        her = (body.get("text") or body.get("her") or "").strip()
        goal = body.get("goal") or "auto"
        res = steps.steps(rec, her=her, goal=goal, temp=a.get("temp"),
                          attract=a.get("attract"),
                          avail=((a.get("signals") or {}).get("avail")))
        return json_ok({"ok": True, "plan": res, "lines": steps.lines(res)})
    except Exception as exc:
        traceback.print_exc()
        return err("剧本生成失败：%s" % exc, 500)


@route("POST", "/api/skill/stage")
def api_skill_stage(h, q, body):
    """阶段 + 阶梯：现在第几档、下一档还差什么。"""
    u, e = _auth(h, q)
    if e:
        return e
    try:
        a, rec = _prep(body)
        import fusion_stage as stage_mod
        import fusion_ladder as ladder_mod
        import fusion_meet as meet_mod
        sig = a.get("persona_sig") or a.get("sig") or {}
        ctx = rec.get("ctx") or []
        her_n = sig.get("her_count") or sum(1 for x in ctx if str(x).startswith("她"))
        my_n = sig.get("my_count") or sum(1 for x in ctx if str(x).startswith("我"))
        sig2 = dict(sig, her_count=her_n, my_count=my_n)
        stg = a.get("stage") or {}
        name = stg.get("name") if isinstance(stg, dict) else str(stg or "")
        base = stage_mod.ladder(sig2, len(ctx), her_n, a.get("temp"),
                               a.get("attract"), current=name)
        try:
            ready = meet_mod.readiness(a.get("text") or "", sig2, a.get("temp"), a.get("attract"))
        except Exception:
            ready = 0
        view = ladder_mod.ladder(name or base.get("stage") or "初识", sig2, a.get("temp"),
                                 readiness=ready, met=bool((a.get("memory") or {}).get("met")),
                                 confident=bool(stg.get("confident", True)) if isinstance(stg, dict) else True)
        return json_ok({"ok": True, "stage": stg, "ladder": base, "text": view})
    except Exception as exc:
        traceback.print_exc()
        return err("阶段判断失败：%s" % exc, 500)


@route("POST", "/api/skill/kb")
def api_skill_kb(h, q, body):
    """知识库检索：给一句话，回 top-k 条原则。"""
    u, e = _auth(h, q)
    if e:
        return e
    try:
        import fusion_knowledge as kb
        query = (body.get("q") or body.get("text") or "").strip()
        if not query:
            return err("给 q（要查的说法）")
        k = int(body.get("k") or 5)
        hits, backend = kb.search(query, k=max(1, min(k, 20)))
        return json_ok({"ok": True, "backend": backend, "hits": hits})
    except Exception as exc:
        traceback.print_exc()
        return err("检索失败：%s" % exc, 500)

# ---------------------------------------------------------------- 短别名
# 上层（前端、脚本、文档）习惯按能力名直呼，这里给一组不带 skill/ 前缀的别名，
# 指向同一批函数：/api/vet 与 /api/skill/vet 完全等价。
for _m, _pat, _fn in list(ROUTES):
    if _pat.pattern.startswith("^/api/skill/"):
        ROUTES.append((_m, re.compile(_pat.pattern.replace("/api/skill/", "/api/", 1)), _fn))