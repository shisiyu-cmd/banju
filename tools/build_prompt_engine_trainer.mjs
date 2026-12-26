#!/usr/bin/env node
/**
 * 半句 Prompt OS v6.0 · Colab Pro A100「可执行提示词引擎离线训练工坊」打包器
 *
 * 将「提示词工程」从手写抽象要求升级为**离线数据驱动训练出来的可执行写作编译器（Procedural Writing Compiler）**：
 *   - 阶段 A（逆向蒸馏教材）：用 A100 本地 32B 强模型（0 外部 API 费）逆向拆解你的 1,134 条 `Qwen3.5-9B v2`
 *     蒸馏黄金神回复（MP2300–MP3433），提炼覆盖 12 大核心战局的：
 *       1) 60 套《原子级可执行造句公式（Executable Writing Recipes）》（步骤化教大模型怎么抓词、怎么反转、怎么压字数）；
 *       2) 240 条《带思维推导链的示范（Worked Derivation Chains）》（原话 → 毙掉的路人反应 → 抓词 → 扭转逻辑 → 成品）。
 *   - 阶段 B（GEPA / MIPROv2 进化式提示词训练）：
 *       - 从 840 题合成题池分层抽样 60 题训练集 + 36 题验证集（严格与 16 题金标评测集零重合）；
 *       - Gen 0 实测当前 v5.2 抽象提示词在 36 题验证集上的基准分；
 *       - 连续跑 3 代 GEPA 失败反思变异进化，每轮只在验证集严格提分才接受新教学编译器，收敛产出：
 *         `MyDrive/banju-finetune/prompt-engine-v6/compiled_prompt_engine_v6.json`（~80KB，直接塞进 Cloudflare Worker 零 GPU 费运行！）。
 *
 * 输出：
 *   - `finetune/Banju_Colab_PromptEngine_Trainer.ipynb`（单文件自包含，全部教材/训练/验证集 gzip+base64 内嵌于 Cell 2）
 *
 * 用法：
 *   node tools/build_prompt_engine_trainer.mjs
 */
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const GOLD240_FILE = path.join(ROOT, "data/distill/distilled_gold_pairs.json");
const GOLD600_FILE = path.join(ROOT, "data/distill/distilled_gold_pairs_600.json");
const SC240_FILE = path.join(ROOT, "finetune/distill_scenarios_240.json");
const SC600_FILE = path.join(ROOT, "finetune/distill_scenarios_600.json");
const OUT_NB = path.join(ROOT, "finetune/Banju_Colab_PromptEngine_Trainer.ipynb");

const HAN_RE = /[\u4e00-\u9fff]/g;
function bigrams(s) {
  const han = String(s || "").match(HAN_RE) || [];
  const out = new Set();
  for (let i = 0; i + 1 < han.length; i++) out.add(han[i] + han[i + 1]);
  return out;
}
function jaccard(a, b) {
  if (!a.size || !b.size) return 0;
  let inter = 0;
  for (const g of a) if (b.has(g)) inter++;
  return inter / (a.size + b.size - inter);
}

const EVAL_16_TEXTS = [
  "我有男朋友了",
  "第一次见就去家里不太好吧哈哈",
  "我一胖就焦虑，一焦虑就想吐",
  "上次吃了家八百一位的日料，现在还惦记",
  "你是不是对每个女生都这么会聊呀",
  "你怎么半天才回我消息啊",
  "这两天有点感冒，今晚那顿算了吧",
  "嗯",
  "周日下午我有空，上次那家咖啡店可以去",
  "刚通过，很高兴认识你",
  "行吧你忙你的吧",
  "你都不说自己，老问我",
  "刚到家才发现奶茶店没给我吸管",
  "周末要跟闺蜜去逛街拍照",
  "准备了两个月，晋升名单里还是没有我",
  "以后别再联系我了，删了吧",
];
const evalBgs = EVAL_16_TEXTS.map(bigrams);

// 12 大核心可执行战局映射（与运行时 promptOS.ts 1:1 对齐，额外拆分 PARTNER_DEFENSE 与 LONGTERM_CONFLICT）
const BATTLEGROUND_META = [
  { id: "SHIT_TEST", name: "海王废测与框架试探", stage: "online", v52Guide: "不接考题、不解释自证，用轻松自嘲、轻曲解或坏笑反抛把气氛逗活，展现稀缺筛选框架。" },
  { id: "PARTNER_DEFENSE", name: "有对象亮牌与高防备", stage: "online", v52Guide: "从容高价值幽默带过，不退场不酸、禁提先当朋友/抢人/不是终身制，留轻松吸引钩子。" },
  { id: "VALUE_FLEX", name: "抬价试探与前任比较", stage: "online", v52Guide: "顺着话头幽默反抛，绝不主动买单请客或酸溜溜比较，直接主导下次由我定地方。" },
  { id: "PRIVATE_ASD", name: "私密转场与矜持叠甲", stage: "td", v52Guide: "用轻松生活化幽默逗笑破防或给零承诺具体小台阶卸下顾虑，不发誓自证正经人、不硬磨。" },
  { id: "LATE_NIGHT", name: "深夜微醺升温窗口", stage: "td", v52Guide: "接住深夜高张力氛围，制造暧昧反差与画面牵引，干脆有掌控感但不油腻越界。" },
  { id: "PLAYFUL_BLAME", name: "吃醋查岗、晚回与反话", stage: "conflict", v52Guide: "温柔带笑承接小委屈或吃醋，自嘲反逗哄半句并把注意力拉回她想说的事，不呛人不讲道理。" },
  { id: "COLD_RECOVER", name: "单字敷衍、热聊突冷与断联破冰", stage: "recover", v52Guide: "绝不点评这声嗯或追问怎么了，用具体有趣画面/悬念勾好奇，或极短潇洒收住零需求感。" },
  { id: "SOFT_EXCUSE", name: "软推脱与临时改期", stage: "close", v52Guide: "不卑微追问不卖惨，轻调侃给台阶同时保住框架，顺手留低压力短约钩子。" },
  { id: "DATE_CLOSE", name: "约会窗口直锁定局", stage: "close", v52Guide: "窗口已开直接主导敲定具体时间点与地点，陈述句牵引，绝不请示行吗/方便吗/你定。" },
  { id: "VULNERABLE", name: "真难受脆弱与温暖共情", stage: "connect", v52Guide: "纯真诚熟人感共情委屈与陪伴，让人踏实舒服，零科普、零说教、禁用喝温水/早点睡客服词。" },
  { id: "FIRST_OPEN", name: "初识破冰与聊我换拍", stage: "approach", v52Guide: "绝不写你好呀很高兴认识你或查户口，给有生活气与个人态度的轻松切面，自然展示自己。" },
  { id: "DAILY_FLIRT", name: "日常切片与长期关系拉波动", stage: "online", v52Guide: "不当复读机不查户口，抓她话里一个具象词制造情绪波动、幽默画面或顺势种下我们钩子。" },
];

