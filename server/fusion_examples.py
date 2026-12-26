"""例句库的运行时检索（服务端用）：bge-m3 语义检索 1,100+ 条可发短句，命中就注入一句。

设计取舍：
- **不注原文**：库里只有 6–24 字的成品话，课程正文永远不进提示词。
- 查询要 embed 一次（本地 Ollama bge-m3，~40–120ms）；任何异常都 fail-open 返回 None，
  绝不因为检索挂了拖垮生成。
- 阈值默认 0.78：短句上 bge-m3 的绝对分普遍偏高，0.75 以下会混进「表面像、语义不对」
  的句子（实测「我现在不想谈恋爱」→「不想跟你说话」0.776），宁可不给。
"""
from __future__ import annotations

from collections import OrderedDict
import json
import os
import re
import threading
import time

np = None          # type: ignore[assignment]
requests = None    # type: ignore[assignment]
_DEPS = {"tried": False}


def _deps() -> bool:
    """惰性导入 numpy / requests —— 缺依赖只让例句库降级，不让引擎起不来。

    为什么：fusion_pipeline 在顶层 import 本模块，顶层 `import numpy` 会把
    「例句库不可用」放大成「所有本地命令 ModuleNotFoundError」。
    返回 False 时 _load() 直接放弃、_embed() 返回 None、pick() 自然给 None。
    """
    global np, requests
    if _DEPS["tried"]:
        return np is not None and requests is not None
    _DEPS["tried"] = True
    try:
        import numpy as _np
        import requests as _requests
    except Exception:      # noqa: BLE001
        return False
    np, requests = _np, _requests
    return True


HERE = os.path.dirname(os.path.abspath(__file__))
PROJ = os.path.dirname(HERE)
BANK = os.path.join(PROJ, "data", "distill", "examples.bank.json")
VEC = os.path.join(PROJ, "data", "distill", "examples.vectors.npy")
SCENES_JSON = os.path.join(PROJ, "data", "distill", "examples.scenes.json")
SCENES_NPY = os.path.join(PROJ, "data", "distill", "examples.scenes.npy")

OLLAMA = os.environ.get("MRW_OLLAMA", "http://127.0.0.1:11434")
MODEL = os.environ.get("MRW_EMBED_MODEL", "bge-m3")
CONNECT_TIMEOUT = float(os.environ.get("MRW_EMBED_CONNECT_TIMEOUT", "0.35"))
READ_TIMEOUT = float(os.environ.get("MRW_EMBED_TIMEOUT", "6.0"))
DOWN_COOLDOWN = float(os.environ.get("MRW_OLLAMA_COOLDOWN", "60.0"))
CACHE_MAX = 512
MIN_SIM = float(os.environ.get("MRW_EXAMPLE_MIN", "0.76"))
# 场景簇：先按「这一句属于哪个场景」粗定位，再只在同簇里挑，
# 这样阈值可以从 0.76 放到 0.68 而不跨场景串味（tools/build_example_scenes.py 生成）。
USE_SCENES = os.environ.get("MRW_EXAMPLE_SCENES", "1") not in ("0", "false", "False")
SCENE_MIN = float(os.environ.get("MRW_SCENE_MIN", "0.62"))
SCENE_FLOOR = float(os.environ.get("MRW_SCENE_FLOOR", "0.68"))
ENABLED = os.environ.get("MRW_EXAMPLES", "1") in ("1", "true", "True")
# 敌意/赶人/自贬的句子，相似度再高也不能当范例（她只是在闹，模型照着学就翻车）
# 例句库里约 10.7% 是问句；我们的硬约束禁止问号，这种只会教坏模型
ASKS = re.compile(r"[？?]\s*$|吗\s*$")


DENY_JSON = os.path.join(HERE, "..", "data", "distill", "examples.deny.json")
_STATE_DENY = {"texts": frozenset()}


def _load_deny():
    try:
        d = json.load(open(DENY_JSON, encoding="utf-8"))
        _STATE_DENY["texts"] = frozenset(x.strip() for x in d.get("texts") or [] if x)
    except Exception:
        _STATE_DENY["texts"] = frozenset()
