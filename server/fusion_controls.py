# -*- coding: utf-8 -*-
"""能力系统：把「判断结果」翻译成「这一轮该做什么」。

两层路由
--------
场景路由  8 个场景打分，选出前 2-3 个，决定 K 层往哪个方向检索
能力路由  场景 → CP（实战能力）→ FC（功能能力）→ hints（可外发提示）

五系统路由
----------
每一轮显式决定这五个系统要不要开、为什么。这不是装饰：
`expression` 关掉的时候 pipeline 就不会去调模型，省钱也省时
（判断为「不回」时按契约本来就不该生成话术）。

    judge      判断系统  永远开
    capability 能力系统  永远开
    memory     记忆系统  context 非空或有未过期线索
    knowledge  知识系统  需要落地话术时才检索
    expression 表达系统  只有「要回」的时候才调模型
"""

from __future__ import annotations

import math

import fusion_config as cfg
import fusion_knowledge as kb
import fusion_intent as intent
import fusion_subtext as subtext
import fusion_playbook as playbook
import fusion_distilled as distilled
import fusion_tension as tension
import fusion_persona as persona_mod
import fusion_stage as stage_mod
import fusion_meet as meet_mod

# 知识票权重上限（作用在胜出的那个场景上）。
#
# **默认 0 = 关闭，这是测出来的决定，不是没做完。** 依据见 fusion_config 的注释：
# 31 条实战案例上权重 1/2/3 都和关闭一样，抽查 8 条改写有 5 条改得更差。
# 打开后规则票是 2–5 分，2.0 足以在「两个场景接近」时翻盘，
# 又不足以推翻「明确要求停止联系 → 边界场景 5 分」这种决定性判断。
# 知识票权重：命中场景按差距加权后加到规则票上。
# 默认 2.0（开），依据见 fusion_config 里的「改过两次」记录。
KNOWLEDGE_WEIGHT = float(getattr(cfg, "KNOWLEDGE_WEIGHT", 2.0) or 0.0)

# 知识重排：检索命中的场景若已在规则前二里，就提到第一位。
# 只改顺序不改集合 —— 顺序决定「哪个能力先上、哪些提示先占位」，
# 集合决定「用不用这个能力」。前者风险小，所以可以吃更弱的检索信号。
KNOWLEDGE_REORDER = float(getattr(cfg, "KNOWLEDGE_REORDER", 0.0) or 0.0)

# 检索「有没有定论」的门槛。
#
# 实测：163 条原则都是同一种书面语短句，bge-m3 算出来的相似度全挤在 0.52–0.58。
# 场景之间的差距常常只有 0.005 —— 那不是信号，是噪声。
# 早先按 max 归一化，把 0.005 的差距放大成满票，于是「哈哈哈哈」被投给了
# 「开场与搭讪」，「被领导骂了」被投给了「废物测试」。
# 所以：差距小于 MIN_MARGIN 就认定检索无定论、不投票；差到 FULL_MARGIN 才给满票。
MIN_MARGIN = 0.012
STRONG_MARGIN = 0.03
FULL_MARGIN = 0.05

SCENE_BASE = {
    "opening": 0, "online": 0, "attract": 0,
    "date": 0, "test": 0, "emotion": 0, "close": 0, "boundary": 0,
}

# 类型 → 场景票。权重是「这条证据有多确定」，不是概率。
TYPE_VOTES = {
    "A": {"online": 3, "attract": 1},
    # B 是「她在说自己的事」。默认落在网聊节奏（接住那件事、别掉线），
    # 只有确实在说累/烦/难受时才让情绪场景赢 —— 那由 emotional_need 那一票负责。
    "B": {"online": 2, "emotion": 1, "attract": 1},
    "C": {"attract": 2, "emotion": 2},
    "D": {"emotion": 3, "boundary": 2},
    "E": {"online": 2, "close": 1},
    "Q": {"online": 2, "date": 2, "opening": 1},
    "X": {"boundary": 5},
    "N": {},
}