function mapScenarioBg(rawBg) {
  const m = {
    SHIT_TEST: "SHIT_TEST",
    SHIT_TEST_PLAYER: "SHIT_TEST",
    PARTNER_DEFENSE: "PARTNER_DEFENSE",
    VALUE_FLEX: "VALUE_FLEX",
    VALUE_FLEX_EX: "VALUE_FLEX",
    PRIVATE_ASD: "PRIVATE_ASD",
    PRIVATE_ASD_DEEP: "PRIVATE_ASD",
    LATE_NIGHT_SPARK: "LATE_NIGHT",
    PLAYFUL_BLAME: "PLAYFUL_BLAME",
    PLAYFUL_BLAME_JEALOUS: "PLAYFUL_BLAME",
    CONFLICT_DEESCALATE: "PLAYFUL_BLAME",
    CONFLICT_BOUNDARY: "PLAYFUL_BLAME",
    COLD_DRY: "COLD_RECOVER",
    COLD_RECOVER_REVIVE: "COLD_RECOVER",
    FIRST_OPEN_RECOVER: "COLD_RECOVER",
    SOFT_EXCUSE: "SOFT_EXCUSE",
    SOFT_EXCUSE_PIVOT: "SOFT_EXCUSE",
    DATE_CLOSE: "DATE_CLOSE",
    DATE_CLOSE_LOCK: "DATE_CLOSE",
    VULNERABLE: "VULNERABLE",
    VULNERABLE_WARM: "VULNERABLE",
    FIRST_OPEN: "FIRST_OPEN",
    FIRST_OPEN_HOOK: "FIRST_OPEN",
    SELF_DISCLOSE_SWITCH: "FIRST_OPEN",
    DAILY_FLIRT: "DAILY_FLIRT",
    DAILY_BANTER_HOOK: "DAILY_FLIRT",
    LONGTERM_SPARK: "DAILY_FLIRT",
  };
  return m[rawBg] || "DAILY_FLIRT";
}

function classifyPairBg(p) {
  const h = `${p.her || ""}`;
  if (/(男朋友|有对象|有老公|慢热|闺蜜说)/.test(h)) return "PARTNER_DEFENSE";
  if (/(去你家|去家里|太快|占便宜|怕黑|进门|喝酒|过夜|不太好吧)/.test(h) && p.stage === "td") return "PRIVATE_ASD";
  if (p.stage === "td") return "LATE_NIGHT";
  if (/(八百|米其林|黑珍珠|前任|前男友|很贵|奢|包|车|买单|请客)/.test(h)) return "VALUE_FLEX";
  if (/(每个女生|会聊|海王|套路|人设|嘴甜|哄女生|广撒网|备胎)/.test(h)) return "SHIT_TEST";
  if (p.stage === "conflict" || /(半天才回|怎么才回|行吧|忙你的|点赞|哪个女生|吃醋|大忙人|哄)/.test(h)) return "PLAYFUL_BLAME";
  if (p.stage === "recover" || /^(嗯+|哦+|好吧|还行)[。.~～!！]*$/.test(h.trim())) return "COLD_RECOVER";
  if (/(感冒|咳嗽|改天|算了吧|太忙|加班|累死了|改期|爽约|爬山就算)/.test(h) && p.stage === "close") return "SOFT_EXCUSE";
  if (p.stage === "close") return "DATE_CLOSE";
  if (/(焦虑|想吐|崩溃|睡不着|痛经|胃疼|难受|委屈|挂了|没过|落选|哭)/.test(h)) return "VULNERABLE";
  if (p.stage === "approach" || /(通过|认识你|聊聊你自己|老问我|不说自己)/.test(h)) return "FIRST_OPEN";
  return "DAILY_FLIRT";
}

// 1. 直接读取带精准 battleground 原始标注的两轮 Qwen3.5-9B v2 蒸馏黄金库（269 + 882 = 1,151 条），12 战局全满血均衡分桶！
const ANGLE_NORM = {
  抓词推拉: "推拉调侃",
  推拉调侃: "推拉调侃",
  高框架平视: "高框架松弛",
  高框架松弛: "高框架松弛",
  顺势主导推进: "顺势推进",
  顺势推进: "顺势推进",
};
const rawGoldAll = [
  ...JSON.parse(fs.readFileSync(GOLD600_FILE, "utf8")),
  ...JSON.parse(fs.readFileSync(GOLD240_FILE, "utf8")),
];
const seenGoldKey = new Set();
const goldPairs = [];
for (const p of rawGoldAll) {
  const her = String(p.her || "").trim();
  const reply = String(p.reply || "").trim();
  if (!her || !reply) continue;
  const k = `${her}||${reply}`;
  if (seenGoldKey.has(k)) continue;
  seenGoldKey.add(k);
  goldPairs.push(p);
}
const goldByBg = Object.fromEntries(BATTLEGROUND_META.map((b) => [b.id, []]));
for (const p of goldPairs) {
  const bg = p.battleground ? mapScenarioBg(p.battleground) : classifyPairBg(p);
  goldByBg[bg].push({
    id: p.id,
    her: p.her,
    reply: p.reply,
    tactic: p.tactic || "",
    angle: ANGLE_NORM[p.angle] || "推拉调侃",
    stage: p.stage || "online",
  });
}
// 对每个桶均衡三轨并取最多 42 条，保证总包紧凑且三轨均衡
const packedGold = {};
let totalPackedGold = 0;
for (const bg of BATTLEGROUND_META) {
  const list = goldByBg[bg.id];
  const byAngle = { 推拉调侃: [], 高框架松弛: [], 顺势推进: [] };
  for (const x of list) (byAngle[x.angle] || byAngle["推拉调侃"]).push(x);
  const picked = [];
  for (let round = 0; picked.length < 42; round++) {
    let added = false;
    for (const ang of ["推拉调侃", "高框架松弛", "顺势推进"]) {
      if (byAngle[ang][round] && picked.length < 42) {
        picked.push(byAngle[ang][round]);
        added = true;
      }
    }
    if (!added) break;
  }
  packedGold[bg.id] = picked;
  totalPackedGold += picked.length;
}

