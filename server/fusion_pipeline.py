# -*- coding: utf-8 -*-
"""编排：一次请求从头走到尾。

顺序固定，每一步都能单独测：

  1 记忆    取会话、上文、线索、上次互动时间
  2 判断    类型 / 间隔 / 温度 / 吸引 / 停联 / 纠正 / 废测
  3 路由    场景 → CP → FC → 可选提示；同时决定五系统开关
  4 检索    只在「要回」时检索 K 层，用命中结果给场景加权
  5 投影    project_selected() 白名单化，然后 audit() 扫一遍原文
  6 生成    只有 expression 开着才调模型
  7 组装    四段输出

第 5 步在生成之前，不是之后：发给模型的内容本身就必须已经干净，
不能先生成再检查 —— 那时候课程原文已经出门了。
"""

from __future__ import annotations

import re
import time

import fusion_config as cfg
import fusion_controls as controls
import fusion_knowledge as kb
import fusion_facts as facts
import fusion_memory as mem
import fusion_render as render
import fusion_member_policy as policy
import fusion_model as model
import fusion_persona as persona
import fusion_stage as stage_mod
import fusion_runtime as runtime
import fusion_examples as examples
import fusion_web_context as ctx

# skill v22 决策层（本地判定，不联网）
import fusion_when as when
import fusion_refusal as refusal
import fusion_steps as steps
import fusion_repeat as repeat
import fusion_slope as slope
import fusion_features as features_full
import fusion_ledger as ledger
import fusion_vet as vet
import fusion_open as opener
import fusion_trace as trace

SCENE_NAMES = None


def _profile_view(profile, ctx_in, a, conv_name=""):
    """把「关系档案 + 上文 + 本轮判断」拼成 skill 侧 rec 的形状。

    skill 的 when/steps/repeat/slope 都吃一个 rec（store 里那份对象档案）。
    站点这边档案由浏览器带上来，字段可能缺 —— 缺的按缺的算，
    不拿默认值假装知道（比如没有 timeline 就不判斜率）。
    """
    p = dict(profile or {})
    out = {
        "name": p.get("name") or conv_name or "默认",
        "ctx": list(ctx_in or []),
        "channel": p.get("channel") or "wechat",
        "last_ts": p.get("last_ts") or "",
        "active_hours": p.get("active_hours"),
        "mine_streak": p.get("mine_streak") or 0,
        "last_speaker": p.get("last_speaker"),
        "loops": p.get("loops") or [],
        "timeline": p.get("timeline") or [],
        "memory": {
            "stage": p.get("stage") or (a or {}).get("stage"),
            "inside": p.get("inside") or "",
            "taboo": p.get("taboo") or "",
            "her_msgs": p.get("her_msgs"),
            "me_msgs": p.get("me_msgs"),
        },
    }
    return out


def _session_id(user_id, conv_name):
    """给模型网关用的稳定会话 id。

    OpenCode Go 用它做路由和 prompt 缓存优化；换个名字就该换会话，
    所以 id 由「用户 + 会话名」算出来，同一段对话每轮都一样。
    """
    import hashlib
    raw = "%s|%s" % (user_id or 0, conv_name or "默认")
    return "mrw-" + hashlib.sha1(raw.encode("utf-8")).hexdigest()[:16]


