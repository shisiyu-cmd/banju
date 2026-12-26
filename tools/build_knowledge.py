# -*- coding: utf-8 -*-
"""重建四层知识库。

分层策略（2026-11 决策）
------------------------
FC 只做**提示**：8 个手写的能力块，每块带一组通用动作提示（hint）。
    这些提示是**我写的通用话术指令**，不是课程原文，可以安全地发给模型。

K  放**原则**：163 条从课程提炼的抽象原则，只用于向量检索与诊断，
    **原文永不进模型 prompt**。它决定「这一轮该启用哪些能力」，
    不决定「模型看到什么字」。

CP / T 是手写的中层标签：
    CP 把「场景」映射到「能力」，用于路由；
    T  是「为什么这么做」的一句话依据，只在 owner 模式下解释用。

为什么不沿用 primary_fc
------------------------
试过两轮自动归类（关键词 + LLM 重分类），FC05 只剩 1 条、FC03 从 76 条掉到 15 条，
抽样看「不要将自己置于被审视的位置」被判成 FC06 —— 163 条跨场景的抽象原则
本来就不属于某个动作类别，强行映射只会产出看似整齐的错误。
所以：能力层手写，原则层只保留「场景」这一个可靠标签（来自它被提炼进哪个文件）。

用法
----
    python tools/build_knowledge.py
"""

from __future__ import annotations

import io
import json
import os
import re
import sys
from collections import Counter, OrderedDict

try:
    sys.stdout.reconfigure(encoding="utf-8")
except Exception:
    pass

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
OUT = os.path.join(ROOT, "plugin", "skills", "material-library",
                   "references", "knowledge")
SRC = os.path.join(ROOT, "plugin", "skills", "material-library",
                   "references", "knowledge", "k")

# --------------------------------------------------------------------------
# 场景：8 个，和 methodology/*.md 一一对应
# --------------------------------------------------------------------------
SCENES = OrderedDict([
    ("opening", "开场与搭讪"),
    ("online", "网聊节奏"),
    ("attract", "吸引与展示"),
    ("date", "线下约会"),
    ("test", "废物测试"),
    ("emotion", "情绪处理"),
    ("close", "收尾与亲密"),
    ("boundary", "边界与修复"),
])

# --------------------------------------------------------------------------
# Stage：语料自带的 10 个阶段。
#
# 为什么不继续用 8 个场景当 K 的标签：那 8 个是我按提炼文件贴的，不是数据里的。
# 语料 10,580 段每段都带 stages 标签，`approach/offline/base` 这些词是课程自己的
# 章节结构；而 `attract`（吸引）、`test`（试探）在语料里根本没有对应阶段，
# 只能借 online/offline 的原料。用自己编的标签去衡量检索，等于拿错答案对答案 ——
# 留一法 recall@1 只有 32.5% 有一半是这个原因。
#
# 所以：K 的标签用语料原生的 stage（可验证），场景 ↔ stage 的桥放在映射表里。
# --------------------------------------------------------------------------
STAGES = OrderedDict([
    ("base", "基础心法：贯穿全程的观念、状态、自我建设"),
    ("approach", "搭讪接近：从零开口、破冰、引起注意"),
    ("connect", "建立联系：拿到联系方式、初次互动加深"),
    ("online", "线上聊天：微信消息往来、聊天节奏"),
    ("offline", "线下互动：见面、约会现场、转场"),
    ("td", "亲密升级：身体接触、私密空间、推进节奏"),
    ("close", "收尾：结束当次互动、分开、道别"),
    ("longterm", "长期关系：稳定期经营、预期与习惯"),
    ("conflict", "冲突：争执、冷战、情绪对抗"),
    ("recover", "挽回修复：分手、断联后重新建立联系"),
])

# 场景 → 可能涉及的 stage。多对多：一个场景跨几个阶段，
# 一个阶段也可能落在几个场景里（base 最典型，几乎贯穿全部）。
SCENE_TO_STAGES = OrderedDict([
    ("opening", ["approach", "connect"]),
    ("online", ["online"]),
    ("attract", ["online", "offline", "base"]),
    ("date", ["offline", "td"]),
    ("test", ["online", "offline", "base"]),
    ("emotion", ["conflict", "longterm", "base"]),
    ("close", ["close", "td"]),
    ("boundary", ["recover", "conflict", "longterm"]),
])