SIGNAL_VOTES = [
    ("stop_contact", {"boundary": 5}),
    ("correction", {"boundary": 3, "test": 1}),
    ("shit_test", {"test": 4}),
    ("protest", {"emotion": 3}),
    ("advance", {"date": 3, "opening": 2}),
    # 注意：这里**没有** invest（「我今天」「我朋友」）这一票。
    # 分享自己的日常是 B 型的基本动作，不等于吸引证据。
    # 给它投吸引票的结果是「我今天去公司楼下吃了那个面」被判成吸引场景，
    # 于是邀约类提示混进了一句家常聊天。
    ("emotional_need", {"emotion": 3}),
    ("ctx_hold", {"emotion": 4}),
    ("cold", {"online": 3, "opening": 1}),
    ("closing", {"close": 2}),
]


def score_scenes(a):
    scores = dict(SCENE_BASE)
    why = {k: [] for k in scores}

    votes = TYPE_VOTES.get(a.get("type"), {})
    for s, w in votes.items():
        scores[s] += w
        why[s].append("%s 型 +%d" % (a.get("type"), w))

    sig = a.get("signals") or {}
    for name, table in SIGNAL_VOTES:
        if not sig.get(name):
            continue
        for s, w in table.items():
            scores[s] += w
            why[s].append("%s +%d" % (name, w))

    # 废测有具体分类时加码：情绪型试探更接近「她要的是回应」而不是「她在考你」
    st = a.get("shit_test") or {}
    if st.get("kind") in ("jealousy", "nuclear"):
        scores["test"] += 2
        why["test"].append("废测:%s +2" % st.get("kind"))
    elif st.get("kind") in ("emotional",):
        scores["emotion"] += 2
        why["emotion"].append("情绪型废测 +2")

    # 间隔很凉时，节奏本身就是主要矛盾
    if a.get("tier") in ("冷", "凉了"):
        scores["online"] += 2
        why["online"].append("间隔%s +2" % a.get("tier"))

    return scores, why


def pick_scenes(scores, why, k=2):
    ranked = sorted(scores.items(), key=lambda kv: (-kv[1], kv[0]))
    picked = [(s, v) for s, v in ranked if v > 0][:k]
    if not picked:
        picked = [("online", 0)]
    return [s for s, _ in picked], why


def _dedupe(seq):
    seen, out = set(), []
    for x in seq:
        if x and x not in seen:
            seen.add(x)
            out.append(x)
    return out


def knowledge_votes(hits, weight=None, min_margin=None, full_margin=None):
    """把检索结果折算成场景票。

    返回 (votes, info)。

    - 检索命中带的是**语料阶段**（approach/online/base…），先按映射换成场景；
      `base` 是贯穿型，换不成任何具体场景，直接跳过（仍然计入统计）。
    - votes 里**最多一个场景**有票。给多个场景发牌等于把噪声摊平。
    - 每个场景的代表分用它**最好的一条**，不用求和：求和会偏向
      「这个场景在 top-k 里占了 3 条」这种检索偏好。
    - 差距小于 MIN_MARGIN 时不投票 —— 那是噪声，不是信号。
    """
    w = KNOWLEDGE_WEIGHT if weight is None else float(weight)
    lo = MIN_MARGIN if min_margin is None else float(min_margin)
    hi = FULL_MARGIN if full_margin is None else float(full_margin)
    info = {"per_scene": {}, "margin": 0.0, "conclusive": False, "strength": 0.0}
    if not hits:
        return {}, info

    s2c = kb.stage_to_scene()
    per, counts, skipped = {}, {}, 0
    for h in hits:
        stage = h.get("primary") or (h.get("stages") or [None])[0]
        scene = s2c.get(stage)
        if not scene:
            skipped += 1
            continue
        sc = float(h.get("score") or 0)
        per[scene] = max(per.get(scene, 0.0), sc)
        counts[scene] = counts.get(scene, 0) + 1
    if not per:
        info["skipped_crosscutting"] = skipped
        return {}, info

    ranked = sorted(per.items(), key=lambda kv: -kv[1])
    top_scene, top_v = ranked[0]
    second_v = ranked[1][1] if len(ranked) > 1 else 0.0
    margin = top_v - second_v

    # 诊断信息永远算出来，跟权重无关 —— 关掉投票也要能看见命中了哪些场景。
    info.update({"per_scene": {k: round(v, 4) for k, v in ranked},
                 "hits": counts, "top": top_scene,
                 "skipped_crosscutting": skipped,
                 "base_share": round(skipped / float(len(hits)), 3),
                 "margin": round(margin, 4), "conclusive": margin >= lo})

    if w <= 0 or hi <= 0 or margin < lo:
        return {}, info

    strength = min(1.0, margin / hi)
    info["strength"] = round(strength, 3)
    return {top_scene: round(w * strength, 3)}, info


