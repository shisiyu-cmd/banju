# -*- coding: utf-8 -*-
"""全局配置。所有路径都从项目根推出来，不写死绝对路径。

环境变量（都可选）
------------------
MRW_HOST / MRW_PORT     监听地址，默认 127.0.0.1:8770
MRW_PRIVACY              strict(默认) | owner
MRW_MODEL                空=自动降级 | deepseek | stub
                         （设了就是锁死，不可用时报错，不静默降级）
DEEPSEEK_API_KEY         DeepSeek 的 key（也可以在界面「模型」里加别的供应商）
DEEPSEEK_BASE_URL        默认 https://api.deepseek.com
DEEPSEEK_MODEL           默认 deepseek-v4.1-flash
EMBED_URL                向量模型地址，默认 http://127.0.0.1:11434
MRW_DAILY_FREE           新用户每日免费次数，默认 20
"""

from __future__ import annotations

import os

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)

WEB_DIR = os.path.join(ROOT, "web")
# Vite 的构建产物。存在就托管它，不存在退回 web/ 下的旧版静态文件
# （那套免构建版本保留作兜底，`npm run build` 之前也能跑起来）。
WEB_DIST = os.environ.get("MRW_WEB_DIST") or os.path.join(WEB_DIR, "dist")

# 数据目录可以用环境变量挪走 —— 容器里必须这么做（/data 挂卷），
# 否则数据库、台账、日志会跟着镜像一起蒸发。
DATA_DIR = os.environ.get("MRW_DATA_DIR") or os.path.join(ROOT, "data")
RUNTIME_DIR = os.path.join(DATA_DIR, "runtime")
KNOW_DIR = os.path.join(ROOT, "plugin", "skills", "material-library",
                        "references", "knowledge")
K_INDEX_JSON = os.path.join(DATA_DIR, "k_index.json")
K_INDEX_NPZ = os.path.join(DATA_DIR, "k_index.npz")
DB_PATH = os.path.join(RUNTIME_DIR, "workbench.db")
FREE_QUOTA_PATH = os.path.join(RUNTIME_DIR, "quota.json")

HOST = os.environ.get("MRW_HOST", "127.0.0.1")
PORT = int(os.environ.get("MRW_PORT", "8770") or 8770)

# strict: 发给模型和发给前端的都只有提示（默认，可以对外）
# owner : 额外暴露 K 原文与理论依据，只给本机调试用
PRIVACY = (os.environ.get("MRW_PRIVACY") or "strict").strip().lower()
if PRIVACY not in ("strict", "owner"):
    PRIVACY = "strict"

# 模型后端。空 = 自动（注册表里启用的供应商 → stub，按可用性降级）。
# 设成具体值 = 锁死这一个，不可用就报错，**不静默降级**。
# 为什么需要锁死：降级是静默的，用户看到一个平庸的回答会怪产品，
# 其实当时用的是没配 key 时的兜底模型。生产环境应该锁 DeepSeek。
MODEL_PROVIDER = (os.environ.get("MRW_MODEL") or "").strip().lower()
if MODEL_PROVIDER not in ("", "deepseek", "stub"):
    MODEL_PROVIDER = ""
DEEPSEEK_BASE = os.environ.get("DEEPSEEK_BASE_URL",
                               "https://api.deepseek.com").rstrip("/")
DEEPSEEK_MODEL = os.environ.get("DEEPSEEK_MODEL", "deepseek-v4.1-flash")
# 只给**向量检索**用（bge-m3 走 Ollama 的 /api/embed）。
# 对话模型不再支持本地 Ollama —— 本地千问（qwen2.5:7b）已按用户要求删掉，
# 对话一律走 OpenAI 兼容的云端/自建端点，见 fusion_providers.py。
EMBED_URL = os.environ.get("EMBED_URL",
                           os.environ.get("OLLAMA_URL", "http://127.0.0.1:11434")).rstrip("/")

EMBED_MODEL = os.environ.get("EMBED_MODEL", "bge-m3")

DAILY_FREE = int(os.environ.get("MRW_DAILY_FREE", "20") or 20)

# 会话闲置过期（天）。0 = 永不过期（不建议）。
# 之前 token 永不过期：借别人电脑登一次，那个 token 就一直是有效凭证。
# 会话**不过期**。这是产品决定：用户嫌「隔几天就要重新登录」很烦，
# 而登录凭证只存在自己的设备上，过期带来的安全感抵不上麻烦。
SESSION_TTL_DAYS = float(os.environ.get("MRW_SESSION_TTL_DAYS", "0") or 0)

