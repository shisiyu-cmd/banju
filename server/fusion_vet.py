# -*- coding: utf-8 -*-
"""发前体检（对齐 social-wingman v23 scripts/validate_output.py + sw.py 的 S12–S14）。

两套入口：

    validate_text(text, context=None)      四段全文校验（31 个检查码，E/J/D/S/N/G/C）
    validate_scripts(scripts, rec, her, cap) 只看候选话术（站点生成侧用）

检查码一览（与 skill 一致）：

    E01–E03  契约结构：四段齐、无开场白、无额外小标题
    J01–J07  判断层：温度、吸引、已知/推测/未知、推测带不确定词、句数
    D01–D02  回不回：明确表态、无含糊词
    S01–S16  话术：主选/备选长度、同质、反问、禁用套路、包装词、过时用语、
             句号结尾、感叹号、主语（我/我们）、采访式、连发、成本承诺、情绪索取
    N01–N02  下一步：不说空话、有具体动作
    G01–G04  干净度：来源标注、广告残留、解释残留、篇幅
    C00–C01  停机信号与话术冲突
"""
from __future__ import annotations

import difflib
import os
import re
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

BLOCKS = ["【判断】", "【回不回】", "【怎么回】", "【下一步】"]
MAX_SCRIPT_LEN = 30
TEMP_LEVELS = {"热", "温", "凉", "高", "中", "低", "—"}
ATTRACT_LEVELS = {"高", "中", "低", "未知"}

QUESTION_PATTERNS = [
    r"[？?]", r"吗[^，。]", r"是不是", r"要不要", r"好不好", r"行不行", r"对不对",
    r"呢[。！!~～]?$", r"什么", r"怎么", r"为什么", r"哪[个里儿]",
]
BANNED_SCRIPT = ["在吗", "在不在", "干嘛呢", "吃了吗", "睡了吗", "有空吗", "忙吗"]
GENERIC_TOPICS = ["天气", "风景", "电影", "小说", "美食", "兴趣爱好"]
GENERIC_TOPIC_PATTERNS = [r"聊聊%s" % t if False else r"%s" % t for t in []]
DATED_SCRIPT = ["套路", "话术", "PUA", "搭讪", "红娘", "相亲角", "把妹", "撩妹"]
COST_MONEY = ["我请", "我买单", "我请客", "我付", "我出钱", "都算我的", "我包了",
              "我报销", "我掏"]
COST_SCHEDULE = ["我来安排", "我安排", "我定时间", "定时间", "定个时间", "我来定",
                 "我订好", "我订了", "我定好"]
PITY_ASK = ["累死", "好累", "太累", "我累了", "撑不住", "顶不住", "太难了", "好难啊",
            "难受", "委屈", "想哭", "emo"]
STYLE_FORBIDDEN = ["！", "!", "～", "~"]
CITATION_PATTERNS = [r"来源[：:]", r"参考[：:]", r"依据[：:]", r"据[《\"“]", r"\[\d+\]"]
AD = re.compile(r"添加微信|扫码|私人微信|gongzi\d+|包邮")
UNCERTAIN = ["可能", "看起来", "大概率", "也许", "大概", "似乎", "应该"]

STOP_SIGNAL = re.compile(r"不回|别回|不用回|先别发|不要发|停联|止损|收手|别联系")
CONTACT_ACTION = re.compile(r"主[:：]|发[:：]|回[:：]|说[:：]|「")
NEGATION = re.compile(r"不|别|勿|无需|不用|没必要|停止")


class Report:
    def __init__(self):
        self.items = []       # (level, code, msg)
        self.passed = 0
        self.skipped = False  # 没有话术可查（判不回 / 没跑生成）

    def ok(self, code, msg=""):
        self.items.append(("PASS", code, msg))
        self.passed += 1

    def fail(self, level, code, msg):
        self.items.append((level, code, msg))

    @property
    def failures(self):
        return [i for i in self.items if i[0] != "PASS"]

    @property
    def errors(self):
        return [i for i in self.items if i[0] == "ERROR"]

    @property
    def warns(self):
        return [i for i in self.items if i[0] == "WARN"]

    def as_dict(self):
        return {
            "ok": not self.errors,
            "passed": self.passed,
            "total": len(self.items),
            "skipped": bool(self.skipped),
            "errors": [{"code": c, "msg": m} for _, c, m in self.errors],
            "warns": [{"code": c, "msg": m} for _, c, m in self.warns],
            "items": [{"level": l, "code": c, "msg": m} for l, c, m in self.items],
            "verdict": ("不合格，需重写" if self.errors
                        else ("合格（有 %d 处提醒）" % len(self.warns) if self.warns else "合格")),
        }


