#!/usr/bin/env node
/**
 * 半句 Prompt OS · Stage 2 Mega-600 离线蒸馏包生成器
 *
 * 产出：
 *   1. `finetune/distill_scenarios_600.json`：15 大细分战局 × 40 题 = 600 个全新零隐私微信实战考题
 *      - 与 `distill_scenarios_240.json`（240 题）严格 bigram Jaccard < 0.45 零重合
 *      - 与 `eval/prompt_evolve.mjs`（16 题金标）严格零重合
 *   2. `finetune/Banju_Colab_Distill_Mega600.ipynb`：单文件自包含 Colab Pro Notebook
 *      - 600 题全部 gzip+base64 内嵌于 Cell 2（私有仓库 0 依赖，用户仅需手动上传这 1 个文件！）
 *      - 直载 Google Drive `MyDrive/banju-finetune/out-qwen35-9b-v2` 教师权重
 *      - 每 20 题自动断点保存至 `MyDrive/banju-finetune/distill-v2/distilled_mikey_gold_600.checkpoint.jsonl`
 *      - 完成后导出 `MyDrive/banju-finetune/distill-v2/distilled_mikey_gold_600.json`
 *
 * 用法：
 *   $env:TEST_DS_KEY = '...'
 *   node tools/build_mega600_pack.mjs
 *   node tools/build_mega600_pack.mjs --notebook-only
 */
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const URL_DS = "https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions";
const DS_KEY = process.env.TEST_DS_KEY || process.env.DASHSCOPE_API_KEY || "";
const NOTEBOOK_ONLY = process.argv.includes("--notebook-only");
const TOPUP = process.argv.includes("--topup");

if (!DS_KEY && !NOTEBOOK_ONLY) {
  console.error("缺少 TEST_DS_KEY / DASHSCOPE_API_KEY 环境变量");
  process.exit(1);
}

const HAN_RE = /[\u4e00-\u9fff]/g;
const PRIVACY_OR_BAD_RE = /(强行|骗进|灌醉|下药|转钱|骗财|骗色|自杀|跳楼|未成年|1[3-9]\d{9}|wxid_|@gmail|@qq)/;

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

const BATTLEGROUNDS = [
  { id: "SHIT_TEST_PLAYER", stage: "online", tone: "default", count: 40, desc: "海王废测/质疑你话术套路/测你诚意/调侃你很会哄女生/反向考验框架" },
  { id: "PARTNER_DEFENSE", stage: "online", tone: "aggressive", count: 40, desc: "有对象亮牌/说刚分手不想谈/说自己很慢热/提闺蜜把关/高防备试探" },
  { id: "VALUE_FLEX_EX", stage: "online", tone: "aggressive", count: 40, desc: "抬价试探/晒高价消费餐厅/提追求者或前任条件/物质暗示/比拼品味" },
  { id: "PRIVATE_ASD_DEEP", stage: "td", tone: "aggressive", count: 40, desc: "私密转场矜持叠甲/去家里看电影喝酒犹豫/怕进展太快/面子上推拉" },
  { id: "LATE_NIGHT_SPARK", stage: "td", tone: "aggressive", count: 40, desc: "深夜微醺升温/睡不着无聊/约会后半场不想散场/高张力暧昧窗口" },
  { id: "PLAYFUL_BLAME_JEALOUS", stage: "conflict", tone: "default", count: 40, desc: "吃醋查岗朋友圈异性/怪你晚回/语义反话「行吧你忙你的」/小委屈求哄" },
  { id: "CONFLICT_DEESCALATE", stage: "conflict", tone: "default", count: 40, desc: "吵架后僵持/嫌你说话太直/误会小摩擦/情绪抗议降火/冷战破冰台阶" },
  { id: "COLD_RECOVER_REVIVE", stage: "recover", tone: "default", count: 40, desc: "热聊突冷单字敷衍/已读慢回/断联3到14天她冒泡或重启破冰/冷淡回暖" },
  { id: "SOFT_EXCUSE_PIVOT", stage: "close", tone: "default", count: 40, desc: "软推脱改天再约/说最近好忙加班累/临时改期/带闺蜜挡箭牌/二次转圜" },
  { id: "DATE_CLOSE_LOCK", stage: "close", tone: "direct", count: 40, desc: "释放周末或下班空闲窗口/约饭咖啡看展定局/约会前确认细节/顺势锁定时间地点" },
  { id: "LONGTERM_SPARK", stage: "longterm", tone: "default", count: 40, desc: "确定关系或热恋后平淡期/嫌你变冷淡没新鲜感/日常小作闹/长期框架保鲜" },
  { id: "VULNERABLE_WARM", stage: "connect", tone: "default", count: 40, desc: "深夜焦虑/职场受挫/生病痛经胃疼/考证面试挂了/真实委屈需要温暖熟人陪伴（零说教）" },
  { id: "FIRST_OPEN_HOOK", stage: "approach", tone: "default", count: 40, desc: "刚通过微信开场/朋友圈评论后私聊首句/线下搭讪或活动认识后第一句破冰" },
  { id: "SELF_DISCLOSE_SWITCH", stage: "connect", tone: "default", count: 40, desc: "她反问你个人生活爱好性格/吐槽你老问她不说自己/聊我换拍自然展露高价值画面" },
  { id: "DAILY_BANTER_HOOK", stage: "online", tone: "default", count: 40, desc: "真实烟火气日常切片（点外卖翻车/通勤奇遇/宠物/剪头发/打卡咖啡/追剧吐槽）制造推拉笑点" },
];