# 接口限流：每个 IP 在窗口内最多打多少次 /api/analyze*。
# 防的是「刷接口把模型额度烧光」或「拿它当免费 API 转发」。
# 单人正常用一分钟不会超过几次，30 已经很宽松。
RATE_LIMIT = int(os.environ.get("MRW_RATE_LIMIT", "30") or 30)
RATE_WINDOW = int(os.environ.get("MRW_RATE_WINDOW", "60") or 60)

# 是否信任 X-Forwarded-For。默认**不信任**：直连时这个头是调用方自己写的，
# 认它等于谁都能换 IP 重置限流和访客额度。只有躲在 nginx/CF 后面才打开
# （deploy/install.sh 会写 MRW_TRUST_PROXY=1）。
TRUST_PROXY = (os.environ.get("MRW_TRUST_PROXY", "0") or "0").strip().lower() in (
    "1", "true", "yes", "on")

# 管理员初始口令。没设就随机生成并写到 data/runtime/admin-password.txt，
# 不再用 admin1234 这种谁都知道的默认值。
ADMIN_PIN = (os.environ.get("MRW_ADMIN_PIN") or "").strip()

# 登录失败锁定：15 分钟内失败几次就锁多久
LOGIN_MAX_FAILS = int(os.environ.get("MRW_LOGIN_MAX_FAILS", "5") or 5)

# 课程专有名词。**不允许出现在任何外发文本里** —— 提示词和模型输出两侧都查。
#
# 这些是课程里的黑话（学员内部用语）。模型有时会从提示词里学到并复述给用户，
# 用户看不懂，也不该看到。
BANNED_TERMS = [
    "三板斧", "展示面", "进挪", "废物测试", "废测", "收号", "得吃",
    "迷男", "alpha男", "推拉术", "打压术",
]

# K 层混合检索：dense + sparse 两路都跑，用 RRF（倒数排名融合）合并。
#
# **默认 0（关）** —— 实现了、测了、没涨：
#   dense 单独 primary@1 48.2% / @3 73.3%
#   RRF 融合        primary@1 47.9% / @3 73.3%（k=5/10/20/60/120 全部一样）
#
# 原因是两路水平差太多（sparse 只有 39.1%），融合等于把弱的一路掺进来稀释。
# RRF 适合「两路各有所长」的场景，不适合「一路明显弱」。
# 关掉后 dense 失败仍会自动退 sparse，鲁棒性没丢。
# 想复现：MRW_KB_HYBRID=1
KNOWLEDGE_HYBRID = int(os.environ.get("MRW_KB_HYBRID", "0") or 0)

# 单次模型调用的超时（秒）。
# 正常 2–2.5 秒；实测遇到过 60 秒读超时，那是 API 侧的问题。
# 卡一分钟才报错对用户来说比直接失败更糟，所以留 10 倍余量就够。
MODEL_TIMEOUT = int(os.environ.get("MRW_MODEL_TIMEOUT", "25") or 25)

# 一次生成的总预算（秒）。单次超时管的是「一次调用最多等多久」，
# 管不住「补写 3 轮 + 最后一搏 + 拒绝特例」串起来能有十几次调用。
# 最坏情况 14 次 × 25 秒 ≈ 350 秒，用户在界面上就是「卡死」。
# 30 秒是主动放弃线：宁可交 1 条合格的，也不要让人等 3 分钟。
GEN_BUDGET = float(os.environ.get("MRW_GEN_BUDGET", "30") or 30)

# 一次生成最多调用几次模型。预算管时间，这个管次数 ——
# 有些请求每次都秒回但一直被闸门驳回，靠时间限不住。
GEN_MAX_CALLS = int(os.environ.get("MRW_GEN_MAX_CALLS", "12") or 12)

# (HTTP_UA 定义在 VERSION 之后)

# 每次调用估算成本（人民币元），用于台账。DeepSeek 官方价：输入 1 元/百万 token、
# 输出 2 元/百万 token（缓存未命中价）。本地模型记 0，但记 token 数。
PRICE_IN = float(os.environ.get("MRW_PRICE_IN", "0.000001"))
PRICE_OUT = float(os.environ.get("MRW_PRICE_OUT", "0.000002"))

# 短期线索有效期（天）。超过就不再参与上下文。
CLUE_TTL_DAYS = int(os.environ.get("MRW_CLUE_TTL_DAYS", "7") or 7)

# 自动带入的上文只在这么久之内有效（分钟）。
# 一个会话累计几小时后，几小时前的旧话会被当成「上文」塞进 prompt，
# 表现是新话题被旧话题带跑 —— 实测「你是不是对每个女生都这么好」
# 被答成「明天十点老地方见」，就是因为同会话里两小时前聊过约见。
CONTEXT_TTL_MIN = int(os.environ.get("MRW_CONTEXT_TTL_MIN", "120") or 120)

