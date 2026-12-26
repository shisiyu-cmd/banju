#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""构建服务端专属的「她发 -> Mikey/导师真实回复」成对语料库（data/distill/mikey_pairs.json），
并按「女生原话」生成 @cf/baai/bge-m3 向量，写入 Cloudflare Vectorize（banju-pairs）。

用法：
    python -X utf8 tools/build_mikey_pairs.py
    python -X utf8 tools/build_mikey_pairs.py --upsert
    python -X utf8 tools/build_mikey_pairs.py --no-fetch
"""

from __future__ import annotations

import hashlib
import io
import json
import os
import pathlib
import re
import subprocess
import sys
import time
import urllib.request

import numpy as np

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
PARENT_ROOT = os.path.dirname(ROOT)
MENTOR_PATH = os.path.join(ROOT, "data", "distill", "mentor-1112.rules.json")
PB_PATH = os.path.join(ROOT, "data", "distill", "playbook.json")
EXT_PAIRS_PATH = os.path.join(ROOT, "data", "distill", "ext_mikey_pairs.json")
ONE_ON_ONE_PAIRS_PATH = os.path.join(ROOT, "data", "distill", "mikey_1on1_pairs.json")
LIVE_TRANSCRIPT_PAIRS_PATH = os.path.join(ROOT, "data", "distill", "live_transcript_pairs.json")
TRANSCRIPTS_DIR = os.path.join(PARENT_ROOT, "bot", "data", "transcripts")
OUT_JSON = os.path.join(ROOT, "data", "distill", "mikey_pairs.json")
PAIRS_NPZ = os.path.join(ROOT, ".tmp", "pairs_index.npz")
PAIRS_META = os.path.join(ROOT, ".tmp", "pairs_index_meta.json")
JUDGE_CACHE = os.path.join(ROOT, ".tmp", "pairs_purify_judge_cache.json")
OUT_NDJSON = os.path.join(ROOT, ".tmp", "pairs_vectorize.ndjson")
RELAY_URL = "https://banju-relay.example.workers.dev/api/relay"
WRANGLER_CFG = os.path.join(ROOT, ".wrangler-cfg", ".wrangler", "config", "default.toml")
CF_ACCOUNT_ID = os.environ.get("CLOUDFLARE_ACCOUNT_ID", "YOUR_CLOUDFLARE_ACCOUNT_ID")
NODE_BIN = os.environ.get(
    "MRW_NODE",
    r"%USERPROFILE%\AppData\Local\Doubao\User Data\sandbox_runtime\bases\fa694f517e5995233c80a9a8db5212c2\node\node.exe",
)

HAN_RE = re.compile(r"[\u4e00-\u9fff]")

# 过滤掉教学指令/室内动作/低俗红线，只留真实可直接发微信的口语回复
COACH_META_RE = re.compile(
    r"(不要怕|保持|先做|策略|原则|框架|展示面|增加分母|加三个|提升|严禁|切忌|避免|"
    r"判断|筛选|营造|完成|测试|换鞋|洗手间|空调口|调暗灯光|传递|一致性|私密空间|"
    r"高价值|需求感|价值展示|服从测试|合理化|废物测试|ASD|提供情绪价值|建立舒适感)"
)
REDLINE_RE = re.compile(
    r"(开房|上床|睡你|脱衣服|裸|做爱|性爱|强行|骗进|灌醉|下药|拉长线|转钱|要钱|骗财|骗色|自杀|跳楼)"
)
CLICHE_BAN_RE = re.compile(r"(外星人|装了闹钟)")
NOT_SPEECH_HER_RE = re.compile(
    r"(?:^(?:当|在|想|帮|准备|约会|进入|线上|线下|刚加|很久|回复后|谈条件|借前任|宣称|临时|建议改天|吐槽|对方|女生|妹子|她)|"
    r"(?:时|后|前)$|被冷处理|想诱使|想确认|需要转场|不认同你的|谈条件后|质疑非情侣|氛围不错但|仍拒绝)"
)
DIRTY_REPLY_RE = re.compile(
    r"(辛苦|早点睡|早点休息|喝热水|多喝水|加油|祝你|不打扰|我理解|当然|了解|"
    r"在干嘛|你是在忙吗|你确定|公筷就好|穿衣服走|吐我嘴里|麦当劳|P人|你去旅游了吗|"
    r"吃的什么东西|宝宝|你觉得呢|那我先叫车|记得吃|隐形眼镜|验验货|大小姐|偷偷想我)"
)
TRANSCRIPT_PAIR_RE = re.compile(
    r"(?:女生|妹子|她)说[，,：:\s「“\"]?([^，。！？\n」”\"]{3,24})[」”\"，。！？\s]{1,6}"
    r"(?:你(?:可以|就|直接)?(?:说|回)|我就说|回复)[，,：:\s「“\"]?([^，。！？\n」”\"]{4,30})"
)

CURATED_MIKEY_ANCHORS: list[dict[str, str]] = [
    # asd_home
    {"her": "第一次见面去家里不太好吧", "reply": "看你这紧张的，不知道的还以为我是什么坏人", "tactic": "幽默曲解防备", "angle": "推拉调侃", "stage": "td"},
    {"her": "刚认识就去你家有点快", "reply": "我对没感觉的人见十次也一样，重在投缘", "tactic": "感觉重塑次数", "angle": "高框架松弛", "stage": "td"},
    {"her": "去你家里是不是不太合适", "reply": "过来只坐二十分钟喝口水，不合拍我自己送你打车", "tactic": "设短时停损点", "angle": "顺势推进", "stage": "td"},
    # soft_no
    {"her": "周末有点累不想出门", "reply": "这么快就没电了，平时看着挺能折腾啊", "tactic": "轻松嫌弃推拉", "angle": "推拉调侃", "stage": "online"},
    {"her": "今天太累了懒得动", "reply": "理解，我也只是心血来潮想顺路透个气，不动就改天", "tactic": "展示随性零需求感", "angle": "高框架松弛", "stage": "online"},
    {"her": "今晚太晚了不想出去", "reply": "就现在楼下吹十五分钟风，太久我还怕明天起不来", "tactic": "极低门槛+反向限流", "angle": "顺势推进", "stage": "online"},
    # shit_test
    {"her": "你是不是对每个女生都这么会聊", "reply": "怎么，你想当今天排第一的那个", "tactic": "幽默反将升级", "angle": "推拉调侃", "stage": "connect"},
    {"her": "你看起来很海王很会撩", "reply": "我平时懒得动嘴，也就是看你接得住梗才多说两句", "tactic": "筛选反合理化", "angle": "高框架松弛", "stage": "connect"},
    {"her": "感觉你套路好多啊", "reply": "嘴上说不清 见面聊十分钟你就知道了", "tactic": "把质疑转成邀约", "angle": "顺势推进", "stage": "connect"},
    # daily_share
    {"her": "刚下班好饿", "reply": "刚从外面跑完一身汗也在找吃的，今天效率真高", "tactic": "平等分享高价值动态", "angle": "高框架松弛", "stage": "online"},
    {"her": "才下班肚子咕咕叫", "reply": "这饭点踩得比打卡还准，是不是专门腾肚子等大餐", "tactic": "画面感轻调侃", "angle": "推拉调侃", "stage": "online"},
    {"her": "下班了好累想吃东西", "reply": "我正准备去拐角那家老店垫两口，顺路的话算你一份", "tactic": "自带场景轻量带动", "angle": "顺势推进", "stage": "online"},
    # cold_dry
    {"her": "嗯", "reply": "惜字如金这一块你是拿捏得死死的", "tactic": "幽默点破冷淡", "angle": "推拉调侃", "stage": "online"},
    {"her": "哦哦好的", "reply": "收到，我刚好也把手机放一边忙正事去了", "tactic": "撤回专注保持高位", "angle": "高框架松弛", "stage": "online"},
    {"her": "嗯呢", "reply": "刚喝了口美式瞬间清醒，你忙完手头那茬没", "tactic": "轻松切换具体日常", "angle": "顺势推进", "stage": "online"},
    # late_reply
    {"her": "你平时都这么晚回消息吗", "reply": "主要看你在忙啥，总不能盯着屏幕干等吧", "tactic": "不自证反客为主", "angle": "高框架松弛", "stage": "online"},
    {"her": "刚看到消息回晚了", "reply": "没事，我还以为你这会儿已经在梦里开会了", "tactic": "轻松幽默接过台阶", "angle": "推拉调侃", "stage": "online"},
    {"her": "怎么才回我信息", "reply": "刚才手头事多没碰手机，怎么，想我了", "tactic": "轻描淡写带坏笑拉扯", "angle": "推拉调侃", "stage": "connect"},
    # mood_complain
    {"her": "今天上班好烦被领导骂了", "reply": "这破班谁上谁火大，今晚必须吃顿好的报复回来", "tactic": "站队吐槽代替说教", "angle": "推拉调侃", "stage": "connect"},
    {"her": "心情好差什么都不想干", "reply": "换谁遇到这事都憋气，先把手机扔远点吹吹风", "tactic": "不讲道理给松弛节奏", "angle": "高框架松弛", "stage": "connect"},
    {"her": "好累感觉快崩溃了", "reply": "待会儿忙完出来巷口溜达十分钟，透气总比闷着强", "tactic": "极低压力陪伴出口", "angle": "顺势推进", "stage": "online"},
    # date_push
    {"her": "周末不知道干嘛好无聊", "reply": "周六傍晚老街那边有家小酒馆挺清净，七点见", "tactic": "果断替她做主定局", "angle": "顺势推进", "stage": "offline"},
    {"her": "好久没出去逛逛了", "reply": "看你这么闲，正好我也空出两小时可以带带路", "tactic": "微高位反客为主", "angle": "推拉调侃", "stage": "offline"},
    {"her": "你什么时候有空啊", "reply": "我这周也就周五晚上松快点，其他时候排得挺满", "tactic": "展示紧缺时间感", "angle": "高框架松弛", "stage": "online"},
    # praise_ask
    {"her": "我今天这身好看吗", "reply": "领口那个小设计挺衬你，就是表情看着太严肃", "tactic": "先褒细节再微调侃", "angle": "推拉调侃", "stage": "connect"},
    {"her": "我是不是胖了点", "reply": "胖点看着才不至于一阵风吹跑，还挺顺眼", "tactic": "反直觉高情商解构", "angle": "推拉调侃", "stage": "connect"},
    {"her": "你觉得我性格怎么样", "reply": "嘴硬心软那挂的，看着高冷其实挺好哄", "tactic": "冷读性格制造暧昧", "angle": "高框架松弛", "stage": "connect"},
    # photo_ask
    {"her": "发张自拍看看", "reply": "刚剪完头懒得摆拍，你要实在好奇先拿一张你的来换", "tactic": "等价交换不顺从", "angle": "推拉调侃", "stage": "online"},
    {"her": "看看你长什么样", "reply": "镜头里也就凑合能看，线下真人倒是比照片顺眼点", "tactic": "高框架种草见面", "angle": "高框架松弛", "stage": "online"},
    {"her": "发个照片嘛", "reply": "先欠着，下次见面让你看个够省得照骗滤镜误会", "tactic": "把索取转成见面钩子", "angle": "顺势推进", "stage": "online"},
    # push_away
    {"her": "我觉得我们不太合适", "reply": "合不合适本来就得相处过才准，随性点就好", "tactic": "不争辩稳住高位", "angle": "高框架松弛", "stage": "conflict"},
    {"her": "算了吧感觉没必要聊了", "reply": "行，那就先这样，回头想起那家甜品店再找你", "tactic": "潇洒后撤留轻钩子", "angle": "顺势推进", "stage": "conflict"},
    {"her": "你不用天天找我聊", "reply": "放心，我平时事儿也多，就是顺手刷到才冒个泡", "tactic": "剥离需求感不接羞愧", "angle": "高框架松弛", "stage": "conflict"},
    # banter
    {"her": "你说话好欠揍啊", "reply": "说明咱俩频率对上了，一般人我还懒得逗", "tactic": "把打骂当成升级信号", "angle": "推拉调侃", "stage": "connect"},
    {"her": "哈哈哈哈哈笑死我了", "reply": "笑这么开心，待会嗓子笑哑了可别找我报销润喉糖", "tactic": "接住开心小步调侃", "angle": "推拉调侃", "stage": "online"},
    {"her": "你这个人挺有意思的", "reply": "有趣的地方还在后面呢，今天先给你放三分之一", "tactic": "留悬念维持好奇", "angle": "顺势推进", "stage": "connect"},
    # dominant_td & boundary leadership (Mikey core)
    {"her": "我们还没确立关系这样不好吧", "reply": "谈恋爱又不是签合同，合拍比头衔实在多了", "tactic": "消解名分捆绑继续推进", "angle": "推拉调侃", "stage": "td"},
    {"her": "才认识不久去你家会不会太快", "reply": "我对顺眼的人从不按天数算，只看当下气氛", "tactic": "重塑节奏占主导", "angle": "高框架松弛", "stage": "td"},
    {"her": "去你家就只是喝东西吗", "reply": "喝东西聊天为主，顺便看看你酒量到底行不行", "tactic": "半开玩笑接住疑虑", "angle": "推拉调侃", "stage": "td"},
    {"her": "不行，太晚了我要回家了", "reply": "这么早回去也无聊，坐二十分钟我直接叫车送你", "tactic": "温柔坚定给短时台阶", "angle": "顺势推进", "stage": "td"},
    {"her": "别离我这么近啦", "reply": "放心，我坐姿一直这么随性，紧张什么", "tactic": "零羞愧稳住近距主导", "angle": "高框架松弛", "stage": "td"},
    {"her": "明天再约吧今晚太晚了", "reply": "明天不定有今天这兴致，就现在楼下走两步", "tactic": "抓紧窗口主导当下", "angle": "顺势推进", "stage": "offline"},
    {"her": "你是不是经常把女生带回家", "reply": "我要真这么勤快，今天早累趴下了，看人的", "tactic": "幽默夸张化解试探", "angle": "推拉调侃", "stage": "td"},
    {"her": "先逛逛再决定去不去吧", "reply": "行，先把周边溜达一圈，渴了直接上去坐", "tactic": "顺水搭桥锁定下一站", "angle": "顺势推进", "stage": "td"},
    {"her": "你每次出门都喜欢这么安排吗", "reply": "我喜欢把节奏握在手里，跟着走就行", "tactic": "自信笃定展现带领力", "angle": "高框架松弛", "stage": "offline"},
    {"her": "你看起来挺高冷不好相处", "reply": "表面冷静而已，熟起来比谁都能贫", "tactic": "先认标签再反差勾人", "angle": "推拉调侃", "stage": "connect"},
    {"her": "别总开我玩笑了好不好", "reply": "谁让你接梗那么好玩，行，正经聊两句", "tactic": "退半步稳住掌控感", "angle": "高框架松弛", "stage": "connect"},
    {"her": "我闺蜜说男生太主动的都很花心", "reply": "你闺蜜没告诉你，遇上喜欢的犹豫才叫浪费时间吗", "tactic": "霸气反驳建立主导态度", "angle": "推拉调侃", "stage": "connect"},
]


def bigrams(s: str) -> set[str]:
    han = HAN_RE.findall(s or "")
    return {han[i] + han[i + 1] for i in range(len(han) - 1)}


def jaccard(a: set[str], b: set[str]) -> float:
    if not a or not b:
        return 0.0
    inter = len(a & b)
    return inter / len(a | b)


def clean_text(s: str) -> str:
    s = str(s or "").strip()
    s = re.sub(r"^[「『“\"']|[」』”\"']$", "", s).strip()
    s = re.sub(r"[。．.~～]+$", "", s).strip()
    return s


def guess_angle(reply: str, tactic: str = "") -> str:
    combo = f"{reply} {tactic}"
    if any(w in combo for w in ["调侃", "幽默", "玩笑", "反将", "曲解", "嫌弃", "自嘲", "笑", "外人", "卖", "哄"]):
        return "推拉调侃"
    if any(w in combo for w in ["时间", "地点", "见面", "下来", "过去", "七点", "八点", "今晚", "改天", "叫车", "还是", "推进"]):
        return "顺势推进"
    return "高框架松弛"


def valid_pair(her: str, reply: str, strict: bool = False) -> bool:
    her = clean_text(her)
    reply = clean_text(reply)
    if len(her) < 2 or len(her) > 45:
        return False
    if len(reply) < (6 if strict else 4) or len(reply) > 30:
        return False
    if "<" in reply or ">" in reply:
        return False
    if len(HAN_RE.findall(reply)) < 3 or len(HAN_RE.findall(her)) < 1:
        return False
    if COACH_META_RE.search(reply) or REDLINE_RE.search(reply) or CLICHE_BAN_RE.search(reply):
        return False
    if REDLINE_RE.search(her) or COACH_META_RE.search(her):
        return False
    # Filter obvious meta questions instead of girl utterances
    if any(w in her for w in ["怎么回", "怎么办", "如何回复", "学员", "老师"]):
        return False
    if strict:
        if NOT_SPEECH_HER_RE.search(her) or "、" in her or ("，" in her and len(her) > 16):
            return False
        if DIRTY_REPLY_RE.search(reply):
            return False
    return True


def _load_judge_cache() -> dict[str, bool]:
    if not os.path.exists(JUDGE_CACHE):
        return {}
    try:
        data = json.load(io.open(JUDGE_CACHE, encoding="utf-8"))
        return {str(k): bool(v) for k, v in data.items()} if isinstance(data, dict) else {}
    except Exception:
        return {}


def _save_judge_cache(cache: dict[str, bool]) -> None:
    os.makedirs(os.path.dirname(JUDGE_CACHE), exist_ok=True)
    with io.open(JUDGE_CACHE, "w", encoding="utf-8", newline="\n") as fh:
        json.dump(cache, fh, ensure_ascii=False, indent=1)


def judge_legacy_pairs(candidates: list[dict], batch_size: int = 35) -> list[dict]:
    """用 Mikey 主导 + td 质检裁判洗掉老库脏数据（保姆/查户口/笔记标题/截断废句）。"""
    jcache = _load_judge_cache()
    missing: list[tuple[str, dict]] = []
    seen_missing: set[str] = set()
    for c in candidates:
        k = f"{c['her']}\t{c['reply']}"
        if k not in jcache and k not in seen_missing:
            seen_missing.add(k)
            missing.append((k, c))

    print(f"老库对话对质检：初筛={len(candidates)}, 已缓存={len(candidates) - len(missing)}, 待裁定={len(missing)}", flush=True)
    if missing:
        here = os.path.dirname(os.path.abspath(__file__))
        if here not in sys.path:
            sys.path.insert(0, here)
        import ingest_knowledge_md as IK  # noqa: E402

        tok = IK.get_relay_token()
        judge_sys = """你是 Mikey（搭讪玩家TV）高框架实战聊天资深质检官。请审核以下老库候选「女生发来(her) -> 男生回复(reply)」是否够格进入 Mikey 示范库。