def prepare(text, context=None, conv=None, user_id=None, ts=None,
            with_model=True, want=2, memory=None, facts_in=None):
    """前置阶段：记忆 → 判断 → 路由 → 检索 → 投影 → 审计。

    把这一段单独拆出来的原因：流式接口需要在**生成之前**就把「判断」「回不回」
    两段推给前端，让用户先看到结论、再等那句话。逻辑和 `analyze()` 完全一致，
    只是不包含生成和组装。
    """
    t0 = time.time()
    text = (text or "").strip()
    if not text:
        raise ValueError("她的话不能为空")
    ctx_in = [str(x).strip() for x in (context or []) if str(x).strip()][-12:]
    conv_name = conv or "默认"
    # 关系档案原样留一份：下面会把它压成提示词文本，但 v22 的时机/剧本/
    # 曲线要读 stage / inside / timeline 这些结构化字段，得在压缩前抓住。
    profile = memory if isinstance(memory, dict) else {}
    memory = ctx.memory_block(profile)

    # 1 记忆
    conv_row = None
    hist = []
    clues = []
    last_ts = None
    # ---- 无状态模式：服务端不碰对话内容 ----
    # 上文由客户端随请求带上来（context），事实也由客户端带（facts_in）。
    if cfg.STATELESS:
        last_ts = ts
        mem_facts = [f for f in (facts_in or []) if isinstance(f, dict)][:4]
    elif user_id:
        conv_row = ctx.ensure_conv(user_id, conv_name)
        hist = ctx.history(user_id, conv_row["id"], limit=8)
        # 只带最近两小时内的上文。几小时前的旧话对新话题是噪声，
        # 而且会让模型把两个不相干的话题缝在一起。
        #
        # 锚点是**这段对话自己最后一条**，不是当前的墙钟：
        # 导入的历史聊天停在八天前，用墙钟当锚点会把整段都滤掉，
        # 于是「她以前说过的话」一条也进不了提示。
        anchor = max([h.get("ts") or 0 for h in hist] or [0]) or time.time()
        cutoff = anchor - cfg.CONTEXT_TTL_MIN * 60
        hist = [h for h in hist if (h.get("ts") or 0) >= cutoff]
        last_ts = ctx.last_activity(user_id, conv_row["id"])
        clues = ctx.clues(user_id, conv_row["id"])
    if not ctx_in and hist:
        ctx_in = [h["text"] for h in hist if h["role"] == "her"][-4:]

    # 长期记忆：跨会话的事实（她妈催婚、她喜欢火锅…）。
    # 无状态模式下由客户端带上来；有状态模式从库里查。
    if not cfg.STATELESS:
        mem_facts = []
        if cfg.USE_FACTS and user_id and conv_row:
            try:
                mem_facts = facts.search(user_id, conv_row["id"], text, k=4)
            except Exception:
                mem_facts = []

    # 关系档案：**由客户端随请求带上来**，服务端不落库。
    # 用户要求「记忆存在本地」，所以这里只做格式化和外发审计，不做持久化。

    # 2 判断
    # 注意 `ts` 是**她上一条**的时间，不是当前这条：间隔＝墙钟 − ts。
    # 之前试过把 now 也钉成 ts（想让「刚说完」不显示间隔），结果把
    # 「隔了 100 小时」整段吃掉，样本对拍立刻炸 —— 别这么干。
    # 客户端时钟可能比服务器快，负的间隔在 `compute_interval` 里夹到 0。
    a = runtime.analyze(text, context=ctx_in, last_activity=last_ts or ts,
                        hist=hist)
    a["signals"]["has_context"] = bool(ctx_in or clues)
    a["context"] = ctx_in
    a["clues"] = clues

    # 会话记忆：这段关系之前走到哪了（说了什么在 turns 里，这里算「状态怎么变的」）
    prev_turns = []
    if not cfg.STATELESS and user_id and conv_row:
        try:
            prev_turns = ctx.turns(user_id, conv_row["id"], limit=mem.HISTORY_TURNS)
        except Exception:
            prev_turns = []
    before = mem.from_turns(prev_turns)
    a["memory_before"] = before

    # 推进门槛：情绪 + 吸引都到位才允许「转下一步」。
    # 先算一遍是为了在路由前摘掉「推进」类信号；但路由会改写 temp/attract
    # （知识票升档、判不准降档），所以最终对外的那份 gate 必须在路由后重算，
    # 否则同一份输出会出现 temp=热、gate.temp=温 两个温度。
    early_gate = runtime.advance_gate(a)
    a["gate"] = early_gate
    a["memory"] = mem.merge(before, a)
    if not a["gate"]["advance"]:
        # 门槛没过就把「推进」类目标摘掉，免得模型自己加戏去约
        a["signals"]["advance"] = False

    # 3 路由（第一遍：只有规则票，用来决定要不要花时间检索）
    routed = controls.route(a, query=text)
    a["stage"] = (routed or {}).get("stage")

    # 4 检索 → 带知识票重路由
    #
    # 两遍路由是有意的：检索要花时间，而「判断为不回」的轮次不该花这个时间。
    # 第一遍纯规则跑出来就能决定要不要检索；第二遍把知识票加进场景分数。
    # 不加场景过滤地全局检索 —— 加了过滤就只能确认、永远推翻不了规则。
    if routed["systems"]["knowledge"]["enabled"]:
        query = text if not ctx_in else text + " " + " ".join(ctx_in[-2:])
        hits, backend = kb.search(query, k=8)
        if hits:
            rules_view = routed
            routed = controls.route(a, query=text, k_hits=hits, backend=backend)
            routed["k_hits"] = hits
            # 第一遍的能力选择留档，方便对比「知识票到底改了什么」
            routed["rules_cp"] = rules_view.get("cp")
            routed["rules_fc"] = rules_view.get("fc")
        controls.annotate_knowledge(routed, hits, backend)

    # 路由跑完，temp/attract 已是最终值 → 门槛重算；早先判「不能推进」的一律保持
    gate = runtime.advance_gate(a)
    if not early_gate.get("advance"):
        gate["advance"] = False
        # 用最终判断（含检索降档）的结论写理由，别再回退到 early_gate：
        # 那会把「吸引中」的理由留在「吸引高」的档位上，两侧实现也对不上。
        gate["reason"] = gate.get("reason") or early_gate.get("reason")
    a["gate"] = gate

    # 4.5 skill v22 决策层：时机 / 三步剧本 / 自我重复 / 投入曲线
    # 这一层全部是本地计算（不联网、不调模型），所以放在生成之前，
    # 让「判断」「回不回」「什么时候发」一起推给前端。
    _rec = _profile_view(profile, ctx_in, a, conv_name)
    # 4.6 skill v23 账本层：时间线优先取消息表，其次取上下文里内嵌的时间戳
    # 一条时间线都没有时特征层照样能跑（时间类特征退化成 0），不要因此抛。
    try:
        _tl = ledger.timeline(_rec, conv_id=(conv_row or {}).get("id"), user_id=user_id)
        if _tl and not _rec.get("timeline"):
            _rec["timeline"] = [{"t": x.get("at"), "who": x.get("who"),
                                 "n": x.get("n")} for x in _tl]
    except Exception:
        pass
    try:
        a["ledger"] = ledger.calibrate(_rec, conv_name,
                                       conv_id=(conv_row or {}).get("id"),
                                       user_id=user_id)
    except Exception as exc:
        a["ledger"] = {"name": conv_name, "stats": {}, "trend": {},
                       "notes": ["账本算失败：%s" % exc]}
    try:
        a["features_full"] = features_full.build(_rec, her=text, now=ts or last_ts or None)
        a["features_groups"] = features_full.groups(a["features_full"])
    except Exception as exc:
        a["features_full"] = {"_error": "特征算失败：%s" % exc}
        a["features_groups"] = {}
    try:
        a["open"] = opener.advise(a, _rec, now=ts or last_ts or None, her=text)
    except Exception as exc:
        a["open"] = {"can_open": None, "reasons": ["开话题判断失败：%s" % exc]}
    try:
        a["when"] = when.decide(_rec, now=ts or last_ts or None, her=text)
        a["when_line"] = when.line(_rec, now=ts or last_ts or None)
    except Exception as exc:      # 时机算不出来不该拖垮整轮
        a["when"] = {"verdict": "时机判断失败：%s" % exc, "reasons": []}
        a["when_line"] = ""
    try:
        a["steps"] = steps.steps(_rec, her=text, temp=a.get("temp"),
                                 attract=a.get("attract"),
                                 avail=(a.get("signals") or {}).get("avail"))
    except Exception as exc:
        a["steps"] = {"goal": "keep", "ok": False, "missing": ["剧本生成失败：%s" % exc],
                      "turns": [], "note": []}
    try:
        a["repeat"] = repeat.report(_rec)
    except Exception:
        a["repeat"] = {"lines": [], "n_lines": 0, "top": [], "notes": []}
    try:
        a["slope"] = slope.curve(_rec, conv_name)
        # 推进被拒的归因：ASD / 误区 / 阶段 / 节奏 / 真拒。要看「上一句我们推了什么、
        # 她怎么回的」，所以放在 rec 与 when 都算完之后。
        try:
            a["refusal"] = refusal.assess(_rec, her=text, a=a, when=a.get("when"))
        except Exception as e:  # noqa: BLE001
            a["refusal"] = {"pushed": False, "refused": False, "causes": [],
                            "primary": None, "lines": [],
                            "error": "归因算不出来：%s" % e}
    except Exception as exc:
        a["slope"] = {"name": conv_name, "points": [], "n": 0, "slopes": {},
                      "level": None, "warning": None, "notes": ["曲线算失败：%s" % exc]}

    # 5 投影 + 审计（在生成之前）
    # 事实放在最后一次路由之后挂上去：中途可能重路由，新 dict 会把它丢掉
    routed["facts"] = mem_facts

    selected = policy.project_selected(routed, a)
    for_model = policy.model_view(selected)
    leaks = policy.audit(for_model)
    if leaks:  # 理论上到不了这里；到了说明白名单被污染，宁可失败也不外发
        raise AssertionError("投影结果含课程原文：%r" % leaks[:2])

    # 关系档案是用户手写的自由文本，也会进提示词 —— 必须一起过审计。
    # 漏掉这一路的后果是：用户把课程原文粘进档案框，就绕过了整条外发边界。
    mem_leaks = policy.audit(memory) if memory else []
    if mem_leaks:
        raise ValueError(
            "关系档案里出现了课程原文（%s…），请删掉再试" % mem_leaks[0][:8])

    return {
        "t0": t0, "text": text, "ctx_in": ctx_in, "conv_name": conv_name,
        "rec": _rec,
        "conv_row": conv_row, "clues": clues, "a": a, "routed": routed,
        # 发回浏览器的版本：导师做法 / 动作 / 提示 / 禁忌一律不出服务器
        "selected": policy.client_view(selected),
        "mentor": routed.get("mentor") or [], "for_model": for_model, "user_id": user_id,
        "memory": memory,
        "session": _session_id(user_id, conv_name),
        # 回不回是「不回」时不该调模型 —— 这里的判断和 analyze() 里那句
        # `with_model and expression.enabled` 完全一致，别分叉。
        "can_generate": bool(with_model
                             and routed["systems"]["expression"]["enabled"]),
        "want": want,
    }


