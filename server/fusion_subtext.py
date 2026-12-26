# -*- coding: utf-8 -*-
"""潜台词：表面是收尾，实际在要东西。

为什么需要这一层
----------------
中文里最常见的一句「你忙吧」，字面是放你走，实际是「你居然真的要走」。
系统现在把它当 E 型收尾，判定「不回」—— 这正是最伤的那种失误：
她刚递了个台阶，你连台阶都没看见。

理论上的依据
------------
* Grice 会话含义：故意违反「质/量/关系」准则时，听话人要推隐含意思。
  「没事」违反了量的准则 —— 真没事不需要专门说一句没事。
* Brown & Levinson 面子理论：拒绝、抱怨、索求都是**威胁面子**的行为，
  中文里倾向用间接表达（软化词「吧/呢/嘛」就是标记）。
* Gottman 连接邀请（bids for connection）：「今天好累」这类小话都是邀请，
  转身不看（turning away）是关系损耗的开始。
* Bowlby 抗议行为（protest behavior）：依恋焦虑时的典型表现是
  「那你忙吧」「随便你」——不是退出，是**加码求回应**。

判据（层层叠加，够 2 条才算）
------------------------------
信号层：
  S1 字面是收尾/让步：「你忙吧」「行吧」「没事」「随便」
  S2 软化词结尾：吧/呢/嘛/啊
  S3 你说过在忙/要走（她在回应你的「忙」）
  S4 她回得快（< 10 分钟）——「放你走」的人不会秒回
  S5 最近一段温度是热的
结论：
  ≥2 条 → 判为潜台词，并给出**动作**；不足 → 不动，按原类型走。

设计底线：**宁可漏，不可错**。
把真收尾当挽留，会让人缠着不放；所以门槛设在 2 条，
且「深夜里明确说睡了」这类情况单独排除。
"""

from __future__ import annotations

import os
import re

# ---- 字面类别 ----
PROTEST = re.compile(r"^(你忙|你忙吧|那你忙|那你去忙|行吧|那行|你玩吧|你睡吧|"
                     r"你先忙|那你先忙|打扰了|哦哦|好的吧)[。.!！~～\s]*$")
FAKE_OK = re.compile(r"^(没事|我没事|没关系|没关系的|不重要|算了|那算了|"
                     r"随便你|随你|你看着办)[。.!！~～\s]*$")
INDIFF = re.compile(r"^(随便|都行|都可以|无所谓|看你|你定|听你的)[。.!！~～\s]*$")
# 空窗期：找个由头开口，等你去接
BAIT = re.compile(r"^(在吗|在不在|忙吗|在干嘛|在干什么|干嘛呢|好无聊|"
                  r"好闲|好困|睡不着|有人吗|说句话)[。.!！~～\s]*$")
# 软拒绝：把见面推到不确定的未来 —— 不是收尾，是不想见又不想说死。
# 只匹配「整句就是这句托辞」，所以「改天请你吃饭」这种许诺不会被误判。
SOFT_ON = os.environ.get("MRW_SUBTEXT_SOFT", "1") not in ("0", "false", "False")
SOFT_NO = re.compile(r"^(改天|下次|再说|以后|有空|等有空)(?:再)?[吧说呀啊哦嘛]?[。.!！~～\s]*$"
                     r"|^(最近|这阵子|这段时间)(有点|挺|很|比较)?(忙|没空|抽不开身)"
                     r"|^等我?忙完|^看情况")

SOFT_END = re.compile(r"[吧呢嘛啊呀]$")
BUSY_SELF = re.compile(r"(在忙|加班|开会|赶方案|忙完|忙一天|有点忙|工作上)")

KIND_LABEL = {
    "protest": "嘴上放你走，其实在等你留",
    "fake_ok": "嘴上说没事，其实有事",
    "indiff": "嘴上说随便，其实在看你有没有主意",
    "bait": "她在找由头开始聊",
    "soft_no": "嘴上说改天，其实这次不想见",
}

DIRECTIVES = {
    "protest":
        "她嘴上让你去忙，实际是在等你留一句。别解释工作多忙，也别真的消失。"
        "给一个具体的时间承诺（我这边还有二十分钟，忙完就找你），"
        "然后真的回来。不要问「你是不是生气了」。",
    "fake_ok":
        "她说没事，是有事。不要追问「你怎么了」——那等于承认你没听懂。"
        "直接把那件事点出来（你刚才说的那句），给一句站她这边的话，别解释、别讲道理。",
    "indiff":
        "她说随便，其实有偏好，而且在看你有没有主意。"
        "别反问她「你想吃什么」，笃定替她定一个具体地方，说清你为什么选它；她有忌口再换。",
    "bait":
        "她在找一个由头开始聊，不是真有事。别只回「在忙」把天聊死，"
        "回一句有画面的、能接下去的话（在做什么 + 一个她能接的点）。",
    "soft_no":
        "她说改天/最近忙，是把见面推到不确定的未来 —— 不是否定你这个人，是否定这一次。"
        "别追具体哪天也别因推辞破防，笃定换一个低成本选项：顺路、时间短、她能随时撤；只提一次，提完就停。",
}