// 2. 从 840 题池分层抽取 60 题 train + 36 题 val（每战局 5 train + 3 val，与 16 金标严格 0 重合）
const allSc = [
  ...JSON.parse(fs.readFileSync(SC600_FILE, "utf8")),
  ...JSON.parse(fs.readFileSync(SC240_FILE, "utf8")),
].filter((s) => {
  const txt = String(s.text || "").trim();
  if (!txt || /(别联系|删了吧|拉黑我)/.test(txt)) return false;
  const b = bigrams(txt);
  return !evalBgs.some((eb) => jaccard(b, eb) >= 0.45);
});

const scByBg = Object.fromEntries(BATTLEGROUND_META.map((b) => [b.id, []]));
for (const s of allSc) {
  const bg = mapScenarioBg(s.battleground);
  scByBg[bg].push({
    id: s.id,
    battleground: bg,
    stage: s.stage,
    tone: s.tone || "default",
    ctx: Array.isArray(s.ctx) ? s.ctx.slice(-2) : [],
    text: s.text,
    goal: s.goal,
  });
}

const trainSet = [];
const valSet = [];
for (const bg of BATTLEGROUND_META) {
  const pool = scByBg[bg.id];
  // 均匀跨步抽取 8 题（前 5 进 train，后 3 进 val）
  const step = Math.max(1, Math.floor(pool.length / 8));
  const chosen = [];
  for (let i = 0; i < pool.length && chosen.length < 8; i += step) chosen.push(pool[i]);
  for (const x of pool) {
    if (chosen.length >= 8) break;
    if (!chosen.includes(x)) chosen.push(x);
  }
  trainSet.push(...chosen.slice(0, 5));
  valSet.push(...chosen.slice(5, 8));
}

const bundleObj = {
  version: "6.0-trainer",
  battlegrounds: BATTLEGROUND_META,
  goldByBg: packedGold,
  trainSet,
  valSet,
};

console.log("=== Prompt Engine Trainer 打包统计 ===");
console.log(`蒸馏黄金教材池: ${totalPackedGold} 条 (源自 ${goldPairs.length} 条 MP2300+ 蒸馏黄金)`);
for (const bg of BATTLEGROUND_META) {
  console.log(`  [${bg.id.padEnd(16)}] 黄金教材=${String(packedGold[bg.id].length).padStart(2)} | train=${trainSet.filter((x) => x.battleground === bg.id).length} | val=${valSet.filter((x) => x.battleground === bg.id).length}`);
}
console.log(`总训练题: ${trainSet.length} | 总验证题: ${valSet.length} (与 16 题线上金标严格 0 重合)`);

const gzB64 = zlib.gzipSync(Buffer.from(JSON.stringify(bundleObj), "utf8"), { level: 9 }).toString("base64");
const wrappedB64 = gzB64.match(/.{1,120}/g).join("\n");

const toLines = (s) => {
  const arr = s.split("\n");
  return arr.map((l, i) => (i < arr.length - 1 ? l + "\n" : l));
};