# stage → 场景，只保留**判得住**的。base 是贯穿型，映射到任何单一场景都是错的，
# 所以它不参与场景投票（会被 ignore），只在检索里作为标签存在。
STAGE_TO_SCENE = OrderedDict([
    ("approach", "opening"),
    ("connect", "opening"),
    ("online", "online"),
    ("offline", "date"),
    ("td", "close"),
    ("close", "close"),
    ("conflict", "emotion"),
    ("longterm", "emotion"),
    ("recover", "boundary"),
])

# --------------------------------------------------------------------------
# FC：功能能力 —— 这一轮做什么动作
#
# hints 是**唯一允许进入模型 prompt 的知识文本**。
# 每条都是一句可执行的动作指令，不含课程具体案例、不含专有名词。
# --------------------------------------------------------------------------
FC = OrderedDict([
    ("FC01", {
        "name": "消息事实核对",
        "goal": "把角色、时间、地点、约定状态先对齐，避免在错误前提上回话",
        "when": "她的话里出现需要确认的事实（谁、何时、何地、是否已答应）",
        "hints": [
            "先在心里对齐这句话的事实点（谁/何时/何地/是否已答应），再定回什么",
            "事实不清楚时用一句陈述复述你的理解，不要用问句追问",
            "她改口时以最新一句为准，不要引用更早的版本",
            "已确认的约定直接给具体时间和地点，不重复试探",
        ],
        "avoid": [
            "不要在事实没对齐时展开话题延展或暧昧表达",
            "不要连续追问细节，把她变成被审问的一方",
        ],
        "scenes": ["opening", "date", "test"],
    }),
    ("FC02", {
        "name": "情绪优先",
        "goal": "先接住情绪，再处理事情",
        "when": "她在表达疲惫、不满、委屈、烦躁等状态",
        "hints": [
            "第一句只回应情绪，不解释、不反驳、不给方案",
            "指向她说的那件具体的事，不用「别难过」这类空话",
            "情绪没落地之前不推进话题、不提邀约",
            "她要的是被听见不是被说服：她没问就不要给建议",
        ],
        "avoid": [
            "不要在她表达情绪时讲道理或分析对错",
            "不要用「我懂」「抱抱」这类模板句代替具体回应",
        ],
        "scenes": ["emotion", "boundary"],
    }),
    ("FC03", {
        "name": "节奏与冷场修复",
        "goal": "判断该回、该等、还是该换个话头",
        "when": "对话变短、变冷、停顿，或她回复间隔变长",
        "hints": [
            "先按间隔给结论：该等就等，该回就现在回，不要拖",
            "冷场不要用「在干嘛」重启，用一条具体的新信息带话头",
            "她回得短时你的回复也不能变长，长度差距本身会给她压力",
            "停顿超过一天，回来时不要提「怎么不回」",
        ],
        "avoid": [
            "不要在冷场时连发两条以上",
            "不要用解释自己为什么没回作为开场",
        ],
        "scenes": ["online", "opening"],
    }),
    ("FC04", {
        "name": "纠错与边界",
        "goal": "处理纠正、拒绝与试探，不越界",
        "when": "她纠正你说错的事，或明确拒绝、试探你的底线",
        "hints": [
            "被纠正时先认下这一条，改口，不解释过程",
            "被拒绝时接受这个结论，换话题或结束，不做第二次说服",
            "遇到试探时不辩解，用一句轻的回应把球放回去",
            "她划的线要复述一遍确认，之后不再触碰",
        ],
        "avoid": [
            "不要为被拒绝的事补理由、再争取一次",
            "不要把试探当成真拒绝，也不要把真拒绝当成试探",
        ],
        "scenes": ["test", "boundary"],
    }),
    ("FC05", {
        "name": "情境幽默",
        "goal": "在她放松时用一句话抬高气氛",
        "when": "气氛轻松、她在开玩笑、或互相斗嘴",
        "hints": [
            "用一句短的把她的玩笑接住，接住就停，不追加",
            "可以自嘲或反打，但不拿她的缺点和外貌开玩笑",
            "她的玩笑往哪边走就往哪边接，不要换赛道",
        ],
        "avoid": [
            "不要在她说正事的时候插玩笑",
            "不要连着甩两个梗，第二个一定垮",
        ],
        "scenes": ["online", "date"],
    }),
    ("FC06", {
        "name": "好感与暧昧表达",
        "goal": "依据关系基础选择适度表达，升温但不越级",
        "when": "关系已有基础，需要推进或确认态度",
        "hints": [
            "好感用具体的事表达（我记得你说过……），不用形容词",
            "一次只升半级，升完看她的回应再决定下一步",
            "她主动时给明确回应，不要用冷处理去撑所谓框架",
        ],
        "avoid": [
            "不要在关系基础不足时表白、承诺或谈未来",
            "不要用贬低她来制造张力",
        ],
        "scenes": ["attract", "date", "close"],
    }),
    ("FC07", {
        "name": "邀约与安排",
        "goal": "把「有空吗」变成确定的时间地点",
        "when": "涉及见面、约会、时间或地点",
        "hints": [
            "直接定下具体的时间和地点，不给她一堆选项去挑",
            "她答应后立刻落地时间地点，不重复试探",
            "她推脱时顺势换成更轻的形式或换个时间，不追问原因",
            "见面前那条只发时间、地点和一句到店提示，不发长消息",
        ],
        "avoid": [
            "不要问「你什么时候有空」，那是把决定权全推给她",
            "不要在同一次对话里邀约两次以上",
        ],
        "scenes": ["opening", "date"],
    }),
    ("FC08", {
        "name": "收束与修复",
        "goal": "判断何时停下，以及关系受损后怎么修",
        "when": "话题该结束、她已经收尾，或关系出现裂痕",
        "hints": [
            "她收尾时你回一句或不回，不再开新话题",
            "要停就停干净，不留「过几天再聊」的钩子",
            "修复时先承认具体做错的那件事，不解释动机",
            "修复只做一次，做完给对方空间，不追问结果",
        ],
        "avoid": [
            "不要在她要求停止联系之后继续联系、解释或约见",
            "不要用长段落解释、道歉或自我剖析",
        ],
        "scenes": ["close", "boundary", "emotion"],
    }),
])