def _recent(history, n=4):
    return [str(h).strip() for h in (history or [])][-n:]


def _last_mine(history):
    for line in reversed(_recent(history, 6)):
        if line.startswith(("我：", "我:")):
            return line[2:].strip()
    return ""


def _last_her(history):
    """她上一句。

    服务端的历史里**只存她的话**（你的话是系统给的建议，不会真的发出去），
    所以没有「她：」前缀的行默认当成她说的。
    """
    her = []
    for line in _recent(history, 6):
        if line.startswith(("我：", "我:")):
            continue
        if line.startswith(("她：", "她:")):
            line = line[2:].strip()
        if line:
            her.append(line)
    return her[-1] if her else ""


def detect(text, history=None, analysis=None):
    """返回潜台词 dict 或 None。

    analysis 里能拿到 temp（"热/温/凉"）时用上，拿不到不影响主判断。
    """
    s = (text or "").strip()
    if not s:
        return None

    kind = None
    pats = [(PROTEST, "protest"), (FAKE_OK, "fake_ok"),
            (INDIFF, "indiff"), (BAIT, "bait")]
    if SOFT_ON:
        pats.append((SOFT_NO, "soft_no"))
    for pat, k in pats:
        if pat.match(s):
            kind = k
            break
    if not kind:
        return None

    # 「改天请你吃饭」是她许诺，不是拒绝
    if kind == "soft_no" and re.search(r"我请|请你|带你|给你", s):
        return None

    evidence = ["字面：%s" % s[:12]]
    score = 1
    contextual = 0          # 上下文证据（不是字面本身）

    if SOFT_END.search(s) and kind != "bait":
        score += 1
        evidence.append("软化词结尾")
    if kind in ("bait", "indiff", "soft_no"):
        # 「随便」「在干嘛」「改天吧」本身就是潜台词，不需要别的证据
        score += 1

    mine = _last_mine(history)
    if mine and BUSY_SELF.search(mine):
        score += 1
        contextual += 1
        evidence.append("你说过在忙")

    her_prev = _last_her(history)
    # 她上一句还在说事，这一句突然让步 —— 典型让步型抗议
    if her_prev and len(her_prev) > 8 and kind in ("protest", "fake_ok"):
        score += 1
        contextual += 1
        evidence.append("上一句还在说事")

    temp = (analysis or {}).get("temp")
    if temp == "热":
        score += 1
        contextual += 1
        evidence.append("当前温度热")

    # 深夜明确说要睡，是真的收
    if re.match(r"^(睡了|睡了晚安|我睡了|晚安)$", s) and s != "你睡吧":
        return None

    # 让步型（你忙吧/没事）必须有上下文证据，否则「你忙吧」在你确实要走时
    # 也会被当成抗议 —— 那是缠人，不是体贴。
    if kind in ("protest", "fake_ok") and contextual == 0:
        return None
    if score < 2:
        return None

    return {
        "kind": kind,
        "surface": s[:16],
        "evidence": evidence,
        "score": score,
        "directive": DIRECTIVES[kind],
        "label": KIND_LABEL[kind],
    }


def summary(hit):
    if not hit:
        return ""
    return "潜台词（%s）：%s" % (hit["label"], "；".join(hit["evidence"]))


# 每种潜台词配一套**具体结构**。只说「别怎样」不够 ——
# 模型对「照这个结构写」的服从度远高于对抽象建议。
MOVES = {
    "protest": {
        "do": "只写一句：承认你手头有事 + 一个具体时间点 + 会回来。不解释工作细节。",
        "skeletons": ["我这边<多久>就好，忙完找你 ／ 我在<做什么>，<时间>找你"],
        "avoid": "别问「你是不是生气了」；别只回「好」；别消失",
    },
    "fake_ok": {
        "do": "只写一句：把那件具体的事点出来 + 一句站她这边的话。不解释、不讲道理。",
        "skeletons": ["<那件事>是我不对 ／ 你说的<具体点>，我记着了"],
        "avoid": "别追问「你怎么了」；别说「我没那个意思」；别讲道理",
    },
    "indiff": {
        "do": "直接替你定，给一个具体选项并说明为什么选它。不给开放式问题。",
        "skeletons": ["那就<具体选项>，我<理由> ／ <时间>去<地点>，我订"],
        "avoid": "别问她「你想吃什么/你想去哪」；别给三个以上选项",
    },
    "bait": {
        "do": "回一句有画面的（你在做什么）+ 一个她能接的点。不反问「你呢」。",
        "skeletons": ["我在<具体画面>，你<她能接的点>"],
        "avoid": "别只回「在忙」；别问「找我有事吗」；别马上转话题",
    },
    "soft_no": {
        "do": "不追具体哪天。换一个不占她时间的低压选项（顺路/很短/她能随时撤），只提一次。",
        "skeletons": ["那<低压选项>，你方便再说 ／ 我<时间>路过<地点>，顺你一下"],
        "avoid": "别问「那什么时候有空」；别追问理由；别把同一次邀约提第三遍",
    },
}