const cells = [
  {
    cell_type: "markdown",
    metadata: {},
    source: toLines(`# 半句 Prompt OS v6.0 · 可执行提示词引擎离线训练工坊（A100 / L4）

> **核心范式升级：从「告诉大模型情况」→「用算力点训练出直接教大模型怎么写的可执行编译器」**
> - **零外部 API 费、零常驻 GPU 服务器费**：全流程跑在 Colab Pro GPU 本地显存里，训练完成后产出 \`compiled_prompt_engine_v6.json\`（~80KB），装回免费 Cloudflare Worker 零毫秒运行！
> - **阶段 A（逆向教材编译，~10 分钟）**：用本地 \`Qwen2.5-32B-Instruct-4bit\`（L4 自动切换 \`14B\`）逆向拆解你的 **${totalPackedGold} 条 \`Qwen3.5-9B v2\` 黄金神回复**，提炼 **12 战局 × 5 套 = 60 套《原子级可执行造句公式》** + **240 条《带 4 步思维推导链的 Worked Derivation 示范》**。
> - **阶段 B（GEPA / MIPROv2 进化式提示词训练，~20 分钟）**：在 **60 题训练集 + 36 题独立验证集** 上，先测当前 v5.2 抽象提示词基准分（Gen 0），再自动执行 **3 代失败反思变异进化**，只有严格跑赢验证集的“手把手教学公式 + 推导链组合”才晋级！
>
> **操作极简（单文件自包含）**：
> 1. 右上角 **更改运行时类型 → A100 GPU（推荐，约 30 分钟）或 L4 GPU（约 45 分钟）**；
> 2. 点击 **代码执行程序 → 全部运行**（弹窗点「允许」挂载 Google Drive）；
> 3. 跑完后下载 Drive 里的 \`MyDrive/banju-finetune/prompt-engine-v6/compiled_prompt_engine_v6.json\`，并立刻 **断开连接并删除运行时** 停止扣算力点！`),
  },
  {
    cell_type: "code",
    execution_count: null,
    metadata: { cellView: "form" },
    outputs: [],
    source: toLines(`# @title 1️⃣ 检查 GPU 与挂载 Google Drive（自动适配 A100 32B / L4 14B）
import os, torch
from pathlib import Path
from google.colab import drive

assert torch.cuda.is_available(), "❌ 未检测到 GPU！请点击顶部菜单：代码执行程序 -> 更改运行时类型 -> 选择 A100 或 L4 GPU"
gpu_name = torch.cuda.get_device_name(0)
vram_gb = torch.cuda.get_device_properties(0).total_memory / (1024 ** 3)
MODEL_NAME = "unsloth/Qwen2.5-32B-Instruct-bnb-4bit" if vram_gb >= 32 else "unsloth/Qwen2.5-14B-Instruct-bnb-4bit"
print(f"✅ GPU 就绪：{gpu_name} ({vram_gb:.1f} GB VRAM)")
print(f"🧠 自动选定本地编译与进化大脑：{MODEL_NAME}（全本地显存运行，0 外部 API 费）")

drive.mount("/content/drive")
OUT_DIR = Path("/content/drive/MyDrive/banju-finetune/prompt-engine-v6")
OUT_DIR.mkdir(parents=True, exist_ok=True)
print(f"📁 训练产物与断点目录：{OUT_DIR}")`),
  },
  {
    cell_type: "code",
    execution_count: null,
    metadata: { cellView: "form" },
    outputs: [],
    source: toLines(`# @title 2️⃣ 安装 Unsloth 极速推理依赖 + 解压内置教材与训练/验证集
!pip install -q --no-deps bitsandbytes accelerate xformers
!pip install -q "unsloth[colab-new] @ git+https://github.com/unslothai/unsloth.git"

import base64, gzip, json
from pathlib import Path

BUNDLE_B64_GZ = """
${wrappedB64}
""".strip()

bundle = json.loads(gzip.decompress(base64.b64decode("".join(BUNDLE_B64_GZ.split()))).decode("utf-8"))
Path("/content/prompt_engine_bundle.json").write_text(json.dumps(bundle, ensure_ascii=False, indent=2), encoding="utf-8")

BATTLEGROUNDS = bundle["battlegrounds"]
GOLD_BY_BG = bundle["goldByBg"]
TRAIN_SET = bundle["trainSet"]
VAL_SET = bundle["valSet"]

print(f"✅ 解压完成：{len(BATTLEGROUNDS)} 大战局 | 黄金教材 {sum(len(v) for v in GOLD_BY_BG.values())} 条 | 训练集 {len(TRAIN_SET)} 题 | 验证集 {len(VAL_SET)} 题")
for bg in BATTLEGROUNDS:
    bid = bg["id"]
    print(f"   - {bid:16s} ({bg['name']}): 教材 {len(GOLD_BY_BG[bid]):2d} 条")`),
  },
  {
    cell_type: "code",
    execution_count: null,
    metadata: { cellView: "form" },
    outputs: [],
    source: toLines(`# @title 3️⃣ 加载本地 32B/14B 编译与进化引擎（Unsloth 4bit 极速模式）
import os, re, json, time, torch
os.environ["TOKENIZERS_PARALLELISM"] = "false"
from unsloth import FastLanguageModel

t0 = time.time()
model, tokenizer = FastLanguageModel.from_pretrained(
    model_name=MODEL_NAME,
    max_seq_length=4096,
    dtype=None,
    load_in_4bit=True,
)
FastLanguageModel.for_inference(model)
print(f"✅ 本地引擎加载完成，耗时 {time.time() - t0:.1f}s | 显存占用 {torch.cuda.memory_allocated()/1024**3:.1f} GB")

def llm_call(system_prompt: str, user_prompt: str, temperature: float = 0.2, max_new_tokens: int = 900) -> str:
    msgs = [
        {"role": "system", "content": system_prompt},
        {"role": "user", "content": user_prompt},
    ]
    prompt = tokenizer.apply_chat_template(msgs, tokenize=False, add_generation_prompt=True)
    inputs = tokenizer([prompt], return_tensors="pt").to("cuda")
    with torch.no_grad():
        out = model.generate(
            **inputs,
            max_new_tokens=max_new_tokens,
            do_sample=(temperature > 0.05),
            temperature=max(temperature, 0.05) if temperature > 0.05 else 1.0,
            top_p=0.9,
            pad_token_id=tokenizer.eos_token_id,
        )
    gen_ids = out[0][inputs["input_ids"].shape[1]:]
    return tokenizer.decode(gen_ids, skip_special_tokens=True).strip()

def extract_json(raw: str, expect_array: bool = False):
    raw = re.sub(r"<think>[\\s\\S]*?</think>", "", str(raw or "")).strip()
    lch, rch = ("[", "]") if expect_array else ("{", "}")
    s = raw.find(lch)
    e = raw.rfind(rch)
    if s < 0 or e <= s:
        return None
    txt = re.sub(r",\\s*([}\\]])", r"\\1", raw[s:e+1])
    try:
        return json.loads(txt)
    except Exception:
        return None

print("✅ 推理自检:", llm_call("你是助手", "只回复两个字：就绪", temperature=0.0, max_new_tokens=16))`),
  },
  {
    cell_type: "code",
    execution_count: null,
    metadata: { cellView: "form" },
    outputs: [],
    source: toLines(`# @title 4️⃣ 阶段 A：逆向拆解 1,134 条神回复 -> 编译 60 套可执行造句公式 + 240 条思维推导链（每战局自动存盘）
import json, time
from pathlib import Path

STAGE_A_PATH = OUT_DIR / "stage_a_compiled.json"
if STAGE_A_PATH.exists():
    stage_a = json.loads(STAGE_A_PATH.read_text(encoding="utf-8"))
    print(f"♻️ 断点恢复：已完成 {len(stage_a.get('recipes', {}))}/12 战局")
else:
    stage_a = {"recipes": {}, "derivations": {}}

RECIPE_SYS = """你是顶级中文恋爱话术「写作编译器设计专家」。
你的任务不是写抽象鸡汤（严禁输出「保持高框架」「幽默推拉」「展示价值」这种空话），而是把一批真实的 Mikey 高分微信神回复，逆向提炼成**直接按着大模型头教它怎么造句的 5 套《原子级可执行造句公式》**！

每套公式必须精准到**具体语法动作与思维拐弯路径**（让一个普通小模型照着 3 步做就能写出 85 分活人句）：
- track 分配：5 套里必须包含 2 套 A（抓词推拉）、2 套 B（高框架松弛 / 难受局温暖共情）、1 套 C（顺势推进 / 低压台阶）；
- formula_steps 严格 3 步，每步以动词开头，明确说「抓什么词 → 怎么歪解/反转/降压 → 怎么压成 6-16 字微信口语」；
- bad_instinct 写出普通直男/AI 第一反应最容易写的烂句原型（用来教模型主动绕开）。

严格只输出 JSON 数组（5 项）：
[{"name":"4-10字招式名","track":"A|B|C","when_trigger":"10-24字精确触发子场景","formula_steps":["①动词开头的具体造句第1步","②具体拐弯/反转第2步","③压缩成6-16字微信口语第3步"],"bad_instinct":"10-20字路人烂句原型","good_examples":["从教材原样摘录的最炸例句1","例句2"]}]"""

DERIV_SYS = """你是中文微信话术「思维推导链（Worked Derivation）逆向教练」。
给一批真实高分「她发来 -> Mikey 神回复」，请你把每一条的**大脑推导过程**还原成极短 4 步教学示范，用来直接教给线上大模型：
- bad_instinct：普通人/客服 AI 第一反应会写的烂句（8-18字）
- grab_word：从她原话里拎出的 1-2 个核心锚点词
- twist_logic：14-30字说明怎么把锚点词往反直觉/轻曲解/降压/温暖画面上拐弯
- keep：是否值得作为顶级教学示范（true/false）

严格只输出 JSON 数组，长度与输入完全一致：
[{"id":"MPxxxx","bad_instinct":"路人烂句","grab_word":"锚点词","twist_logic":"具体拐弯推导逻辑","keep":true}]"""

t_start = time.time()
for idx, bg in enumerate(BATTLEGROUNDS, 1):
    bid = bg["id"]
    if bid in stage_a["recipes"] and len(stage_a["recipes"][bid]) >= 4 and bid in stage_a["derivations"] and len(stage_a["derivations"][bid]) >= 10:
        continue
    samples = GOLD_BY_BG[bid]
    print(f"\\n[{idx}/12] 编译战局 {bid}（{bg['name']}，教材 {len(samples)} 条）...")

    # 1) 提炼 5 套原子级可执行造句公式
    sample_lines = "\\n".join([f"- [{p['id']}][{p['angle']}] 她「{p['her']}」 -> 回「{p['reply']}」（{p['tactic']}）" for p in samples[:36]])
    r_user = f"战局：{bid}（{bg['name']}）\\n以下全部是 86 分以上的真实高分 Mikey 微信对答教材：\\n{sample_lines}\\n\\n请提炼 5 套最核心、互不重复的《原子级可执行造句公式》JSON 数组："
    recipes = None
    for _ in range(2):
        raw = llm_call(RECIPE_SYS, r_user, temperature=0.3, max_new_tokens=1500)
        parsed = extract_json(raw, expect_array=True)
        if isinstance(parsed, list) and len(parsed) >= 3:
            recipes = parsed[:5]
            break
    stage_a["recipes"][bid] = recipes or []

    # 2) 分 2 批逆向编译 20 条 Worked Derivation 思维推导链
    derivs = []
    pick20 = samples[:20]
    for b0 in range(0, len(pick20), 10):
        chunk = pick20[b0:b0+10]
        d_lines = "\\n".join([f"{i+1}. [{p['id']}][{p['angle']}] 她「{p['her']}」 -> 神回复「{p['reply']}」" for i, p in enumerate(chunk)])
        raw_d = llm_call(DERIV_SYS, f"战局：{bid}（{bg['name']}）\\n{d_lines}\\n\\n请逐条还原 4 步思维推导链 JSON 数组：", temperature=0.25, max_new_tokens=1600)
        arr = extract_json(raw_d, expect_array=True) or []
        by_id = {str(x.get("id", "")): x for x in arr if isinstance(x, dict)}
        for p in chunk:
            hit = by_id.get(p["id"])
            if hit and hit.get("twist_logic") and hit.get("bad_instinct"):
                tk = "A" if p["angle"] == "推拉调侃" else ("B" if p["angle"] == "高框架松弛" else "C")
                derivs.append({
                    "id": p["id"],
                    "battleground": bid,
                    "track": tk,
                    "angle": p["angle"],
                    "her": p["her"],
                    "bad_instinct": str(hit["bad_instinct"]).strip()[:30],
                    "grab_word": str(hit.get("grab_word", "")).strip()[:16],
                    "twist_logic": str(hit["twist_logic"]).strip()[:48],
                    "final_reply": p["reply"],
                })
    stage_a["derivations"][bid] = derivs
    STAGE_A_PATH.write_text(json.dumps(stage_a, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"   ✅ {bid}: 提炼公式 {len(stage_a['recipes'][bid])} 套 | 推导链 {len(derivs)} 条 (累计 {(time.time()-t_start)/60:.1f} min)")

tot_r = sum(len(v) for v in stage_a["recipes"].values())
tot_d = sum(len(v) for v in stage_a["derivations"].values())
print(f"\\n🎉 阶段 A 完成！共编译 {tot_r} 套可执行造句公式 + {tot_d} 条思维推导链 -> {STAGE_A_PATH}")`),
  },
  {
    cell_type: "code",
    execution_count: null,
    metadata: { cellView: "form" },
    outputs: [],
    source: toLines(`# @title 5️⃣ 阶段 B：GEPA / MIPROv2 进化式提示词引擎训练（Gen 0 基准 vs 3 代梯度变异进化，严格验证集择优）
import json, time, random
from pathlib import Path

EVOLVE_CKPT = OUT_DIR / "stage_b_gepa_ckpt.json"

BASE_VOICE_LAW = "用真实松弛的微信口语写，每条 6–18 字为主（绝不超 24 字），用自然逗号或顺口短句，句尾不加句号和括号。先写 1 行「读心|」，再写「A| 正文」「B| 正文」「C| 正文」。"

JUDGE_SYS = """你是极其挑剔的顶级中文微信恋爱话术盲测评委（半句 Prompt OS 标准）。
请按 5 项打分（每项 0–20，总分 0–100，严禁手软，平淡安全句给 12–13，真正令人嘴角上扬的活人神句才给 17–20）：
1. natural（微信活人自然度，无客服腔/说教/书面语/5+5对联）
2. spark（灵气与情绪张力：抓词反咬/坏笑反差/电影画面感/真挚共情）
3. frame（高框架与目标契合：严格对照目标，踩雷如抬价买单/废测自证/难受说教/强约直扣）
4. context（紧扣原话与上文具体词，万能模板低分）
5. diversity（三轨真正拉开角度差异）
严格只输出单行 JSON：
{"natural":15,"spark":14,"frame":16,"context":15,"diversity":16,"total":76,"flaw":"16字内最大败笔或无"}"""

MUTATOR_SYS = """你是 GEPA（Genetic-Pareto）提示词编译器进化专家。
你的工作不是写抽象大道理，而是根据「当前教学提示词 + 验证集上的真实低分失败案例」，进化出一套**更直接、更可执行、一步步按着模型头教它怎么写**的新版《战局写作编译指令》。

核心进化法则：
1. 必须把失败案例里暴露出的「平淡 / 客服腔 / 破框架 / 跑题」问题，翻译成具体的**动作步骤（①抓什么词 → ②先毙掉哪类路人反应 → ③往哪个具体方向拐弯 → ④压成什么短句节奏）**；
2. 必须保持精炼高信噪比（总字数控制在 220–360 字，严禁堆砌超过 6 个禁用词引发粉红大象僵硬效应）；
3. 严禁泄露任何具体考题里的地名/物品名词（保证泛化到所有新对话）。

严格只输出单行 JSON：
{"teaching_guide":"220-360字新版手把手可执行写作教学指令（明确 A/B/C 三轨各自的具体造句公式）","derivation_indices":[0,1],"mutation_note":"18字内本次进化改动说明"}"""

def build_student_prompt(bg_meta, guide_text: str, derivs: list, scenario: dict, mode: str = "compiled"):
    sys_parts = [
        "你是现实里极懂女生、松弛幽默的微信聊天高手（Mikey 实战口语）。",
        BASE_VOICE_LAW,
    ]
    if mode == "v52_baseline":
        sys_parts.append(f"【本轮战局（{bg_meta['name']}）】{bg_meta['v52Guide']}")
        user_parts = []
    else:
        sys_parts.append(f"【手把手可执行造句引擎（{bg_meta['name']}）——严格按步骤造句，禁止背模板】\\n{guide_text}")
        user_parts = []
        if derivs:
            d_txt = []
            for d in derivs[:2]:
                d_txt.append(
                    f"示范（仅学推导手法，绝不抄词）：她「{d['her']}」\\n"
                    f"  ✗ 路人第一反应（立刻毙掉）：{d['bad_instinct']}\\n"
                    f"  → 抓词「{d['grab_word']}」｜拐弯手法：{d['twist_logic']}\\n"
                    f"  ✓ 成品（{d['track']}|）：{d['final_reply']}"
                )
            user_parts.append("【思维推导链教学（看清怎么从她原话一步步拐成神回复）】\\n" + "\\n".join(d_txt))

    if scenario.get("ctx"):
        user_parts.append("【上文】\\n" + "\\n".join(scenario["ctx"]))
    user_parts.append(f"【她刚发来】：{scenario['text']}")
    user_parts.append("请先写 1 行「读心|」（点出抓哪个词 + 要毙掉的俗套），再严格输出 A| / B| / C| 各 1 行，每行只写可直接发出的微信正文：")
    return "\\n\\n".join(sys_parts), "\\n\\n".join(user_parts)

def safe_int(v, default=12, lo=0, hi=20):
    if isinstance(v, bool) or v is None:
        return default
    if isinstance(v, (int, float)):
        return max(lo, min(hi, int(round(v))))
    m = re.search(r"-?\\d+", str(v))
    return max(lo, min(hi, int(m.group(0)))) if m else default

def parse_abc(raw: str):
    lines = []
    for tag in ["A", "B", "C"]:
        m = re.search(rf"(?:^|\\n)\\s*{tag}\\s*[|｜:：]\\s*(.+)", raw)
        if m:
            txt = m.group(1).strip().strip("「」『』\\"\\'").rstrip("。")
            if txt:
                lines.append(f"{tag}| {txt}")
    return lines

def eval_scenario(bg_meta, guide_text: str, derivs: list, sc: dict, mode: str = "compiled"):
    try:
        sp, up = build_student_prompt(bg_meta, guide_text, derivs, sc, mode=mode)
        raw = llm_call(sp, up, temperature=0.72, max_new_tokens=220)
        abc = parse_abc(raw)
        if len(abc) < 2:
            return {
                "id": sc["id"],
                "text": sc["text"],
                "goal": sc["goal"],
                "total": 40,
                "natural": 8,
                "spark": 6,
                "frame": 8,
                "context": 8,
                "diversity": 10,
                "flaw": "格式不完整",
                "scripts": abc,
            }
        j_usr = (
            f"战局：{bg_meta['name']}\\n"
            + ("上文：\\n" + "\\n".join(sc["ctx"]) + "\\n" if sc.get("ctx") else "")
            + f"她刚发：{sc['text']}\\n目标：{sc['goal']}\\n候选 3 条：\\n"
            + "\\n".join(abc)
        )
        j_raw = llm_call(JUDGE_SYS, j_usr, temperature=0.05, max_new_tokens=200)
        jp = extract_json(j_raw, expect_array=False)
        if not isinstance(jp, dict):
            jp = {}
        sc_nat = safe_int(jp.get("natural", 12), 12)
        sc_sp = safe_int(jp.get("spark", 12), 12)
        sc_fr = safe_int(jp.get("frame", 12), 12)
        sc_ctx = safe_int(jp.get("context", 12), 12)
        sc_div = safe_int(jp.get("diversity", 12), 12)
        tot = sc_nat + sc_sp + sc_fr + sc_ctx + sc_div
        return {
            "id": sc["id"],
            "text": sc["text"],
            "goal": sc["goal"],
            "total": tot,
            "natural": sc_nat,
            "spark": sc_sp,
            "frame": sc_fr,
            "context": sc_ctx,
            "diversity": sc_div,
            "flaw": str(jp.get("flaw", "") or ""),
            "scripts": abc,
        }
    except Exception as e:
        return {
            "id": sc.get("id", ""),
            "text": sc.get("text", ""),
            "goal": sc.get("goal", ""),
            "total": 40,
            "natural": 8,
            "spark": 6,
            "frame": 8,
            "context": 8,
            "diversity": 10,
            "flaw": f"评测异常:{str(e)[:24]}",
            "scripts": [],
        }

def initial_compiled_guide(bid: str) -> str:
    recs = stage_a["recipes"].get(bid, [])
    lines = []
    for r in recs[:5]:
        if not isinstance(r, dict):
            continue
        raw_steps = r.get("formula_steps") or []
        steps = " → ".join(str(s) for s in raw_steps[:3])
        lines.append(f"- [{r.get('track','A')}| {r.get('name','')}] 触发:{r.get('when_trigger','')}｜步骤:{steps}（毙掉:{r.get('bad_instinct','')}）")
    return "\\n".join(lines)[:460]

if EVOLVE_CKPT.exists():
    gepa = json.loads(EVOLVE_CKPT.read_text(encoding="utf-8"))
    print(f"♻️ 恢复 GEPA 断点：当前已完成到第 {gepa.get('done_gen', -1)} 代")
else:
    gepa = {"done_gen": -1, "baseline_val": {}, "best": {}, "history": []}

BG_MAP = {b["id"]: b for b in BATTLEGROUNDS}
VAL_BY_BG = {b["id"]: [s for s in VAL_SET if s["battleground"] == b["id"]] for b in BATTLEGROUNDS}
TRAIN_BY_BG = {b["id"]: [s for s in TRAIN_SET if s["battleground"] == b["id"]] for b in BATTLEGROUNDS}

def score_bg(bid: str, guide: str, d_idx: list, scenarios: list, mode: str = "compiled"):
    d_pool = stage_a["derivations"].get(bid, [])
    chosen_d = [d_pool[i] for i in d_idx if 0 <= i < len(d_pool)][:2]
    rows = [eval_scenario(BG_MAP[bid], guide, chosen_d, sc, mode=mode) for sc in scenarios]
    avg = round(sum(r["total"] for r in rows) / max(1, len(rows)), 2)
    avg_sp = round(sum(r["spark"] for r in rows) / max(1, len(rows)), 2)
    return avg, avg_sp, rows

t0 = time.time()

# === Gen 0: 测旧版 v5.2 抽象提示词在 36 题验证集上的基准分 ===
if gepa["done_gen"] < 0:
    print("🏁 [Gen 0] 评测旧版 v5.2 抽象提示词基准分（36 题独立验证集）...")
    for bg in BATTLEGROUNDS:
        bid = bg["id"]
        avg, sp, rows = score_bg(bid, bg["v52Guide"], [], VAL_BY_BG[bid], mode="v52_baseline")
        gepa["baseline_val"][bid] = {"avg": avg, "spark": sp, "rows": rows}
        print(f"   Gen0 {bid:16s}: {avg:5.2f} 分 (spark={sp:4.2f})")
    b_all = round(sum(v["avg"] for v in gepa["baseline_val"].values()) / len(BATTLEGROUNDS), 2)
    print(f"📊 Gen 0（旧版 v5.2 抽象提示词）验证集总均分：{b_all:.2f} 分（耗时 {(time.time()-t0)/60:.1f} min）")
    gepa["done_gen"] = 0
    gepa["history"].append({"gen": 0, "tag": "v5.2_abstract_baseline", "val_avg": b_all})
    EVOLVE_CKPT.write_text(json.dumps(gepa, ensure_ascii=False, indent=2), encoding="utf-8")

# === Gen 1: 评估 Stage A 编译出的「手把手公式 + 推导链」初始引擎 ===
if gepa["done_gen"] < 1:
    print("\\n🚀 [Gen 1] 评测 Stage A 可执行公式 + 推导链初版（36 题验证集）...")
    for bg in BATTLEGROUNDS:
        bid = bg["id"]
        g1 = initial_compiled_guide(bid)
        d_idx = [0, 1] if len(stage_a["derivations"].get(bid, [])) >= 2 else [0]
        avg, sp, rows = score_bg(bid, g1, d_idx, VAL_BY_BG[bid], mode="compiled")
        base_avg = gepa["baseline_val"][bid]["avg"]
        gepa["best"][bid] = {"guide": g1, "d_idx": d_idx, "val_avg": avg, "val_spark": sp, "rows": rows, "gen": 1}
        print(f"   Gen1 {bid:16s}: {avg:5.2f} 分 (vs Gen0 {avg - base_avg:+.2f}, spark={sp:4.2f})")
    g1_all = round(sum(v["val_avg"] for v in gepa["best"].values()) / len(BATTLEGROUNDS), 2)
    print(f"📊 Gen 1（Stage A 初始编译引擎）验证集总均分：{g1_all:.2f} 分（vs Gen0 {g1_all - gepa['history'][0]['val_avg']:+.2f}）")
    gepa["done_gen"] = 1
    gepa["history"].append({"gen": 1, "tag": "stage_a_compiled", "val_avg": g1_all})
    EVOLVE_CKPT.write_text(json.dumps(gepa, ensure_ascii=False, indent=2), encoding="utf-8")

# === Gen 2 ~ Gen 4: GEPA 失败反思变异进化（每代专攻最弱的 6 大战局，验证集严格提分才晋级！） ===
for gen in [2, 3, 4]:
    if gepa["done_gen"] >= gen:
        continue
    # 挑当前验证集均分最低（或 spark 最低）的 6 个战局做定向梯度变异进化
    ranked_bgs = sorted(BATTLEGROUNDS, key=lambda b: (gepa["best"][b["id"]]["val_avg"] + 0.5 * gepa["best"][b["id"]]["val_spark"]))
    targets = ranked_bgs[:6]
    print(f"\\n🧬 [Gen {gen}] 定向 GEPA 进化 6 个潜力战局：{[b['id'] for b in targets]}")
    improved = 0
    for bg in targets:
        bid = bg["id"]
        cur = gepa["best"][bid]
        try:
            # 在该战局训练集（5 题）抽 3 题收集真实失败梯度
            tr_sub = TRAIN_BY_BG[bid][(gen - 2) % 3 : (gen - 2) % 3 + 3]
            _, _, tr_rows = score_bg(bid, cur["guide"], cur["d_idx"], tr_sub, mode="compiled")
            d_pool = stage_a["derivations"].get(bid, [])
            d_menu = "\\n".join([f"{i}. [{d.get('track','A')}|] 她「{d.get('her','')}」 -> 拐弯:{d.get('twist_logic','')} -> 「{d.get('final_reply','')}」" for i, d in enumerate(d_pool[:10])])
            fail_txt = "\\n".join([f"- 她「{r.get('text','')}」({r.get('total',0)}分, spark={r.get('spark',0)})\\n  输出: {' / '.join(r.get('scripts',[]))}\\n  败笔: {r.get('flaw','')}" for r in tr_rows])
            m_usr = (
                f"战局：{bid}（{bg['name']}）\\n"
                f"当前教学编译指令（验证集 {cur['val_avg']} 分）：\\n{cur['guide']}\\n\\n"
                f"训练集实测暴露的败笔：\\n{fail_txt}\\n\\n"
                f"可选推导链菜单（请挑出最能克制上述败笔的 2 个编号）：\\n{d_menu}\\n\\n"
                "请生成更具体、更犀利、按步骤教大模型怎么写的新版教学指令 JSON："
            )
            raw_m = llm_call(MUTATOR_SYS, m_usr, temperature=0.45, max_new_tokens=900)
            mp = extract_json(raw_m, expect_array=False)
            if not isinstance(mp, dict) or not mp.get("teaching_guide"):
                continue
            cand_guide = str(mp["teaching_guide"]).strip()[:480]
            raw_idx = mp.get("derivation_indices")
            if not isinstance(raw_idx, list):
                raw_idx = cur["d_idx"]
            cand_d = []
            for x in raw_idx:
                xi = safe_int(x, -1, 0, max(0, len(d_pool) - 1)) if str(x).strip() else -1
                if 0 <= xi < len(d_pool) and xi not in cand_d:
                    cand_d.append(xi)
            cand_d = cand_d[:2] or cur["d_idx"]
            c_avg, c_sp, c_rows = score_bg(bid, cand_guide, cand_d, VAL_BY_BG[bid], mode="compiled")
            delta = round(c_avg - cur["val_avg"], 2)
            if c_avg > cur["val_avg"] or (c_avg == cur["val_avg"] and c_sp > cur["val_spark"]):
                gepa["best"][bid] = {
                    "guide": cand_guide,
                    "d_idx": cand_d,
                    "val_avg": c_avg,
                    "val_spark": c_sp,
                    "rows": c_rows,
                    "gen": gen,
                    "note": str(mp.get("mutation_note", "") or ""),
                }
                improved += 1
                print(f"   ✅ 晋级 {bid:16s}: {cur['val_avg']:.2f} -> {c_avg:.2f} ({delta:+.2f}, spark={c_sp:.2f}) | {mp.get('mutation_note','')}")
            else:
                print(f"   ⏭️ 淘汰 {bid:16s}: 候选 {c_avg:.2f} <= 当前 {cur['val_avg']:.2f}（保持原最优）")
        except Exception as e:
            print(f"   ⚠️ {bid:16s} 变异跳过: {e}")
        if torch.cuda.is_available():
            torch.cuda.empty_cache()
    cur_all = round(sum(v["val_avg"] for v in gepa["best"].values()) / len(BATTLEGROUNDS), 2)
    gepa["done_gen"] = gen
    gepa["history"].append({"gen": gen, "improved_bgs": improved, "val_avg": cur_all})
    EVOLVE_CKPT.write_text(json.dumps(gepa, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"📈 Gen {gen} 结束：本代晋级 {improved}/6 战局 | 36 题验证集总均分：{cur_all:.2f}（较 Gen0 {cur_all - gepa['history'][0]['val_avg']:+.2f}，总耗时 {(time.time()-t0)/60:.1f} min）")`),
  },
  {
    cell_type: "code",
    execution_count: null,
    metadata: { cellView: "form" },
    outputs: [],
    source: toLines(`# @title 6️⃣ 导出编译成品 compiled_prompt_engine_v6.json 到 Drive + 展示进化成绩单 + 提醒立刻断开 GPU
import json
from pathlib import Path

compiled_bgs = {}
for bg in BATTLEGROUNDS:
    bid = bg["id"]
    best = gepa["best"][bid]
    d_pool = stage_a["derivations"].get(bid, [])
    chosen_derivs = [d_pool[i] for i in best["d_idx"] if 0 <= i < len(d_pool)][:2]
    compiled_bgs[bid] = {
        "id": bid,
        "name": bg["name"],
        "stage": bg["stage"],
        "teaching_guide": best["guide"],
        "recipes": stage_a["recipes"].get(bid, []),
        "worked_derivations": chosen_derivs,
        "all_derivations_count": len(d_pool),
        "val_baseline": gepa["baseline_val"][bid]["avg"],
        "val_trained": best["val_avg"],
        "val_delta": round(best["val_avg"] - gepa["baseline_val"][bid]["avg"], 2),
        "winning_gen": best["gen"],
    }

all_derivations = []
for bid, arr in stage_a["derivations"].items():
    all_derivations.extend(arr)

engine_artifact = {
    "schema": "banju-prompt-engine-v6",
    "compiler_model": MODEL_NAME,
    "history": gepa["history"],
    "val_baseline_avg": gepa["history"][0]["val_avg"],
    "val_trained_avg": gepa["history"][-1]["val_avg"],
    "val_lift": round(gepa["history"][-1]["val_avg"] - gepa["history"][0]["val_avg"], 2),
    "battlegrounds": compiled_bgs,
    "total_recipes": sum(len(v) for v in stage_a["recipes"].values()),
    "total_worked_derivations": len(all_derivations),
}

ENGINE_PATH = OUT_DIR / "compiled_prompt_engine_v6.json"
DERIV_PATH = OUT_DIR / "worked_derivations_240.json"
ENGINE_PATH.write_text(json.dumps(engine_artifact, ensure_ascii=False, indent=2), encoding="utf-8")
DERIV_PATH.write_text(json.dumps(all_derivations, ensure_ascii=False, indent=2), encoding="utf-8")

print("============================================================")
print(f"🎉 半句 Prompt OS v6.0 编译型提示词引擎训练完成！")
print(f"   核心引擎成品：{ENGINE_PATH} ({ENGINE_PATH.stat().st_size/1024:.1f} KB)")
print(f"   全量推导链库：{DERIV_PATH} ({len(all_derivations)} 条)")
print(f"   验证集进化曲线：{[(h['gen'], h['val_avg']) for h in gepa['history']]}")
print(f"   总提分：{engine_artifact['val_baseline_avg']:.2f} -> {engine_artifact['val_trained_avg']:.2f} ({engine_artifact['val_lift']:+.2f} 分)")
print("============================================================")
for bid, info in compiled_bgs.items():
    print(f"  [{bid:16s}] {info['val_baseline']:5.2f} -> {info['val_trained']:5.2f} ({info['val_delta']:+5.2f}) | Gen {info['winning_gen']} | 公式 {len(info['recipes'])} 套")

print("\\n⚠️ 重要：请立刻点击顶部菜单 -> 代码执行程序 -> 断开连接并删除运行时，停止扣算力点！")
print("📥 下载 compiled_prompt_engine_v6.json + worked_derivations_240.json 回来后，我立刻接入 Cloudflare Worker 并跑 16 题真机 A/B 验收！")`),
  },
];

const notebook = {
  nbformat: 4,
  nbformat_minor: 5,
  metadata: {
    colab: {
      provenance: [],
      gpuType: "A100",
    },
    kernelspec: {
      display_name: "Python 3",
      name: "python3",
    },
    language_info: {
      name: "python",
    },
    accelerator: "GPU",
  },
  cells,
};

fs.writeFileSync(OUT_NB, JSON.stringify(notebook, null, 2) + "\n", "utf8");
const kb = (fs.statSync(OUT_NB).size / 1024).toFixed(1);
console.log(`\n✅ 已生成单文件自包含提示词引擎训练 Notebook: ${OUT_NB} (${kb} KB)`);