def _model_view(state):
    """给模型看的那一份，额外塞一句「上一轮为什么被拒」。

    只进生成这一路，不进 state["for_model"]：那个对象会进 fixture 与 API，
    多一行就与前端 TS 镜像对不上（parity 会红 560 条）。
    """
    fm = dict(state.get("for_model") or {})
    rf = (state.get("a") or {}).get("refusal") or {}
    try:
        if rf.get("refused") and rf.get("primary"):
            p = rf["primary"]
            fm["hints"] = (["上一轮推进被拒（%s）：%s" % (p.get("label"), p.get("fix"))]
                           + list(fm.get("hints") or []))[:6]
        elif (rf.get("drift") or {}).get("kind"):
            d = rf["drift"]
            fm["hints"] = (["她没按预期的方向走（%s）：%s" % (d.get("kind"), d.get("fix"))]
                           + list(fm.get("hints") or []))[:6]
    except Exception:  # noqa: BLE001
        pass
    return fm


def _guard_output(gen, for_model):
    """输出侧护栏：模型吐出来的话，也要过一遍外发检查。

    查三件事，任一命中就整条丢弃：
    1. 课程原文片段（和输入侧同一把尺子：8 字连续片段）
    2. 提示词泄漏（模型把 system/hint 原文复述出来）
    3. 禁词（和 K 层构建时同一个 BANNED 名单）

    为什么不重试：重试会把延迟翻倍，而这三类命中本身就说明这次输入有问题
    （注入、极端 prompt），换一次大概率还是错的。让它失败，用户重贴一句更清楚的话，
    比再等十秒强。
    """
    if not gen or not gen.get("scripts"):
        return gen
    blob = "\n".join(str(s) for s in gen["scripts"])
    bad = []
    # 允许模型复述 k_evidence.example 那 35 字（它是唯一获准外发的原文）
    if policy.audit({"out": blob,
                     "k_evidence": (for_model or {}).get("k_evidence")}):
        bad.append("课程原文片段")
    for marker in ("系统提示", "system prompt", "以下是你要遵守"):
        if marker in blob:
            bad.append("提示词泄漏:%s" % marker)
    for w in getattr(cfg, "BANNED_TERMS", ()):
        if w and w in blob:
            bad.append("禁词:%s" % w)
    if bad:
        gen = dict(gen)
        gen["scripts"] = []
        gen["error"] = "输出未通过外发检查（%s），已丢弃" % "、".join(bad[:2])
        gen["provider"] = gen.get("provider")
    return gen


