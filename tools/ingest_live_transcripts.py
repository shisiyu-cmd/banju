#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""从新增直播/视频 ASR 转写稿（含同音错别字）中纠偏、去噪并定向提炼：
1. Playbook 实战规则（增量追加到 data/distill/playbook.json，保留 D0001..D2102 基线不变，同步刷新 playbook.client.json）
2. 纯口语 Mikey 实战对话对（data/distill/live_transcript_pairs.json，经严格质检裁判后供 build_mikey_pairs.py 合库）
3. 核心方法论精华摘要（data/distill/live_transcripts_digest.json）

用法：
    python -X utf8 tools/ingest_live_transcripts.py
    python -X utf8 tools/ingest_live_transcripts.py --merge-only
    python -X utf8 tools/ingest_live_transcripts.py --dir "./transcripts" --workers 5
"""

from __future__ import annotations

import argparse
import glob
import io
import json
import os
import re
import sys
import time
import urllib.request
from collections import Counter
from concurrent.futures import ThreadPoolExecutor, as_completed

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
sys.path.insert(0, HERE)

import build_knowledge as BK  # noqa: E402
import build_mikey_pairs as BMP  # noqa: E402
import expand_k as EK  # noqa: E402
import ingest_knowledge_md as IK  # noqa: E402
import value_policy as VP  # noqa: E402

DEFAULT_SRC_DIR = r"%USERPROFILE%\Desktop\新增加的\转写稿"
PB_PATH = os.path.join(ROOT, "data", "distill", "playbook.json")
PB_CLIENT = os.path.join(ROOT, "data", "distill", "playbook.client.json")
LIVE_PAIRS_OUT = os.path.join(ROOT, "data", "distill", "live_transcript_pairs.json")
DIGEST_OUT = os.path.join(ROOT, "data", "distill", "live_transcripts_digest.json")
CACHE_PATH = os.path.join(ROOT, ".tmp", "live_transcripts_cache.jsonl")
JUDGE_CACHE_PATH = os.path.join(ROOT, ".tmp", "live_transcripts_judge_cache.json")
RELAY_URL = "https://banju-relay.example.workers.dev/api/relay"

BASE_PB_CAP = 2102
MAX_NEW_PB = 280
CHUNK_SIZE = 5200
CHUNK_OVERLAP = 260

HAN_RE = re.compile(r"[\u4e00-\u9fff]")
ENG_ABBR_RE = re.compile(r"\b(?:IOI|IOD|ASD|PUA|SOI|NPC|ROI|DHV|TD|alpha|beta|high\s*value)\b", re.I)
ENGLISH_WORD_RE = re.compile(r"[a-zA-Z]{2,}")
META_WORD_RE = re.compile(
    r"(老师|课程|视频|原文|章节|学员|博主|直播间|频道|主播|笔记定位|微信号|个性签名|点赞|油管|咸鱼|私教|助教|弹幕|回放|麦哥|迈哥|麦克|Mikey|mikey)"
)
PB_JARGON_RE = re.compile(
    r"(目标|高框架|低框架|情绪价值|废物测试|展示面|拉扯感|服从测试|服从性测试|服从度测试|强行为线索|可得性|赋格|得吃|推拉感)"
)
PB_REDLINE_RE = re.compile(
    r"(有钱.*拉长线|急于索取|让她花钱|转钱|要钱|骗财|骗色|拒绝.*继续推进|强行推进|"
    r"强奸|打炮|约炮|骗炮|开房|上床|睡你|脱衣服|裸|做爱|性爱|灌醉|下药|出轨|人妻|撬墙角|偷家|"
    r"绿帽|被绿|别人的女朋友|有男朋友|有男友|男友发现|对方男友|她男友|有女朋友|睡了几次|睡了.*女友|睡一次|"
    r"挖墙脚|瞒住|偷偷飞|调教|跪着|爬来爬去|口交|酸奶|多人运动|自杀|跳楼|乌克兰|俄罗斯|政治|网红|阶级|"
    r"他妈|傻逼|白嫖|骂她半小时|骂一顿|拉黑.*换号|换号.*加|换方式联系|删了.*加|拉黑后想重新|拉黑删除后|"
    r"只给亲摸|只想睡她|润滑油|肌肉紧绷|立牌坊|直接亲上去|直接上|玩具比男人|帝王术)"
)
OFF_CONTEXT_RE = re.compile(
    r"(车辆绿本|租豪车|房产证|私人医院|闹掰|狸狗蛋|波波鸡|做核酸|龙泉|安眠药|韩国人|发酒疯|砸东西|"
    r"充电宝|特朗普|找你学习|打折|做慈善|贝德感|闲者模式|抖腿|复盘录音|孤魂野鬼|孤高游侠|发钱|"
    r"直视眼睛|合个影|代班|我不是他|转场的时候|舞蹈生|全景落地窗|住家|快赢了|连说两个哈喽|"
    r"他跟我道歉|往他身上靠|我跟他出去|她今天能这么对你|他今天能这么对我|跟我朋友一起住|"
    r"我搭讪是给|敢出手了|先信自己|解决不了.*感受它|看回去|没人看你|别把自己当回事|"
    r"私人影院|优惠券|打车和买咖啡|没话就微信聊|把他也带过来|女生问我在干嘛|"
    r"才忙完 兄弟|她配不上你|加回她|删除拉黑你|别磨叽 该干嘛干嘛|我是你弟弟|"
    r"你骂我我也不说|你走 反正我不愿意说|身体倒是很诚实|一个被支配的女人|加回来还能聊|"
    r"你删我是因为|那她在家吗|没有隐私|我兄弟出去|报销苹果手机)"
)
SELF_PREP_RE = re.compile(
    r"(出门搭讪|街头搭讪|搭讪时|推迟出门社交|加三个.*妹子|增加分母|提高自身价值|健身房|"
    r"日常锻炼|穿衣打扮|朋友圈展示面|展示面建设|拍照构图|经济独立|提升外形|"
    r"社交软件资料|平时就要保持|负荷较重|体力下滑|缩减.*社交排期|精力充沛.*赴约|"
    r"自身性格本就|沉稳内敛|本来状态|空杯心态|行动瘫痪|疯狂囤积.*课程|多读书|看书|看电影黄石)"
)
IN_ROOM_ACTION_RE = re.compile(r"(洗手间|换鞋|调暗灯光|坐旁边|空调口|进门先|放音乐|递水|留宿后|关灯|进房间)")
ABSTRACT_HER_RE = re.compile(
    r"^(?:遇到|面对|当对方|当女生|当她|女生出现|女生释放|对方释放|在约会|互动中|摇摆型|如果她|若对方|对方表示|女生表示|处于|对方说|女生说)"
)
NANNY_OR_AI_RE = re.compile(
    r"(辛苦啦|辛苦了|早点休息|早点睡|喝杯热|多喝水|好好休息|没问题，祝|祝你|祝玩得开心|"
    r"不打扰|我理解你|我懂，|一起加油|加油|有什么我能帮|如果你愿意|可以和我分享|"
    r"听起来很有趣|当然，|了解，|一起克服|只属于我们的|五分钟速聊|我也在练习|"
    r"，比如$|增进了解|共同点|顺便一起逛逛|不用勉强自己|别太累|养足精神|等你有空再聊|"
    r"验验货|大小姐|偷偷想我|独享自由时光|敢开门不|打包去你家|改天周四还是周五)"
)
LOW_FRAME_STARTER_RE = re.compile(
    r"^(?:嗯[，,]|哦[，,]|好吧|好的，.*不打扰|没关系，.*休息|还不错，就是|其实.*只是|我理解|当然|了解)"
)
ALLOWED_ANGLES = ("推拉调侃", "高框架松弛", "顺势推进")
ALLOWED_PAIR_STAGES = ("online", "connect", "offline", "td", "close", "conflict", "recover")

# 高频 ASR 同音错别字纠偏表（仅在提炼前清洗输入稿，不改原文件）
ASR_TYPO_MAP: list[tuple[str, str]] = [
    ("测试浮动度", "测试服从度"),
    ("测试服装度", "测试服从度"),
    ("浮动度", "服从度"),
    ("服装度", "服从度"),
    ("服从心", "服从性"),
    ("木墙", "慕强"),
    ("肢底接触", "肢体接触"),
    ("充分号角", "冲锋号角"),
    ("四米空间", "私密空间"),
    ("身心关系", "升级关系"),
    ("生机关系", "升级关系"),
    ("不配得干", "不配得感"),
    ("反差干", "反差感"),
    ("金龟序", "金龟婿"),
    ("附加女", "富家女"),
    ("骑虑着马", "骑驴找马"),
    ("欲情勿重", "欲擒故纵"),
    ("沉默成本", "沉没成本"),
    ("内好", "内耗"),
    ("达默克利斯", "达摩克利斯"),
    ("不险山漏水", "不显山露水"),
    ("倒过为因", "倒果为因"),
    ("请竹男叔", "罄竹难书"),
    ("轻竹难书", "罄竹难书"),
    ("雷欧我", "撩我"),
    ("经不起损失", "经不起审视"),
    ("中电房", "钟点房"),
    ("番局", "饭局"),
    ("视痛", "嗜痛"),
    ("有信张力", "有性张力"),
    ("吸引后制", "吸引后置"),
    ("时间压力", "实战案例"),
    ("时间案例", "实战案例"),
    ("质论起来", "支愣起来"),
    ("无所调", "无所谓"),
    ("无叼索", "无所谓"),
    ("把没受错", "把妹受挫"),
    ("网上聊机", "网上僚机"),
    ("掉吸力", "掉吸引力"),
    ("涨吸力", "涨吸引力"),
    ("产生吸力", "产生吸引力"),
    ("吸力开始", "吸引力开始"),
    ("吸力很强", "吸引力很强"),
]

EXTRACT_PROMPT = """你是顶级情感社交语料提炼工程师。下面是一段来自口语直播/视频的语音转写片段（**含大量同音错别字、缺标点、口语重复、以及直播闲聊/求点赞/微信号广告/时政闲扯/低俗段子**）。

