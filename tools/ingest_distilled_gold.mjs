/**
 * 半句 Prompt OS · Stage 2 离线蒸馏成品本地一键质检与入库脚本
 *
 * 工作流：
 *   1. 读取 Colab Pro 跑出的 `distilled_mikey_gold_240.json`（由专属微调教师 Qwen3.5-9B v2 产出）；
 *   2. 先走本地零成本 Prompt OS 反套路 / 长度 / 去重硬筛（淘汰任何残留 Slop 与已有 mikey_pairs.json 重复句）；
 *   3. 用独立裁判（DashScope qwen3.7-plus）逐题盲评 0–100 分，自动挑出每题最像活人的黄金 3 轨；
 *   4. 产出两份可直接回灌的资产：
 *      - `data/distill/distilled_gold_pairs.json`（>= minScore 的高纯度 Mikey 对答，兼容 banju-pairs schema，随时可向量化入云端）
 *      - `data/distill/distilled_promptos_report.md`（12 战局最佳范例 + 烂改好对照 + 新发现避坑模式，直接反哺 worker/src/promptOS.ts）
 *
 * 用法：
 *   # 1) 零成本本地结构与反套路体检（不调 API）
 *   node tools/ingest_distilled_gold.mjs --in finetune/distilled_mikey_gold_240.json --dry-run
 *
 *   # 2) 独立裁判精筛并生成黄金入库包
 *   $env:TEST_DS_KEY = '...'
 *   node tools/ingest_distilled_gold.mjs --in finetune/distilled_mikey_gold_240.json --min-score 80
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const URL_DS = "https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions";

const args = process.argv.slice(2);
const argOf = (flag, def = "") => {
  const idx = args.indexOf(flag);
  return idx >= 0 && args[idx + 1] ? args[idx + 1] : def;
};
const hasFlag = (flag) => args.includes(flag);

const IN_PATH = resolve(ROOT, argOf("--in", "finetune/distilled_mikey_gold_240.json"));
const OUT_PAIRS = resolve(ROOT, argOf("--out-pairs", "data/distill/distilled_gold_pairs.json"));
const OUT_REPORT = resolve(ROOT, argOf("--out-report", "data/distill/distilled_promptos_report.md"));
const JUDGE_MODEL = argOf("--judge", "qwen3.7-plus");
const MIN_SCORE = Number(argOf("--min-score", "80")) || 80;
const CONCURRENCY = Math.max(1, Math.min(8, Number(argOf("--concurrency", "4")) || 4));
const LIMIT = Math.max(0, Number(argOf("--limit", "0")) || 0);
const DRY_RUN = hasFlag("--dry-run");
const VIA_RELAY_FREE = hasFlag("--via-relay-free");
const KEY = process.env.TEST_DS_KEY || process.env.DASHSCOPE_API_KEY || "";
const RELAY_URL = "https://banju-relay.example.workers.dev/api/relay";
let DEMO_KEY = process.env.TEST_SEARCH_KEY || process.env.SEARCH_KEY || "";
if (VIA_RELAY_FREE && !DEMO_KEY) {
  try {
    const secTxt = await readFile(resolve(ROOT, "deploy/SECRETS.local.md"), "utf8");
    const m = secTxt.match(/SEARCH_KEY[^\n]*\r?\n+[\s`*>|-]*([A-Za-z0-9_\-]{16,})/);
    if (m) DEMO_KEY = m[1].trim();
  } catch {}
}

const SLOP_RE =
  /(喝点温水|多喝热水|早点休息|身体在报警|胖瘦先不评价|先当.{0,4}朋友|不耽误交朋友|先聊着|真到那天再说|改天你定|我配合|挑人才是|当撒娇收了|情绪价值拉满|狠狠共情|深呼吸|替你受罪|我点评一下|先不急着高兴|高兴先存着|你是[ieIE]人吧|嗯得这么|拍张照给你看|找个平价的|下次我陪你买)/u;

const TRACK_ANGLE = {
  A: "抓词推拉",
  B: "高框架平视",
  C: "顺势主导推进",
};

const norm = (s) => String(s || "").replace(/[\s\p{P}\p{S}]/gu, "").toLowerCase();

function extractCandidates(item) {
  const rawList = [];
  if (Array.isArray(item.clean_candidates) && item.clean_candidates.length) {
    for (const c of item.clean_candidates) {
      if (c && c.text) rawList.push({ track: String(c.track || "A").toUpperCase(), text: String(c.text).trim(), mind: String(c.mind || "").trim() });
    }
  } else {
    for (const key of ["pass_t072", "pass_t088"]) {
      const p = item[key];
      if (!p || typeof p !== "object") continue;
      for (const tr of ["A", "B", "C"]) {
        const txt = String(p[tr] || "").trim();
        if (txt) rawList.push({ track: tr, text: txt, mind: String(p.mind || "").trim() });
      }
    }
  }
  const seen = new Set();
  const clean = [];
  for (const c of rawList) {
    const text = c.text.replace(/^[「『"']+|[」』"']+$/g, "").replace(/[。．.]+$/u, "").trim();
    const coreLen = [...norm(text)].length;
    if (coreLen < 3 || coreLen > 24) continue;
    if (SLOP_RE.test(text)) continue;
    const key = norm(text);
    if (seen.has(key)) continue;
    seen.add(key);
    clean.push({ ...c, text });
  }
  return clean;
}

async function judgeItem(item, cands) {
  const sys = `你是极其挑剔的中文社交与微信恋爱话术独立盲测评委（半句 Prompt OS 标准）。
你会看到一个真实微信场景及专属微调教师模型产出的多条候选短句。
请完成两件事：
1. 从候选里挑出最好的 1–3 条（必须是真人口语、6–20字、绝无客服说教/油腻霸总/低位妥协/审题点评，且互相角度不重复）；
2. 对挑出的最佳组合按 0–100 严格打分（普通水平 68–75，真正像现实里松弛幽默的 Mikey 活人神回复给 82–94）；
3. 挑出 1 条最差的反例（如果全部都很好可留空），用于 Prompt OS「烂改好」对照。

严格只输出单行合法 JSON（不要 Markdown 代码块）：
{"score":84,"best":[{"text":"原样复制最佳候选1","track":"A|B|C","tactic":"8字内手法标签"}],"worst":"原样复制最差候选或空串","flaw":"14字内主要短板或无","highlight":"14字内最出彩的活人语感点"}`;

  const user = [
    `战局：${item.battleground}（阶段：${item.stage || "online"}，档位：${item.tone || "default"}）`,
    item.ctx?.length ? `上文：\n${item.ctx.join("\n")}` : "",
    `她刚发：${item.text}`,
    item.goal ? `实战目标：${item.goal}` : "",
    `候选列表：\n${cands.map((c, i) => `${i + 1}. [${c.track}] ${c.text}`).join("\n")}`,
  ].filter(Boolean).join("\n\n");

  for (let attempt = 0; attempt < 2; attempt++) {
    const res = VIA_RELAY_FREE
      ? await fetch(RELAY_URL, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-relay-target": "hosted",
            "x-banju-demo-key": DEMO_KEY,
            "x-banju-tier": "free_batch",
            "x-banju-round": `distill-judge-${item.id}-${attempt}`,
          },
          body: JSON.stringify({
            temperature: 0.1,
            max_tokens: 380,
            enable_thinking: false,
            messages: [
              { role: "system", content: sys },
              { role: "user", content: user },
            ],
          }),
        })
      : await fetch(URL_DS, {
          method: "POST",
          headers: { "content-type": "application/json", authorization: "Bearer " + KEY },
          body: JSON.stringify({
            model: JUDGE_MODEL,
            temperature: 0.1,
            max_tokens: 340,
            enable_thinking: false,
            messages: [
              { role: "system", content: sys },
              { role: "user", content: user },
            ],
          }),
        });
    if (res.status === 429 && attempt === 0) {
      await new Promise((r) => setTimeout(r, 2000));
      continue;
    }
    const j = await res.json().catch(() => null);
    const raw = String(j?.choices?.[0]?.message?.content || "").trim();
    const m = raw.match(/\{[\s\S]*\}/);
    if (!m) return { score: 0, best: [], worst: "", flaw: "裁判解析失败", highlight: "" };
    try {
      const parsed = JSON.parse(m[0]);
      const validSet = new Map(cands.map((c) => [norm(c.text), c]));
      const best = (Array.isArray(parsed.best) ? parsed.best : [])
        .map((b) => {
          const hit = validSet.get(norm(b?.text));
          if (!hit) return null;
          return {
            text: hit.text,
            track: ["A", "B", "C"].includes(String(b?.track || "").toUpperCase()) ? String(b.track).toUpperCase() : hit.track,
            tactic: String(b?.tactic || "").trim().slice(0, 18) || TRACK_ANGLE[hit.track] || "活人接招",
          };
        })
        .filter(Boolean)
        .slice(0, 3);
      return {
        score: Math.max(0, Math.min(100, Number(parsed.score) || 0)),
        best,
        worst: String(parsed.worst || "").trim(),
        flaw: String(parsed.flaw || "").trim(),
        highlight: String(parsed.highlight || "").trim(),
      };
    } catch {
      return { score: 0, best: [], worst: "", flaw: "裁判JSON异常", highlight: "" };
    }
  }
  return { score: 0, best: [], worst: "", flaw: "请求限流", highlight: "" };
}

async function main() {
  if (!existsSync(IN_PATH)) {
    console.error(`❌ 未找到蒸馏输入文件: ${IN_PATH}`);
    console.error("请先在 Colab Pro 运行 finetune/Banju_Colab_Distill_PromptOS.ipynb，下载 distilled_mikey_gold_240.json 后再执行本脚本。");
    process.exit(1);
  }

  const raw = JSON.parse(await readFile(IN_PATH, "utf8"));
  const allItems = Array.isArray(raw) ? raw : Array.isArray(raw.items) ? raw.items : [];
  const items = LIMIT > 0 ? allItems.slice(0, LIMIT) : allItems;
  if (!items.length) {
    console.error("❌ 输入文件里没有 items 数据");
    process.exit(1);
  }

  // 读取现有 mikey_pairs.json 用于严格去重
  const existingKeys = new Set();
  const existingPairsPath = resolve(ROOT, "data/distill/mikey_pairs.json");
  if (existsSync(existingPairsPath)) {
    try {
      const ex = JSON.parse(await readFile(existingPairsPath, "utf8"));
      const arr = Array.isArray(ex) ? ex : Array.isArray(ex.items) ? ex.items : Array.isArray(ex.pairs) ? ex.pairs : [];
      for (const p of arr) {
        if (p?.her && p?.reply) existingKeys.add(`${norm(p.her)}||${norm(p.reply)}`);
      }
    } catch {
      /* 忽略旧文件解析异常 */
    }
  }

  console.log(`=== 半句离线蒸馏入库质检 (${items.length} 题 | 已有对答去重池 ${existingKeys.size} 条) ===`);

  const prepared = items.map((item) => ({ item, cands: extractCandidates(item) }));
  const totalClean = prepared.reduce((acc, x) => acc + x.cands.length, 0);
  const byBg = {};
  for (const { item, cands } of prepared) {
    byBg[item.battleground] = (byBg[item.battleground] || 0) + cands.length;
  }
  console.log(`本地反套路+长度净化后剩余候选: ${totalClean} 条 (均 ${(totalClean / items.length).toFixed(1)} 条/题)`);
  console.log("各战局候选数:", byBg);

  if (DRY_RUN) {
    console.log("✅ --dry-run 本地结构与反套路体检完成（未消耗 API）。");
    return;
  }
  if (!KEY && !VIA_RELAY_FREE) {
    console.error("❌ 非 --dry-run 模式需要设置 TEST_DS_KEY / DASHSCOPE_API_KEY，或传 --via-relay-free。");
    process.exit(1);
  }
  if (VIA_RELAY_FREE && !DEMO_KEY) {
    console.error("❌ --via-relay-free 需要 SEARCH_KEY。");
    process.exit(1);
  }

  const judged = [];
  for (let i = 0; i < prepared.length; i += CONCURRENCY) {
    const batch = prepared.slice(i, i + CONCURRENCY);
    const res = await Promise.all(
      batch.map(async ({ item, cands }) => {
        if (!cands.length) {
          return { item, eval: { score: 0, best: [], worst: "", flaw: "无可用候选", highlight: "" } };
        }
        const ev = await judgeItem(item, cands);
        return { item, eval: ev };
      }),
    );
    judged.push(...res);
    const doneCount = judged.length;
    if (doneCount % 20 === 0 || doneCount === prepared.length) {
      const avg = (judged.reduce((s, r) => s + r.eval.score, 0) / doneCount).toFixed(1);
      const passed = judged.filter((r) => r.eval.score >= MIN_SCORE).length;
      console.log(`  [${doneCount}/${prepared.length}] 当前均分 ${avg} | >=${MIN_SCORE} 分达标 ${passed} 题`);
    }
  }

  const goldPairs = [];
  const addedKeys = new Set();
  const contrastsByBg = {};
  const topByBg = {};

  for (const { item, eval: ev } of judged) {
    if (ev.score < MIN_SCORE || !ev.best.length) continue;
    const bg = item.battleground || "DAILY_FLIRT";
    (topByBg[bg] ||= []).push({ item, ev });
    if (ev.worst && ev.best[0]?.text && norm(ev.worst) !== norm(ev.best[0].text)) {
      (contrastsByBg[bg] ||= []).push({ her: item.text, bad: ev.worst, good: ev.best[0].text, score: ev.score });
    }
    for (const b of ev.best) {
      const k = `${norm(item.text)}||${norm(b.text)}`;
      if (existingKeys.has(k) || addedKeys.has(k)) continue;
      addedKeys.add(k);
      goldPairs.push({
        id: `MD-${item.id}-${b.track}`,
        her: item.text,
        ...(item.ctx?.length ? { ctx: item.ctx } : {}),
        reply: b.text,
        angle: TRACK_ANGLE[b.track] || "活人接招",
        tactic: b.tactic,
        stage: item.stage || "online",
        battleground: bg,
        score: ev.score,
        src: "mikey",
        origin: "qwen35-9b-v2-distill",
      });
    }
  }

  await mkdir(dirname(OUT_PAIRS), { recursive: true });
  await writeFile(OUT_PAIRS, JSON.stringify(goldPairs, null, 2) + "\n", "utf8");

  const avgScore = (judged.reduce((s, r) => s + r.eval.score, 0) / Math.max(1, judged.length)).toFixed(2);
  const passCount = judged.filter((r) => r.eval.score >= MIN_SCORE).length;

  const md = [
    `# 半句 Prompt OS · 离线蒸馏黄金入库报告`,
    "",
    `- **来源模型**：\`banju-qwen35-9b-v2\`（Colab Pro 离线蒸馏）`,
    `- **独立裁判**：\`${JUDGE_MODEL}\``,
    `- **评测总数**：${judged.length} 题 | **全局均分**：**${avgScore}** | **>= ${MIN_SCORE} 分达标**：**${passCount} 题**`,
    `- **新增不重复黄金对答**：**${goldPairs.length} 条** → 已写入 \`data/distill/distilled_gold_pairs.json\``,
    "",
    "---",
    "",
    "## 各战局 Top 3 黄金活人范例（可直接回灌 `worker/src/promptOS.ts`）",
    "",
  ];

  for (const [bg, rows] of Object.entries(topByBg)) {
    rows.sort((a, b) => b.ev.score - a.ev.score);
    md.push(`### ${bg}（达标 ${rows.length} 题）`);
    for (const r of rows.slice(0, 3)) {
      md.push(`- **[${r.item.id} · ${r.ev.score}分]** 她：「${r.item.text}」`);
      for (const b of r.ev.best) {
        md.push(`  - \`${b.track}|\` ${b.text}（${b.tactic}）`);
      }
      if (r.ev.highlight) md.push(`  - *亮点*：${r.ev.highlight}`);
    }
    const cList = (contrastsByBg[bg] || []).sort((a, b) => b.score - a.score).slice(0, 2);
    if (cList.length) {
      md.push(`- **烂改好对照**：`);
      for (const c of cList) {
        md.push(`  - 烂：「${c.bad}」 → 好：「${c.good}」`);
      }
    }
    md.push("");
  }

  await writeFile(OUT_REPORT, md.join("\n") + "\n", "utf8");
  console.log(`\n🎉 质检入库完成！`);
  console.log(`   黄金对答 (${goldPairs.length} 条): ${OUT_PAIRS}`);
  console.log(`   精华报告: ${OUT_REPORT}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