def _persist_turn(state, out):
    """把这轮结论存进 turns 表，切走再切回来能原样复原。

    存失败不能让请求失败：历史复原是「nice to have」，
    为了它把一次成功的分析变成 500 是本末倒置。
    """
    conv_row = state.get("conv_row")
    uid = state.get("user_id")
    if not conv_row or not uid:
        return
    try:
        ctx.add_turn(uid, conv_row["id"], state.get("text") or "", out)
    except Exception:
        pass
    # 睡眠期抽取：丢进队列，后台线程慢慢抽，不占用户等待时间
    try:
        msgs = [c for c in (state.get("ctx_in") or [])][-3:] + [state.get("text") or ""]
        if cfg.USE_FACTS:
            facts.enqueue(uid, conv_row["id"], None, msgs)
    except Exception:
        pass


def finish(state, gen, persist=True):
    """生成之后：过输出侧护栏 → 组装四段 → 落库 → 返回完整结构。"""
    a = state["a"]
    routed = state["routed"]
    selected = state["selected"]
    for_model = state["for_model"]
    if gen is not None:
        gen = _guard_output(gen, for_model)
    # 输出侧体检：候选话术过 skill 的 S 组（30 字硬线 / 问号 / 编造 / 阶段越界 / 连发）
    # 只记录不拦：拦不拦由前端与用户决定，引擎负责把问题说清楚。
    try:
        _v = vet.validate_scripts(
            (gen or {}).get("scripts") or [], state.get("rec") or {},
            her=state.get("text") or "", cap=30)
        a["vet"] = _v.as_dict() if hasattr(_v, "as_dict") else _v
    except Exception as exc:
        a["vet"] = {"ok": False, "errors": ["体检失败：%s" % exc], "warns": [],
                     "passed": 0, "total": 0}

    output, blocks = render.assemble(a, routed, selected, gen, a.get("gate"))

    if persist and not cfg.STATELESS and state.get("user_id") and state.get("conv_row"):
        uid = state["user_id"]
        cid = state["conv_row"]["id"]
        ctx.add_message(uid, cid, "her", state["text"])
        if gen and gen.get("scripts"):
            ctx.add_message(uid, cid, "suggestion", gen["scripts"][0])
        ctx.add_clues(uid, cid, state["text"])

    out = _result(state, gen, output, blocks)
    try:
        trace.log(trace.summary(dict(a, conv=state.get("conv_name"),
                                     text=state.get("text"))))
    except Exception:
        pass
    if persist and not cfg.STATELESS:
        _persist_turn(state, out)
    return out


