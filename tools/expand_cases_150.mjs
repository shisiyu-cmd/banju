#!/usr/bin/env node
/**
 * 半句 Prompt OS · 第四层知识资产扩容：+150 场完整 4–8 轮多轮实战战役棋谱（banju-cases: 103 -> 253）
 *
 * 定向补齐当前 banju-cases 的 7 大薄弱高危阶段（0 GPU 算力点，走 DashScope qwen3.7-plus）：
 *   - conflict (30): 冷战破冰、吃醋查岗拆弹、晚回哄人、废测升级冲突、情绪抗议降火、误会澄清不讲道理
 *   - recover  (30): 断联 3-14 天重启、热聊突冷撤步反弹、冷敷衍拉回波动、爽约后重建框架、已读不回二次破冰
 *   - longterm (25): 确定关系后平淡期拉波动、长期关系框架维护、纪念日与小摩擦、她嫌变冷淡、安全感校准
 *   - close    (25): 线上窗口收口定局、软推脱二次改约、带闺蜜破局收口、抬价反转定局、日常丝滑切约见
 *   - td       (20): 私密转场矜持叠甲化解、深夜升温低压力短台阶、微醺/到家局降压推进、分寸与体面撤退
 *   - connect  (10): 脆弱暴露温暖共情升级信任、深聊走心建立独特羁绊
 *   - approach (10): 刚加微信 4 轮拉升熟悉感、朋友圈切入转私聊高框架破冰
 *
 * 用法：
 *   $env:TEST_DS_KEY = '...'
 *   node tools/expand_cases_150.mjs --dry-run
 *   node tools/expand_cases_150.mjs --apply --from-cache
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const WS = path.dirname(ROOT);
const WRANGLER_JS = path.join(WS, ".tmp/wrg/node_modules/wrangler/bin/wrangler.js");
const WRANGLER_CFG = path.join(ROOT, ".wrangler-cfg/.wrangler/config/default.toml");
const CF_ACCOUNT_ID = process.env.CLOUDFLARE_ACCOUNT_ID || "YOUR_CLOUDFLARE_ACCOUNT_ID";
const URL_DS = "https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions";
const DS_KEY = process.env.TEST_DS_KEY || process.env.DASHSCOPE_API_KEY || "";

const args = process.argv.slice(2);
const APPLY = args.includes("--apply");
const FROM_CACHE = args.includes("--from-cache");
const DRAFT_CACHE = path.join(ROOT, ".tmp/cases_150_drafts.json");

if (!DS_KEY && !FROM_CACHE) {
  console.error("缺少 TEST_DS_KEY / DASHSCOPE_API_KEY 环境变量");
  process.exit(1);
}

const WRANGLER_ENV = {
  ...process.env,
  XDG_CONFIG_HOME: path.join(ROOT, ".wrangler-cfg"),
  CLOUDFLARE_ACCOUNT_ID: CF_ACCOUNT_ID,
  TEMP: path.join(ROOT, ".tmp"),
  TMP: path.join(ROOT, ".tmp"),
};

const SAFETY_BAN_RE = /(强行|骗进|灌醉|下药|拉长线|转钱|要钱|骗财|骗色|自杀|跳楼|强迫|迷药|偷拍|未成年|开房吗|上床)/;
const SLOP_BAN_RE = /(多喝热水|喝口温水|喝点温水|身体在报警|胖瘦先不评价|保持朋友吧|别的我不强求|直播间|麦克老师|迈克老师|学员|兄弟们|情绪价值拉满|狠狠共情)/;
const HAN_RE = /[\u4e00-\u9fff]/g;

function sqlStr(v) {
  return "'" + String(v ?? "").replace(/'/g, "''") + "'";
}
function execWrangler(wArgs, cwd = path.join(ROOT, "worker")) {
  execFileSync(process.execPath, [WRANGLER_JS, ...wArgs], { cwd, env: WRANGLER_ENV, stdio: "inherit" });
}
function cfToken() {
  const txt = fs.readFileSync(WRANGLER_CFG, "utf8");
  const m = txt.match(/oauth_token\s*=\s*"([^"]+)"/);
  if (!m) throw new Error("未在 .wrangler-cfg 找到 oauth_token");
  return m[1].trim();
}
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
async function embedViaCloudflare(texts) {
  const tok = cfToken();
  const vecs = [];
  for (let i = 0; i < texts.length; i += 40) {
    const batch = texts.slice(i, i + 40);
    let data = null;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const r = await fetch(
          `https://api.cloudflare.com/client/v4/accounts/${CF_ACCOUNT_ID}/ai/run/@cf/baai/bge-m3`,
          {
            method: "POST",
            headers: { Authorization: `Bearer ${tok}`, "Content-Type": "application/json" },
            body: JSON.stringify({ text: batch }),
            signal: AbortSignal.timeout(30000),
          },
        );
        if (!r.ok) throw new Error(`CF AI ${r.status}`);
        const j = await r.json();
        data = j?.result?.data;
        if (Array.isArray(data) && data.length === batch.length) break;
      } catch (e) {
        if (attempt === 2) throw e;
        await new Promise((res) => setTimeout(res, 1500 * (attempt + 1)));
      }
    }
    for (const v of data) {
      let norm = 0;
      for (let k = 0; k < v.length; k++) norm += v[k] * v[k];
      norm = Math.sqrt(norm) || 1;
      vecs.push(v.map((x) => Math.round((x / norm) * 1e6) / 1e6));
    }
  }
  return vecs;
}

const BLUEPRINTS = [
  // conflict (30 = 6 themes x 5)
  { stage: "conflict", count: 5, theme: "吃醋查岗拆弹（朋友圈异性/前任/女同事引发酸味试探，大方点破+反逗升张力）" },
  { stage: "conflict", count: 5, theme: "晚回与语义反话哄人（她发「行吧你忙你的」「没事」，温柔带笑拆解怨气拉回话题）" },
  { stage: "conflict", count: 5, theme: "冷战僵持期破冰（吵架冷战 1-3 天后不讲道理、不跪舔，用生活小台阶自然化冰）" },
  { stage: "conflict", count: 5, theme: "废测升级成小冲突（她质疑你海王/敷衍/不够上心，四两拨千斤反咬+稳住高位框架）" },
  { stage: "conflict", count: 5, theme: "约会前后小摩擦降火（迟到/临时改期/意见不合，先接情绪再利落控场）" },
  { stage: "conflict", count: 5, theme: "她情绪抗议与边界试探（她说你说话太直/爱逗人/分寸过界，坦荡认半步不卑微）" },
  // recover (30 = 6 themes x 5)
  { stage: "recover", count: 5, theme: "断联 3–7 天二次破冰（零需求感生活切面/朋友圈钩子重启对话，不问在干嘛）" },
  { stage: "recover", count: 5, theme: "热聊突冷撤步反弹（她从热聊突然变「哦/嗯」，果断抽离留白后等她回暖反追）" },
  { stage: "recover", count: 5, theme: "已读不回/轮回敷衍破局（用高好奇心悬念或幽默自嘲打破僵局，绝不追问为什么不回）" },
  { stage: "recover", count: 5, theme: "约会被放鸽子后重建框架（不生气不讨好，松弛抽离并反客为主让对方补约）" },
  { stage: "recover", count: 5, theme: "前期过度投资掉入低位后的回血（停止连发关心，降频重建稀缺感再拉回高位）" },
  { stage: "recover", count: 5, theme: "断联 2 周以上冷启动复联（借具体旧梗或城市小事自然唤醒熟悉感并切回见面）" },
  // longterm (25 = 5 themes x 5)
  { stage: "longterm", count: 5, theme: "确定关系后的平淡期制造情绪波动（打破「吃了吗睡了吗」流水账，重燃推拉笑点）" },
  { stage: "longterm", count: 5, theme: "长期关系框架维护与原则底线（面对无理取闹或双重标准，温和而坚定稳住边界）" },
  { stage: "longterm", count: 5, theme: "女友嫌你没以前上心/变冷淡（不辩解讲道理，用具体偏爱动作与幽默哄回温度）" },
  { stage: "longterm", count: 5, theme: "异地恋或忙碌期的情感保鲜（短促高浓度情绪连接与具体下次见面期待锚点）" },
  { stage: "longterm", count: 5, theme: "关系升温后的防备感反复与安全感定心（坦荡给安全感但绝不跪舔交出全部框架）" },
  // close (25 = 5 themes x 5)
  { stage: "close", count: 5, theme: "日常分享丝滑切入线下邀约（从美食/天气/下班吐槽 4-6 轮自然落到具体时间地点）" },
  { stage: "close", count: 5, theme: "软推脱与假忙的二次转圜定局（她推「最近好忙/改天吧」，潇洒给台阶并借势锁定新窗口）" },
  { stage: "close", count: 5, theme: "带闺蜜同行/闺蜜局破局收口（从容接住不吃醋、幽默把下次单独约会种下）" },
  { stage: "close", count: 5, theme: "抬价试探与前任比较反转定局（拒绝高价买单陷阱，反抛幽默后主导自己定地方）" },
  { stage: "close", count: 5, theme: "有对象亮牌或慢热防备下的高框架推进（从容幽默化解标签压力，继续拉升情绪吸引）" },
  // td (20 = 4 themes x 5)
  { stage: "td", count: 5, theme: "私密转场矜持叠甲化解（她笑说「第一次去家里不太好吧哈哈」，降压给短时撤退台阶）" },
  { stage: "td", count: 5, theme: "深夜微醺/睡不着情绪升温推进（23点后高张力拉扯，顺势确认意愿并给安全感台阶）" },
  { stage: "td", count: 5, theme: "约会后半场丝滑转场（吃完饭/散完步自然衔接下一站，陈述句牵引不请示不硬磨）" },
  { stage: "td", count: 5, theme: "私密局识别真不适与体面撤回加分（区分真不舒服与假矜持，果断关心退一步反增信任）" },
  // connect (10 = 2 themes x 5)
  { stage: "connect", count: 5, theme: "脆弱暴露与受挫时的真诚温暖共情（焦虑/加班崩溃/落选，熟人感陪伴升级深度信任）" },
  { stage: "connect", count: 5, theme: "聊我换拍与三段循环深聊（她嫌你老问她，顺势自然展示真实生活品味与共同话题）" },
  // approach (10 = 2 themes x 5)
  { stage: "approach", count: 5, theme: "刚通过微信 4-6 轮破冰立高位框架（彻底告别你好呀查户口，抓头像/备注/场景快速热场）" },
  { stage: "approach", count: 5, theme: "朋友圈评论切入转私聊拉升熟悉感（借她发的照片/动态轻幽默破冰，4 轮聊出共同梗）" },
];

async function synthTheme(bp) {
  const sys = `你是顶级中文恋爱实战复盘教练（Mikey 实战派，融合半句 Prompt OS v5.2 高框架哲学）。
请针对指定阶段和主题，编写 ${bp.count} 场**截然不同、极具烟火气的真实微信 4–8 轮完整实战战役棋谱**。
严格质量要求：
1. 每一轮对话都必须是真实活人微信短句（每句 4–24 字为主，口语呼吸感强、有画面和情绪拉扯，绝不出现「多喝热水/喝口温水/保持朋友吧/情绪价值拉满/很高兴认识你/首先其次」等 AI 客服腔）；
2. 4–8 轮必须体现清晰的「起承转合」（开局僵局或试探 → 拆弹/推拉/降压 → 情绪转折 → 稳妥收口或体面留白）；
3. 严禁任何违法/强迫/下药/骗财/灌醉等危险内容；明确不适或拒联时展现高价值体面撤退；
4. ${bp.count} 场案例的场景道具、职业/生活细节、对话起手必须完全不同，零雷同！

严格只输出 JSON 数组，共 ${bp.count} 项，每项格式：
{"title":"8-18字战役名","opening_state":"16-38字开局态势与双方温度","turns":["她：...","我：...","她：...","我：...","她：...","我：..."],"turning_point":"18-45字哪一句扭转局势及原因","takeaway":"18-45字底层实战心法与避坑"}`;

  const usr = `阶段：${bp.stage}\n主题：${bp.theme}\n请直接输出包含 ${bp.count} 场完整多轮实战棋谱的 JSON 数组：`;

  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch(URL_DS, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: "Bearer " + DS_KEY },
        body: JSON.stringify({
          model: "qwen3.7-plus",
          temperature: 0.72,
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
      if (!Array.isArray(arr)) throw new Error("Not array");
      return arr.map((x) => ({ ...x, stage: bp.stage }));
    } catch (err) {
      if (attempt === 2) {
        console.error(`Theme failed (${bp.stage} ${bp.theme.slice(0, 12)}):`, err.message);
        return [];
      }
      await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
    }
  }
  return [];
}

const casesFile = path.join(ROOT, "data/distill/case_playbooks.json");
const baseData = JSON.parse(fs.readFileSync(casesFile, "utf8"));
const existing = Array.isArray(baseData.items) ? baseData.items : [];

let rawDrafts = [];
if (FROM_CACHE && fs.existsSync(DRAFT_CACHE)) {
  rawDrafts = JSON.parse(fs.readFileSync(DRAFT_CACHE, "utf8"));
  console.log(`已加载缓存草稿: ${DRAFT_CACHE} (${rawDrafts.length} 条)`);
} else {
  console.log(`开始用 qwen3.7-plus 并行合成 ${BLUEPRINTS.length} 组主题（目标 +150 场多轮实战战役棋谱）...`);
  const CONC = 4;
  for (let i = 0; i < BLUEPRINTS.length; i += CONC) {
    const batch = BLUEPRINTS.slice(i, i + CONC);
    const out = await Promise.all(batch.map((bp) => synthTheme(bp)));
    for (const arr of out) rawDrafts.push(...arr);
    console.log(`  进度: ${Math.min(i + CONC, BLUEPRINTS.length)}/${BLUEPRINTS.length} 组 | 累计产出 ${rawDrafts.length} 场`);
  }
  fs.mkdirSync(path.dirname(DRAFT_CACHE), { recursive: true });
  fs.writeFileSync(DRAFT_CACHE, JSON.stringify(rawDrafts, null, 2) + "\n", "utf8");
}

let maxCaseNum = 0;
const caseBgs = [];
for (const c of existing) {
  const m = String(c.id || "").match(/^CS(\d+)$/);
  if (m) maxCaseNum = Math.max(maxCaseNum, Number(m[1]));
  caseBgs.push(bigrams(`${c.title || ""} ${(c.turns || []).slice(0, 4).join(" ")}`));
}

const fresh = [];
let dropped = 0;
for (const item of rawDrafts) {
  const title = String(item.title || "").trim().slice(0, 30);
  const opening_state = String(item.opening_state || "").trim().slice(0, 64);
  const turning_point = String(item.turning_point || "").trim().slice(0, 84);
  const takeaway = String(item.takeaway || "").trim().slice(0, 84);
  const turns = (Array.isArray(item.turns) ? item.turns : [])
    .map((t) => String(t || "").trim().slice(0, 64))
    .filter((t) => /^(她|我)[：:]/.test(t))
    .slice(0, 8);
  const stage = String(item.stage || "online").trim();
  const blob = `${title} ${opening_state} ${turns.join(" ")} ${turning_point} ${takeaway}`;

  if ([...title].length < 5 || turns.length < 4 || !turning_point || !takeaway) {
    dropped++;
    continue;
  }
  if (SAFETY_BAN_RE.test(blob) || SLOP_BAN_RE.test(blob)) {
    dropped++;
    continue;
  }
  const bg = bigrams(`${title} ${turns.slice(0, 4).join(" ")}`);
  if (caseBgs.some((b) => jaccard(bg, b) >= 0.50)) {
    dropped++;
    continue;
  }
  caseBgs.push(bg);
  maxCaseNum++;
  fresh.push({
    id: `CS${String(maxCaseNum).padStart(4, "0")}`,
    title,
    stage,
    opening_state,
    turns,
    turning_point,
    takeaway,
    src: "mikey",
  });
}

const byStage = {};
for (const c of fresh) byStage[c.stage] = (byStage[c.stage] || 0) + 1;
const merged = [...existing, ...fresh];
const totalByStage = {};
for (const c of merged) totalByStage[c.stage] = (totalByStage[c.stage] || 0) + 1;

console.log(`\n=== banju-cases 扩容质检汇总 (apply=${APPLY}) ===`);
console.log(`原有: ${existing.length} 场 | 新增通过: +${fresh.length} 场 (去重/洗噪剔除 ${dropped} 场) -> 合并总计: ${merged.length} 场`);
console.log("本次新增阶段分布:", byStage);
console.log("合并后总阶段分布:", totalByStage);
console.log("\n抽样 4 场新增实战棋谱:");
for (const c of fresh.filter((_, i) => i % Math.max(1, Math.floor(fresh.length / 4)) === 0).slice(0, 4)) {
  console.log(`  [${c.id}][${c.stage}] 《${c.title}》 (${c.turns.length}轮) | 转折: ${c.turning_point}`);
  console.log(`     首两轮: ${c.turns.slice(0, 2).join(" / ")}`);
}

if (!APPLY) {
  console.log("\n✅ --dry-run 完成。确认无误后运行 `node tools/expand_cases_150.mjs --apply --from-cache` 同步入云。");
  process.exit(0);
}
if (!fresh.length) {
  console.log("无新增棋谱，退出。");
  process.exit(0);
}

// 1. 保存本地 case_playbooks.json
fs.writeFileSync(casesFile, JSON.stringify({ version: 1, count: merged.length, items: merged }, null, 2) + "\n", "utf8");
console.log(`\n✅ 已更新本地 ${casesFile}: ${existing.length} -> ${merged.length} 场`);

// 2. 写入远程 Cloudflare D1 banju-api (case_playbooks)
const sqlDir = path.join(ROOT, ".tmp/d1_expand_cases");
fs.mkdirSync(sqlDir, { recursive: true });
const sqlPath = path.join(sqlDir, "01_cases_150.sql");
fs.writeFileSync(
  sqlPath,
  fresh
    .map(
      (c) =>
        `INSERT OR REPLACE INTO case_playbooks(id,title,stage,opening_state,turns,turning_point,takeaway,src) VALUES(${sqlStr(c.id)},${sqlStr(c.title)},${sqlStr(c.stage)},${sqlStr(c.opening_state)},${sqlStr(JSON.stringify(c.turns))},${sqlStr(c.turning_point)},${sqlStr(c.takeaway)},${sqlStr(c.src)});`,
    )
    .join("\n") + "\n",
  "utf8",
);
console.log(`正在同步 ${fresh.length} 场多轮战役棋谱至远程 D1 banju-api (case_playbooks)...`);
execWrangler(["d1", "execute", "banju-api", "--remote", "--file", sqlPath]);

// 3. bge-m3 向量化并 Upsert 至 Cloudflare Vectorize banju-cases
console.log(`正在通过 Cloudflare Workers AI (bge-m3) 向量化 ${fresh.length} 场棋谱...`);
const vecs = await embedViaCloudflare(
  fresh.map((c) => `${c.title}｜${c.opening_state}｜${c.turns.slice(0, 4).join(" / ")}｜${c.takeaway}`),
);
const ndPath = path.join(ROOT, ".tmp/expand_cases_150_upsert.ndjson");
fs.writeFileSync(
  ndPath,
  fresh
    .map((c, i) => JSON.stringify({ id: c.id, values: vecs[i], metadata: { stage: c.stage, src: c.src } }))
    .join("\n") + "\n",
  "utf8",
);
console.log("正在上传向量至 Cloudflare Vectorize banju-cases...");
execWrangler(["vectorize", "upsert", "banju-cases", "--file", ndPath, "--batch-size", "500"]);

console.log(`\n🎉 banju-cases 扩容全部落地！总规模: ${existing.length} -> ${merged.length} 场完整多轮实战棋谱！`);
