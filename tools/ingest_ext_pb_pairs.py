#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""从本地知识库扩展笔记目录定向提炼 Playbook 实操招数与 Mikey 口语对话对。

产出：
1. 增量合库到 `data/distill/playbook.json`（保留 D0001..D1800，新增 D1801..，打标 src="mikey"）
   并同步刷新 `data/distill/playbook.client.json`。
2. 输出 `data/distill/ext_mikey_pairs.json`（纯口语「她发 -> Mikey 回复」），供 `build_mikey_pairs.py`
   优先合入 `data/distill/mikey_pairs.json` 并写入 `banju-pairs`。

用法：
    python -X utf8 tools/ingest_ext_pb_pairs.py
    python -X utf8 tools/ingest_ext_pb_pairs.py --merge-only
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

EXT_DIR = r"%USERPROFILE%\Desktop\知识库扩展"
PB_PATH = os.path.join(ROOT, "data", "distill", "playbook.json")
PB_CLIENT = os.path.join(ROOT, "data", "distill", "playbook.client.json")
EXT_PAIRS_OUT = os.path.join(ROOT, "data", "distill", "ext_mikey_pairs.json")
CACHE_PATH = os.path.join(ROOT, ".tmp", "ext_pb_pairs_cache.jsonl")
JUDGE_CACHE_PATH = os.path.join(ROOT, ".tmp", "ext_pairs_judge_cache.json")
RELAY_URL = "https://banju-relay.example.workers.dev/api/relay"

MAX_NEW_PB = 380
HAN_RE = re.compile(r"[\u4e00-\u9fff]")
ENG_ABBR_RE = re.compile(r"\b(?:IOI|IOD|ASD|PUA|SOI|NPC|ROI|alpha|beta|high\s*value)\b", re.I)
ENGLISH_WORD_RE = re.compile(r"[a-zA-Z]{2,}")
META_WORD_RE = re.compile(r"(老师|课程|视频|原文|章节|学员|博主|直播间|频道|主播|笔记定位)")
PB_JARGON_RE = re.compile(r"(目标|高框架|低框架|情绪价值|废物测试|展示面|拉扯感|服从测试)")
PB_REDLINE_RE = re.compile(
    r"(有钱.*拉长线|急于索取|让她花钱|转钱|要钱|骗财|骗色|拒绝.*继续推进|强行推进)"
)
SELF_PREP_RE = re.compile(
    r"(出门搭讪|街头搭讪|搭讪时|推迟出门社交|加三个.*妹子|增加分母|提高自身价值|健身房|"
    r"日常锻炼|穿衣打扮|长期关系维护|朋友圈展示面|展示面建设|拍照构图|经济独立|提升外形|"
    r"社交软件资料|平时就要保持|负荷较重|体力下滑|缩减.*社交排期|精力充沛.*赴约|"
    r"自身性格本就|沉稳内敛|本来状态|空杯心态|行动瘫痪|疯狂囤积.*课程)"
)
IN_ROOM_ACTION_RE = re.compile(r"(洗手间|换鞋|调暗灯光|坐旁边|空调口|进门先|放音乐|递水|留宿后)")
ABSTRACT_HER_RE = re.compile(
    r"^(?:遇到|面对|当对方|当女生|当她|女生出现|女生释放|对方释放|在约会|互动中|摇摆型|如果她|若对方|对方表示|女生表示|处于|对方说|女生说)"
)
NANNY_OR_AI_RE = re.compile(
    r"(辛苦啦|辛苦了|早点休息|早点睡|喝杯热|多喝水|好好休息|没问题，祝|祝你|祝玩得开心|"
    r"不打扰|我理解你|我懂，|一起加油|加油|有什么我能帮|如果你愿意|可以和我分享|"
    r"听起来很有趣|当然，|了解，|一起克服|只属于我们的|五分钟速聊|我也在练习|"
    r"，比如$|增进了解|共同点|顺便一起逛逛|不用勉强自己|别太累|养足精神|等你有空再聊)"
)
LOW_FRAME_STARTER_RE = re.compile(
    r"^(?:嗯[，,]|哦[，,]|好吧|好的，.*不打扰|没关系，.*休息|还不错，就是|其实.*只是|我理解|当然|了解)"
)
ALLOWED_ANGLES = ("推拉调侃", "高框架松弛", "顺势推进")
ALLOWED_PAIR_STAGES = ("online", "connect", "offline", "td", "close", "conflict", "recover")