def analyze(text, context=None, conv=None, user_id=None, ts=None,
            with_model=True, want=2, memory=None, persist=True, facts_in=None):
    """跑完整条链。返回 dict，含输出文本与全部中间结论。

    persist=False 用于**导入历史**：那种场景只想要判断结果，
    不想把同一句话再当成「刚发生的一轮」写进库（会把时间线搞乱）。
    """
    state = prepare(text, context, conv, user_id, ts, with_model, want,
                    memory=memory, facts_in=facts_in)
    gen = None
    if state["can_generate"]:
        gen = model.generate(state["a"], _model_view(state),
                             context=state["ctx_in"], want=want,
                             memory=state.get("memory") or "",
                             session=state.get("session"),
                             example=examples.pick(text))
    return finish(state, gen, persist=persist)


def analyze_stream(text, context=None, conv=None, user_id=None, ts=None,
                   want=2, memory=None, facts_in=None, alive=None):
    """流式版 analyze。yield (event, payload)：

    ("meta", {...})      判断 / 回不回 两段先给出来，用户不用等模型
    ("start", provider)  开始生成
    ("delta", 文本)      句子的增量
    ("done", 完整结果)   和 analyze() 同构，前端用它替换临时态
    ("error", 消息)      生成失败（判断结论仍然有效）

    为什么先给 meta：判断和路由只要几十毫秒，生成要 2–25 秒。
    让用户先看到「回不回」再等那句话，比盯着一个转圈好得多。

    alive: `() -> bool`，由 SSE 层传进来（`lambda: not sse.dead`）。
    客户端断开后生成器就地停止，不再为没人看的请求继续付费。
    """
    state = prepare(text, context, conv, user_id, ts, True, want,
                    memory=memory, facts_in=facts_in)
    a = state["a"]
    routed = state["routed"]

    # 先给用户能确定的两段
    yield ("meta", {
        "blocks": [
            {"name": "判断",
             "body": render.judgment_block(a, routed, state["selected"], a.get("gate"))},
            {"name": "回不回", "body": (a.get("reply") or {}).get("label") or "不回"}],
        "analysis": {"type": a["type"], "confidence": a["confidence"],
                     "temp": a["temp"], "attract": a["attract"],
                     "reply": a["reply"], "gate": a.get("gate"),
                     "intent": routed.get("intent")},
        "routing": {"scenes": routed["scenes"],
                    "scene_names": [render.scene_name(s) for s in routed["scenes"]]},
    })

    if not state["can_generate"]:
        yield ("done", finish(state, None))
        return

    gen = None
    for event, payload in model.generate_stream(
            a, _model_view(state), context=state["ctx_in"],
            memory=state.get("memory") or "",
            session=state.get("session"),
            example=examples.pick(text),
            alive=alive):
        if event == "final":
            gen = payload
            continue
        yield (event, payload)

    if alive is not None:
        try:
            if not alive():
                return
        except Exception:
            pass
    yield ("done", finish(state, gen))