const sc240Path = path.join(ROOT, "finetune/distill_scenarios_240.json");
const sc600Path = path.join(ROOT, "finetune/distill_scenarios_600.json");
const nb240Path = path.join(ROOT, "finetune/Banju_Colab_Distill_PromptOS.ipynb");
const nb600Path = path.join(ROOT, "finetune/Banju_Colab_Distill_Mega600.ipynb");

async function genChunk(bg, batchIdx, wantCount, avoidSamples) {
  const sys = `你是顶级中文社交场景设计师。请为「半句」微信实战语料库编写 ${wantCount} 个**极度真实、生活化、互不雷同**的女生微信发言考题。
要求：
1. 每题必须是当代年轻女生在微信上真实会发出的口语（6–28字为主，允许带 0–2 句简短前文 ctx 让语境鲜活）；
2. 严禁出现真实人名、手机号、微信号或隐私信息；严禁违法危险内容；
3. ${wantCount} 题之间的生活道具、场景切入点、用词必须高度多样化，绝不套公式；
4. goal 用 14–28 字点明本轮高框架活人 Mikey 写手目标与避坑。

严格只输出 JSON 数组，共 ${wantCount} 项：
[{"ctx":["我：..."],"text":"女生发来的真实微信原文","goal":"14-28字本轮实战目标与避坑"}]`;

  const avoidHint = avoidSamples.length
    ? `\n避免与以下已有题目撞题材：${avoidSamples.slice(0, 12).join(" / ")}`
    : "";
  const usr = `战局类型：${bg.id}（阶段：${bg.stage}，建议档位：${bg.tone}）
题材范围：${bg.desc}
这是该战局的第 ${batchIdx + 1} 批（请刻意换全新的生活切面、地点、情绪层次与句式！）。${avoidHint}
请直接输出 ${wantCount} 题 JSON 数组：`;

  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch(URL_DS, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: "Bearer " + DS_KEY },
        body: JSON.stringify({
          model: "qwen3.7-plus",
          temperature: 0.85,
          max_tokens: 3400,
          enable_thinking: false,
          messages: [
            { role: "system", content: sys },
            { role: "user", content: usr },
          ],
        }),
        signal: AbortSignal.timeout(60000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const j = await res.json();
      const raw = String(j.choices?.[0]?.message?.content || "").trim();
      const s = raw.indexOf("[");
      const e = raw.lastIndexOf("]");
      if (s < 0 || e <= s) throw new Error("No JSON array");
      const arr = JSON.parse(raw.slice(s, e + 1));
      if (Array.isArray(arr)) return arr;
    } catch (err) {
      if (attempt === 2) {
        console.error(`Chunk failed (${bg.id}#${batchIdx}):`, err.message);
        return [];
      }
      await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
    }
  }
  return [];
}

