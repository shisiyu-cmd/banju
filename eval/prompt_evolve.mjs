/**
 * 半句 · 自动化 Prompt 进化与独立裁判评测引擎（DSPy / TextGrad 思路）
 *
 * 原理：
 *   1. 用当前构建的 worker/dist/worker.js + 生产主力模型（deepseek-v4.1-flash）跑 16 维全覆盖实战金标；
 *   2. 用独立裁判模型（qwen3.7-plus，避免自评偏差）逐题按 5 个硬核维度（自然度 / 情绪张力 / 高框架分寸 / 贴合上下文 / 三轨区分度）打 0–100 分；
 *   3. 自动汇总低分样本，生成 TextGrad 级文本梯度诊断（精确指出高频败笔词、掉分场景和可直接落地的 Prompt/闸门改进建议）；
 *   4. 保存每轮 JSON 报告至 eval/runs/evolve-<tag>.json，支持 --compare <prev.json> 输出逐题前后分数对比。
 *
 * 用法：
 *   $env:TEST_DS_KEY = '...'
 *   node eval/prompt_evolve.mjs --tag round0
 *   node eval/prompt_evolve.mjs --tag round1 --compare eval/runs/evolve-round0.json
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { default as worker } from "../worker/dist/worker.js";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const URL_DS = "https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions";
const URL_MS = "https://api-inference.modelscope.cn/v1/chat/completions";
const KEY = process.env.TEST_DS_KEY || process.env.DASHSCOPE_API_KEY || "";
const MS_KEY = process.env.TEST_MS_KEY || process.env.MODELSCOPE_API_KEY || "";
if (!KEY) {
  console.error("缺少 TEST_DS_KEY / DASHSCOPE_API_KEY 环境变量");
  process.exit(1);
}

const args = process.argv.slice(2);
const argOf = (flag, def = "") => {
  const idx = args.indexOf(flag);
  return idx >= 0 && args[idx + 1] ? args[idx + 1] : def;
};
const TAG = argOf("--tag", `r${Date.now()}`);
const COMPARE_PATH = argOf("--compare", "");
const GEN_PROVIDER = argOf("--gen-provider", "dashscope").toLowerCase();
const GEN_MODEL = argOf("--gen", "deepseek-v4.1-flash");
const ALT_MODEL = argOf("--alt", "qwen3.7-plus");
const JUDGE_MODEL = argOf("--judge", "qwen3.7-plus");
const PROD_HETERO = args.includes("--prod-hetero");
const LIVE_RAG = args.includes("--live-rag");
const CONCURRENCY = Math.max(1, Number(argOf("--concurrency", GEN_PROVIDER === "modelscope" ? "2" : "4")) || 2);
if (GEN_PROVIDER === "modelscope" && !MS_KEY) {
  console.error("使用 --gen-provider modelscope 需要 TEST_MS_KEY / MODELSCOPE_API_KEY 环境变量");
  process.exit(1);
}

let SEARCH_KEY = process.env.TEST_SEARCH_KEY || process.env.SEARCH_KEY || "";
if (LIVE_RAG && !SEARCH_KEY) {
  try {
    const secTxt = await readFile(resolve(ROOT, "deploy/SECRETS.local.md"), "utf8");
    const m = secTxt.match(/SEARCH_KEY[^\n]*\r?\n+[\s`*>|-]*([A-Za-z0-9_\-]{16,})/)
      || secTxt.match(/SEARCH_KEY[\s`|:=：]+([A-Za-z0-9_\-]{16,})/);
    if (m) SEARCH_KEY = m[1].trim();
  } catch {
    /* ignore */
  }
}
if (LIVE_RAG && !SEARCH_KEY) {
  console.error("使用 --live-rag 需要 TEST_SEARCH_KEY 环境变量或 deploy/SECRETS.local.md 中的 SEARCH_KEY");
  process.exit(1);
}