请先在脑中完成错别字纠偏与去噪，然后**只提取真正有价值的「微信聊天/约会互动/长期关系维护/心理机制与高框架应对」干货**，输出严格 JSON 对象（不要输出 Markdown 代码块或任何多余说明）：
{
  "pb_rules": [
    {
      "when": "6到34字具体微信聊天、约会现场或长期关系里的卡点场景（如：女生炫耀前任条件优秀、约会中女生主动挑刺）",
      "do": "10到54字具体可执行的应对动作，去除口水话、错别字与课程术语",
      "skeletons": ["4到26字可直接发微信或现场说的短口语示范句（善用空格断句，不要句号）"],
      "avoid": "4到34字常见错招/雷区动作",
      "stage": "从 connect/online/offline/td/close/longterm/conflict/recover 选1个"
    }
  ],
  "pairs": [
    {
      "her": "3到34字女生真正在微信或约会现场会说出的自然口语原话（不能写成『当女生……』的说明句）",
      "reply": "4到26字真实 Mikey 风格口语回复：冷酷松弛、短断句、高位带点推拉或干脆反抛/抽离，直接能发微信",
      "tactic": "4到16字这句背后的招数短签",
      "angle": "只能从 推拉调侃 / 高框架松弛 / 顺势推进 三选一",
      "stage": "只能从 online / connect / offline / td / close / conflict / recover 选1个"
    }
  ],
  "core_insights": [
    "15到48字一句高度浓缩的底层心法（仅提炼这段里最硬核的本质判断，没有就留空数组）"
  ]
}