def route(a, query=None, k_hits=None, weight=None, reorder=None, backend=None):
    """返回路由结果。纯函数，不打网络（K 检索由调用方传进来）。

    k_hits 非空时有两件事可做：
    1. 知识票（weight > 0）：给检索命中的场景加分，**可能改变集合**。默认关。
    2. 知识重排（reorder 或 KNOWLEDGE_REORDER）：只把已在集合里的场景提前，
       **一定不改集合**。这是「检索承重」里风险最小的一档。
    """
    rules, why = score_scenes(a)
    rules_scenes, _ = pick_scenes(rules, why, k=2)

    votes, k_info = knowledge_votes(k_hits, weight)
    scores = dict(rules)
    for s, v in votes.items():
        scores[s] = round(scores.get(s, 0) + v, 3)
        why.setdefault(s, []).append("知识命中 %d 条 +%.2f" % (
            k_info["hits"].get(s, 0), v))

    scenes, why = pick_scenes(scores, why, k=2)

    # ---- 知识重排 ----
    # 约束：检索给的场景必须**已经在规则的前二里**，否则不动。
    # 这样最坏情况也只是把两个候选换个先后，不会引入规则没考虑过的场景。
    use_reorder = KNOWLEDGE_REORDER if reorder is None else float(reorder)
    reordered = False
    if k_hits and use_reorder > 0:
        top = k_info.get("top")
        margin = float(k_info.get("margin") or 0.0)
        if (top and top in scenes and scenes[0] != top
                and margin >= MIN_MARGIN and k_info.get("conclusive")):
            scenes = [top] + [s for s in scenes if s != top]
            why.setdefault(top, []).append("知识重排：检索更指向这个场景（差 %.3f）" % margin)
            reordered = True

    # 检索置信度进判断：场景没判准时，结论不说到最满。
    # 依据错误管理理论：把「热 / 高」判错（越界推进）的代价，远高于判保守。
    if k_hits:
        margin = float(k_info.get("margin") or 0.0)
        sure = bool(k_info.get("conclusive")) and margin >= MIN_MARGIN
        if not sure:
            if a.get("attract") == "高":
                a["attract"] = "中"
                (a.setdefault("attract_reason", [])).append(
                    "场景没判准（检索差距 %.3f），先按「中」看" % margin)
            if a.get("temp") == "热":
                a["temp"] = "温"
                (a.setdefault("temp_reason", [])).append(
                    "场景没判准（检索差距 %.3f），先按「温」看" % margin)
        else:
            # 反方向也要用起来：检索**强指向**某个场景时，它是证据而不是噪音。
            # 门槛比「判准」更高（0.03 对 0.012），且必须她确实回应了 ——
            # 单方面热情配上一个「亲密」场景，不能当成她热。
            top = str(k_info.get("top") or "")
            top_votes = int((k_info.get("hits") or {}).get(top, 0) or 0)
            warm = top in ("close", "date", "attract")
            cold = top == "boundary"
            _sig = a.get("sig") or {}
            # 「她接话了」：回应了，或者这条本身有内容（四个字以上）。
            # 只看 responded 会把「没有上文」的对话全挡掉。
            engaged = bool(_sig.get("responded")) or int(_sig.get("cur_core_len") or 0) >= 4
            # 她已经要求停止联系 / 明显在收尾时，检索再「像亲密」也不上提。
            stopped = bool(a.get("stop_contact")) or a.get("type") == "X"
            # 上提要「检索本身可信」：只有 dense（向量）后端才允许抬温度/吸引；
            # sparse 是字符 2-gram，margin 0.04 这种差距完全可能只是字面撞词，
            # 拿它当证据会把「她说买猫没看中」判成 close / 热 / 高。
            dense_ok = (backend or "").lower() == "dense"
            if (dense_ok and warm and engaged and not stopped
                    and top_votes >= 2 and margin >= STRONG_MARGIN):
                if a.get("temp") == "温":
                    a["temp"] = "热"
                    (a.setdefault("temp_reason", [])).append(
                        "场景强指向 %s（差距 %.3f），温度上提一档" % (top, margin))
                if a.get("attract") == "中":
                    a["attract"] = "高"
                    (a.setdefault("attract_reason", [])).append(
                        "场景强指向 %s（差距 %.3f），吸引力上提一档" % (top, margin))
            elif cold and a.get("temp") == "热":
                a["temp"] = "温"
                (a.setdefault("temp_reason", [])).append(
                    "场景强指向 %s（差距 %.3f），温度降一档" % (top, margin))

    cp_map = kb.cp_of_scene()
    fc_map = kb.fc_of_scene()

    # ---- 能力：只从**主导场景**取，第二个场景只用来补足 ----
    # 之前把所有场景的 FC 并起来，导致主场景是「情绪」时，次要场景
    # 「吸引」带来的邀约提示也进了 prompt，模型就会答非所问。
    cps = []
    for s in scenes:
        got = cp_map.get(s) or []
        if got and not cps:
            cps.extend(got)
        elif got and len(cps) < 3:
            for c in got:
                if c not in cps:
                    cps.append(c)
    if not cps:
        cps = ["CP02"]

    per_scene_fc, fcs = [], []
    for s in scenes:
        row = []
        for c in cp_map.get(s) or []:
            for f in (kb.cp(c) or {}).get("fc") or []:
                if f not in row:
                    row.append(f)
        if not row:
            row = list(fc_map.get(s) or [])
        per_scene_fc.append(row)
        for f in row:
            if f not in fcs:
                fcs.append(f)
    if not fcs:
        fcs = ["FC03"]

    # ---- 提示：按场景优先级取，取满 4 条就停 ----
    # 提示不是越多越好。超过 4 条之后模型会挑一条最像「任务」的执行，
    # 而不是挑最贴合当前这句话的。
    # ---- 提示：按相关度排序取前 4 条 ----
    # 旧版按场景顺序「取满就停」，FC07（邀约安排）排在行内后面时永远进不了 prompt，
    # 于是出现了「move 说别给两个选项、hint 说要给两个选项」这种自相矛盾。
    # 现在每条提示算一个整数分：行内名次 > 场景分 > 条目顺序，排序后再截断。
    MAX_HINTS = 4
    cand, at = [], 0
    for s, row in zip(scenes, per_scene_fc):
        scene_w = int(math.floor(float(scores.get(s, 0)) + 0.5))
        for fi, f in enumerate(row):
            obj = kb.fc(f) or {}
            for h in obj.get("hints") or []:
                cand.append(((10 - fi) * 100000 + (scene_w + 100) * 1000 - at, at, h))
                at += 1
    cand.sort(key=lambda x: (-x[0], x[1]))
    hints = []
    for _key, _at, h in cand:
        if h in hints:
            continue
        hints.append(h)
        if len(hints) >= MAX_HINTS:
            break

    avoids, goals = [], []
    for s, row in zip(scenes, per_scene_fc):
        for f in row:
            obj = kb.fc(f) or {}
            for x in obj.get("avoid") or []:
                if x not in avoids and len(avoids) < 3:
                    avoids.append(x)
            if obj.get("goal") and obj["goal"] not in goals:
                goals.append(obj["goal"])

    theory = []
    for code, obj in (kb.load()["theory"] or {}).items():
        if set(obj.get("scenes") or []) & set(scenes):
            theory.append(code)

    reply = a.get("reply") or {}

    # 潜台词：表面是收尾，实际在要东西。
    # 必须在「回不回」之前判，否则「你忙吧」会先被 E 型收尾判成不回。
    sub = None
    if cfg.USE_SUBTEXT:
        sub = subtext.detect(a.get("text") or query or "", a.get("context"), a)
        if sub and not reply.get("should"):
            reply = {"should": True,
                     "label": "回。她说的是反话",
                     "reason": subtext.summary(sub)}
            a["reply"] = reply        # 界面上要能看到「为什么改判」

    need_reply = bool(reply.get("should"))
    need_knowledge = need_reply and bool((query or "").strip())
    sig = a.get("signals") or {}

    systems = {
        "judge": {"enabled": True, "why": "每轮都要判类型、间隔、温度"},
        "capability": {"enabled": True,
                       "why": "场景 %s → CP %s → FC %s" % (",".join(scenes),
                                                         ",".join(cps), ",".join(fcs))},
        "memory": {"enabled": bool(sig.get("has_context")),
                   "why": "有上文" if sig.get("has_context") else "无上文，不读记忆"},
        "knowledge": {"enabled": need_knowledge,
                      "why": ("检索 K 层确认场景与提示" if need_knowledge
                              else "不需要落地话术，不做检索")},
        "expression": {"enabled": need_reply,
                       "why": ("要回，调用模型生成话术" if need_reply
                               else "判断为不回，按契约不生成话术：%s" % (reply.get("reason") or ""))},
    }

    # ---- 意图指令：比方法论原则更具体，排在最前面 ----
    # 抽象原则区分不了「她问周末有空吗」和「她抱怨你不找她」，
    # 而这两句该回的东西完全不同。这条补的就是那个缺口。
    # 带上文：同一句「明天再说吧」，在刚吵完架和刚聊得热的时候含义相反
    action, intent_name = intent.directive(
        a.get("text") or query or "", a.get("context"))
    if action:
        hints = [action] + [h for h in hints if h != action]
        hints = hints[:MAX_HINTS]
        hints = [action] + hints[1:]

    # 潜台词比意图更靠近「她到底想什么」，放在意图之前
    if sub:
        hints = [sub["directive"]] + [h for h in hints if h != sub["directive"]]
        hints = hints[:MAX_HINTS]
        # 字面收尾类的提示和潜台词冲突，一并摘掉
        hints = [h for h in hints
                 if not ("收尾" in h or "停干净" in h or "不回" in h)]
        if intent_name == "closing":
            # 字面收尾的意图和潜台词是矛盾的：一个是「停干净」，
            # 一个是「把话接回来」。有潜台词时以潜台词为准。
            intent_name, action = None, ""

    move = playbook.pick(intent_name, a.get("type"), (scenes or [None])[0])
    if sub:
        # 潜台词有自己的结构，比按类型选的更准 —— 直接顶掉
        move = dict(subtext.MOVES[sub["kind"]],
                    name="潜台词：" + sub["label"])

    # 从蒸馏手册里找导师在类似处境下的做法（零依赖检索，毫秒级）
    stage = (scenes or [None])[0]
    mentor = []
    # MRW_MENTOR=0 关掉做法检索，用于 A/B（默认开）
    if cfg.USE_MENTOR and not sub:
        try:
            q = (a.get("text") or "") + " " + (query or "")
            # 她这句话太短，光靠字面对不上做法标题 —— 补同义检索词
            q += " " + intent.SEARCH_TERMS.get(intent_name, "")
            mentor = distilled.search(q, stage=stage, k=2)
        except Exception:
            mentor = []

    # 性格画像与推进阻力：这两条决定「怎么说」，排在提示最前面。
    # 同一个意思对不同的人说法不同；她挡推进时先降成本，不加压。
    persona = persona_mod.profile(
        a.get("persona_sig") or a.get("sig") or a.get("signals") or {})
    asd = persona_mod.asd_hint(a.get("text") or "", intent_name, a.get("temp")) if need_reply else None
    ph = persona_mod.persona_hint(persona) if need_reply else None
    # 阶段：同一句话在不同阶段该做的事不一样（初识只求她回，约会阶段要定死时间）。
    # 证据不够时不说话，别用一个猜出来的阶段把话术带偏。
    ctx_len = len(a.get("context") or [])
    stage_view = stage_mod.detect(a.get("persona_sig") or a.get("sig") or {}, ctx_len)
    sh = stage_view[1] if (need_reply and stage_view[2]) else None
    mh = None
    if need_reply:
        mh = meet_mod.meet_hint(
            a.get("text") or "",
            sig=a.get("persona_sig") or a.get("sig") or {},
            temp=a.get("temp"),
            attract=a.get("attract"),
            context=a.get("context") or [],
            stage=stage_view[0],
        )
    front = [x for x in (asd, ph, mh, sh) if x]
    if front:
        # 意图/潜台词指令说的是「这一句具体做什么」，比画像更硬，必须留在第一位；
        # 画像与降成本打法插在它后面。
        pinned = [x for x in (action, (sub or {}).get("directive")) if x]
        head = [hints[0]] if hints and hints[0] in pinned else []
        rest = [h for h in hints if h not in front and h not in head]
        hints = (head + front + rest)[:MAX_HINTS]

    return {
        "intent": intent_name,
        "subtext": sub,
        "action": action,
        "move": move,
        "mentor": mentor,
        "stage": {"name": stage_view[0], "hint": stage_view[1], "confident": stage_view[2]},
        "scenes": scenes,
        "rules_scenes": rules_scenes,
        "scene_scores": scores,
        "rule_scores": rules,
        "knowledge_votes": votes,
        "knowledge_info": k_info,
        # kb_changed 指「集合变了」；kb_reordered 指「只是顺序变了」。
        # 两个分开记，评测里才能分别算账。
        "kb_changed": set(scenes) != set(rules_scenes),
        "kb_reordered": reordered,
        "scene_why": {s: why.get(s, []) for s in scenes},
        "cp": cps,
        "fc": fcs,
        "hints": [h for h in _dedupe(hints) if h and h.strip()],
        "avoid": _dedupe(avoids),
        "goals": _dedupe(goals),
        "theory": theory,
        # 性张力：只在要回的时候给一条「收/放」的指令，不改判断、不上界面。
        "tension": tension.tension_hint(a, intent_name) if need_reply else None,
        "persona": persona,
        "asd": asd,
        "systems": systems,
        "k_hits": k_hits or [],
    }


def annotate_knowledge(routed, hits, backend=None):
    """把检索结果记进路由结果，供前端和评测看。

    注意：这里**不再改场景**。改场景是 route(k_hits=...) 的职责，
    这里只做记录，避免同一个决定被两处代码改写。
    """
    if not hits:
        routed.setdefault("knowledge_scenes", [])
        routed["knowledge_confirms"] = None
        return routed
    votes, info = knowledge_votes(hits)
    routed["knowledge_info"] = info
    routed["knowledge_scenes"] = [
        {"scene": s, "score": v, "hits": (info.get("hits") or {}).get(s, 0)}
        for s, v in (info.get("per_scene") or {}).items()
    ]
    routed["knowledge_backend"] = backend
    routed["knowledge_conclusive"] = bool(info.get("conclusive"))
    routed["knowledge_margin"] = info.get("margin")
    top = info.get("top")
    if top:
        routed["knowledge_top"] = top
        routed["knowledge_confirms"] = top in (routed.get("rules_scenes") or [])
    return routed


# 旧名字，保留给已经写好的调用方；行为等同 annotate_knowledge。
boost_from_knowledge = annotate_knowledge