def _is_negated(text, pos, look_back=6):
    return bool(NEGATION.search(text[max(0, pos - look_back):pos]))


# ---------------------------------------------------------------- 四段全文

def split_blocks(text):
    idx = []
    for b in BLOCKS:
        p = text.find(b)
        if p >= 0:
            idx.append((p, b))
    idx.sort()
    out = {}
    for n, (p, b) in enumerate(idx):
        end = idx[n + 1][0] if n + 1 < len(idx) else len(text)
        out[b] = text[p + len(b):end].strip()
    return out


def check_structure(text, r):
    present = [b for b in BLOCKS if b in text]
    missing = [b for b in BLOCKS if b not in text]
    if missing:
        r.fail("ERROR", "E01", "缺少段落：%s" % "、".join(missing))
    else:
        r.ok("E01", "四段齐全")
    first_pos = min(text.find(b) for b in present) if present else -1
    preamble = text[:first_pos].strip() if first_pos > 0 else ""
    if preamble:
        r.fail("ERROR", "E02", "【判断】前有多余开场白：%s" % preamble[:40])
    else:
        r.ok("E02", "无开场白")
    extras = re.findall(r"\*\*[^*]{2,12}\*\*", text)
    if extras:
        r.fail("WARN", "E03", "出现额外加粗小标题：%s" % "、".join(extras[:3]))
    else:
        r.ok("E03", "无额外小标题")


def check_judge(seg, r):
    if not seg:
        return
    m = re.search(r"温度[：:]\s*(热|温|凉|高|中|低|—)", seg)
    if not m:
        r.fail("ERROR", "J01", "【判断】缺温度标签（格式 温度：热/温/凉）")
    elif m.group(1) not in TEMP_LEVELS:
        r.fail("ERROR", "J01", "温度取值非法：%s" % m.group(1))
    else:
        r.ok("J01", "温度=%s" % m.group(1))

    m = re.search(r"吸引[：:]\s*(高|中|低|未知)", seg)
    if not m:
        r.fail("ERROR", "J02", "【判断】缺吸引标签（格式 吸引：高/中/低/未知）")
    elif m.group(1) not in ATTRACT_LEVELS:
        r.fail("ERROR", "J02", "吸引取值非法：%s" % m.group(1))
    else:
        r.ok("J02", "吸引=%s" % m.group(1))

    for code, key in (("J03", "已知"), ("J04", "推测"), ("J05", "未知")):
        if not re.search(key + r"[：:]", seg):
            r.fail("ERROR", code, "【判断】缺「%s：」层" % key)
        else:
            r.ok(code, "有%s" % key)

    m = re.search(r"推测[：:]\s*(.{0,120}?)(?=未知[：:]|$)", seg, re.S)
    if m:
        body = m.group(1).strip()
        if body and not any(w in body for w in UNCERTAIN):
            r.fail("ERROR", "J06", "推测层没有不确定词（应含 可能/看起来/大概率）：%s" % body[:40])
        else:
            r.ok("J06", "推测带不确定词")

    n_sent = len(re.findall(r"[。！？]", seg))
    labelled = sum(1 for k in ("温度", "吸引", "已知", "推测", "未知") if k in seg)
    cap = 5 if labelled >= 5 else 4
    if n_sent > cap:
        r.fail("WARN", "J07", "【判断】共 %d 句，偏长（建议 ≤%d 句）" % (n_sent, cap))
    else:
        r.ok("J07", "判断长度合理（%d 句）" % n_sent)


def check_reply_decision(seg, r):
    if not seg:
        return
    s = seg.strip()
    s = re.sub(r"^(先|再|暂|暂时|现在)(?=等|不回|回)", "", s)
    if re.match(r"^(回|要回)[。，,\s]", s) or s.startswith("回"):
        r.ok("D01", "表态=回")
    elif re.match(r"^不回", s):
        r.ok("D01", "表态=不回")
    elif re.match(r"^等", s):
        r.ok("D01", "表态=等")
    else:
        r.fail("ERROR", "D01", "【回不回】没有明确表态（应以 回/不回/等 开头）：%s" % s[:30])
    if re.search(r"看情况|视情况|适当|酌情|灵活", s):
        r.fail("ERROR", "D02", "【回不回】含糊其辞：%s" % s[:30])
    else:
        r.ok("D02", "无含糊表述")


def _clean_script(s):
    return str(s or "").strip().strip("「」“”\"'`*->> ").strip()