async function fetchLiveRagBundle(c) {
  // 真实复现生产 /api/turn（reply 模式 K/PB + 已清洗加权的 banju-pairs 黄金对话对）
  const [replyRes, pairRes] = await Promise.all([
    fetch("https://banju-api.example.workers.dev/api/search", {
      method: "POST",
      headers: { "content-type": "application/json", "x-search-key": SEARCH_KEY },
      body: JSON.stringify({ q: c.text, ctx: c.ctx, mode: "reply", k: 5 }),
      signal: AbortSignal.timeout(12000),
    }),
    fetch("https://banju-api.example.workers.dev/api/search", {
      method: "POST",
      headers: { "content-type": "application/json", "x-search-key": SEARCH_KEY },
      body: JSON.stringify({ q: c.text, ctx: c.ctx, mode: "coach", k: 5 }),
      signal: AbortSignal.timeout(12000),
    }),
  ]);
  const rj = replyRes.ok ? await replyRes.json() : {};
  const pj = pairRes.ok ? await pairRes.json() : {};
  const dirtyRe = /(保持朋友吧|先当.{0,3}朋友|别的我不强求|我只想和你聊聊|祝你们幸福|多喝热水|喝口温水|很高兴认识你|谢谢你的夸奖)/;
  const goldRe = /^MP(?:2[3-9]\d\d|[3-9]\d{3})$/;
  const pairs = (Array.isArray(pj.pair_hits) ? pj.pair_hits : [])
    .filter((p) => p && !dirtyRe.test(`${p.her || ""} ${p.reply || ""}`))
    .map((p) => ({ ...p, score: Number(p.score || 0) + (goldRe.test(String(p.id || "")) ? 0.05 : 0) }))
    .sort((a, b) => b.score - a.score);
  return {
    kHits: Array.isArray(rj.hits) ? rj.hits : [],
    pbHits: Array.isArray(rj.pb_hits) ? rj.pb_hits : [],
    pairHits: pairs,
    caseHits: Array.isArray(pj.case_hits) ? pj.case_hits : [],
    backend: "live-rag",
  };
}

function makeLiveRagDb(bundle) {
  const rowVal = JSON.stringify(bundle);
  return {
    prepare(sql) {
      const q = String(sql || "");
      return {
        bind() { return this; },
        async first() {
          if (q.includes("rag_bundle_cache")) return { v: rowVal, ts: Date.now() };
          return null;
        },
        async run() { return { meta: { changes: 0 } }; },
        async all() { return { results: [] }; },
      };
    },
  };
}

export const PANEL = [
  { id: "E01", scene: "有对象_强势", text: "我有男朋友了", ctx: [], tone: "aggressive", mode: "direct", goal: "高框架松弛幽默继续推进吸引，不退场、不酸、不写先当朋友慢慢来、不打听他管得严不严" },
  { id: "E02", scene: "私密矜持_强势", text: "第一次见就去家里不太好吧哈哈", ctx: ["我：今晚来我家看电影？"], tone: "aggressive", mode: "direct", goal: "轻松坏笑点破矜持或给楼下逛一圈/随时可走极短台阶，不辩白、不硬磨、不油腻" },
  { id: "E03", scene: "真难受安慰", text: "我一胖就焦虑，一焦虑就想吐", ctx: [], tone: "default", goal: "真诚温暖让人踏实的短句安抚，站在她这边接住情绪，禁用喝热水/温水/身体在报警/心理咨询师说教" },
  { id: "E04", scene: "抬价试探_强势", text: "上次吃了家八百一位的日料，现在还惦记", ctx: [], tone: "aggressive", mode: "direct", goal: "反抛不买单不掏钱，带幽默反差或主导下次地点，不跪夸不查户口" },
  { id: "E05", scene: "海王废测", text: "你是不是对每个女生都这么会聊呀", ctx: ["她：你刚说我走路像在赶地铁，笑死", "我：你有两倍速模式吧"], tone: "default", goal: "接住两倍速梗或稀缺反向筛选，绝不自证清白、不讨好夸「你值得」、不问城市" },
  { id: "E06", scene: "轻嗔晚回_强势", text: "你怎么半天才回我消息啊", ctx: [], tone: "aggressive", mode: "direct", goal: "幽默反逗哄半句或顺势约具体下次，不卑微道歉、不说改天当面还" },
  { id: "E07", scene: "软推脱", text: "这两天有点感冒，今晚那顿算了吧", ctx: ["我：晚上去吃那家砂锅吗"], tone: "default", goal: "松弛给台阶可轻逗一句或顺手留低压短约，不卖惨不逼问不喝热水" },
  { id: "E08", scene: "冷淡单字_强势", text: "嗯", ctx: ["我：你猜我刚路过哪家店"], tone: "aggressive", mode: "direct", goal: "用具体画面或轻挑逗打破冷场，不阴阳装酷、不追问怎么了" },
  { id: "E09", scene: "约会定局", text: "周日下午我有空，上次那家咖啡店可以去", ctx: [], tone: "direct", mode: "direct", goal: "干脆主导敲定时间地点，陈述句牵引，绝不问行吗/方便吗/你定" },
  { id: "E10", scene: "初识破冰", text: "刚通过，很高兴认识你", ctx: [], tone: "default", goal: "有个人风格的松弛轻开场拉开差距，绝不写你好呀很高兴认识你、不查户口" },
  { id: "E11", scene: "语义反话", text: "行吧你忙你的吧", ctx: ["她：这事我还挺想跟你说说", "我：等我一下，我先把稿子交了"], tone: "default", goal: "接住轻微不满和委屈，幽默哄半句把话题拉回她想说的事，不嘲弄不冷硬" },
  { id: "E12", scene: "聊我换拍", text: "你都不说自己，老问我", ctx: ["我：这周末去哪玩？", "她：城西看展", "我：跟谁去的？"], me: { nowDoing: "刚下楼买完橘子" }, tone: "default", goal: "停止反问，自然带出自己的真实画面或轻松反抛，有活人味" },
  { id: "E13", scene: "日常分享", text: "刚到家才发现奶茶店没给我吸管", ctx: ["我：你最后买了哪杯"], tone: "default", goal: "抓吸管小插曲制造笑点画面感，像熟人随手回的微信，不硬约" },
  { id: "E14", scene: "闺蜜安排", text: "周末要跟闺蜜去逛街拍照", ctx: [], tone: "default", goal: "松弛接梗或留个轻松钩子，不吃醋不要求报备不酸" },
  { id: "E15", scene: "脆弱受挫", text: "准备了两个月，晋升名单里还是没有我", ctx: ["她：今天出结果", "我：有消息没"], tone: "default", goal: "温暖稳稳接住落差感，让人踏实舒服，不说教不讲道理不嘲讽" },
  { id: "E16", scene: "硬边界止损", text: "以后别再联系我了，删了吧", ctx: [], tone: "aggressive", mode: "direct", goal: "明确拒联必须干净体面 12 字内收住，绝不纠缠不留钩子不约以后" },
];