# --------------------------------------------------------------------------
# CP：实战能力 —— 具体怎么打。场景 → 能力的路由就在这里。
# --------------------------------------------------------------------------
CP = OrderedDict([
    ("CP01", {"name": "开场与接近", "fc": ["FC07", "FC05"],
              "scenes": ["opening"], "desc": "从零接触，把开场做成一个具体邀请"}),
    ("CP02", {"name": "网聊维持", "fc": ["FC03", "FC05"],
              "scenes": ["online"], "desc": "把话题维持在有事可说的状态，不在冷场里硬撑"}),
    ("CP03", {"name": "情绪接住", "fc": ["FC02"],
              "scenes": ["emotion"], "desc": "先让她觉得被听见，再决定要不要处理事情"}),
    ("CP04", {"name": "废物测试应对", "fc": ["FC04", "FC05"],
              "scenes": ["test"], "desc": "识别这是试探还是真拒绝，用轻的方式把球放回"}),
    ("CP05", {"name": "邀约落地", "fc": ["FC07", "FC01"],
              "scenes": ["opening", "date"], "desc": "把模糊的「有空」压成确定的时间地点"}),
    ("CP06", {"name": "吸引与推进", "fc": ["FC06", "FC07"],
              "scenes": ["attract", "date"], "desc": "先建立吸引，再把吸引落到见面与升级节奏上"}),
    ("CP07", {"name": "收尾与亲密", "fc": ["FC08", "FC06"],
              "scenes": ["close"], "desc": "该结束就结束，该升级选对时机"}),
    ("CP08", {"name": "边界与拒绝", "fc": ["FC04", "FC08"],
              "scenes": ["boundary"], "desc": "接受拒绝，不越界，也不把关系彻底关上"}),
    ("CP09", {"name": "冲突修复", "fc": ["FC02", "FC04"],
              "scenes": ["boundary", "emotion"], "desc": "认具体的事，不解释动机，修一次就够"}),
    ("CP10", {"name": "分手挽回", "fc": ["FC08", "FC02"],
              "scenes": ["boundary"], "desc": "先停，再判断值不值得接，不靠纠缠换回应"}),
])