def check_script(seg, r, no_reply=False, cap=MAX_SCRIPT_LEN):
    if no_reply:
        r.ok("S01", "判不回，无需话术")
        return
    if not seg:
        return
    seg = re.sub(r"[ \t]*(?=(?:主选|首选|备选[一二三]?|备选)\s*[：:])", "\n", seg)
    lines = [l.strip() for l in seg.splitlines() if l.strip()]
    lines = [l for l in lines if not l.startswith("备选")]
    if not lines:
        r.fail("ERROR", "S01", "【怎么回】没有话术")
        return
    main = _clean_script(re.sub(r"^(主选|首选|主)[：:]\s*", "", lines[0]))
    if len(main) > cap:
        r.fail("ERROR", "S02", "主话术 %d 字，超过 %d 字上限：%s" % (len(main), cap, main[:40]))
    else:
        r.ok("S02", "主话术 %d 字" % len(main))

    alt = re.search(r"备选[：:]\s*(.+)", seg)
    if not alt:
        r.fail("ERROR", "S03", "缺「备选：」一条")
    else:
        a = _clean_script(alt.group(1).splitlines()[0])
        if len(a) > cap:
            r.fail("ERROR", "S04", "备选 %d 字，超过上限：%s" % (len(a), a[:40]))
        else:
            r.ok("S04", "备选 %d 字" % len(a))
        def norm(x):
            return re.sub(r"[，。！？、,.!?~～\s]", "", x)
        nm, na = norm(main), norm(a)
        if nm and na:
            sim = difflib.SequenceMatcher(None, nm, na).ratio()
            if sim > 0.6:
                r.fail("WARN", "S05", "备选与主选相似度 %.0f%%，可能只是换词：%s" % (sim * 100, a[:30]))
            else:
                r.ok("S05", "备选与主选思路不同（相似度 %.0f%%）" % (sim * 100))

    scripts = [main] + ([_clean_script(alt.group(1).splitlines()[0])] if alt else [])
    hit_q = None
    for ln in scripts:
        for pat in QUESTION_PATTERNS:
            if re.search(pat, ln):
                hit_q = (pat, ln)
                break
        if hit_q:
            break
    if hit_q:
        r.fail("ERROR", "S06", "话术用了反问句式：%s" % hit_q[1][:40])
    else:
        r.ok("S06", "无反问句式")

    hit = [w for w in BANNED_SCRIPT if w in seg]
    generic = [t for t in GENERIC_TOPICS if t in seg]
    if hit or generic:
        r.fail("ERROR", "S07", "话术含禁用套路：%s" % "、".join(hit + generic))
    else:
        r.ok("S07", "无禁用寒暄/空话")

    if re.search(r"^(这样回|可以这样|试试看|建议说)[：:]?", main):
        r.fail("WARN", "S08", "话术前有包装词：%s" % main[:20])
    else:
        r.ok("S08", "无包装词")

    dated = [w for w in DATED_SCRIPT if w in seg]
    if dated:
        r.fail("ERROR", "S09", "话术含过时/行业词（不能发给对方）：%s" % "、".join(dated))
    else:
        r.ok("S09", "无过时用语")

    if main.rstrip().endswith("。"):
        r.fail("WARN", "S10", "话术以句号结尾（他不用句号）：%s" % main[:24])
    else:
        r.ok("S10", "结尾无句号")

    hit_style = [c for c in STYLE_FORBIDDEN if c in seg]
    if hit_style:
        r.fail("WARN", "S11", "话术用了%s（他不用）" % "".join(hit_style))
    else:
        r.ok("S11", "无感叹号/波浪号")

    money = [w for w in COST_MONEY if w in seg]
    sched = [w for w in COST_SCHEDULE if w in seg]
    if money:
        r.fail("WARN", "S15", "替他答应了钱（%s）—— 请他本人点头再发" % "、".join(money))
    elif sched:
        r.fail("WARN", "S15", "替他定了行程（%s）—— 时间地点他本人定" % "、".join(sched))
    else:
        r.ok("S15", "没替他承诺钱/时间/行程")

    pity = [w for w in PITY_ASK if w in seg]
    if pity:
        r.fail("WARN", "S16", "情绪索取（%s）—— 想说不容易就发张真照片 + 一句事实，别要安慰" % "、".join(pity))
    else:
        r.ok("S16", "没摆苦求安慰")