# 知识票权重：K 层检索结果能在多大程度上改写场景判断。
#
# **默认 2.0（开启）**。这个默认值改过两次，记录一下，免得来回摆：
#
# 1. 第一版：2.0 开启。评测显示「开和关都是 41.9%」，于是关掉。
# 2. 关掉时留了个 bug：评测在切换实验臂之前把 `dense_ok` 清成了 None，
#    于是「开」那一臂实际跑的是**字符 n-gram 后退检索**，不是 bge-m3。
#    也就是说，那次结论是拿降级路径测出来的，不成立。
# 3. 把 K 标签换成语料原生 stage（primary@1 32.5% → 50.9%）之后重测：
#    31 条案例上 top-2 命中 13 → 16（+9.7 个点），**0 例变差**，
#    且改对的 3 例（街头搭讪→opening、「我先走了」→close、「准备分开」→close）
#    抽检确认是对的。
#
# 所以现在默认开。注意样本只有 31 条、符号检验 p≈0.125，
# 这是「方向对且没观察到伤害」的判断，不是统计证明。想关：MRW_KB_WEIGHT=0
KNOWLEDGE_WEIGHT = float(os.environ.get("MRW_KB_WEIGHT", "2.0") or 0.0)

# 知识重排：检索命中的场景如果已经在规则的前二里，就把它提到第一位。
#
# **默认 0（关闭）**，原因不是怕改错，是**作用空间太小**：
# 31 条案例里，检索首选场景不在规则前二的有 24 条（77%），
# 在范围内的 6 条里有 4 条本来就在第一位，真正需要换序的只有 2 条，
# 换完 1 对 1 错。约束（只能换序、不能加场景）把它自己锁死了。
# 想试：MRW_KB_REORDER=1
KNOWLEDGE_REORDER = float(os.environ.get("MRW_KB_REORDER", "0.0") or 0.0)

VERSION = "3.47.0"

# HTTPS：证书由 tools/make_cert.py 生成，serve() 里真正包一层 TLS。
# 打开后响应会多带 HSTS。
TLS_ENABLED = False
TLS_CERT = ""
TLS_KEY = ""

# 是否使用蒸馏出来的「导师做法」（MRW_MENTOR=0 关闭，用于 A/B 对照）
USE_MENTOR = os.environ.get("MRW_MENTOR", "1") != "0"

# 温度/吸引用训练出来的模型（MRW_AFFECT=1 打开，默认关）
# 第二档重训后实测：弱标签模型在「规则判不出」的区域会自信地给错答案
# （「宝宝」→吸引低 0.79、纯表情→温度热 0.85），所以默认关闭，只保留训练管线。
USE_AFFECT = os.environ.get("MRW_AFFECT", "0") != "0"

# 长期记忆（事实抽取+检索）。MRW_FACTS=0 关闭，抽取线程也不会启动
USE_FACTS = os.environ.get("MRW_FACTS", "1") != "0"

# 服务端不存对话内容。会话、历史、事实都由客户端保存，
# 服务端只剩：账号、密码哈希、用量额度。
# 关掉（MRW_STATELESS=0）会回到旧行为，方便对比和排查。
STATELESS = os.environ.get("MRW_STATELESS", "1") != "0"

# 潜台词识别（表面收尾/没事/随便）。MRW_SUBTEXT=0 关闭，用于 A/B
USE_SUBTEXT = os.environ.get("MRW_SUBTEXT", "1") != "0"

# 出站 User-Agent。
# 为什么要显式设：Python 默认的 "Python-urllib/3.x" 会被部分网关的 WAF 直接 403
# （opencode 走 Cloudflare，报 error 1010）。任何显式 UA 都能过 —— 我们用自己的名字，
# 不假扮浏览器。
HTTP_UA = os.environ.get("MRW_HTTP_UA", "mrw/" + VERSION)

# 本地配置文件，让「双击 启动.bat」也能用上 DeepSeek。
# 双击 .bat 时没有环境变量，之前只能落到本地模型，界面上挂着「质量差一档」的黄条 ——
# 用户会以为产品就这样。所以允许把 key 放在这里一次配好。
LOCAL_CONF = os.path.join(ROOT, "config.local.json")


def _local_conf():
    try:
        import json
        with open(LOCAL_CONF, encoding="utf-8") as fh:
            return json.load(fh) or {}
    except Exception:
        return {}


def api_key():
    """环境变量优先，其次 config.local.json。都没有就返回空串。"""
    key = (os.environ.get("DEEPSEEK_API_KEY") or "").strip()
    if key:
        return key
    return str(_local_conf().get("deepseek_api_key") or "").strip()


def ensure_dirs():
    for d in (DATA_DIR, RUNTIME_DIR):
        os.makedirs(d, exist_ok=True)