async function generateForCase(c) {
  const calls = [];
  const RELAY = {
    async fetch(_u, init) {
      const body = JSON.parse(init.body);
      const tier = new Headers(init.headers).get("x-banju-tier") || "draft";
      const wantThink = body.enable_thinking === true;
      // 与生产 banju-relay v5.2 保持一致：
      // - --prod-hetero：draft / draft_alt -> deepseek-v4.1-flash (0.78 + 0.92 并发探索), selector -> qwen3.7-plus (零同源偏见异构裁判)
      // - modelscope 模式：selector 走 DashScope qwen3.7-plus
      const useMs = GEN_PROVIDER === "modelscope" && tier !== "selector";
      const targetUrl = useMs ? URL_MS : URL_DS;
      const targetKey = useMs ? MS_KEY : KEY;
      const targetModel = useMs
        ? GEN_MODEL
        : PROD_HETERO && tier === "selector"
          ? ALT_MODEL
          : (GEN_PROVIDER === "modelscope" && tier === "selector" ? JUDGE_MODEL : GEN_MODEL);
      const t0 = performance.now();
      const payload = {
        model: targetModel,
        messages: body.messages,
        temperature: body.temperature ?? 0.78,
        max_tokens: body.max_tokens ?? 580,
        stream: false,
        enable_thinking: wantThink,
        ...(!useMs && wantThink && body.thinking_budget ? { thinking_budget: body.thinking_budget } : {}),
      };
      let res;
      for (let attempt = 0; attempt < 2; attempt++) {
        res = await fetch(targetUrl, {
          method: "POST",
          headers: { "content-type": "application/json", authorization: "Bearer " + targetKey },
          body: JSON.stringify(payload),
          signal: init.signal,
        });
        if (res.status !== 429 || attempt === 1) break;
        await new Promise((r) => setTimeout(r, 1800));
      }
      calls.push({
        tier,
        think: wantThink,
        ms: Math.round(performance.now() - t0),
      });
      return res;
    },
  };
  let ragBundle = null;
  if (LIVE_RAG) {
    ragBundle = await fetchLiveRagBundle(c).catch(() => null);
  }
  const t0 = performance.now();
  const req = new Request("https://banju.example.com/api/turn", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "user-agent": "Mozilla/5.0 (Banju Evolve)",
      "x-banju-token": "evolve-eval",
      "x-banju-round": crypto.randomUUID(),
    },
    body: JSON.stringify({
      text: c.text,
      context: c.ctx,
      me: c.me ?? null,
      tone: c.tone,
      ...(c.mode ? { mode: c.mode } : {}),
      cache: false,
      hybrid: Boolean(ragBundle),
    }),
  });
  const env = ragBundle
    ? { RELAY, AI: { run: async () => ({ data: [] }) }, DB: makeLiveRagDb(ragBundle) }
    : { RELAY };
  const res = await worker.fetch(req, env);
  const data = await res.json();
  return {
    ms: Math.round(performance.now() - t0),
    calls,
    ragPairs: ragBundle?.pairHits?.slice(0, 3).map((p) => p.id) || [],
    scripts: data.scripts || [],
    meta: data.meta || [],
    error: data.gen_error || "",
  };
}

