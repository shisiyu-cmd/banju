"""关系阶段判断。

为什么只用六档
--------------
课程里的九阶段（搭讪、认识、网聊、线下、收尾、TD、长期、冲突、挽回）
是给「教人」用的，产品里每次只输出一句话，档位越细越判不准。
这里收敛成六档，每一档只对应一个动作倾向，判错也不会把话术带偏太多。

判据全部来自已有信号（不需要新的抓取）：
- 摩擦：有马刺/抗议，或负面情绪叠加撤退
- 关系：已经出现亲密称呼或亲密表达
- 约会：已经出现过计划（plans / plan_strong）
- 暧昧：有自我暴露、连问，或聊过六轮以上
- 初识：几乎没历史
- 网聊：其余

「她说过多少轮」比「这条消息像什么」更能定阶段，所以 her_count 权重最高。
"""

STAGES = ("初识", "网聊", "暧昧", "约会", "关系", "摩擦")

H_INIT = "你们还在最前面：先答她问的，再交换一件粗一点的信息（在哪个城市、在读还是工作），目标是让她愿意继续聊、找机会换到微信，不是约见面"
H_ONLINE = "网聊阶段：把信息换清楚、聊出共同点；这一步的目标是自然换到微信（给个理由），不是约见面"
H_FLIRT = "已经在暧昧：可以找理由要微信了（语音、发照片、这边消息容易漏），要到之后再谈见面"
H_DATE = "已经在安排见面：把时间地点定死，别再反复确认"
H_REL = "关系已经走近：可以直接说你要什么，不用绕"
H_FRICTION = "现在在摩擦：先接住情绪，不推进、也不讲道理"

SENTENCES = frozenset({H_INIT, H_ONLINE, H_FLIRT, H_DATE, H_REL, H_FRICTION})


def _n(sig, key):
    v = (sig or {}).get(key)
    if isinstance(v, bool):
        return 1 if v else 0
    if isinstance(v, (list, tuple, set)):
        return len(v)
    if isinstance(v, (int, float)):
        return v
    return 0


def detect(sig, ctx_len=0, her_count=None):
    """返回 (stage, hint, confident)。

    confident=False 表示证据太少，界面上标「暂定」。
    """
    sig = sig or {}
    if her_count is None:
        her_count = _n(sig, "her_count")

    neg = _n(sig, "neg_her")
    withdraw = _n(sig, "withdraw")
    horsemen = _n(sig, "horsemen")
    protest = 1 if sig.get("protest") else 0
    intimate = _n(sig, "intimate_her") or _n(sig, "intimate")
    plans = _n(sig, "plans") + _n(sig, "plan_strong")
    disclose = _n(sig, "disclose_her")
    questions = _n(sig, "questions")

    if horsemen or protest or (neg and withdraw):
        return "摩擦", H_FRICTION, True
    if intimate >= 1:
        return "关系", H_REL, True
    # v18：只出现「周末/请你」这类词不算约会——必须落到具体（时间+动作）或已经定了。
    # 她一句「请我疯狂周末吗」只是打趣，判成约会就会逼着话术去定时间地点，
    # 拿他的钱和周末去给她的一句玩笑签字。
    plans_soft = bool(sig.get("plan_tease")) and not bool(sig.get("plan_strong"))
    if plans >= 1 and not plans_soft and (
            _n(sig, "plan_strong") or sig.get("plan_specific")):
        return "约会", H_DATE, True
    if disclose >= 1 or questions >= 2 or her_count >= 6:
        return "暧昧", H_FLIRT, her_count >= 3
    if her_count <= 1 and ctx_len <= 1:
        return "初识", H_INIT, her_count == 0
    return "网聊", H_ONLINE, her_count >= 2


def hint(sig, ctx_len=0, her_count=None):
    stage, text, confident = detect(sig, ctx_len, her_count)
    return text if confident else None


# --------------------------------------------------------------------------
# 阶梯：阶段是**顺序**的，而且「往下一档」要情绪和吸引同时够。
#
# detect() 只回答「现在像哪一档」，它会因为一个信号（比如她提了见面）直接
# 跳到「约会」。但跳过不是允许，是误判：这时候把话术往「定时间地点」带，
# 就是拿着一个还没建起来的吸引去要结果。所以这里补两层：
#   1) ORDER 定死顺序，只能一档一档走，不存在「初识直接约会」；
#   2) 每一档的下一档列出**具体差什么**，情绪（温度）和吸引都到位才给 can_advance。
# 摩擦不是档位，是打断：任何一档撞上都先停在原地接情绪。
# --------------------------------------------------------------------------

ORDER = ("初识", "网聊", "暧昧", "约会", "关系")

# 阶段语义（给报告/CLI 用，和 H_* 一一对应）
GOALS = {
    "初识": "让她愿意继续聊（回你、记住你）",
    "网聊": "把信息换清楚、聊出共同点，自然换到微信",
    "暧昧": "把暧昧坐实（称呼、语音、照片），再谈见面",
    "约会": "把时间地点定死，见面本身变成事实",
    "关系": "把关系说清楚，直接表达你要什么",
}

# 进这一档要求「情绪/吸引」两项都达标（网聊→暧昧只看温度，暧昧以后两项都要）
NEEDS_BOTH = ("约会", "关系")


def _temp_ok(temp):
    return str(temp or "") in ("热", "温")


def _attract_ok(attract):
    return str(attract or "") in ("高", "中")