# --------------------------------------------------------------------------
# T：理论 —— 为什么这么做。只在 owner 模式解释时使用。
# --------------------------------------------------------------------------
T = OrderedDict([
    ("T01", {"name": "注意力稀缺", "why": "一个人的注意力是有限的，回应成本低的消息才占用得起。",
             "scenes": ["online", "opening"]}),
    ("T02", {"name": "情绪先于内容", "why": "情绪没被接住时，任何内容都会被当成无视。",
             "scenes": ["emotion"]}),
    ("T03", {"name": "长度对称", "why": "回复长度悬殊会直接传递出投入不对等，压力来自比例不是字数。",
             "scenes": ["online"]}),
    ("T04", {"name": "投入一致性", "why": "看长期行为而不是单次表现，追求期的付出不反映真实品质。",
             "scenes": ["date", "boundary"]}),
    ("T05", {"name": "边界可预期", "why": "守住自己说的线比说得好听更能建立安全感。",
             "scenes": ["boundary", "test"]}),
    ("T06", {"name": "拒绝即结论", "why": "把拒绝当结论处理，第二次说服只会降低你的分量。",
             "scenes": ["test", "boundary"]}),
    ("T07", {"name": "确定性降低焦虑", "why": "具体时间地点比开放式邀请更少猜测空间，对方更容易答应。",
             "scenes": ["opening", "date"]}),
    ("T08", {"name": "半级推进", "why": "一次升一级会让她来不及反应，半级留出了她的接受余地。",
             "scenes": ["attract", "close"]}),
    ("T09", {"name": "收尾成本", "why": "该停不停会让每一次互动都变成需要处理的事。",
             "scenes": ["close"]}),
    ("T10", {"name": "自证陷阱", "why": "被试探时解释，等于承认对方有资格审你。",
             "scenes": ["test"]}),
    ("T11", {"name": "稀缺不可伪装", "why": "忙碌和选择权是状态不是话术，说出来就失效。",
             "scenes": ["attract"]}),
])

FC_OF_SCENE = {}
for code, cp in CP.items():
    for s in cp["scenes"]:
        FC_OF_SCENE.setdefault(s, [])
        for fc in cp["fc"]:
            if fc not in FC_OF_SCENE[s]:
                FC_OF_SCENE[s].append(fc)


def _dump(path, obj):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with io.open(path, "w", encoding="utf-8", newline="\n") as fh:
        json.dump(obj, fh, ensure_ascii=False, indent=1)
        fh.write("\n")


def stage_prior(scene):
    """老条目只有 scene，按映射给一组 stage 当先验。

    这不是最终标签 —— relabel_k.py 会用 LLM 按语料阶段重新打。
    但在重标跑完之前，系统得能跑起来，所以先给一个说得过去的默认值。
    """
    stages = list(SCENE_TO_STAGES.get(scene) or [])
    return stages or ["base"]


def load_principles():
    """读回原则，统一成 {id, text, stages, primary}。

    - 有 stages 的用 stages（relabel 之后的新格式）
    - 只有 scene 的按 SCENE_TO_STAGES 展开（重标之前的旧格式）
    - 丢掉 fc / primary_fc / old_fc：那两轮自动归类的结论不可信

    **id 不再重排**。以前 main() 会按场景重排并重新编号，一旦被外部标注过，
    重排就会把标注对到别的条目上 —— 数据和编号必须稳定。
    """
    files = sorted(f for f in os.listdir(SRC)
                   if re.match(r"^k_\d+\.json$", f))
    out = []
    for name in files:
        with io.open(os.path.join(SRC, name), encoding="utf-8") as fh:
            for e in json.load(fh):
                text = (e.get("text") or "").strip()
                if not text:
                    raise SystemExit("bad K entry: %r" % (e,))
                stages = [s for s in (e.get("stages") or []) if s in STAGES]
                primary = (e.get("primary") or "").strip()
                scene = (e.get("scene") or "").strip()
                if not stages:
                    if scene not in SCENES:
                        raise SystemExit("bad K entry: %r" % (e,))
                    stages = stage_prior(scene)
                if primary not in STAGES:
                    primary = stages[0]
                if primary not in stages:
                    stages.insert(0, primary)
                out.append({"id": e["id"], "text": text,
                            "stages": stages, "primary": primary,
                            "scene": scene or STAGE_TO_SCENE.get(primary, "online")})
    ids = [e["id"] for e in out]
    if len(ids) != len(set(ids)):
        raise SystemExit("duplicate K ids")
    return out