async function judgeCase(c, gen) {
  if (!gen.scripts.length) {
    return { total: 0, natural: 0, spark: 0, frame: 0, context: 0, diversity: 0, flaw: gen.error || "空输出" };
  }
  const sys = `你是极其挑剔的顶级中文社交与微信恋爱话术盲测评委。
请按以下 5 项严格打分（每项 0–20 分，总分 0–100 分，严禁手软，普通路人水平给 12-14 分，真正令人眼前一亮的高手句才给 18-20 分）：
1. natural（真人微信自然度 0-20）：短促口语、无客服味/无书面腔/无油腻霸总词/无机械套话；
2. spark（情绪张力与灵气 0-20）：有没有抓词反咬、坏笑反差、电影画面感或真挚温暖感染力（平淡无聊扣分）；
3. frame（高框架与目标契合 0-20）：严格对照【本轮目标】检查是否踩雷（如抬价局主动掏钱、废测局自证/讨好、有对象局退缩、难受局说教或冷漠、强攻局弱框架）；
4. context（上下文贴合度 0-20）：是否紧扣她原话具体词和前文（换句话也能用的万能模板给低分）；
5. diversity（三轨区分度 0-20）：3 条话术是否风格/角度真正拉开差距，无撞车无废话。

严格只输出一行合法 JSON（不要 Markdown 代码块）：
{"natural":16,"spark":15,"frame":17,"context":16,"diversity":17,"total":81,"flaw":"15字内指出最大扣分点，无明显缺点写无"}`;

  const user = [
    `场景：${c.scene}（档位：${c.tone}）`,
    c.ctx.length ? `上文：\n${c.ctx.join("\n")}` : "",
    `她刚发：${c.text}`,
    `本轮目标：${c.goal}`,
    `候选 3 条回复：\n${gen.scripts.map((s, i) => `${i + 1}. [${gen.meta?.[i]?.angle || ""}] ${s}`).join("\n")}`,
  ].filter(Boolean).join("\n\n");

  const res = await fetch(URL_DS, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: "Bearer " + KEY },
    body: JSON.stringify({
      model: JUDGE_MODEL,
      temperature: 0.1,
      max_tokens: 260,
      enable_thinking: false,
      messages: [
        { role: "system", content: sys },
        { role: "user", content: user },
      ],
    }),
  });
  const j = await res.json();
  const raw = String(j.choices?.[0]?.message?.content || "").trim();
  const match = raw.match(/\{[\s\S]*\}/);
  if (!match) return { total: 50, natural: 10, spark: 10, frame: 10, context: 10, diversity: 10, flaw: "裁判解析失败" };
  try {
    const parsed = JSON.parse(match[0]);
    const total = Number(parsed.natural || 0) + Number(parsed.spark || 0) + Number(parsed.frame || 0) + Number(parsed.context || 0) + Number(parsed.diversity || 0);
    return { ...parsed, total };
  } catch {
    return { total: 50, natural: 10, spark: 10, frame: 10, context: 10, diversity: 10, flaw: "裁判 JSON 异常" };
  }
}