def next_stage(stage):
    """下一档；已经在最后一档或处于摩擦时返回 None。"""
    try:
        i = ORDER.index(stage)
    except ValueError:
        return None
    return ORDER[i + 1] if i + 1 < len(ORDER) else None


def ladder(sig, ctx_len=0, her_count=None, temp=None, attract=None, current=None):
    """当前档 + 下一档 + 到底差什么。

    返回 dict：
      stage / index / total / next / goal
      requirements: [{key, label, ok, detail}]
      can_advance: 全部 req 都 ok
      missing: [label, ...]
      hold: True 表示「检测到的档位跑在情绪前面」，这一轮别往下一档带
      current: 别人（档案里）记着的当前档。给了它就**一次只准上一档**：
               单条消息里的强信号不能把关系直接拽到「约会」。
    """
    sig = sig or {}
    stage, _text, confident = detect(sig, ctx_len, her_count)
    detected = stage
    goal = GOALS.get(stage, "")

    if stage == "摩擦":
        return {
            "stage": stage, "index": None, "total": len(ORDER), "next": None,
            "goal": "先接住情绪、不推进、不讲道理",
            "requirements": [], "can_advance": False, "missing": [],
            "hold": True, "confident": confident, "detected": "摩擦", "current": current,
            "hold_reason": "现在在摩擦，任何推进都是加压；先回到没有情绪的那条线上",
        }

    # ---- 一次只上一档：有存档阶段就以存档为准 ----
    # 单条消息里的强信号（她提了见面）只能证明「她愿意往前走」，
    # 不能证明前面那几档已经走过。所以本轮该做的事永远按存档档位算，
    # 越档的部分只在 jump_note 里提示，不写进动作。
    jump_note = ""
    if current in ORDER:
        cur_i = ORDER.index(current)
        det_i = ORDER.index(detected) if detected in ORDER else cur_i
        if det_i > cur_i + 1:
            jump_note = ("她这句露出了「%s」的事，但流程上你现在在「%s」："
                         "这一轮只做「%s → %s」那一步，别跨档"
                         % (detected, current, current, ORDER[cur_i + 1]))
        stage = current
    goal = GOALS.get(stage, goal) if stage in GOALS else goal

    nxt = next_stage(stage)
    reqs = []
    if nxt:
        her = _n(sig, "her_count")
        disclose = _n(sig, "disclose_her")
        questions = _n(sig, "questions")
        plans = _n(sig, "plans") + _n(sig, "plan_strong")
        intimate = _n(sig, "intimate_her") or _n(sig, "intimate")

        if nxt == "网聊":
            reqs.append({"key": "reply", "label": "她愿意回你",
                         "ok": her >= 1, "detail": "她回过 %d 条" % her})
        elif nxt == "暧昧":
            reqs.append({"key": "volume", "label": "聊得起来（她回够 3 条，或有自我暴露/连问）",
                         "ok": her >= 3 or disclose >= 1 or questions >= 2,
                         "detail": "她 %d 条 · 自我暴露 %d · 连问 %d" % (her, disclose, questions)})
            reqs.append({"key": "temp", "label": "温度到「温」以上",
                         "ok": _temp_ok(temp), "detail": "当前温度 %s" % (temp or "未知")})
        elif nxt == "约会":
            reqs.append({"key": "temp", "label": "情绪到位（温度 温/热）",
                         "ok": _temp_ok(temp), "detail": "当前温度 %s" % (temp or "未知")})
            reqs.append({"key": "attract", "label": "吸引到位（高/中）",
                         "ok": _attract_ok(attract), "detail": "当前吸引 %s" % (attract or "未知")})
            reqs.append({"key": "plan", "label": "有过见面的具体由头",
                         "ok": plans >= 1, "detail": "计划信号 %d" % plans})
        elif nxt == "关系":
            reqs.append({"key": "temp", "label": "情绪稳定（温度 温/热）",
                         "ok": _temp_ok(temp), "detail": "当前温度 %s" % (temp or "未知")})
            reqs.append({"key": "attract", "label": "吸引到位（高/中）",
                         "ok": _attract_ok(attract), "detail": "当前吸引 %s" % (attract or "未知")})
            reqs.append({"key": "intimate", "label": "出现过亲密表达/称呼",
                         "ok": intimate >= 1, "detail": "亲密信号 %d" % intimate})

    missing = [r["label"] for r in reqs if not r["ok"]]
    can_advance = bool(nxt) and not missing

    hold, hold_reason = False, ""
    # 档位跑在情绪前面：她已经说「见面」但你俩还凉着，这时候只接话，不定时间。
    if stage in NEEDS_BOTH and not (_temp_ok(temp) and _attract_ok(attract)):
        hold = True
        hold_reason = ("阶段判到了「%s」，但情绪/吸引还没到（温度 %s、吸引 %s）："
                       "这一轮只接她的话，不把话题往下一档带"
                       % (stage, temp or "未知", attract or "未知"))
    if confident is False:
        hold_reason = hold_reason or "证据太少，阶段只是暂定：按低一档处理，别提前做下一档的事"

    return {
        "stage": stage, "detected": detected, "current": current,
        "index": ORDER.index(stage), "total": len(ORDER),
        "next": nxt, "goal": goal, "requirements": reqs,
        "can_advance": can_advance, "missing": missing,
        "hold": hold or confident is False, "hold_reason": hold_reason,
        "jumped": bool(jump_note), "jump_note": jump_note,
        "confident": confident,
    }