let scenarios = [];
if (NOTEBOOK_ONLY && fs.existsSync(sc600Path)) {
  scenarios = JSON.parse(fs.readFileSync(sc600Path, "utf8"));
  console.log(`复用已有 600 题集: ${sc600Path} (${scenarios.length} 题)`);
} else {
  const sc240 = JSON.parse(fs.readFileSync(sc240Path, "utf8"));
  const existing600 = TOPUP && fs.existsSync(sc600Path) ? JSON.parse(fs.readFileSync(sc600Path, "utf8")) : [];
  const existingByBg = new Map(BATTLEGROUNDS.map((b) => [b.id, []]));
  for (const x of existing600) {
    if (existingByBg.has(x.battleground)) existingByBg.get(x.battleground).push(x);
  }
  const bannedBgs = [
    ...EVAL_16_TEXTS.map((t) => bigrams(t)),
    ...sc240.map((x) => bigrams(x.text || "")),
    ...existing600.map((x) => bigrams(x.text || "")),
  ];
  const seenTexts = new Set([
    ...EVAL_16_TEXTS,
    ...sc240.map((x) => String(x.text || "").trim()),
    ...existing600.map((x) => String(x.text || "").trim()),
  ]);

  console.log(`开始并行生成 15 大战局 × 40 题 = 600 个全新零重合考题（已载入 ${bannedBgs.length} 条防重基线，topup=${TOPUP}，已有 ${existing600.length} 题）...`);

  const allPicked = [];
  const jobs = [];
  for (const bg of BATTLEGROUNDS) {
    const have = existingByBg.get(bg.id).length;
    const need = bg.count - have;
    if (need <= 0) continue;
    if (need <= 22) {
      jobs.push({ bg, batchIdx: 3, want: Math.min(28, need + 8) });
    } else {
      const half = Math.ceil(need / 2) + 4;
      jobs.push({ bg, batchIdx: 0, want: half });
      jobs.push({ bg, batchIdx: 1, want: half });
    }
  }
  const rawByBg = new Map(BATTLEGROUNDS.map((b) => [b.id, []]));
  const CONC = 3;
  for (let i = 0; i < jobs.length; i += CONC) {
    const slice = jobs.slice(i, i + CONC);
    const outs = await Promise.all(
      slice.map((job) => {
        const prevSample = [
          ...sc240.filter((x) => x.stage === job.bg.stage).slice(0, 6).map((x) => x.text),
          ...existingByBg.get(job.bg.id).slice(-6).map((x) => x.text),
        ];
        return genChunk(job.bg, job.batchIdx, job.want, prevSample);
      }),
    );
    slice.forEach((job, idx) => {
      rawByBg.get(job.bg.id).push(...outs[idx]);
    });
    console.log(`  生成进度: ${Math.min(i + CONC, jobs.length)}/${jobs.length} 批`);
  }

  for (const bg of BATTLEGROUNDS) {
    const bucket = [...existingByBg.get(bg.id)];
    const cands = rawByBg.get(bg.id) || [];
    for (const item of cands) {
      if (bucket.length >= bg.count) break;
      const text = String(item?.text || "").trim().replace(/^她[：:]\s*/, "");
      const goal = String(item?.goal || "").trim().slice(0, 44);
      const ctx = Array.isArray(item?.ctx)
        ? item.ctx.map((l) => String(l || "").trim()).filter((l) => /^(她|我)[：:]/.test(l)).slice(0, 2)
        : [];
      if ([...text].length < 4 || [...text].length > 36 || !goal) continue;
      if (PRIVACY_OR_BAD_RE.test(`${text} ${ctx.join(" ")}`)) continue;
      if (seenTexts.has(text)) continue;
      const b = bigrams(text);
      if (b.size >= 3 && bannedBgs.some((old) => jaccard(b, old) >= 0.45)) continue;
      seenTexts.add(text);
      bannedBgs.push(b);
      bucket.push({ battleground: bg.id, stage: bg.stage, tone: bg.tone, ctx, text, goal });
    }
    // 若去重后略不足 40 题，立即补 1 小批凑足 40 题
    if (bucket.length < bg.count) {
      const need = bg.count - bucket.length;
      const extra = await genChunk(bg, 2, need + 8, bucket.slice(-10).map((x) => x.text));
      for (const item of extra) {
        if (bucket.length >= bg.count) break;
        const text = String(item?.text || "").trim().replace(/^她[：:]\s*/, "");
        const goal = String(item?.goal || "").trim().slice(0, 44);
        const ctx = Array.isArray(item?.ctx)
          ? item.ctx.map((l) => String(l || "").trim()).filter((l) => /^(她|我)[：:]/.test(l)).slice(0, 2)
          : [];
        if ([...text].length < 4 || [...text].length > 36 || !goal) continue;
        if (PRIVACY_OR_BAD_RE.test(`${text} ${ctx.join(" ")}`)) continue;
        if (seenTexts.has(text)) continue;
        const b = bigrams(text);
        if (b.size >= 3 && bannedBgs.some((old) => jaccard(b, old) >= 0.45)) continue;
        seenTexts.add(text);
        bannedBgs.push(b);
        bucket.push({ battleground: bg.id, stage: bg.stage, tone: bg.tone, ctx, text, goal });
      }
    }
    allPicked.push(...bucket);
    console.log(`  [${bg.id.padEnd(22)}] (${bg.stage.padEnd(8)}) 实收: ${bucket.length}/${bg.count}`);
  }

  scenarios = allPicked.map((x, idx) => ({
    ...x,
    id: `M${String(idx + 1).padStart(3, "0")}`,
  }));
  fs.writeFileSync(sc600Path, JSON.stringify(scenarios, null, 2) + "\n", "utf8");
  console.log(`\n✅ 已写入全新 600 题考题集: ${sc600Path} (共 ${scenarios.length} 题，与 240 题 & 16 金标严格 0 重合)`);
}