HOSTILE = re.compile(r"滚|烦|闭嘴|不想跟你|关你什么事|有病|别联系|拉黑")
# 她这句话本身就在闹/在收场时，别给任何「可爱短句」——给了就是答非所问。
# 注意不收「不想」两个字：她的「不想出门」恰恰是例句能帮上忙的场景。
NEG_INPUT = re.compile(r"不想跟你|不想谈|别烦|别联系|滚|骂|分手|不合适|不适合|算了吧|不聊了|别找我|神经病|拉黑|讨厌|不理我")
# 短句上语义分普遍偏低（「她说感冒了」→「我今天可不想出门」只有 0.68），
# 光靠阈值要么全漏、要么放进错句。补一层**查询改写**：常见的口语线索展开成同义说法再 embed。
EXPAND = (
    ("累", "有点累 没力气 想休息"),
    ("睡不着", "失眠 睡不着 熬夜 睡不着觉"),
    ("睡", "睡觉 困 睡一会儿"),
    ("胖", "胖 长肉 减肥"),
    ("加班", "加班 下班 忙"),
    ("心情不好", "心情不好 不开心 丧"),
    ("撩", "撩 会撩 暧昧"),
    ("海王", "海王 花心 渣"),
    ("男朋友", "男朋友 有对象 有主"),
    ("不合适", "不合适 算了 别聊了"),
    ("不想出来", "不想出门 懒 宅"),
    ("不想出门", "不想出门 懒 宅"),
    ("朋友", "朋友 关系 边界"),
    ("害怕", "害怕 有点怕 没安全感 紧张"),
    ("酒店", "酒店 宾馆 房间 一个人住"),
    ("太快", "太快 慢慢来 别急 节奏"),
    ("自拍", "自拍 照片 拍照 好看"),
    ("周末", "周末 有空 约 出来"),
    ("做什么工作", "做什么工作 上班 职业"),
)

# 她在问「你觉得我怎么样 / 我好看吗」这类要评价、要态度的话：给一句通用短句等于没回答，
# 反而把生成带偏，所以整条不给例句（让模型按 persona/张力自己接）。
TEST_Q = re.compile(r"你觉得我怎么样|我好看吗|我漂亮吗|你喜欢我吗|你是不是喜欢我|我是不是很|你会不会觉得我")
# 「她说……」是转述标记，不是她的原话，喂进向量只会稀释相似度。
LEAD = re.compile(r"^(?:她说她|他说他|她说|他说|她|他)\s*")

_lock = threading.Lock()
_state: dict = {"items": None, "mat": None, "tried": False,
                "cent": None, "assign": None, "scenes_ok": False,
                "session": None}
_cache: OrderedDict[str, np.ndarray] = OrderedDict()
_down_until: dict[str, float] = {}


def _grams(s: str) -> set[str]:
    han = "".join(re.findall(r"[\u4e00-\u9fff]", s or ""))
    return {han[i:i + 2] for i in range(len(han) - 1)}


def _load() -> bool:
    if _state["tried"]:
        return _state["items"] is not None
    with _lock:
        if _state["tried"]:
            return _state["items"] is not None
        _state["tried"] = True
        if not _deps():
            return False
        try:
            if not (os.path.exists(BANK) and os.path.exists(VEC)):
                return False
            with open(BANK, encoding="utf-8") as fh:
                items = json.load(fh)["items"]
            mat = np.load(VEC)
            if mat.shape[0] != len(items):
                return False
            _state["items"], _state["mat"] = items, mat
            # 场景簇是可选增强：文件不在/行数不对就退回纯全局检索
            try:
                if USE_SCENES and os.path.exists(SCENES_JSON) and os.path.exists(SCENES_NPY):
                    with open(SCENES_JSON, encoding="utf-8") as fh:
                        payload = json.load(fh)
                    rows = payload.get("items") or []
                    cent = np.load(SCENES_NPY)
                    if len(rows) == len(items) and cent.shape[0] >= 2:
                        _state["assign"] = np.asarray([int(r.get("scene") or 0) for r in rows],
                                                      dtype="int32")
                        _state["cent"] = cent
                        _state["scenes_ok"] = True
            except Exception:  # noqa: BLE001
                _state["scenes_ok"] = False
        except Exception:  # noqa: BLE001
            return False
    return _state["items"] is not None