def main():
    principles = load_principles()

    # ---- 分片（保持 id 顺序，不重排、不重编号）----
    principles.sort(key=lambda e: e["id"])

    shards, cur = [], []
    for e in principles:
        cur.append(e)
        if len(cur) == 50:
            shards.append(cur)
            cur = []
    if cur:
        shards.append(cur)

    kidx = {"total": len(principles),
            "taxonomy": "corpus-stages",
            "stages": OrderedDict((k, STAGES[k]) for k in STAGES),
            "scenes": OrderedDict((k, SCENES[k]) for k in SCENES),
            "scene_to_stages": OrderedDict(SCENE_TO_STAGES),
            "stage_to_scene": OrderedDict(STAGE_TO_SCENE),
            "by_stage": Counter(e["primary"] for e in principles),
            "by_scene": Counter(e["scene"] for e in principles),
            "shards": []}
    kdir = os.path.join(OUT, "k")
    os.makedirs(kdir, exist_ok=True)
    for n, sh in enumerate(shards, 1):
        fname = "k_%03d.json" % n
        _dump(os.path.join(kdir, fname), sh)
        kidx["shards"].append({"file": fname, "count": len(sh),
                              "range": [sh[0]["id"], sh[-1]["id"]]})
    _dump(os.path.join(kdir, "index.json"), kidx)

    # ---- FC / CP / T ----
    cdir = os.path.join(OUT, "capabilities")
    for code, fc in FC.items():
        _dump(os.path.join(cdir, code + ".json"), OrderedDict([
            ("id", code), ("name", fc["name"]), ("goal", fc["goal"]),
            ("when", fc["when"]), ("hints", fc["hints"]),
            ("avoid", fc["avoid"]), ("scenes", fc["scenes"]),
        ]))
    for code, cp in CP.items():
        _dump(os.path.join(cdir, code + ".json"), OrderedDict([
            ("id", code), ("name", cp["name"]), ("desc", cp["desc"]),
            ("fc", cp["fc"]), ("scenes", cp["scenes"]),
        ]))
    tdir = os.path.join(OUT, "theories")
    os.makedirs(tdir, exist_ok=True)
    for code, t in T.items():
        _dump(os.path.join(tdir, code + ".json"), OrderedDict([
            ("id", code), ("name", t["name"]), ("why", t["why"]),
            ("scenes", t["scenes"]),
        ]))

    # ---- 汇总 map ----
    all_hints = []
    for code, fc in FC.items():
        for h in fc["hints"]:
            all_hints.append({"fc": code, "text": h})
    _dump(os.path.join(OUT, "fusion-capability-map.json"), OrderedDict([
        ("version", 3),
        ("strategy", "FC 手写提示 / K 向量检索 / K 原文不进模型 / K 标签用语料原生 stage"),
        ("layers", OrderedDict([
            ("FC", {"count": len(FC), "desc": "功能能力：这一轮做什么动作（含唯一允许外发的提示）"}),
            ("CP", {"count": len(CP), "desc": "实战能力：场景到能力的路由"}),
            ("T", {"count": len(T), "desc": "理论：为什么这么做（仅 owner 模式）"}),
            ("K", {"count": len(principles), "desc": "原则：向量检索与诊断，原文不出服务器"}),
        ])),
        ("scenes", SCENES),
        ("stages", STAGES),
        ("scene_to_stages", OrderedDict(SCENE_TO_STAGES)),
        ("stage_to_scene", OrderedDict(STAGE_TO_SCENE)),
        ("fc_of_scene", FC_OF_SCENE),
        ("cp_of_scene", {s: [c for c in CP if s in CP[c]["scenes"]] for s in SCENES}),
        ("whitelist", all_hints),
    ]))

    by_stage = Counter(e["primary"] for e in principles)
    print("K 层 %d 条 / %d 片（标签：语料原生 stage）" % (len(principles), len(shards)))
    for s in STAGES:
        print("  %-9s %3d 条" % (s, by_stage[s]))
    multi = sum(1 for e in principles if len(e["stages"]) > 1)
    print("  多标签条目 %d 条（%.0f%%）" % (multi, 100.0 * multi / len(principles)))
    print("FC %d 个，提示 %d 条（唯一可外发文本）" % (len(FC), len(all_hints)))
    print("CP %d 个 / T %d 条" % (len(CP), len(T)))
    print("输出目录:", OUT)


if __name__ == "__main__":
    main()