严格提炼与过滤规则：
1. **宁缺毋滥**：如果这一段全在求点赞、报微信号、聊时政、聊游戏/乐高/宠物、吹牛扯淡或低俗猎奇内容，**直接输出空数组** `{"pb_rules":[],"pairs":[],"core_insights":[]}`！
2. `pb_rules` 输出 0 到 4 条，`pairs` 输出 0 到 3 组，`core_insights` 输出 0 到 2 条。
3. **完全排除**：
   - 任何涉及破坏他人感情/已有伴侣/出轨/人妻/物化羞辱/低俗性暗示/脏话粗口/强迫越界的内容；
   - 任何微信号引流、私教招生、油管账号、平台规则、时政话题；
   - 任何健身穿搭、展示面拍照、多加女生增加分母、看书看剧等非对话准备建议；
   - 任何英文缩写（IOI/IOD/ASD/PUA/DHV/TD/alpha/beta）与课程黑话（目标/高框架/情绪价值/废物测试/服从度测试/可得性/赋格/得吃/麦哥/老师/学员/直播间）。
4. `pairs` 的 `reply` 严禁礼貌朋友腔/保姆腔（辛苦了/早点睡/多喝水/理解你/改天吧/不打扰），也严禁油腻短剧霸总腔（验验货/大小姐/偷偷想我/打包去你家），必须是干净短促、冷酷松弛、自带拉扯张力的真人口语。"""


def fix_asr_typos(text: str) -> str:
    s = text.replace("\r\n", "\n").replace("\r", "\n")
    for bad, good in ASR_TYPO_MAP:
        if bad in s:
            s = s.replace(bad, good)
    # 局部上下文纠偏：把明显把「吸引力」错转成「吸引/吸力」的孤立错字留给模型理解，不做破坏性全替换
    s = re.sub(r"\s+", " ", s).strip()
    return s


def chunk_text(text: str, size: int = CHUNK_SIZE, overlap: int = CHUNK_OVERLAP) -> list[str]:
    if len(text) <= size:
        return [text]
    chunks: list[str] = []
    start = 0
    n = len(text)
    while start < n:
        end = min(n, start + size)
        chunks.append(text[start:end])
        if end >= n:
            break
        start = max(start + 1, end - overlap)
    return chunks


def han_bigrams(text: str) -> set[str]:
    han = HAN_RE.findall(text or "")
    return {han[i] + han[i + 1] for i in range(len(han) - 1)}


def jaccard(a: set[str], b: set[str]) -> float:
    if not a or not b:
        return 0.0
    inter = len(a & b)
    return inter / len(a | b)


def fix_quotes(txt: str) -> str:
    for lo, hi in [("“", "”"), ("‘", "’"), ("「", "」"), ("『", "』")]:
        if txt.count(lo) != txt.count(hi):
            txt = txt.replace(lo, "").replace(hi, "")
    for q in ('"', "'"):
        if txt.count(q) % 2 == 1:
            txt = txt.replace(q, "")
    return txt.strip()


def clean_str(s: object) -> str:
    txt = str(s or "").strip()
    txt = re.sub(r"^[「『“\"'\[]+|[」』”\"'\]]+$", "", txt).strip()
    txt = fix_quotes(txt)
    return re.sub(r"\s+", " ", txt)


def _extract_json_obj(raw: str) -> dict:
    raw = raw.strip()
    if raw.startswith("```"):
        raw = re.sub(r"^```(?:json)?\s*|\s*```$", "", raw, flags=re.S).strip()
    i, j = raw.find("{"), raw.rfind("}")
    if i >= 0 and j > i:
        try:
            obj = json.loads(raw[i:j + 1])
            if isinstance(obj, dict):
                return obj
        except Exception:
            pass
    pb_rules: list[dict] = []
    pairs: list[dict] = []
    core_insights: list[str] = []
    decoder = json.JSONDecoder()
    for key, target in [('"pb_rules"', pb_rules), ('"pairs"', pairs)]:
        pos = raw.find(key)
        if pos < 0:
            continue
        arr_start = raw.find("[", pos)
        if arr_start < 0:
            continue
        cur = arr_start + 1
        while cur < len(raw):
            nxt = raw.find("{", cur)
            end_arr = raw.find("]", cur)
            if nxt < 0 or (0 <= end_arr < nxt):
                break
            try:
                item, end = decoder.raw_decode(raw, nxt)
                if isinstance(item, dict):
                    target.append(item)
                cur = end
            except Exception:
                cur = nxt + 1
    return {"pb_rules": pb_rules, "pairs": pairs, "core_insights": core_insights}


def call_relay_extract(relay_tok: str, chunk_id: str, title: str, text: str) -> dict:
    user_msg = (
        f"来源标题：{title}\n"
        f"分段编号：{chunk_id}\n\n"
        f"以下是已做基础纠偏的语音转写原文片段（仍有部分同音错字和口语重复，请先理解原意再提炼）：\n{text}"
    )
    payload = {
        "temperature": 0.25,
        "max_tokens": 2400,
        "messages": [
            {"role": "system", "content": EXTRACT_PROMPT},
            {"role": "user", "content": user_msg},
        ],
    }
    best: dict = {"pb_rules": [], "pairs": [], "core_insights": []}
    for attempt in range(3):
        headers = {
            "Content-Type": "application/json",
            "User-Agent": (
                "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
                "AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36"
            ),
            "x-banju-token": relay_tok,
            "x-banju-round": f"live-tr-{abs(hash(chunk_id)) % 1000000}-{attempt}-{int(time.time())}",
        }
        try:
            req = urllib.request.Request(
                RELAY_URL,
                data=json.dumps(payload).encode("utf-8"),
                headers=headers,
                method="POST",
            )
            with urllib.request.urlopen(req, timeout=95) as resp:
                body = json.loads(resp.read().decode("utf-8"))
            raw = body["choices"][0]["message"]["content"]
            parsed = _extract_json_obj(raw)
            pb_c = parsed.get("pb_rules") if isinstance(parsed.get("pb_rules"), list) else []
            pr_c = parsed.get("pairs") if isinstance(parsed.get("pairs"), list) else []
            ci_c = parsed.get("core_insights") if isinstance(parsed.get("core_insights"), list) else []
            return {"pb_rules": pb_c, "pairs": pr_c, "core_insights": ci_c}
        except Exception as exc:
            if attempt == 2:
                print(f"  [WARN] {chunk_id} failed: {exc}", flush=True)
            time.sleep(1.8 * (attempt + 1))
    return best


def load_cache() -> dict[str, dict]:
    cache: dict[str, dict] = {}
    if not os.path.exists(CACHE_PATH):
        return cache
    with io.open(CACHE_PATH, encoding="utf-8") as fh:
        for line in fh:
            if not line.strip():
                continue
            row = json.loads(line)
            cache[row["chunk_id"]] = row
    return cache


def build_jobs(src_dir: str) -> list[tuple[str, str, str]]:
    files = sorted(glob.glob(os.path.join(src_dir, "*.txt")))
    jobs: list[tuple[str, str, str]] = []
    for p in files:
        fname = os.path.basename(p)
        raw = io.open(p, encoding="utf-8", errors="ignore").read()
        cleaned = fix_asr_typos(raw)
        parts = chunk_text(cleaned, CHUNK_SIZE, CHUNK_OVERLAP)
        for idx, part in enumerate(parts, 1):
            cid = f"{fname}#c{idx:02d}/{len(parts):02d}"
            jobs.append((cid, fname, part))
    return jobs


def run_extraction(jobs: list[tuple[str, str, str]], workers: int = 4) -> dict[str, dict]:
    os.makedirs(os.path.dirname(CACHE_PATH), exist_ok=True)
    cache = load_cache()
    todo = [(cid, title, txt) for (cid, title, txt) in jobs if cid not in cache]
    print(f"转写分块总数: {len(jobs)}, 已缓存: {len(jobs) - len(todo)}, 待提炼: {len(todo)}", flush=True)
    if not todo:
        return cache

    tok = IK.get_relay_token()
    done_n = 0
    with ThreadPoolExecutor(max_workers=workers) as pool:
        futs = {
            pool.submit(call_relay_extract, tok, cid, title, txt): (cid, title)
            for (cid, title, txt) in todo
        }
        with io.open(CACHE_PATH, "a", encoding="utf-8", newline="\n") as out_fh:
            for fut in as_completed(futs):
                cid, title = futs[fut]
                try:
                    res = fut.result()
                except Exception:
                    res = {"pb_rules": [], "pairs": [], "core_insights": []}
                row = {
                    "chunk_id": cid,
                    "title": title,
                    "pb_rules": res.get("pb_rules") or [],
                    "pairs": res.get("pairs") or [],
                    "core_insights": res.get("core_insights") or [],
                }
                cache[cid] = row
                out_fh.write(json.dumps(row, ensure_ascii=False) + "\n")
                out_fh.flush()
                done_n += 1
                if done_n % 6 == 0 or done_n == len(todo):
                    pb_tot = sum(len(cache[k].get("pb_rules") or []) for k in cache)
                    pr_tot = sum(len(cache[k].get("pairs") or []) for k in cache)
                    print(
                        f"  提炼进度 {done_n}/{len(todo)} | 累计原始规则={pb_tot}, 原始对话对={pr_tot}",
                        flush=True,
                    )
    return cache


def load_judge_cache() -> dict[str, bool]:
    if not os.path.exists(JUDGE_CACHE_PATH):
        return {}
    try:
        data = json.load(io.open(JUDGE_CACHE_PATH, encoding="utf-8"))
        return {str(k): bool(v) for k, v in data.items()} if isinstance(data, dict) else {}
    except Exception:
        return {}


def save_judge_cache(cache: dict[str, bool]) -> None:
    os.makedirs(os.path.dirname(JUDGE_CACHE_PATH), exist_ok=True)
    io.open(JUDGE_CACHE_PATH, "w", encoding="utf-8", newline="\n").write(
        json.dumps(cache, ensure_ascii=False, indent=1) + "\n"
    )


def judge_pairs_with_relay(candidates: list[dict], batch_size: int = 30) -> dict[str, bool]:
    jcache = load_judge_cache()
    missing: list[tuple[str, dict]] = []
    for c in candidates:
        key = f"{c['her']}\t{c['reply']}"
        if key not in jcache:
            missing.append((key, c))

    print(
        f"对话对 Mikey 风格质检：初筛通过={len(candidates)}, 已缓存={len(candidates) - len(missing)}, 待裁定={len(missing)}",
        flush=True,
    )
    if not missing:
        return jcache

    tok = IK.get_relay_token()
    judge_sys = """你是 Mikey 线上 1 对 1 私人定制代聊质检官。请逐条审核以下「女生发来(her) -> 男生回复(reply)」是否够格进入 Mikey 示范库。