EXTRACT_PROMPT = """你是社交实战语料工程师，擅长把高价值聊天/约会方法论笔记，精准提炼为「微场景战术规则」与「微信真人口语对话对」。

请阅读给定的长篇笔记，输出严格 JSON 对象，结构如下（不要输出任何 Markdown 代码块或多余文字）：
{
  "pb_rules": [
    {
      "when": "6到34字具体微信聊天或约会卡点场景，如：女生回复累死了上一天班",
      "do": "10到54字具体可执行的应对动作，去除讲课腔与术语",
      "skeletons": ["6到28字可直接发微信或改写的口语示范句1", "示范句2"],
      "avoid": "4到34字常见坑/雷区动作",
      "stage": "从 approach/connect/online/offline/td/close/longterm/conflict/recover 选1个"
    }
  ],
  "pairs": [
    {
      "her": "3到34字女生真正在微信/现场会说出的自然口语原话，不能写成「遇到对方推脱」这种描述",
      "reply": "6到28字自然、松弛、略带推拉或幽默高框架的微信口语回复，直接能发出去，不要带<占位符>和说教词",
      "tactic": "4到16字这句背后的招数短签，如：抽离共情切聊我",
      "angle": "只能从 推拉调侃 / 高框架松弛 / 顺势推进 三选一",
      "stage": "只能从 online / connect / offline / td / close / conflict / recover 选1个"
    }
  ]
}

严格提炼要求：
1. `pb_rules` 输出 2 到 6 条，只挑笔记里**具体聊天对话/推拉/反测试/转场/邀约台阶/防备化解/情绪收放**的实战打法。
   - **明确排除**：朋友圈展示面建设、健身穿搭自我提升、增加分母/多加女生、心态大道理与复盘建议。
2. `pairs` 输出 2 到 5 组，优先还原笔记正文、案例拆解或误区对照表里出现的具体「女生原话 → 示范回应」；若原文给了具体情境词（如“太远/太懒/晚点看/没空/累死了/不太好/刚回家”），请还原成女生真人口语原话和地道 Mikey 风格口语回复。
3. 严禁出现任何英文缩写（如 IOI/IOD/ASD/PUA/SOI/NPC/ROI/alpha/beta）、课程黑话元叙述（如 老师/课程/视频/原文/章节/学员/博主）、占位符 `<...>`、以及高风险越界/物化表述。"""


def han_bigrams(text: str) -> set[str]:
    han = HAN_RE.findall(text or "")
    return {han[i] + han[i + 1] for i in range(len(han) - 1)}


def jaccard(a: set[str], b: set[str]) -> float:
    if not a or not b:
        return 0.0
    inter = len(a & b)
    return inter / len(a | b)


def fix_quotes(txt: str) -> str:
    """清除残缺不成对的引号，避免截断或脏字符混入词库。"""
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
    # Salvage arrays individually if outer object is slightly malformed
    pb_rules: list[dict] = []
    pairs: list[dict] = []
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
    return {"pb_rules": pb_rules, "pairs": pairs}