def check_next(seg, r):
    if not seg:
        return
    if re.search(r"保持轻松|观察反应|顺其自然|把握节奏|看情况|视情况", seg):
        r.fail("ERROR", "N01", "【下一步】是空话：%s" % seg[:40])
    else:
        r.ok("N01", "下一步具体")
    if not re.search(r"发|等|回|约|问|聊|记|看|准备|明天|今天|后天|小时|点|周|天", seg):
        r.fail("WARN", "N02", "【下一步】看不出具体动作：%s" % seg[:40])
    else:
        r.ok("N02", "有具体动作")


def check_global(text, r):
    for pat in CITATION_PATTERNS:
        m = re.search(pat, text)
        if m:
            r.fail("ERROR", "G01", "出现了来源标注：%s" % m.group(0)[:30])
            break
    else:
        r.ok("G01", "无来源标注")
    m = AD.search(text)
    if m:
        r.fail("ERROR", "G02", "出现广告水印残留：%s" % m.group(0))
    else:
        r.ok("G02", "无广告残留")
    m = re.search(r"因为|这说明|课程里讲|从截图看|理由是", text)
    if m:
        r.fail("WARN", "G03", "出现解释性表述：%s" % m.group(0))
    else:
        r.ok("G03", "无解释残留")
    if len(text) > 700:
        r.fail("WARN", "G04", "整体 %d 字，偏长" % len(text))
    else:
        r.ok("G04", "篇幅 %d 字" % len(text))


def check_semantic(text, r, context=None):
    """格式对但内容互相矛盾也要拦：判不回却给了话术、说别联系却让你发。"""
    ctx = context or {}
    blocks = split_blocks(text)
    no_reply = bool(re.search(r"【回不回】\s*不回", text)) or ctx.get("reply_should") is False
    script = blocks.get("【怎么回】", "")
    if no_reply and script and not re.search(r"不发|不用发|别发|不需要", script):
        r.fail("ERROR", "C00", "【回不回】判了不回，【怎么回】却给了话术")
    else:
        r.ok("C00", "回不回与话术一致")
    m = STOP_SIGNAL.search(text)
    if m and CONTACT_ACTION.search(script or ""):
        r.fail("ERROR", "C01", "说要停联，却又给了话术：%s" % m.group(0))
    else:
        r.ok("C01", "停止信号与话术不冲突")


def validate_text(text, context=None):
    """校验四段输出。context 可带 {"reply_should": False, "stop_contact": True}。"""
    r = Report()
    text = str(text or "").strip()
    if not text:
        r.fail("ERROR", "E00", "内容为空")
        return r
    blocks = split_blocks(text)
    check_structure(text, r)
    check_judge(blocks.get("【判断】", ""), r)
    check_reply_decision(blocks.get("【回不回】", ""), r)
    no_reply = bool(re.search(r"【回不回】\s*不回", text))
    check_script(blocks.get("【怎么回】", ""), r, no_reply=no_reply)
    check_next(blocks.get("【下一步】", ""), r)
    check_global(text, r)
    check_semantic(text, r, context)
    return r


# ---------------------------------------------------------------- 候选话术（站点生成侧）

_ME_RE = re.compile(r"我|我们|咱")


def subject_flags(scripts, rec=None):
    """S12–S14：主语、采访式、连发。返回 [(文本, level, msg)]。"""
    rec = rec or {}
    hits = []
    for s in scripts:
        s = str(s or "")
        if not _ME_RE.search(s):
            hits.append((s, "watch", "S12 这条主语不是我们 / 我，容易被当成在问她"))
            break
    asking = [s for s in scripts if re.match(r"^\s*你", str(s)) or str(s).count("你") >= 2]
    if len(asking) >= 2:
        hits.append((asking[0], "forbid", "S13 采访式：%d 条都把「你」当主语" % len(asking)))
    elif asking:
        hits.append((asking[0], "watch", "S13 这条「你」是主语，容易变成采访"))
    streak = int(rec.get("mine_streak") or 0)
    if streak >= 2 and rec.get("last_speaker") == "我":
        hits.append(("", "forbid", "S14 你已经连发 %d 条，她还没回" % streak))
    return hits