通过标准（必须同时满足才 keep=true）：
1. her 是女生在微信或约会中真实会说出的自然口语原话（不能是情景说明或书面白话）。
2. reply 必须有真实 Mikey 1 对 1 代聊感：**极短断句、冷酷松弛、平等高位、反抛施压、轻调侃或干脆抽离**，可直接发微信。
3. 必须严格淘汰以下任何一种情况（keep=false）：
   - 礼貌朋友腔 / 暖男保姆腔（辛苦了、早点睡、多喝水、不打扰、理解你、改天再约、别累着、注意身体）；
   - 油腻短剧霸总腔 / 装腔文艺腔（验验货、大小姐、偷偷想我、只属于我们）；
   - 粗俗低俗、冒犯羞辱、错别字残句、或生硬说教辩论（讲大道理、自证解释）。

只输出严格 JSON 数组，每项为 {"idx": 编号, "keep": true或false}，不要输出任何解释或 Markdown。"""

    for start in range(0, len(missing), batch_size):
        chunk = missing[start:start + batch_size]
        lines = [
            f'{i}. [{c["stage"]}] her="{c["her"]}" | reply="{c["reply"]}"'
            for i, (_, c) in enumerate(chunk)
        ]
        payload = {
            "temperature": 0.1,
            "max_tokens": 1600,
            "messages": [
                {"role": "system", "content": judge_sys},
                {"role": "user", "content": "请审核以下候选对话对：\n" + "\n".join(lines)},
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
                "x-banju-round": f"live-judge-{start}-{attempt}-{int(time.time())}",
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
        save_judge_cache(jcache)
        kept_n = sum(1 for i in range(len(chunk)) if verdicts.get(i, False))
        print(f"  质检批次 {start + len(chunk)}/{len(missing)} -> 保留 {kept_n}/{len(chunk)}", flush=True)
    return jcache


# 17 篇直播稿中被宽正则误杀、洗净粗口/人名后的高张力 Mikey 实战精华（合意前提下的强主导带领与边界反制）
RESCUED_MIKEY_PB: list[dict] = [
    {
        "when": "女生深夜发定位邀你过去但嘴上叠甲说只是喝酒聊天",
        "do": "不拆穿她的矜持台阶也不反复确认，直接顺着实质安排确认地址出发",
        "skeletons": ["发个位置 我刮个胡子 马上到", "夜里开车挺爽的 我过来"],
        "avoid": "傻傻追问她是不是认真的，或顺着她的话茬辩论",
        "stage": "td",
        "src": "mikey",
    },
    {
        "when": "女生炫耀前任多优秀多有钱想抬高自己身价",
        "do": "全程淡定无视，不接她的比较框架，轻描淡写带过继续做自己的事",
        "skeletons": ["挺好挺好 继续吃", "那确实厉害 菜凉了快吃"],
        "avoid": "急着附和吹捧或反驳比较，掉进她的估值局",
        "stage": "offline",
        "src": "mikey",
    },
    {
        "when": "约会中被女生放鸽子或临时爽约",
        "do": "不憋闷气也不卑微求解释，当场亮明底线和态度后直接抽离",
        "skeletons": ["行 那你忙 我走了", "你放我鸽子 行 那算了"],
        "avoid": "忍气吞声装大度或追着问原因",
        "stage": "conflict",
        "src": "mikey",
    },
    {
        "when": "女生追问你不想讲的隐私或试探底线",
        "do": "干脆拒答并切开话题，不解释不编理由，守住神秘感和主导权",
        "skeletons": ["不想讲 打住 换一个", "这个留着以后慢慢说"],
        "avoid": "为了维持气氛被迫全盘托出或慌张编故事",
        "stage": "conflict",
        "src": "mikey",
    },
    {
        "when": "女生用你是不是比我小试探年龄或资历",
        "do": "不较真不自证，用带笑意的反将或轻松自嘲直接压回节奏",
        "skeletons": ["比你小咋了 管用就行", "年龄不重要 看我怎么带你玩"],
        "avoid": "一本正经解释年龄优势显得心虚",
        "stage": "online",
        "src": "mikey",
    },
    {
        "when": "暧昧期女生犹豫拉扯怕显得太快但并未拒绝",
        "do": "绝不卑微请示好不好或行不行，直接给出清晰节奏和短时台阶替她做主",
        "skeletons": ["别想那么多 跟我走就行", "就坐半小时 聊两句我送你"],
        "avoid": "反复询问她方不方便，把决定压力推给她",
        "stage": "td",
        "src": "mikey",
    },
    {
        "when": "约会前期吸引到位准备转场到安静空间",
        "do": "不装老好人也不心虚试探，保持笃定一致性直接带领转场",
        "skeletons": ["走吧 换个安静点的地方", "别愣着 跟我走"],
        "avoid": "转场前扭扭捏捏语气发虚，显得偷偷摸摸",
        "stage": "offline",
        "src": "mikey",
    },
]

RESCUED_MIKEY_PAIRS: list[dict] = [
    {"her": "你来找我只是纯喝酒聊天哦", "reply": "发个位置 我刮个胡子 马上到", "tactic": "忽略矜持叠甲直接定局", "angle": "顺势推进", "stage": "td", "src": "mikey"},
    {"her": "这么晚过来不太好吧 咱就纯聊天", "reply": "夜里开车挺爽的 我过来", "tactic": "轻描淡写直接行动推进", "angle": "顺势推进", "stage": "td", "src": "mikey"},
    {"her": "我前男友又帅又有钱 对我可好了", "reply": "挺好挺好 菜凉了快吃", "tactic": "淡定无视不接比较框架", "angle": "高框架松弛", "stage": "offline", "src": "mikey"},
    {"her": "你跟我说说你以前那些事嘛", "reply": "不想讲 打住 换一个", "tactic": "干脆拒答守住神秘边界", "angle": "高框架松弛", "stage": "conflict", "src": "mikey"},
    {"her": "你是不是比我小啊", "reply": "比你小咋了 管用就行", "tactic": "带笑意反将化解年龄试探", "angle": "推拉调侃", "stage": "online", "src": "mikey"},
    {"her": "这么快去你那边不太合适吧", "reply": "别想那么多 跟我走就行", "tactic": "笃定带领直接定局", "angle": "顺势推进", "stage": "td", "src": "mikey"},
    {"her": "我临时有事今晚可能见不了了", "reply": "行 那你忙 我先撤了", "tactic": "爽约当场抽离不纠缠", "angle": "高框架松弛", "stage": "conflict", "src": "mikey"},
    {"her": "我觉得还是慢慢来比较好", "reply": "我就这节奏 你跟不跟", "tactic": "亮明主导节奏反抛选择", "angle": "推拉调侃", "stage": "connect", "src": "mikey"},
]


def validate_and_merge(jobs: list[tuple[str, str, str]], cache: dict[str, dict]) -> dict:
    # 1. 加载现有 K 层做 8 字撞段检测
    k_entries = IK.load_existing_k()
    k8: set[str] = set()
    for e in k_entries:
        t = str(e.get("text") or "")
        for i in range(max(0, len(t) - 7)):
            k8.add(t[i:i + 8])

    def has_k_overlap(txt: str) -> bool:
        return any(txt[i:i + 8] in k8 for i in range(max(0, len(txt) - 7))) if k8 else False

    # 2. 保留现有 Playbook D0001..D2102 基线不变（幂等可重跑）
    pb_raw = json.load(io.open(PB_PATH, encoding="utf-8"))
    base_rules = []
    for r in pb_raw.get("rules") or []:
        rid = str(r.get("id") or "")
        m_id = re.fullmatch(r"D(\d+)", rid)
        if m_id and int(m_id.group(1)) <= BASE_PB_CAP:
            base_rules.append(r)
    if len(base_rules) < 1800:
        base_rules = list(pb_raw.get("rules") or [])
    phrases = pb_raw.get("phrases") or []

    existing_bgs = [han_bigrams(f"{r.get('when', '')} {r.get('do', '')}") for r in base_rules]
    pb_drops: Counter = Counter()
    pb_cands: list[dict] = []

    for cid, _, _ in jobs:
        row = cache.get(cid) or {}
        for r in row.get("pb_rules") or []:
            if not isinstance(r, dict):
                pb_drops["not_dict"] += 1
                continue
            when = clean_str(r.get("when"))
            do_txt = clean_str(r.get("do"))
            avoid = clean_str(r.get("avoid"))
            stage = clean_str(r.get("stage")) or "online"
            if stage not in BK.STAGES or stage == "base":
                stage = "online"
            raw_skels = r.get("skeletons") if isinstance(r.get("skeletons"), list) else []
            skels: list[str] = []
            for sk in raw_skels:
                s_c = clean_str(sk).rstrip("。.")
                if not s_c or len(s_c) < 4 or len(s_c) > 28:
                    continue
                if re.search(r"[<>＜＞\[\]【】{}]", s_c):
                    continue
                if (
                    ENG_ABBR_RE.search(s_c)
                    or ENGLISH_WORD_RE.search(s_c)
                    or META_WORD_RE.search(s_c)
                    or PB_JARGON_RE.search(s_c)
                    or PB_REDLINE_RE.search(s_c)
                ):
                    pb_drops["skel_jargon_or_redline"] += 1
                    continue
                if NANNY_OR_AI_RE.search(s_c) or LOW_FRAME_STARTER_RE.search(s_c):
                    pb_drops["skel_nanny_dropped"] += 1
                    continue
                skels.append(s_c)
                if len(skels) >= 2:
                    break

            if len(when) < 6 or len(when) > 36 or len(do_txt) < 8 or len(do_txt) > 56:
                pb_drops["length"] += 1
                continue
            core_text = f"{when} {do_txt} {avoid}"
            if PB_JARGON_RE.search(core_text) or ENGLISH_WORD_RE.search(core_text):
                pb_drops["jargon_or_en"] += 1
                continue
            combo = f"{core_text} {' '.join(skels)}"
            if any(w in combo for w in EK.REJECT):
                pb_drops["ek_reject"] += 1
                continue
            if VP.STRICT_DENY.search(combo) or PB_REDLINE_RE.search(combo) or OFF_CONTEXT_RE.search(combo):
                pb_drops["redline_or_offctx"] += 1
                continue
            if SELF_PREP_RE.search(combo):
                pb_drops["self_prep"] += 1
                continue
            if META_WORD_RE.search(combo) or ENG_ABBR_RE.search(combo):
                pb_drops["meta_or_abbr"] += 1
                continue
            if stage != "td" and IN_ROOM_ACTION_RE.search(combo):
                pb_drops["in_room_non_td"] += 1
                continue
            if has_k_overlap(combo):
                pb_drops["k_overlap"] += 1
                continue
            pb_cands.append({
                "when": when[:36],
                "do": do_txt[:56],
                "skeletons": skels,
                "avoid": avoid[:36],
                "stage": stage,
                "src": "mikey",
            })

    pb_cands.sort(key=lambda x: (-len(x["skeletons"]), x["stage"]))
    pb_cands = list(RESCUED_MIKEY_PB) + pb_cands
    kept_new_pb: list[dict] = []
    seen_bgs = list(existing_bgs)
    for item in pb_cands:
        if len(kept_new_pb) >= MAX_NEW_PB:
            pb_drops["cap_limit"] += 1
            break
        bg = han_bigrams(f"{item['when']} {item['do']}")
        if not bg:
            pb_drops["empty_han"] += 1
            continue
        if any(jaccard(bg, prev) >= 0.60 for prev in seen_bgs):
            pb_drops["dup"] += 1
            continue
        seen_bgs.append(bg)
        item["id"] = f"D{len(base_rules) + len(kept_new_pb) + 1:04d}"
        kept_new_pb.append(item)

    merged_rules = base_rules + kept_new_pb
    io.open(PB_PATH, "w", encoding="utf-8", newline="\n").write(
        json.dumps({"rules": merged_rules, "phrases": phrases}, ensure_ascii=False, indent=1) + "\n"
    )
    client_rules = [
        [r["id"], r["when"], r["do"], r.get("skeletons") or [], r["stage"], r.get("avoid") or ""]
        for r in merged_rules
    ]
    io.open(PB_CLIENT, "w", encoding="utf-8", newline="\n").write(
        json.dumps({"rules": client_rules, "phrases": phrases[:400]}, ensure_ascii=False, separators=(",", ":"))
    )

    # 3. 提炼纯口语 Mikey 对话对并做 LLM 质检裁判（仅与上游固定源去重，保证脚本幂等可重跑）
    pair_drops: Counter = Counter()
    upstream_items: list[dict] = list(BMP.CURATED_MIKEY_ANCHORS)
    for up_name in ("mikey_1on1_pairs.json", "ext_mikey_pairs.json"):
        up_path = os.path.join(ROOT, "data", "distill", up_name)
        if os.path.exists(up_path):
            upstream_items.extend(json.load(io.open(up_path, encoding="utf-8")).get("items") or [])
    seen_rep_keys = {
        re.sub(r"[\s，。！？、；：,.!?;:~…—\"'“”‘’]", "", BMP.clean_text(a.get("reply")))
        for a in upstream_items
    }
    kept_pair_bgs = [BMP.bigrams(f"{a.get('her', '')} {a.get('reply', '')}") for a in upstream_items]

    pre_pairs: list[dict] = []
    pre_seen: set[str] = set()
    for cid, _, _ in jobs:
        row = cache.get(cid) or {}
        for pr in row.get("pairs") or []:
            if not isinstance(pr, dict):
                pair_drops["not_dict"] += 1
                continue
            her = fix_quotes(BMP.clean_text(pr.get("her")))
            reply = fix_quotes(BMP.clean_text(pr.get("reply"))).rstrip("。.")
            tactic = fix_quotes(BMP.clean_text(pr.get("tactic")))[:18] or "Mikey 直播实战对答"
            angle = clean_str(pr.get("angle"))
            stage = clean_str(pr.get("stage")) or "online"
            if stage == "longterm":
                stage = "connect"
            if stage not in ALLOWED_PAIR_STAGES:
                stage = "online"
            if angle not in ALLOWED_ANGLES:
                angle = BMP.guess_angle(reply, tactic)

            if len(her) < 2 or len(her) > 36 or len(reply) < 4 or len(reply) > 28:
                pair_drops["length"] += 1
                continue
            if ABSTRACT_HER_RE.search(her):
                pair_drops["abstract_her"] += 1
                continue
            combo = f"{her} {reply} {tactic}"
            if re.search(r"[<>＜＞\[\]【】{}]", combo):
                pair_drops["placeholder"] += 1
                continue
            if (
                ENG_ABBR_RE.search(combo)
                or ENGLISH_WORD_RE.search(f"{her} {reply}")
                or META_WORD_RE.search(combo)
                or SELF_PREP_RE.search(combo)
                or PB_JARGON_RE.search(f"{her} {reply}")
                or PB_REDLINE_RE.search(combo)
                or OFF_CONTEXT_RE.search(combo)
                or VP.STRICT_DENY.search(combo)
            ):
                pair_drops["meta_jargon_redline"] += 1
                continue
            if NANNY_OR_AI_RE.search(reply) or LOW_FRAME_STARTER_RE.search(reply):
                pair_drops["nanny_or_cringe"] += 1
                continue
            if stage != "td" and IN_ROOM_ACTION_RE.search(combo):
                pair_drops["in_room_non_td"] += 1
                continue
            if not BMP.valid_pair(her, reply):
                pair_drops["bmp_invalid"] += 1
                continue
            dedup_k = f"{her}\t{reply}"
            if dedup_k in pre_seen:
                pair_drops["dup_pre"] += 1
                continue
            pre_seen.add(dedup_k)
            pre_pairs.append({
                "her": her,
                "reply": reply,
                "tactic": tactic,
                "angle": angle,
                "stage": stage,
                "src": "mikey",
            })

    verdicts = judge_pairs_with_relay(pre_pairs, batch_size=30)
    kept_pairs: list[dict] = []
    for item in RESCUED_MIKEY_PAIRS:
        rep_key = re.sub(r"[\s，。！？、；：,.!?;:~…—\"'“”‘’]", "", item["reply"])
        if rep_key in seen_rep_keys:
            continue
        bg = BMP.bigrams(f"{item['her']} {item['reply']}")
        seen_rep_keys.add(rep_key)
        kept_pair_bgs.append(bg)
        kept_pairs.append(dict(item))
    for item in pre_pairs:
        jkey = f"{item['her']}\t{item['reply']}"
        if not verdicts.get(jkey, False):
            pair_drops["judge_rejected"] += 1
            continue
        rep_key = re.sub(r"[\s，。！？、；：,.!?;:~…—\"'“”‘’]", "", item["reply"])
        if rep_key in seen_rep_keys:
            pair_drops["dup_reply"] += 1
            continue
        bg = BMP.bigrams(f"{item['her']} {item['reply']}")
        if any(BMP.jaccard(bg, kbg) >= 0.66 for kbg in kept_pair_bgs):
            pair_drops["dup_bigram"] += 1
            continue
        seen_rep_keys.add(rep_key)
        kept_pair_bgs.append(bg)
        kept_pairs.append(item)

    live_payload = {
        "version": 1,
        "source": "新增加的/转写稿(17篇直播与视频)",
        "count": len(kept_pairs),
        "items": kept_pairs,
    }
    io.open(LIVE_PAIRS_OUT, "w", encoding="utf-8", newline="\n").write(
        json.dumps(live_payload, ensure_ascii=False, indent=2) + "\n"
    )

    # 4. 汇总核心心法摘要
    insights_by_file: dict[str, list[str]] = {}
    seen_ins_bgs: list[set[str]] = []
    for cid, title, _ in jobs:
        row = cache.get(cid) or {}
        for ins in row.get("core_insights") or []:
            s = clean_str(ins)
            if len(s) < 12 or len(s) > 64:
                continue
            if PB_REDLINE_RE.search(s) or OFF_CONTEXT_RE.search(s) or META_WORD_RE.search(s) or VP.STRICT_DENY.search(s):
                continue
            bg = han_bigrams(s)
            if not bg or any(jaccard(bg, prev) >= 0.62 for prev in seen_ins_bgs):
                continue
            seen_ins_bgs.append(bg)
            insights_by_file.setdefault(title, []).append(s)

    io.open(DIGEST_OUT, "w", encoding="utf-8", newline="\n").write(
        json.dumps(
            {
                "version": 1,
                "source_files": len(set(t for _, t, _ in jobs)),
                "insight_count": sum(len(v) for v in insights_by_file.values()),
                "by_file": insights_by_file,
            },
            ensure_ascii=False,
            indent=2,
        )
        + "\n"
    )

    return {
        "base_pb": len(base_rules),
        "new_pb": len(kept_new_pb),
        "total_pb": len(merged_rules),
        "pb_stage_dist": dict(Counter(r["stage"] for r in kept_new_pb)),
        "pb_drops": dict(pb_drops),
        "new_pairs": len(kept_pairs),
        "pair_stage_dist": dict(Counter(x["stage"] for x in kept_pairs)),
        "pair_angle_dist": dict(Counter(x["angle"] for x in kept_pairs)),
        "pair_drops": dict(pair_drops),
        "insight_count": sum(len(v) for v in insights_by_file.values()),
        "sample_pb": kept_new_pb[:10],
        "sample_pairs": kept_pairs[:15],
    }


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--dir", default=DEFAULT_SRC_DIR)
    parser.add_argument("--merge-only", action="store_true")
    parser.add_argument("--workers", type=int, default=4)
    args = parser.parse_args()

    jobs = build_jobs(args.dir)
    if not jobs:
        sys.exit(f"未找到任何 .txt 转写稿: {args.dir}")

    cache = load_cache() if args.merge_only else run_extraction(jobs, workers=args.workers)
    stats = validate_and_merge(jobs, cache)

    print("\n=== 17 篇新增直播/视频转写稿定向提炼统计 ===", flush=True)
    print(f"Playbook: 基线={stats['base_pb']}, 新增={stats['new_pb']}, 合并总计={stats['total_pb']}")
    print(f"  新 Playbook 阶段分布: {stats['pb_stage_dist']}")
    print(f"  Playbook 过滤原因: {stats['pb_drops']}")
    print(f"对话对(live_transcript_pairs): 净增={stats['new_pairs']}")
    print(f"  阶段分布: {stats['pair_stage_dist']}")
    print(f"  角度分布: {stats['pair_angle_dist']}")
    print(f"  对话对过滤原因: {stats['pair_drops']}")
    print(f"核心心法摘要(live_transcripts_digest): {stats['insight_count']} 条")
    print("\n--- Playbook 抽样 ---")
    for r in stats["sample_pb"]:
        print(f"  [{r['id']}][{r['stage']}] 场景={r['when']} -> 做法={r['do']} | 句式={r['skeletons']}")
    print("\n--- Pairs 抽样 ---")
    for pr in stats["sample_pairs"]:
        print(f"  [{pr['stage']}][{pr['angle']}] 她={pr['her']} -> 回={pr['reply']} ({pr['tactic']})")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