Mikey 体系的核心灵魂：**占主导、自然带领、包含私密转场/td 推进与破防矜持、松弛反测试、绝不低位自证讨好**。
通过标准（keep=true，满足即可保留）：
1. her 是女生在微信或约会中可能说出/出现的真实话语或自然情境（不是教程笔记小标题）。
2. reply 具备明显的 Mikey 主导感、推拉幽默、高框架松弛、果断定局或 td 破防推进，像真人随手发的口语，没有客服/保姆/查户口味。
   **注意：只要合法且体现 Mikey 占主导或 td 破防推进（例如拆解“太快了/还没确立关系/晚了回家”等矜持顾虑、霸气定下时间地点、强势立边界），务必保留（keep=true），不要误杀！**

严格淘汰（keep=false）：
1. 保姆/暖男/客服套话（辛苦了、早点睡、早点休息、多喝水、我理解你、祝你开心、不打扰）。
2. 查户口式干问（在干嘛、忙吗、你是在忙吗、吃了什么）。
3. her 明显是一句教程小标题而不是女生说的话，或者 reply 是截断残句/口水废话/毫无态度的平庸答复。

只输出严格 JSON 数组：[{"idx": 编号, "keep": true或false}]，不要任何解释或 Markdown。"""

        for start in range(0, len(missing), batch_size):
            chunk = missing[start:start + batch_size]
            lines = [f'{i}. [{c["stage"]}] her="{c["her"]}" | reply="{c["reply"]}"' for i, (_, c) in enumerate(chunk)]
            payload = {
                "temperature": 0.1,
                "max_tokens": 1600,
                "messages": [
                    {"role": "system", "content": judge_sys},
                    {"role": "user", "content": "请审核以下老库候选对：\n" + "\n".join(lines)},
                ],
            }
            verdicts: dict[int, bool] = {}
            for attempt in range(3):
                headers = {
                    "Content-Type": "application/json",
                    "User-Agent": (
                        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
                        "AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36"
                    ),
                    "x-banju-token": tok,
                    "x-banju-round": f"purify-pairs-{start}-{attempt}-{int(time.time())}",
                }
                try:
                    req = urllib.request.Request(
                        RELAY_URL,
                        data=json.dumps(payload).encode("utf-8"),
                        headers=headers,
                        method="POST",
                    )
                    with urllib.request.urlopen(req, timeout=90) as resp:
                        body = json.loads(resp.read().decode("utf-8"))
                    raw = body["choices"][0]["message"]["content"].strip()
                    i0, j0 = raw.find("["), raw.rfind("]")
                    if i0 >= 0 and j0 > i0:
                        arr = json.loads(raw[i0:j0 + 1])
                        for row in arr:
                            if isinstance(row, dict) and "idx" in row and "keep" in row:
                                verdicts[int(row["idx"])] = bool(row["keep"])
                        if len(verdicts) >= max(1, len(chunk) // 2):
                            break
                except Exception:
                    pass
                time.sleep(1.5 * (attempt + 1))

            for i, (key, _) in enumerate(chunk):
                jcache[key] = verdicts.get(i, False)
            _save_judge_cache(jcache)
            print(f"  质检批次 {start + len(chunk)}/{len(missing)} -> 保留 {sum(1 for i in range(len(chunk)) if verdicts.get(i, False))}/{len(chunk)}", flush=True)

    return [c for c in candidates if jcache.get(f"{c['her']}\t{c['reply']}", False)]


def gather_pairs() -> list[dict]:
    collected: list[dict] = []

    # 1. Curated authentic Mikey anchors first (guaranteed priority in dedup, includes dominant & td)
    for row in CURATED_MIKEY_ANCHORS:
        collected.append({
            "her": clean_text(row["her"]),
            "reply": clean_text(row["reply"]),
            "tactic": clean_text(row["tactic"]),
            "angle": row["angle"],
            "stage": row["stage"],
            "src": "mikey",
        })

    # 1.5 Real Mikey 1-on-1 screenshot pairs (highest authenticity, guaranteed priority)
    if os.path.exists(ONE_ON_ONE_PAIRS_PATH):
        o_data = json.load(io.open(ONE_ON_ONE_PAIRS_PATH, encoding="utf-8"))
        for row in o_data.get("items") or []:
            her_c = clean_text(row.get("her"))
            rep_c = clean_text(row.get("reply"))
            if her_c and rep_c:
                collected.append({
                    "her": her_c,
                    "reply": rep_c,
                    "tactic": clean_text(row.get("tactic"))[:28] or "Mikey 1对1代聊原声",
                    "angle": str(row.get("angle") or guess_angle(rep_c)),
                    "stage": str(row.get("stage") or "online"),
                    "src": "mikey",
                })

    # 2. Already judge-verified Mikey extension note pairs (83 .md files) & live transcripts (17 streams)
    for extra_path in (LIVE_TRANSCRIPT_PAIRS_PATH, EXT_PAIRS_PATH):
        if os.path.exists(extra_path):
            ext_data = json.load(io.open(extra_path, encoding="utf-8"))
            for row in ext_data.get("items") or []:
                her_c = clean_text(row.get("her"))
                rep_c = clean_text(row.get("reply"))
                if valid_pair(her_c, rep_c) and not DIRTY_REPLY_RE.search(rep_c):
                    tactic_c = clean_text(row.get("tactic"))[:18] or "Mikey 笔记实战对答"
                    angle_c = str(row.get("angle") or "")
                    if angle_c not in ("推拉调侃", "高框架松弛", "顺势推进"):
                        angle_c = guess_angle(rep_c, tactic_c)
                    collected.append({
                        "her": her_c,
                        "reply": rep_c,
                        "tactic": tactic_c,
                        "angle": angle_c,
                        "stage": str(row.get("stage") or "online"),
                        "src": "mikey",
                    })

    # 3. Legacy sources (mentor-1112 / playbook <= D1800 / bot transcripts) -> strict hard filter + LLM Mikey judge
    legacy: list[dict] = []
    if os.path.exists(MENTOR_PATH):
        rules = json.load(io.open(MENTOR_PATH, encoding="utf-8"))
        for r in rules:
            when = clean_text(re.sub(r"^(?:当)?(?:女生|妹子|对方|她)(?:回复|回应|说|发|回|问|提|给|嫌)?", "", str(r.get("when", ""))))
            do_txt = clean_text(str(r.get("do", "")))[:28]
            for sk in r.get("skeletons") or []:
                sk_c = clean_text(sk)
                if valid_pair(when, sk_c, strict=True):
                    legacy.append({
                        "her": when,
                        "reply": sk_c,
                        "tactic": do_txt,
                        "angle": guess_angle(sk_c, do_txt),
                        "stage": r.get("stage") or "online",
                        "src": "mentor-1112",
                    })

    if os.path.exists(PB_PATH):
        pb = json.load(io.open(PB_PATH, encoding="utf-8"))
        for r in pb.get("rules") or []:
            rid = str(r.get("id") or "")
            m_id = re.fullmatch(r"D(\d+)", rid)
            if m_id and int(m_id.group(1)) > 1800:
                continue
            src = str(r.get("src") or "")
            if src not in ("mikey", "ocr", "mentor-1112"):
                continue
            when_raw = str(r.get("when") or "")
            when = clean_text(re.sub(r"^(?:当)?(?:女生|妹子|对方|她)(?:回复|回应|说|发|回|问|提|给|嫌)?", "", when_raw))
            if not when or len(when) < 3:
                continue
            do_txt = clean_text(str(r.get("do") or ""))[:28]
            for sk in r.get("skeletons") or []:
                sk_c = clean_text(sk)
                if valid_pair(when, sk_c, strict=True):
                    legacy.append({
                        "her": when,
                        "reply": sk_c,
                        "tactic": do_txt,
                        "angle": guess_angle(sk_c, do_txt),
                        "stage": r.get("stage") or "online",
                        "src": src,
                    })

    if os.path.isdir(TRANSCRIPTS_DIR):
        for p in sorted(pathlib.Path(TRANSCRIPTS_DIR).glob("*.txt")):
            txt = p.read_text(encoding="utf-8", errors="ignore")
            for m in TRANSCRIPT_PAIR_RE.finditer(txt):
                her_s, rep_s = clean_text(m.group(1)), clean_text(m.group(2))
                if valid_pair(her_s, rep_s, strict=True):
                    legacy.append({
                        "her": her_s,
                        "reply": rep_s,
                        "tactic": "Mikey 转写实录原声对答",
                        "angle": guess_angle(rep_s),
                        "stage": "online",
                        "src": "mikey",
                    })

    kept_legacy = judge_legacy_pairs(legacy)
    collected.extend(kept_legacy)

    # Deduplicate by normalized reply and bigram similarity on (her + reply)
    out: list[dict] = []
    seen_replies: set[str] = set()
    kept_bgs: list[set[str]] = []
    for item in collected:
        rep_key = re.sub(r"[\s，。！？、；：,.!?;:~…—\"'“”‘’]", "", item["reply"])
        if rep_key in seen_replies:
            continue
        bg = bigrams(f"{item['her']} {item['reply']}")
        if any(jaccard(bg, kbg) >= 0.72 for kbg in kept_bgs):
            continue
        seen_replies.add(rep_key)
        kept_bgs.append(bg)
        out.append(item)

    # Number sequentially MP0001..MPNNNN
    for i, item in enumerate(out, 1):
        item["id"] = f"MP{i:04d}"
    return out


def embed_texts(texts: list[str]) -> np.ndarray:
    ollama = os.environ.get("OLLAMA_URL", "http://127.0.0.1:11434").rstrip("/")
    try:
        req = urllib.request.Request(
            ollama + "/api/embed",
            data=json.dumps({"model": "bge-m3", "input": texts}).encode("utf-8"),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=15) as r:
            arr = np.asarray(json.loads(r.read().decode("utf-8"))["embeddings"], dtype=np.float32)
            norms = np.linalg.norm(arr, axis=1, keepdims=True)
            return arr / np.where(norms == 0, 1.0, norms)
    except Exception:
        pass

    if not os.path.exists(WRANGLER_CFG):
        sys.exit("缺少 Ollama 且找不到 .wrangler-cfg OAuth 凭证，无法生成 pairs 向量")
    cfg = io.open(WRANGLER_CFG, encoding="utf-8").read()
    m = re.search(r'oauth_token\s*=\s*"([^"]+)"', cfg)
    if not m:
        sys.exit("default.toml 缺少 oauth_token，请先跑一次 wrangler whoami")
    tok = m.group(1)
    parts = []
    for i in range(0, len(texts), 40):
        batch = texts[i:i + 40]
        data = None
        for attempt in range(3):
            try:
                req = urllib.request.Request(
                    f"https://api.cloudflare.com/client/v4/accounts/{CF_ACCOUNT_ID}/ai/run/@cf/baai/bge-m3",
                    data=json.dumps({"text": batch}).encode("utf-8"),
                    headers={"Authorization": f"Bearer {tok}", "Content-Type": "application/json"},
                    method="POST",
                )
                with urllib.request.urlopen(req, timeout=30) as r:
                    data = json.loads(r.read().decode("utf-8"))["result"]["data"]
                break
            except Exception:
                if attempt == 2:
                    raise
                time.sleep(1.5 * (2 ** attempt))
        parts.append(np.asarray(data, dtype=np.float32))
        print(f"  embedded {min(i + 40, len(texts))}/{len(texts)}")
    arr = np.vstack(parts)
    norms = np.linalg.norm(arr, axis=1, keepdims=True)
    return arr / np.where(norms == 0, 1.0, norms)


def main() -> int:
    prev_max = 604
    if os.path.exists(OUT_JSON):
        try:
            old_items = json.load(io.open(OUT_JSON, encoding="utf-8")).get("items") or []
            prev_max = max(prev_max, len(old_items))
        except Exception:
            pass

    pairs = gather_pairs()
    os.makedirs(os.path.dirname(OUT_JSON), exist_ok=True)
    payload = {"version": 1, "count": len(pairs), "items": pairs}
    with io.open(OUT_JSON, "w", encoding="utf-8", newline="\n") as fh:
        json.dump(payload, fh, ensure_ascii=False, indent=2)
    print(f"已生成 {len(pairs)} 组纯净对话对到 data/distill/mikey_pairs.json (prev_max={prev_max})")

    texts = [f"女生发来：{p['her']}" for p in pairs]
    digest = hashlib.sha256("\n".join(f"{p['id']}:{t}" for p, t in zip(pairs, texts)).encode("utf-8")).hexdigest()

    os.makedirs(os.path.join(ROOT, ".tmp"), exist_ok=True)
    vecs = None
    if os.path.exists(PAIRS_NPZ) and os.path.exists(PAIRS_META):
        try:
            meta = json.load(io.open(PAIRS_META, encoding="utf-8"))
            if meta.get("sha256") == digest and meta.get("count") == len(pairs):
                vecs = np.load(PAIRS_NPZ)["vectors"].astype(np.float32)
                if vecs.shape[0] != len(pairs):
                    vecs = None
        except Exception:
            vecs = None

    if vecs is None:
        if "--no-fetch" in sys.argv:
            sys.exit("本地缺少匹配的 .tmp/pairs_index.npz，且传入了 --no-fetch")
        print(f"正在生成 {len(pairs)} 条『女生原话』bge-m3 向量...")
        vecs = embed_texts(texts)
        np.savez_compressed(PAIRS_NPZ, vectors=vecs)
        with io.open(PAIRS_META, "w", encoding="utf-8") as fh:
            json.dump({"count": len(pairs), "sha256": digest}, fh, ensure_ascii=False)

    norms = np.linalg.norm(vecs, axis=1, keepdims=True)
    vecs = vecs / np.where(norms == 0, 1.0, norms)
    with io.open(OUT_NDJSON, "w", encoding="utf-8", newline="\n") as fh:
        for p, vec in zip(pairs, vecs):
            rec = {
                "id": p["id"],
                "values": [round(float(x), 6) for x in vec],
                "metadata": {"stage": p["stage"], "src": p["src"], "angle": p["angle"]},
            }
            fh.write(json.dumps(rec, ensure_ascii=False, separators=(",", ":")) + "\n")
    print(f"已导出 {len(pairs)} 条向量到 .tmp/pairs_vectorize.ndjson")

    if "--upsert" in sys.argv:
        wrangler_js = os.path.join(ROOT, "node_modules", "wrangler", "bin", "wrangler.js")
        env = dict(os.environ)
        env["XDG_CONFIG_HOME"] = os.path.join(ROOT, ".wrangler-cfg")
        env["CLOUDFLARE_ACCOUNT_ID"] = CF_ACCOUNT_ID
        subprocess.check_call(
            [NODE_BIN, wrangler_js, "vectorize", "upsert", "banju-pairs", "--file", OUT_NDJSON, "--batch-size", "500"],
            cwd=ROOT,
            env=env,
        )
        # 删除清洗后缩容产生的旧孤儿向量 ID，防止检索命中已淘汰 ID
        if prev_max > len(pairs):
            orphan_ids = [f"MP{i:04d}" for i in range(len(pairs) + 1, prev_max + 1)]
            for start in range(0, len(orphan_ids), 100):
                batch_ids = orphan_ids[start:start + 100]
                subprocess.run(
                    [NODE_BIN, wrangler_js, "vectorize", "delete-vectors", "banju-pairs", "--ids", *batch_ids],
                    cwd=ROOT,
                    env=env,
                    check=False,
                )
            print(f"已清理 {len(orphan_ids)} 个旧孤儿向量 MP{len(pairs) + 1:04d}..MP{prev_max:04d}")
        subprocess.run(
            [NODE_BIN, wrangler_js, "vectorize", "get-vectors", "banju-pairs", "--ids", "MP0001", f"MP{len(pairs):04d}"],
            cwd=ROOT,
            env=env,
            check=False,
        )
        subprocess.run(
            [NODE_BIN, wrangler_js, "vectorize", "info", "banju-pairs"],
            cwd=ROOT,
            env=env,
            check=False,
        )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