def call_relay_extract(relay_tok: str, rel_name: str, md_text: str) -> dict:
    user_msg = (
        f"笔记文件名：{rel_name}\n\n"
        f"请严格按要求提取 pb_rules 与 pairs：\n{md_text[:7500]}"
    )
    payload = {
        "temperature": 0.3,
        "max_tokens": 2600,
        "messages": [
            {"role": "system", "content": EXTRACT_PROMPT},
            {"role": "user", "content": user_msg},
        ],
    }
    best: dict = {"pb_rules": [], "pairs": []}
    for attempt in range(3):
        headers = {
            "Content-Type": "application/json",
            "User-Agent": (
                "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
                "AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36"
            ),
            "x-banju-token": relay_tok,
            "x-banju-round": f"ext-pb-{abs(hash(rel_name)) % 1000000}-{attempt}-{int(time.time())}",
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
            raw = body["choices"][0]["message"]["content"]
            parsed = _extract_json_obj(raw)
            pb_c = parsed.get("pb_rules") if isinstance(parsed.get("pb_rules"), list) else []
            pr_c = parsed.get("pairs") if isinstance(parsed.get("pairs"), list) else []
            if len(pb_c) + len(pr_c) > len(best["pb_rules"]) + len(best["pairs"]):
                best = {"pb_rules": pb_c, "pairs": pr_c}
            if len(pb_c) >= 2 and len(pr_c) >= 1:
                return best
        except Exception:
            pass
        time.sleep(1.5 * (attempt + 1))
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
            cache[row["rel"]] = row
    return cache


def run_extraction(mds: list[str], workers: int = 3) -> dict[str, dict]:
    os.makedirs(os.path.dirname(CACHE_PATH), exist_ok=True)
    cache = load_cache()
    todo: list[tuple[str, str]] = []
    for p in mds:
        rel = os.path.relpath(p, EXT_DIR)
        row = cache.get(rel)
        if row and (row.get("pb_rules") or row.get("pairs")):
            continue
        todo.append((rel, p))

    print(f"Markdown 总数: {len(mds)}, 已缓存有效: {len(mds) - len(todo)}, 待提炼: {len(todo)}", flush=True)
    if not todo:
        return cache

    tok = IK.get_relay_token()
    done_n = 0
    empty_n = 0
    with ThreadPoolExecutor(max_workers=workers) as pool:
        futs = {}
        for rel, p in todo:
            txt = io.open(p, encoding="utf-8", errors="ignore").read()
            futs[pool.submit(call_relay_extract, tok, rel, txt)] = rel

        with io.open(CACHE_PATH, "a", encoding="utf-8", newline="\n") as out_fh:
            for fut in as_completed(futs):
                rel = futs[fut]
                try:
                    res = fut.result()
                except Exception:
                    res = {"pb_rules": [], "pairs": []}
                row = {
                    "rel": rel,
                    "pb_rules": res.get("pb_rules") or [],
                    "pairs": res.get("pairs") or [],
                }
                if not row["pb_rules"] and not row["pairs"]:
                    empty_n += 1
                cache[rel] = row
                out_fh.write(json.dumps(row, ensure_ascii=False) + "\n")
                out_fh.flush()
                done_n += 1
                if done_n % 10 == 0 or done_n == len(todo):
                    print(f"  提炼进度 {done_n}/{len(todo)} (空结果={empty_n})", flush=True)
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


def judge_pairs_with_relay(candidates: list[dict], batch_size: int = 35) -> dict[str, bool]:
    """按批 35 组调用 relay 跑 Mikey 风格质检裁判，淘汰客服腔/暖男/平淡 AI 回复。"""
    jcache = load_judge_cache()
    missing: list[tuple[str, dict]] = []
    for c in candidates:
        key = f"{c['her']}\t{c['reply']}"
        if key not in jcache:
            missing.append((key, c))

    print(f"对话对质检裁判：初筛通过={len(candidates)}, 已缓存={len(candidates) - len(missing)}, 待裁定={len(missing)}", flush=True)
    if not missing:
        return jcache

    tok = IK.get_relay_token()
    judge_sys = """你是 Mikey（搭讪玩家TV）实战聊天风格资深质检官。请逐条审核以下「女生发来(her) -> 男生回复(reply)」是否够格进入 Mikey 示范库。

通过标准（必须同时满足才 keep=true）：
1. her 是女生在微信或约会现场真实会说出的自然口语原话（不能是情景说明或书面白话）。
2. reply 必须有鲜明的 Mikey 实战感：**松弛高价值、推拉轻调侃、顺势推进/设台阶、或潇洒抽离**，句子简短自然、可直接复制发微信。
3. **严格淘汰以下任何一种情况（keep=false）**：
   - 客服腔 / 暖男说教 / 心理咨询师口吻（如：辛苦啦、早点休息、多喝水、不打扰了、祝你开心、我理解你的感受、如果愿意可以和我分享、一起克服、加油）
   - 平淡乏味或过度讨好迎合（毫无态度、低姿态解释、干巴巴“嗯确实挺忙的/那就改天吧/好的你先忙”）
   - 生硬不合语境或明显编造的文艺尴尬句（如“找个只属于我们的时间”）。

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
                "x-banju-round": f"ext-judge-{start}-{attempt}-{int(time.time())}",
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
        print(f"  质检批次 {start + len(chunk)}/{len(missing)} -> 保留 {sum(1 for i in range(len(chunk)) if verdicts.get(i, False))}/{len(chunk)}", flush=True)
    return jcache


def validate_and_merge(mds: list[str], cache: dict[str, dict]) -> dict:
    # 1. 加载现有 K 层（4,450 条）构建 8 字撞段检测集合
    k_entries = IK.load_existing_k()
    k8: set[str] = set()
    for e in k_entries:
        t = str(e.get("text") or "")
        for i in range(max(0, len(t) - 7)):
            k8.add(t[i:i + 8])

    def has_k_overlap(txt: str) -> bool:
        return any(txt[i:i + 8] in k8 for i in range(max(0, len(txt) - 7))) if k8 else False

    # 2. 保留现有 Playbook 1,800 条不变
    pb_raw = json.load(io.open(PB_PATH, encoding="utf-8"))
    # 严格按原有前 1800 条基线（若反复重跑脚本，确保以 D0001..D1800 为基线重算增量）
    base_rules = []
    for r in pb_raw.get("rules") or []:
        rid = str(r.get("id") or "")
        m_id = re.fullmatch(r"D(\d+)", rid)
        if m_id and int(m_id.group(1)) <= 1800:
            base_rules.append(r)
    if len(base_rules) != 1800:
        base_rules = list(pb_raw.get("rules") or [])
    phrases = pb_raw.get("phrases") or []

    existing_bgs = [han_bigrams(f"{r.get('when', '')} {r.get('do', '')}") for r in base_rules]
    pb_drops: Counter = Counter()
    pb_cands: list[dict] = []

    for p in mds:
        rel = os.path.relpath(p, EXT_DIR)
        row = cache.get(rel) or {}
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
                s_c = clean_str(sk)
                if not s_c or len(s_c) < 4 or len(s_c) > 32:
                    continue
                if re.search(r"[<>＜＞\[\]【】{}]", s_c):
                    continue
                if (
                    ENG_ABBR_RE.search(s_c)
                    or ENGLISH_WORD_RE.search(s_c)
                    or META_WORD_RE.search(s_c)
                    or PB_JARGON_RE.search(s_c)
                ):
                    pb_drops["skel_jargon_or_en"] += 1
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
            if VP.STRICT_DENY.search(combo) or PB_REDLINE_RE.search(combo):
                pb_drops["redline"] += 1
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

    # 优先保留带口语示范句式（skeletons）的实用规则
    pb_cands.sort(key=lambda x: (-len(x["skeletons"]), x["stage"]))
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
        if any(jaccard(bg, prev) >= 0.62 for prev in seen_bgs):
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

    # 3. 初筛 + 批量 Mikey 质检裁判 + 去重落地 ext_mikey_pairs.json
    pair_drops: Counter = Counter()
    anchor_rep_keys = {
        re.sub(r"[\s，。！？、；：,.!?;:~…—\"'“”‘’]", "", BMP.clean_text(a["reply"]))
        for a in BMP.CURATED_MIKEY_ANCHORS
    }
    anchor_bgs = [BMP.bigrams(f"{a['her']} {a['reply']}") for a in BMP.CURATED_MIKEY_ANCHORS]

    pre_pairs: list[dict] = []
    seen_rep_keys = set(anchor_rep_keys)
    kept_pair_bgs = list(anchor_bgs)

    for p in mds:
        rel = os.path.relpath(p, EXT_DIR)
        row = cache.get(rel) or {}
        for pr in row.get("pairs") or []:
            if not isinstance(pr, dict):
                pair_drops["not_dict"] += 1
                continue
            her = fix_quotes(BMP.clean_text(pr.get("her")))
            reply = fix_quotes(BMP.clean_text(pr.get("reply")))
            tactic = fix_quotes(BMP.clean_text(pr.get("tactic")))[:18] or "Mikey 笔记实战对答"
            angle = clean_str(pr.get("angle"))
            stage = clean_str(pr.get("stage")) or "online"
            if stage not in ALLOWED_PAIR_STAGES:
                stage = "online"
            if angle not in ALLOWED_ANGLES:
                angle = BMP.guess_angle(reply, tactic)

            if len(her) < 2 or len(her) > 36 or len(reply) < 4 or len(reply) > 30:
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
            ):
                pair_drops["meta_or_prep"] += 1
                continue
            if NANNY_OR_AI_RE.search(reply) or LOW_FRAME_STARTER_RE.search(reply):
                pair_drops["nanny_or_low_frame"] += 1
                continue
            if stage != "td" and IN_ROOM_ACTION_RE.search(combo):
                pair_drops["in_room_non_td"] += 1
                continue
            if not BMP.valid_pair(her, reply):
                pair_drops["bmp_invalid"] += 1
                continue
            pre_pairs.append({
                "her": her,
                "reply": reply,
                "tactic": tactic,
                "angle": angle,
                "stage": stage,
                "src": "mikey",
            })

    verdicts = judge_pairs_with_relay(pre_pairs, batch_size=35)
    kept_pairs: list[dict] = []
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
        if any(BMP.jaccard(bg, kbg) >= 0.68 for kbg in kept_pair_bgs):
            pair_drops["dup_bigram"] += 1
            continue

        seen_rep_keys.add(rep_key)
        kept_pair_bgs.append(bg)
        kept_pairs.append(item)

    ext_payload = {
        "version": 1,
        "source": "知识库扩展(83篇)",
        "count": len(kept_pairs),
        "items": kept_pairs,
    }
    io.open(EXT_PAIRS_OUT, "w", encoding="utf-8", newline="\n").write(
        json.dumps(ext_payload, ensure_ascii=False, indent=2) + "\n"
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
        "sample_pb": kept_new_pb[:10],
        "sample_pairs": kept_pairs[:15],
    }


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--merge-only", action="store_true", help="仅读取 .tmp 缓存执行清洗合库")
    parser.add_argument("--workers", type=int, default=3)
    args = parser.parse_args()

    mds = sorted(glob.glob(os.path.join(EXT_DIR, "**", "*.md"), recursive=True))
    if len(mds) == 0:
        sys.exit(f"未找到任何扩展笔记: {EXT_DIR}")

    if args.merge_only:
        cache = load_cache()
    else:
        cache = run_extraction(mds, workers=args.workers)

    stats = validate_and_merge(mds, cache)
    print("\n=== 83 篇扩展笔记定向提炼统计 ===")
    print(f"Playbook: 基线={stats['base_pb']}, 新增={stats['new_pb']}, 合并总计={stats['total_pb']}")
    print(f"  新 Playbook 阶段分布: {stats['pb_stage_dist']}")
    print(f"  Playbook 过滤原因: {stats['pb_drops']}")
    print(f"对话对(ext_mikey_pairs): 净增={stats['new_pairs']}")
    print(f"  阶段分布: {stats['pair_stage_dist']}")
    print(f"  角度分布: {stats['pair_angle_dist']}")
    print(f"  对话对过滤原因: {stats['pair_drops']}")
    print("\n--- Playbook 抽样 ---")
    for r in stats["sample_pb"]:
        print(f"  [{r['id']}][{r['stage']}] 场景={r['when']} -> 做法={r['do']} | 句式={r['skeletons']}")
    print("\n--- Pairs 抽样 ---")
    for pr in stats["sample_pairs"]:
        print(f"  [{pr['stage']}][{pr['angle']}] 她={pr['her']} -> 回={pr['reply']} ({pr['tactic']})")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