def validate_scripts(scripts, rec=None, her="", cap=MAX_SCRIPT_LEN):
    """只看候选话术：长度/反问/套路/风格/成本/情绪/主语/连发。

    返回 Report（与 validate_text 同一形状，便于前端统一渲染）。
    """
    r = Report()
    scripts = [str(s or "").strip() for s in (scripts or []) if str(s or "").strip()]
    if not scripts:
        # 这一轮的结论是「不回」或者没走生成 —— 不是话术不合格，不该判红。
        r.skipped = True
        return r
    r.ok("S01", "%d 条候选" % len(scripts))

    main = scripts[0]
    if len(main) > cap:
        r.fail("ERROR", "S02", "主话术 %d 字，超过 %d 字上限：%s" % (len(main), cap, main[:40]))
    else:
        r.ok("S02", "主话术 %d 字" % len(main))

    rest = scripts[1:]
    if rest:
        a = rest[0]
        if len(a) > cap:
            r.fail("ERROR", "S04", "备选 %d 字，超过上限：%s" % (len(a), cap, a[:40]))
        else:
            r.ok("S04", "备选 %d 字" % len(a))
        def norm(x):
            return re.sub(r"[，。！？、,.!?~～\s]", "", x)
        nm, na = norm(main), norm(a)
        if nm and na:
            sim = difflib.SequenceMatcher(None, nm, na).ratio()
            if sim > 0.6:
                r.fail("WARN", "S05", "备选与主选相似度 %.0f%%，可能只是换词：%s" % (sim * 100, a[:30]))
            else:
                r.ok("S05", "备选与主选思路不同（相似度 %.0f%%）" % (sim * 100))
    else:
        r.fail("WARN", "S03", "只有一条候选，没有备选")

    hit_q = None
    for ln in scripts:
        for pat in QUESTION_PATTERNS:
            if re.search(pat, ln):
                hit_q = (pat, ln)
                break
        if hit_q:
            break
    if hit_q:
        r.fail("ERROR", "S06", "话术用了反问句式：%s" % hit_q[1][:40])
    else:
        r.ok("S06", "无反问句式")

    joined = "\n".join(scripts)
    hit = [w for w in BANNED_SCRIPT if w in joined]
    generic = [t for t in GENERIC_TOPICS if t in joined]
    if hit or generic:
        r.fail("ERROR", "S07", "话术含禁用套路：%s" % "、".join(hit + generic))
    else:
        r.ok("S07", "无禁用寒暄/空话")

    if re.search(r"^(这样回|可以这样|试试看|建议说)[：:]?", main):
        r.fail("WARN", "S08", "话术前有包装词：%s" % main[:20])
    else:
        r.ok("S08", "无包装词")

    dated = [w for w in DATED_SCRIPT if w in joined]
    if dated:
        r.fail("ERROR", "S09", "话术含过时/行业词（不能发给对方）：%s" % "、".join(dated))
    else:
        r.ok("S09", "无过时用语")

    if main.rstrip().endswith("。"):
        r.fail("WARN", "S10", "话术以句号结尾（他不用句号）：%s" % main[:24])
    else:
        r.ok("S10", "结尾无句号")

    hit_style = [c for c in STYLE_FORBIDDEN if c in joined]
    if hit_style:
        r.fail("WARN", "S11", "话术用了%s（他不用）" % "".join(hit_style))
    else:
        r.ok("S11", "无感叹号/波浪号")

    money = [w for w in COST_MONEY if w in joined]
    sched = [w for w in COST_SCHEDULE if w in joined]
    if money:
        r.fail("WARN", "S15", "替他答应了钱（%s）—— 请他本人点头再发" % "、".join(money))
    elif sched:
        r.fail("WARN", "S15", "替他定了行程（%s）—— 时间地点他本人定" % "、".join(sched))
    else:
        r.ok("S15", "没替他承诺钱/时间/行程")

    pity = [w for w in PITY_ASK if w in joined]
    if pity:
        r.fail("WARN", "S16", "情绪索取（%s）—— 想说不容易就发张真照片 + 一句事实，别要安慰" % "、".join(pity))
    else:
        r.ok("S16", "没摆苦求安慰")

    # S12–S14
    subj = subject_flags(scripts, rec)
    for _txt, level, msg in subj:
        r.fail("ERROR" if level == "forbid" else "WARN", msg.split()[0], msg)
    codes = {m.split()[0] for _t, _l, m in subj}
    for code, msg in (("S12", "主语用了我/我们"), ("S13", "不是采访式"), ("S14", "没有连发")):
        if code not in codes:
            r.ok(code, msg)
    return r


def lines(rep):
    """人话版：给 CLI/日志用。"""
    d = rep.as_dict() if isinstance(rep, Report) else rep
    out = ["格式：%s %d/%d" % ("通过" if d["ok"] else "不通过", d["passed"], d["total"])]
    for x in d["errors"]:
        out.append("  [ERROR] %s  %s" % (x["code"], x["msg"]))
    for x in d["warns"]:
        out.append("  [WARN] %s  %s" % (x["code"], x["msg"]))
    out.append("结论：%s" % d["verdict"])
    return out