def _stage_view(a, state):
    sv = stage_mod.detect(a.get("persona_sig") or a.get("sig") or {},
                          len(state.get("ctx_in") or []))
    return {"stage": sv[0], "hint": sv[1], "confident": sv[2]}


def _profile_out(rec):
    """把 rec 里跟判断有关的档案字段压成一小块，放进 analysis。"""
    mem = (rec or {}).get("memory") or {}
    st = mem.get("stage")
    if isinstance(st, dict):
        st = st.get("name") or st.get("stage")
    return {
        "name": (rec or {}).get("name") or "",
        "channel": (rec or {}).get("channel") or "wechat",
        "stage": st or None,
        "inside": mem.get("inside") or "",
        "taboo": mem.get("taboo") or "",
        "mine_streak": int((rec or {}).get("mine_streak") or 0),
        "last_speaker": (rec or {}).get("last_speaker"),
        "her_msgs": mem.get("her_msgs"),
        "me_msgs": mem.get("me_msgs"),
    }
def _result(state, gen, output, blocks):
    a = state["a"]
    routed = state["routed"]
    selected = state["selected"]
    t0 = state["t0"]
    conv_name = state["conv_name"]
    clues = state["clues"]
    mentor_ids = [m.get("id") for m in (state.get("mentor") or []) if m.get("id")]

    return {
        "ok": True,
        "output": output,
        "blocks": [{"name": k, "body": v} for k, v in blocks],
        "analysis": {
            "type": a["type"], "type_reason": a["type_reason"],
            "confidence": a["confidence"],
            "temp": a["temp"], "temp_reason": a["temp_reason"],
            "attract": a["attract"], "attract_reason": a["attract_reason"],
            "attract_evidence": a["attract_evidence"],
            "tier": a["tier"], "interval_hours": a["interval_hours"],
            "stop_contact": a["stop_contact"],
            "message_function": a["message_function"],
            "shit_test": a["shit_test"],
            "cautions": a["cautions"],
            "reply": a["reply"],
            "mentor_ids": mentor_ids,
            # 推进门槛：情绪和吸引都到位才允许「转下一步」
            "gate": a.get("gate") or {},
            "intent": routed.get("intent"),
            "memory": a.get("memory") or {},
            # 关系档案里真正影响判断的那几位（skill 的 rec 字段）：阶段 / 内部梗 /
            # 禁忌 / 我连发几条 / 上一条谁说的。前端拿到就能直接显示「档案现状」，
            # 不用自己从请求体反推。
            "profile": _profile_out(state.get("rec") or {}),
            # 她的性格短标签：从上下文判，判不出是「暂定」
            "persona": persona.view(a.get("persona_sig") or a.get("sig") or {},
                                    len(state.get("ctx_in") or []) + 1),
            # 关系阶段：初识/网聊/暧昧/约会/关系/摩擦，证据不够时界面显示「暂定」
            "stage": _stage_view(a, state),
            "gate_text": render.gate_summary(a.get("gate")),
            "features": a["features"],
            # skill v22 决策层：时机 / 三步剧本 / 自我重复 / 走势（结构化，供前端与接口用）
            "skill": {
                "when": a.get("when") or {},
                "when_line": a.get("when_line") or "",
                "steps": a.get("steps") or {},
                "repeat": a.get("repeat") or {},
                "slope": a.get("slope") or {},
                "refusal": a.get("refusal") or {},
                "ledger": a.get("ledger") or {},
                "features_full": a.get("features_full") or {},
                "features_groups": a.get("features_groups") or {},
                "open": a.get("open") or {},
                "vet": a.get("vet") or {},
            },
        },
        "routing": {
            "scenes": routed["scenes"],
            "scene_names": [render.scene_name(s) for s in routed["scenes"]],
            "rules_scenes": routed.get("rules_scenes") or [],
            "kb_changed": bool(routed.get("kb_changed")),
            "kb_reordered": bool(routed.get("kb_reordered")),
            "knowledge_votes": routed.get("knowledge_votes") or {},
            "capabilities": routed["cp"],
            "features": routed["fc"],
            "systems": routed["systems"],
            "knowledge_scenes": routed.get("knowledge_scenes") or [],
            "knowledge_confirms": routed.get("knowledge_confirms"),
            # base（贯穿全程）在命中里占多少。
            # 检索回来的全是 base，说明这条消息讲的是通用状态而不是某个场景，
            # 这时候没有票可投是正常的，不是检索失效 —— 把它显式报出来，
            # 免得看诊断的人以为是 bug。
            "knowledge_base_share": (routed.get("knowledge_info") or {}).get("base_share"),
        },
        # 发回浏览器的版本：导师做法 / 动作 / 提示 / 禁忌一律不出服务器
        "selected": policy.client_view(selected),
        "generation": gen,
        "clues": clues,
        "conversation": conv_name,
        "privacy": cfg.PRIVACY,
        "provider": (gen or {}).get("provider"),
        "elapsed_ms": int((time.time() - t0) * 1000),
    }