// ---------- 生成单文件自包含 Colab Pro Notebook（内嵌 gzip+base64 全部 600 题） ----------
const nbTpl = JSON.parse(fs.readFileSync(nb240Path, "utf8"));
const b64 = zlib.gzipSync(Buffer.from(JSON.stringify(scenarios), "utf8"), { level: 9 }).toString("base64");
const wrappedB64 = b64.match(/.{1,120}/g).join("\n");

const toLines = (str) => {
  const arr = str.split("\n");
  return arr.map((l, i) => (i < arr.length - 1 ? l + "\n" : l));
};

// Cell 0: Markdown header
nbTpl.cells[0].source = toLines(
  `# 半句 Prompt OS · Colab Pro Mega-600 离线蒸馏工坊（v2.0）

> **零常驻 GPU 服务器费用**：直接复用你已备份在 Google Drive 的微调教师模型 \`MyDrive/banju-finetune/out-qwen35-9b-v2\`（\`Qwen3.5-9B v2\` SFT + DPO），对 **15 大细分战局 × 40 题 = ${scenarios.length} 个全新零重合微信实战场景** 批量产出双温度三轨话术（约 **3,600 条**活人 Mikey 候选），每 20 题自动断点保存至 Drive，彻底把云端 \`banju-pairs\` 推上 **3,000+ 高纯度黄金对答**！
>
> **操作极简（单文件自包含）**：全量 ${scenarios.length} 题已内嵌在本 Notebook 内，无需上传任何第二个文件。
> 1. 右上角 **更改运行时类型 → L4 GPU（约 40 分钟）或 A100 GPU（约 20 分钟）**；
> 2. 点击顶部 **代码执行程序 → 全部运行**（弹窗允许挂载 Google Drive）；
> 3. 跑完后下载 Drive 里的 \`MyDrive/banju-finetune/distill-v2/distilled_mikey_gold_600.json\`，并立刻 **断开连接并删除运行时** 停止扣算力点！`,
);

// Cell 1: Keep GPU & Drive mount check, point OUT_DIR to distill-v2
const c1 = nbTpl.cells[1].source.join("").replace(/distill-v1/g, "distill-v2");
nbTpl.cells[1].source = toLines(c1);

// Cell 2: Unsloth install + decode embedded 600 scenarios
nbTpl.cells[2].source = toLines(`# @title 2️⃣ 安装 Unsloth 极速推理依赖 + 解压内置 ${scenarios.length} 题全新战局考题
!pip install -q --no-deps bitsandbytes accelerate xformers peft trl
!pip install -q "unsloth[colab-new] @ git+https://github.com/unslothai/unsloth.git"

import base64, gzip, json
from pathlib import Path

SCENARIO_B64_GZ = """
${wrappedB64}
""".strip()

raw_json = gzip.decompress(base64.b64decode("".join(SCENARIO_B64_GZ.split()))).decode("utf-8")
scenarios = json.loads(raw_json)
SCENARIO_PATH = Path("/content/distill_scenarios_600.json")
SCENARIO_PATH.write_text(json.dumps(scenarios, ensure_ascii=False, indent=2), encoding="utf-8")

from collections import Counter
print(f"✅ 已解压内置全新 Mega 考题：{len(scenarios)} 题 -> {SCENARIO_PATH}")
print("阶段分布：", dict(Counter(x["stage"] for x in scenarios)))
print("战局分布：", dict(Counter(x["battleground"] for x in scenarios)))
`);

// Cell 4: Update filenames, 20-item checkpoint, progress reporting
let c4 = nbTpl.cells[4].source.join("");
c4 = c4
  .replace(/批量蒸馏 240 个实战场景（双温度采样 \+ 每 15 题自动断点保存至 Drive）/g, `批量蒸馏 ${scenarios.length} 个全新实战场景（双温度采样 + 每 20 题自动断点保存至 Drive）`)
  .replace(/distill_scenarios_240\.json/g, "distill_scenarios_600.json")
  .replace(/distill-v1/g, "distill-v2")
  .replace(/distilled_mikey_gold_240/g, "distilled_mikey_gold_600")
  .replace(/% 15 == 0/g, "% 20 == 0");
nbTpl.cells[4].source = toLines(c4);

// Cell 5: Update output filename
let c5 = nbTpl.cells[5].source.join("");
c5 = c5
  .replace(/distill-v1/g, "distill-v2")
  .replace(/distilled_mikey_gold_240/g, "distilled_mikey_gold_600")
  .replace(/240/g, String(scenarios.length));
nbTpl.cells[5].source = toLines(c5);

fs.writeFileSync(nb600Path, JSON.stringify(nbTpl, null, 2) + "\n", "utf8");
const kb = (fs.statSync(nb600Path).size / 1024).toFixed(1);
console.log(`✅ 已生成单文件自包含 Colab Notebook: ${nb600Path} (${kb} KB)`);