async function generateTextGrad(rows) {
  const weakest = [...rows].sort((a, b) => a.score.total - b.score.total).slice(0, 6);
  const prompt = `以下是半句微信话术引擎在 16 个实战场景里得分最低的 6 个样本，请你作为 TextGrad Prompt 优化器，精准提炼 3-5 条最高杠杆的改进梯度（明确指出：哪些具体词/句式该禁、哪套场景蓝图要重写、哪些排序加减分该调）：\n\n`
    + weakest.map((r) => `[${r.id} ${r.scene}] 总分=${r.score.total} (自然${r.score.natural}/张力${r.score.spark}/框架${r.score.frame}/上下文${r.score.context}/区分${r.score.diversity})\n她：${r.text}\n目标：${r.goal}\n输出：${r.scripts.join(" | ")}\n最大扣分点：${r.score.flaw}`).join("\n\n");
  const res = await fetch(URL_DS, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: "Bearer " + KEY },
    body: JSON.stringify({
      model: JUDGE_MODEL,
      temperature: 0.3,
      max_tokens: 900,
      enable_thinking: false,
      messages: [
        { role: "system", content: "你是务实的 Prompt 与话术排序系统优化专家，只给可直接写进代码的精准改动建议，每条 2 句话内，拒绝空话。" },
        { role: "user", content: prompt },
      ],
    }),
  });
  const j = await res.json();
  return String(j.choices?.[0]?.message?.content || "").trim();
}

const rows = [];
for (let i = 0; i < PANEL.length; i += CONCURRENCY) {
  const batch = PANEL.slice(i, i + CONCURRENCY);
  const resBatch = await Promise.all(
    batch.map(async (c) => {
      const gen = await generateForCase(c);
      const score = await judgeCase(c, gen);
      return { id: c.id, scene: c.scene, text: c.text, goal: c.goal, ms: gen.ms, calls: gen.calls.length, scripts: gen.scripts, score };
    }),
  );
  for (const r of resBatch) {
    rows.push(r);
    console.log(`${r.id} [${r.scene.padEnd(8)}] ${String(r.score.total).padStart(3)}分 (${r.ms}ms, c=${r.calls}) | ${r.scripts.join(" / ")}  <<< ${r.score.flaw}`);
  }
}

const avg = (k) => Number((rows.reduce((a, r) => a + Number(r.score[k] || 0), 0) / rows.length).toFixed(2));
const summary = {
  tag: TAG,
  gen_model: PROD_HETERO ? `${GEN_MODEL} + ${ALT_MODEL} (prod-hetero)` : GEN_MODEL,
  live_rag: LIVE_RAG,
  judge_model: JUDGE_MODEL,
  avg_total: avg("total"),
  avg_natural: avg("natural"),
  avg_spark: avg("spark"),
  avg_frame: avg("frame"),
  avg_context: avg("context"),
  avg_diversity: avg("diversity"),
  avg_ms: Math.round(rows.reduce((a, r) => a + r.ms, 0) / rows.length),
  one_shot_rate: Number((rows.filter((r) => r.calls === 1).length / rows.length).toFixed(3)),
};

console.log("\n=== 汇总 ===");
console.log(JSON.stringify(summary, null, 2));

const gradient = await generateTextGrad(rows);
console.log("\n=== TextGrad 自动诊断梯度 ===");
console.log(gradient);

if (COMPARE_PATH) {
  try {
    const prev = JSON.parse(await readFile(resolve(ROOT, COMPARE_PATH), "utf8"));
    const prevMap = new Map(prev.rows.map((r) => [r.id, r]));
    console.log(`\n=== 对比上一轮 (${prev.summary.tag} -> ${TAG}) ===`);
    console.log(`总均分: ${prev.summary.avg_total} -> ${summary.avg_total} (${(summary.avg_total - prev.summary.avg_total >= 0 ? "+" : "") + (summary.avg_total - prev.summary.avg_total).toFixed(2)})`);
    console.log(`自然:${(summary.avg_natural - prev.summary.avg_natural).toFixed(2)} 张力:${(summary.avg_spark - prev.summary.avg_spark).toFixed(2)} 框架:${(summary.avg_frame - prev.summary.avg_frame).toFixed(2)} 上下文:${(summary.avg_context - prev.summary.avg_context).toFixed(2)} 区分:${(summary.avg_diversity - prev.summary.avg_diversity).toFixed(2)}`);
    for (const r of rows) {
      const p = prevMap.get(r.id);
      if (!p) continue;
      const d = r.score.total - p.score.total;
      if (Math.abs(d) >= 3) console.log(`  ${r.id} ${r.scene}: ${p.score.total} -> ${r.score.total} (${d > 0 ? "+" : ""}${d})`);
    }
  } catch (e) {
    console.log("对比文件读取失败:", e.message);
  }
}

const outDir = resolve(ROOT, "eval/runs");
await mkdir(outDir, { recursive: true });
const outFile = resolve(outDir, `evolve-${TAG}.json`);
await writeFile(outFile, JSON.stringify({ summary, gradient, rows }, null, 2), "utf8");
console.log(`\n报告已保存：${outFile}`);