def _session():
    if _state["session"] is None:
        with _lock:
            if _state["session"] is None:
                _state["session"] = requests.Session()
    return _state["session"]


def _embed(text: str) -> np.ndarray | None:
    if not _deps():
        return None
    with _lock:
        hit = _cache.get(text)
        if hit is not None:
            _cache.move_to_end(text)
            return hit
        if time.monotonic() < _down_until.get(OLLAMA, 0.0):
            return None
    try:
        r = _session().post(
            OLLAMA + "/api/embed",
            json={"model": MODEL, "input": [text[:800]], "keep_alive": "10m"},
            timeout=(CONNECT_TIMEOUT, READ_TIMEOUT),
        )
        r.raise_for_status()
        v = np.asarray(r.json()["embeddings"][0], dtype="float32")
    except Exception:  # noqa: BLE001
        with _lock:
            _down_until[OLLAMA] = time.monotonic() + DOWN_COOLDOWN
        return None
    v = v / (float(np.linalg.norm(v)) or 1.0)
    with _lock:
        _down_until.pop(OLLAMA, None)
        if text in _cache:
            _cache.move_to_end(text)
        else:
            if len(_cache) >= CACHE_MAX:
                _cache.popitem(last=False)
            _cache[text] = v
    return v


def pick(text: str, min_sim: float | None = None) -> dict | None:
    """返回 {"text": 例句, "sim": 分数[, "scene": 簇号]}；不满足条件返回 None。

    两条路径：
    - **场景簇**（默认）：先按质心找到最像的 1–2 个场景，只在同簇里挑；
      簇内阈值放到 0.68，但仍要求和她这句话共享至少一个实词二重，
      所以不会像全局低阈值那样把「不想谈恋爱」配成「不想跟你说话」。
    - **全局**（场景文件缺失时的兜底，或 MRW_EXAMPLE_SCENES=0）：0.76 阈值 +
      floor 附近要求共享两个二重。
    """
    if not ENABLED or not text or not _load():
        return None
    if not _STATE_DENY["texts"]:
        _load_deny()
    if NEG_INPUT.search(text) or TEST_Q.search(text):
        return None
    # 去掉「她说」这类转述前缀：它不参与语义，只会拉低与她原话的相似度
    core = LEAD.sub("", text.strip()) or text
    q = core
    for key, add in EXPAND:
        if key in core:
            q += " " + add
    qv = _embed(q)
    if qv is None:
        return None
    floor = MIN_SIM if min_sim is None else min_sim
    q_grams = _grams(core)
    items = _state["items"]

    if _state["scenes_ok"]:
        cs = _state["cent"] @ qv
        top = np.argsort(-cs)[:2]
        if float(cs[int(top[0])]) >= SCENE_MIN:
            rows = np.where(np.isin(_state["assign"], top))[0]
            if len(rows):
                sims = _state["mat"][rows] @ qv
                low = min(SCENE_FLOOR, floor)
                for idx in np.argsort(-sims)[:8]:
                    sim = float(sims[int(idx)])
                    if sim < low - 0.04:
                        break
                    cand = items[int(rows[int(idx)])]["text"]
                    if HOSTILE.search(cand) or ASKS.search(cand) or cand in _STATE_DENY["texts"]:
                        continue
                    if sim < floor and len(q_grams & _grams(cand)) < 1:
                        continue
                    return {"text": cand, "sim": round(sim, 3),
                            "scene": int(_state["assign"][int(rows[int(idx)])])}

    sims = _state["mat"] @ qv
    for idx in np.argsort(-sims)[:8]:
        sim = float(sims[int(idx)])
        if sim < floor - 0.04:
            break
        text_i = items[int(idx)]["text"]
        if HOSTILE.search(text_i) or ASKS.search(text_i) or text_i in _STATE_DENY["texts"]:
            continue
        if sim < floor and len(q_grams & _grams(text_i)) < 2:
            continue
        return {"text": text_i, "sim": round(sim, 3)}
    return None


def status() -> dict:
    return {"enabled": ENABLED, "bank": len(_state["items"] or []),
            "min_sim": MIN_SIM, "scene_floor": SCENE_FLOOR,
            "scenes": bool(_state["scenes_ok"]), "ollama": OLLAMA, "model": MODEL}
