# -*- coding: utf-8 -*-
"""决策：回不回、温度归一到三档。"""

from __future__ import annotations

import re

from runtime.lexicon import _CTX_WORDS, _CTX_PATTERNS, AFFIRM_WORDS

def ctx_needs_reply(ctx):
    """上一条她是不是在闹情绪。

    单看「哦」会判成 E 收尾（不回），但结合上文就知道该回：
        她：你今天怎么这么晚才回我 / 我：刚忙完 / 她：哦
    只用子串匹配会漏掉「你今天怎么…」中间夹字的情况，所以补一条正则。
    """
    if not ctx:
        return False
    recent = " ".join([str(x) for x in ctx[-3:]])
    if any(w in recent for w in _CTX_WORDS):
        return True
    return any(re.search(p, recent) for p in _CTX_PATTERNS)

_SOFT_ACK = re.compile(r"(?:嗯嗯+|恩恩+|好的|好哒|好呀|好滴|嗯哼|嗯|哦哦|好|行)")
_CLOSING = re.compile(r"晚安|早点睡|先睡了|去睡了|去洗澡|洗漱|先忙|拜拜|下线|明天聊|回聊|刚说晚安|去忙了")
_COLD = re.compile(r"一直很敷衍|敷衍|拒绝|算了|不去|没空|别了|不用了|随便|呵呵|冷淡")
_WARM = re.compile(
    r"周末|周[一二三四五六日天]|今晚|明晚|明天|后天|几点|[一二三四五六七八九十两\d]+点|出来|见面|碰一面|一起|"
    r"去吃|吃个?饭|吃顿|日料|火锅|烧烤|喝一杯|喝点|咖啡|接你|发位置|发定位|约好|挺开心|开心|哈哈|期待|喜欢|想你|好玩|不错|太好了|爱你|抱抱|呀|啦|~|？|\?|吗$"
)


def _short_ack(core, ctx):
    tail = [str(s).strip() for s in ctx if str(s).strip()][-3:]
    recent = " ".join(tail)
    if _CLOSING.search(recent):
        return False, "不回", "上文已在收尾（晚安/去忙），不用再拖长"
    if _COLD.search(recent):
        return False, "不回", "结合上文她偏冷或连续敷衍，先停住别硬追"
    if _WARM.search(recent):
        return True, "回。她在开心应下，顺势接住", f"结合上文，「{core}」更像答应或气氛不错，别冷落"
    previous = next((s[2:] for s in reversed(tail) if s.startswith(("她：", "她:"))), "")
    if re.sub(r"[，。！？、,.!?~～\s]", "", previous) in {"哦", "嗯", "行吧", "好吧", "呵呵"}:
        return False, "不回", "结合上文她偏冷或连续敷衍，先停住别硬追"
    if ctx_needs_reply(ctx):
        return True, "回。她这句是在等你反应", "上文有情绪，不是真收尾"
    return True, "看上文。可轻接，也可收住", f"单看「{core}」可能是开心答应、礼貌收尾或略敷衍，选下场景更准"


def decide_reply(out, context=None):
    """回不回 —— 唯一判断点。返回 (should, label, reason)。

    out 用 judge() 的原始键（interval_tier / temp_prior），
    也接受 workbench 归一化后的键（tier / temp），两种都行。
    """
    t = out.get("type")
    tier = out.get("interval_tier") or out.get("tier")
    temp = out.get("temp_prior") or out.get("temp")
    ctx = context if context is not None else (out.get("context") or [])

    if out.get("stop_contact"):
        return False, "不回", "她明确要求停止联系"
    if t == "N":
        return False, "不回", "系统消息，不是她说的话"
    # 纯确认词：她在回答你上一句，不是收尾。
    # 「你是南湖的？」→「是的」，这时候说「不回」等于让话掉地上。
    core = re.sub(r"[，。！？、,.!?~～\s]", "", str(out.get("she") or out.get("text") or ""))
    if core in AFFIRM_WORDS:
        return True, "回。她答了，接一句", "她在回答你，别让话掉地上"
    if _SOFT_ACK.fullmatch(core) and (core != "嗯" or ctx):
        return _short_ack(core, ctx)
    if t == "E":
        if ctx_needs_reply(ctx):
            return True, "回。她这句是在等你反应", "上文有情绪，不是真收尾"
        return False, "不回", "她已经收尾，回一句反而拖长"
    # D 型是硬要求：认真在说话的人，温度再凉也要回。
    # 不理一个认真说话的人，比回得不好更糟。
    if t == "D":
        return True, "回。现在就回", "她在认真说事，别拖"
    if temp == "凉" and tier in ("冷", "凉了"):
        return False, "不回", "温度凉且已隔一天以上，先放掉"
    if temp == "低" and tier == "凉了":
        return False, "不回", "温度低且已隔三天以上，基本放掉"
    # 曾经这里有一条「凉 + 正常/偏慢 → 不回，理由：只接她主动提起的」。
    # 她刚发消息来，本身就是「主动提起」，结论和理由自相矛盾，
    # 会误杀「冷淡但主动开口」的情况。温度凉只影响长度和语气，不决定回不回。
    if tier == "冷":
        return True, "回。但别急着发，等半天", "隔了一天多，别一上来就追问"
    if tier == "凉了":
        return True, "回。当作重新开始", "隔了几天，别提旧话题"
    if tier == "偏慢":
        return True, "回。现在发", "隔了几小时，正常回"
    return True, "回。现在发", "她有新信息，正常接住"

def _quick_temp(out):
    """把先验翻译成给人看的三档：高→热、中→温、低→凉。

    以前中档叫「低」，和「凉」只差一个字，读判断的人分不清，
    写门槛的人（比如 advance_gate）也容易漏一档。
    """
    prior = out.get("temp_prior")
    if prior == "—":
        return "—"
    # 温度现在由 fusion_signals 直接给出 热/温/凉 三档，原样透传
    if prior in ("热", "温", "凉"):
        return prior
    if prior == "高":
        return "热"
    if prior == "中":
        return "温"
    if prior == "低":
        return "凉"
    return "凉"
