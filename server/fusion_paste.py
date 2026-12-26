# -*- coding: utf-8 -*-
"""把「从微信 / 抖音 / 小红书复制出来的一坨」解析成可用的对话行。

为什么要单独一层
----------------
用户不会手打成「她：在吗 / 我：在」。他会把整段聊天记录复制过来，
里面混着昵称、时间戳、表情代码、系统提示（「以下为新消息」）、
抖音的「[礼物]」标记。直接丢给模型，模型只会看到一坨噪声。

三种来源的格式差异
------------------
微信 PC 复制：
    张三  15:32
    在吗
    （空行）
    我  15:33
    在

抖音 / 小红书：昵称和内容常在同一行（半角冒号），且昵称带 emoji
    小明😀: 在吗

已经带说话人前缀的（「她：xxx」）原样保留 —— 用户手动整理过的不能再打乱。
"""

from __future__ import annotations

import re

# 微信复制时会在昵称和内容之间插入零宽字符（U+200B / U+200E），肉眼看不见
_ZERO_WIDTH = re.compile("[\u200b\u200e\u200f\ufeff]")

# 「张三 15:32」「张三  15:32:05」——昵称和纯时间戳独占一行
_HEADER_WITH_TIME = re.compile(
    r"^(?P<name>[^\s:：]{1,24})\s+(?P<time>\d{1,2}:\d{2}(?::\d{2})?)$")

# 「张三：在吗」「小明: 在吗」
_INLINE = re.compile(r"^(?P<name>[^:：\s][^:：]{0,23})[:：]\s*(?P<text>.+)$")

# 只有时间戳的一行（有的客户端会把时间单独放一行）
_TIME_ONLY = re.compile(r"^\d{1,2}:\d{2}(?::\d{2})?$")

# 不是人说的话：系统提示、引用回复、红包礼物、撤回
_NOISE = (
    "以下为新消息", "消息已发出", "对方正在输入", "已撤回", "撤回了一条消息",
    "拍了拍", "转账", "红包", "语音通话", "视频通话", "邀请你", "加入了群聊",
    "你已添加", "现在可以开始聊天", "该消息类型暂不支持",
)
# 「[图片]」「[表情]」「[礼物]」这种占位符单独存在时丢掉
_PLACEHOLDER = re.compile(r"^[\[\(【][^\]\)】]{1,8}[\]\)】]$")

ME_WORDS = ("我", "自己", "本人", "me", "Me", "ME")


def _is_noise(line):
    if any(word in line for word in _NOISE):
        return True
    return bool(_PLACEHOLDER.match(line))


def _speaker(name):
    return "我" if name.strip() in ME_WORDS else "她"


def detect_source(text):
    """猜这段粘贴来自哪。用于给用户看「我识别成微信记录」，猜错可以手动改。"""
    t = text or ""
    if _ZERO_WIDTH.search(t):
        return "wechat"
    if re.search(r"^.{1,24}\s+\d{1,2}:\d{2}(?::\d{2})?$", t, re.M):
        return "wechat"
    if re.search(r"^[^:：\n]{1,24}[:：]\s*\S", t, re.M):
        return "chat"          # 抖音、小红书、QQ 都是「昵称: 内容」的变体
    return "plain"


def parse(text, source="auto", me_marks=None):
    """把原始粘贴解析成 ["她：…", "我：…"]。

    参数
    ----
    source    : auto / wechat / chat / plain。auto 用 detect_source 猜。
    me_marks  : 额外的「这几行是我说的」的昵称集合（用户可能叫「老王」）。

    返回 dict：
        source  识别到的来源
        lines   规范化后的对话行
        turns   只有内容、没有说话人的列表（给模型的上文用）
        notes   做了什么处理（「去掉了 3 个时间戳」），给用户看
        dropped 丢掉了哪些噪声行
    """
    raw = _ZERO_WIDTH.sub("", text or "").replace("\r\n", "\n").replace("\r", "\n")
    src = detect_source(raw) if source in ("", "auto", None) else source
    me = set(ME_WORDS) | set(me_marks or ())

    lines, notes, dropped = [], [], []
    current_speaker = "她"
    stamps = 0

    for block in re.split(r"\n\s*\n", raw):
        block_lines = [ln.strip() for ln in block.split("\n") if ln.strip()]
        if not block_lines:
            continue

        # 块头是「昵称 15:32」：后面的行都归这个人
        head = _HEADER_WITH_TIME.match(block_lines[0])
        if head and len(block_lines) > 1:
            current_speaker = "我" if head.group("name") in me else "她"
            stamps += 1
            block_lines = block_lines[1:]

        for ln in block_lines:
            if _TIME_ONLY.match(ln):
                stamps += 1
                continue
            if _is_noise(ln):
                dropped.append(ln[:24])
                continue

            inline = _INLINE.match(ln)
            if inline and len(inline.group("text").strip()) > 0:
                name = inline.group("name").strip()
                said = inline.group("text").strip()
                # 「张三: [表情]」——昵称是有的，但内容只是个占位符
                if _is_noise(said):
                    dropped.append(ln[:24])
                    continue
                # 「她：」这种已经是规范格式，别再当昵称处理
                if name in ("她", "他", "对方", "她/他"):
                    lines.append("她：" + said)
                    continue
                speaker = "我" if name in me else "她"
                lines.append("%s：%s" % (speaker, said))
                continue

            lines.append("%s：%s" % (current_speaker, ln))

    if stamps:
        notes.append("去掉 %d 处时间戳" % stamps)
    if dropped:
        notes.append("忽略 %d 行系统提示/占位符" % len(dropped))

    return {
        "source": src,
        "lines": lines,
        "turns": [ln.split("：", 1)[-1] for ln in lines],
        "notes": notes,
        "dropped": dropped[:10],
    }
