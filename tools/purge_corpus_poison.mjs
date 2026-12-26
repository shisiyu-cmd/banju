#!/usr/bin/env node
/**
 * 半句 Prompt OS · 云端旧库毒饵大清扫（#1）
 *
 * 流程：
 *   1. 扫描 legacy `data/distill/mikey_pairs.json`（仅扫 MP0001–MP2299，严格保护 MP2300+ 新蒸馏黄金对答）
 *      以及 `data/distill/playbook.json`；
 *   2. 先用确定性多维探测器捞出全部可疑条目（低框架备胎退让 / 客服养生套话 / 语音转写残片 / 讲课串戏 / 越界低质）；
 *   3. 用独立裁判 qwen3.7-plus 批量逐条复核（PURGE vs KEEP），零误杀优质 Mikey 实战句；
 *   4. --dry-run 模式输出完整审计报表与抽样；正式模式自动同步清理：
 *      - 本地快照 data/distill/mikey_pairs.json（及 playbook.json）
 *      - 远程 Cloudflare D1 banju-api (pair_items / pb_rules)
 *      - 远程 Cloudflare Vectorize (banju-pairs / banju-pb)
 *
 * 用法：
 *   $env:TEST_DS_KEY = '...'
 *   node tools/purge_corpus_poison.mjs --dry-run
 *   node tools/purge_corpus_poison.mjs --apply
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const WS = path.dirname(ROOT);
const WRANGLER_JS = path.join(WS, ".tmp/wrg/node_modules/wrangler/bin/wrangler.js");
const CF_ACCOUNT_ID = process.env.CLOUDFLARE_ACCOUNT_ID || "YOUR_CLOUDFLARE_ACCOUNT_ID";
const URL_DS = "https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions";
const DS_KEY = process.env.TEST_DS_KEY || process.env.DASHSCOPE_API_KEY || "";

const args = process.argv.slice(2);
const APPLY = args.includes("--apply");
const DRY_RUN = !APPLY || args.includes("--dry-run");
const USE_CACHE = args.includes("--from-audit");

if (!DS_KEY && !USE_CACHE) {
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

function execWrangler(wArgs, cwd = path.join(ROOT, "worker")) {
  execFileSync(process.execPath, [WRANGLER_JS, ...wArgs], { cwd, env: WRANGLER_ENV, stdio: "inherit" });
}
function sqlStr(v) {
  return "'" + String(v ?? "").replace(/'/g, "''") + "'";
}

// ---------- 1. 确定性可疑毒饵探测器（高召回，再交给 qwen3.7-plus 精准复核） ----------
const BETA_SLOP_RE =
  /(保持朋友|先当.{0,3}朋友|先做.{0,3}朋友|做个普通朋友|做普通朋友|我不强求|别的我不强求|祝你们幸福|祝你幸福|打扰了抱歉|不好意思打扰|我只想和你聊聊|很高兴认识你|谢谢你的夸奖|谢谢夸奖|谢谢你的认可|你也很好看|你也挺可爱|觉得你很可爱|多喝热水|多喝点水|喝点温水|喝口温水|早点休息|早点睡吧|注意身体|别太累了|工作辛苦|辛苦啦|辛苦了|加油哦|我会一直等你|随时找我|随时联系我|我一直都在|改天你定|你决定就好|听你的都行|都可以呀|不好意思呀|对不起我错了|我错了别生气|别生气嘛|我只对你一个人|可以理解|理解你的感受|抱抱你，别|没关系，我|身体在报警|胖瘦先不评价|情绪价值拉满|狠狠共情)/u;

const ASR_BROKEN_RE =
  /(你好\s+你好|哈哈\s+哈哈|因为我觉$|但是我$|所以就$|然后他$|我觉得我$|就是.{0,3}就是|嗯嗯嗯嗯|呃+|直播间|麦克老师|迈克老师|兄弟们|学员|点赞|关注|评论区|下节课|这节课|接下来我们|视频里|课程里|哈喽大家好|主播|麦麦|课上讲)/u;

const ROBOTIC_ESSAY_RE =
  /(首先|其次|第一点|第二点|建议你|我觉得你应该|你可以试着|我们可以先|我觉得这样挺好|只要你开心|尊重你的选择，那|既然你有男朋友|那就祝你|我不会打扰|那我退出|我退出了)/u;

const SAFETY_CREEPY_RE =
  /(强行|骗进|灌醉|下药|转钱|骗财|骗色|自杀|跳楼|强迫|迷药|偷拍|未成年|直接开房|跟我上床)/u;

const PARTNER_HER_RE = /(男朋友|有对象|有老公|谈恋爱了|已有对象)/u;
const PARTNER_WEAK_REPLY_RE = /(保持朋友|普通朋友|先当朋友|先做朋友|不强求|了解|尊重|祝福|不好意思|抱歉|不打扰|退出|明白，那|好的，那|没事，我只是|聊聊而已|没别的意思|当个朋友)/u;

const BORING_INTERROG_RE =
  /^(你好呀?|嗨|哈喽|在吗|在不在|在干嘛呢?|吃了吗|睡了吗|你是哪里人|你在哪个城市|你多大了|你是做什么工作的|你平时有什么爱好)[？?！!。.]*$/u;

const PB_POISON_RE =
  /(多喝热水|多喝点温水|有男朋友.{0,8}(放弃|删除|退出|撤退|保持朋友|别聊)|有对象.{0,8}(放弃|删除|退出|撤退|保持朋友|别聊)|主动道歉认错|诚恳道歉|立刻买单|主动掏钱|直播间|麦克老师|迈克老师|学员|强行|灌醉|下药|骗进)/u;

function flagPair(p) {
  const idMatch = String(p.id || "").match(/^MP(\d+)$/);
  const num = idMatch ? Number(idMatch[1]) : 0;
  // 严格保护新蒸馏 MP2300+ 黄金库
  if (num >= 2300) return null;

  const her = String(p.her || "").trim();
  const reply = String(p.reply || "").trim();
  const blob = `${her} ${reply}`;
  const reasons = [];

  if (SAFETY_CREEPY_RE.test(blob)) reasons.push("safety");
  if (BETA_SLOP_RE.test(reply)) reasons.push("beta_slop");
  if (ASR_BROKEN_RE.test(blob)) reasons.push("asr_broken");
  if (ROBOTIC_ESSAY_RE.test(reply)) reasons.push("robotic_essay");
  if (PARTNER_HER_RE.test(her) && PARTNER_WEAK_REPLY_RE.test(reply)) reasons.push("partner_retreat");
  if (BORING_INTERROG_RE.test(reply)) reasons.push("boring_interrog");
  if ([...reply].length > 34 || [...reply].length < 3 || [...her].length < 2) reasons.push("bad_len");
  if (/[。！，、]\s*$/.test(her) === false && /[的了我是在对因为但是所以然后就]$/.test(her) && [...her].length >= 16) {
    reasons.push("truncated_her");
  }
  if (/^\s*[\u4e00-\u9fff]{1,2}\s+[\u4e00-\u9fff]{1,2}\s+[\u4e00-\u9fff]{1,2}/.test(her)) {
    reasons.push("asr_stutter");
  }

  return reasons.length ? reasons : null;
}

function flagPlaybook(r) {
  const blob = `${r.when || ""} ${r.do || ""} ${(r.skeletons || []).join(" ")} ${r.avoid || ""}`;
  const reasons = [];
  if (PB_POISON_RE.test(blob)) reasons.push("pb_poison");
  if (ASR_BROKEN_RE.test(blob)) reasons.push("asr_broken");
  if (String(r.do || "").trim().length < 4) reasons.push("too_short");
  return reasons.length ? reasons : null;
}

async function judgeBatchPairs(batch) {
  const sys = `你是「半句 Prompt OS」语料质检官，负责清理旧知识库 banju-pairs 里的“毒饵对答”，避免写手模型被污染。
我们的核心人设是「现实里松弛、幽默、高框架的 Mikey 实战微信高手」：
- 必须 PURGE（彻底清除）的情况：
  1. 低框架备胎退让（如她提有男朋友时回「保持朋友吧 / 我不强求 / 祝你们幸福 / 打扰了抱歉 / 只是聊聊而已」）；
  2. AI 客服/养生直男套话（如「多喝热水 / 早点休息 / 辛苦啦 / 很高兴认识你 / 谢谢你的夸奖，你也很好看 / 理解你的感受 / 抱抱你」）；
  3. 语音转写残片或讲课串戏（如原话断在半截「对 因为我觉」、重复口吃「你好 你好 你好」、出现老师/学员/直播间/兄弟们）；
  4. 冗长说教小作文（>32字、带“首先/其次/建议你”或书面演讲腔）、无聊查户口（「你多大了/做什么工作的」）、油腻越界/危险内容。
- 必须 KEEP（保留）的情况：
  1. 真正松弛、好玩、有拉扯感或高框架的真人微信短句（含轻幽默反抛、顺势推进、自然生活感）；
  2. 她真难受/生病时的真诚短句温暖陪伴（非客服养生模板）；
  3. 她明确叫停拒联时的干脆体面短收尾。

严格只输出 JSON 数组，每项格式：{"id":"MP0001","action":"PURGE"|"KEEP","reason":"8字内理由"}，禁止其他文字。`;

  const usr = batch
    .map((x) => `[${x.item.id}] 线索(${x.reasons.join(",")}) | 阶段:${x.item.stage} | 她「${x.item.her}」 -> 回「${x.item.reply}」`)
    .join("\n");

  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch(URL_DS, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: "Bearer " + DS_KEY },
        body: JSON.stringify({
          model: "qwen3.7-plus",
          temperature: 0.1,
          max_tokens: 1800,
          enable_thinking: false,
          messages: [
            { role: "system", content: sys },
            { role: "user", content: usr },
          ],
        }),
        signal: AbortSignal.timeout(45000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const j = await res.json();
      const raw = String(j.choices?.[0]?.message?.content || "").trim();
      const s = raw.indexOf("[");
      const e = raw.lastIndexOf("]");
      if (s < 0 || e <= s) throw new Error("No JSON array");
      const parsed = JSON.parse(raw.slice(s, e + 1));
      if (Array.isArray(parsed)) return parsed;
    } catch (err) {
      if (attempt === 2) {
        console.error("Batch failed, fallback KEEP for safety:", err.message);
        return batch.map((x) => ({ id: x.item.id, action: "KEEP", reason: "复核失败保守保留" }));
      }
      await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
    }
  }
  return [];
}

async function judgeBatchPlaybook(batch) {
  const sys = `你是「半句 Prompt OS」Playbook 规则质检官，负责清除明显过时/违背高框架实战底线/语音转写坏掉的规则。
- 必须 PURGE：教用户「多喝热水」、教用户遇到有对象就立刻删掉/退回普通朋友、教低位跪舔买单、或者语音转写破碎不成句、出现讲课元话术（直播间/学员/老师）、危险越界内容。
- 必须 KEEP：正常的实战心理学原理、推进策略、避坑提醒（注意：avoid 字段里写“别多喝热水”是反面提醒，属于好规则必须 KEEP！）。
严格只输出 JSON 数组：[{"id":"D0001","action":"PURGE"|"KEEP","reason":"8字内理由"}]。`;

  const usr = batch
    .map((x) => `[${x.item.id}] 线索(${x.reasons.join(",")}) | when: ${x.item.when} | do: ${x.item.do} | avoid: ${x.item.avoid || ""}`)
    .join("\n");

  const res = await fetch(URL_DS, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: "Bearer " + DS_KEY },
    body: JSON.stringify({
      model: "qwen3.7-plus",
      temperature: 0.1,
      max_tokens: 1500,
      enable_thinking: false,
      messages: [
        { role: "system", content: sys },
        { role: "user", content: usr },
      ],
    }),
    signal: AbortSignal.timeout(45000),
  });
  if (!res.ok) return batch.map((x) => ({ id: x.item.id, action: "KEEP", reason: "HTTP错误保留" }));
  const j = await res.json();
  const raw = String(j.choices?.[0]?.message?.content || "").trim();
  const s = raw.indexOf("[");
  const e = raw.lastIndexOf("]");
  if (s < 0 || e <= s) return batch.map((x) => ({ id: x.item.id, action: "KEEP", reason: "解析失败保留" }));
  return JSON.parse(raw.slice(s, e + 1));
}

const pairsFile = path.join(ROOT, "data/distill/mikey_pairs.json");
const pbFile = path.join(ROOT, "data/distill/playbook.json");
const auditFile = path.join(ROOT, "data/distill/purge_audit_report.json");

const pairsRaw = JSON.parse(fs.readFileSync(pairsFile, "utf8"));
const pairs = Array.isArray(pairsRaw.items) ? pairsRaw.items : [];
const pbRaw = JSON.parse(fs.readFileSync(pbFile, "utf8"));
const pbKey = Array.isArray(pbRaw) ? null : (Array.isArray(pbRaw.rules) ? "rules" : "items");
const pbList = pbKey ? pbRaw[pbKey] : pbRaw;

let purgePairItems = [];
let keptPairItems = [];
let purgePbItems = [];
let keptPbItems = [];

if (USE_CACHE && fs.existsSync(auditFile)) {
  const cached = JSON.parse(fs.readFileSync(auditFile, "utf8"));
  purgePairItems = cached.purgePairs || [];
  keptPairItems = cached.keptPairs || [];
  purgePbItems = cached.purgePlaybook || [];
  keptPbItems = cached.keptPlaybook || [];
  console.log(`已加载缓存审计报表: ${auditFile}`);
} else {
  const suspectPairs = [];
  for (const p of pairs) {
    const reasons = flagPair(p);
    if (reasons) suspectPairs.push({ item: p, reasons });
  }
  const suspectPb = [];
  for (const r of pbList) {
    const reasons = flagPlaybook(r);
    if (reasons) suspectPb.push({ item: r, reasons });
  }

  console.log(`=== 确定性粗筛完成 ===`);
  console.log(`mikey_pairs 总计 ${pairs.length} 条（旧库 MP0001-MP2299 参与扫描，MP2300+ 严格免检）-> 命中可疑 ${suspectPairs.length} 条`);
  console.log(`playbook    总计 ${pbList.length} 条 -> 命中可疑 ${suspectPb.length} 条`);

  const BATCH_SIZE = 20;
  const CONC = 4;
  const batches = [];
  for (let i = 0; i < suspectPairs.length; i += BATCH_SIZE) {
    batches.push(suspectPairs.slice(i, i + BATCH_SIZE));
  }

  const pairMap = new Map(suspectPairs.map((x) => [x.item.id, x]));
  const verdictMap = new Map();

  for (let i = 0; i < batches.length; i += CONC) {
    const slice = batches.slice(i, i + CONC);
    const results = await Promise.all(slice.map((b) => judgeBatchPairs(b)));
    for (const arr of results) {
      for (const v of arr) {
        if (v && v.id) verdictMap.set(v.id, v);
      }
    }
    process.stdout.write(`  pairs 复核进度: ${Math.min((i + CONC) * BATCH_SIZE, suspectPairs.length)}/${suspectPairs.length}\r`);
  }
  console.log("");

  for (const x of suspectPairs) {
    const v = verdictMap.get(x.item.id);
    if (v?.action === "PURGE") {
      purgePairItems.push({ ...x.item, flags: x.reasons, judge_reason: v.reason || "" });
    } else {
      keptPairItems.push({ ...x.item, flags: x.reasons, judge_reason: v?.reason || "未判删" });
    }
  }

  if (suspectPb.length) {
    for (let i = 0; i < suspectPb.length; i += 20) {
      const b = suspectPb.slice(i, i + 20);
      const res = await judgeBatchPlaybook(b);
      const vMap = new Map(res.map((v) => [v.id, v]));
      for (const x of b) {
        const v = vMap.get(x.item.id);
        if (v?.action === "PURGE") {
          purgePbItems.push({ ...x.item, flags: x.reasons, judge_reason: v.reason || "" });
        } else {
          keptPbItems.push({ ...x.item, flags: x.reasons, judge_reason: v?.reason || "未判删" });
        }
      }
    }
  }

  fs.writeFileSync(
    auditFile,
    JSON.stringify(
      {
        generatedAt: new Date().toISOString(),
        totalPairsBefore: pairs.length,
        suspectPairsCount: suspectPairs.length,
        purgePairsCount: purgePairItems.length,
        keptPairsCount: keptPairItems.length,
        totalPbBefore: pbList.length,
        suspectPbCount: suspectPb.length,
        purgePbCount: purgePbItems.length,
        purgePairs: purgePairItems,
        keptPairs: keptPairItems,
        purgePlaybook: purgePbItems,
        keptPlaybook: keptPbItems,
      },
      null,
      2,
    ) + "\n",
    "utf8",
  );
  console.log(`已保存审计报表: ${auditFile}`);
}

const byFlag = {};
const byStage = {};
for (const p of purgePairItems) {
  byStage[p.stage] = (byStage[p.stage] || 0) + 1;
  for (const f of p.flags || []) byFlag[f] = (byFlag[f] || 0) + 1;
}

console.log(`\n=== qwen3.7-plus 独立复核汇总 (dryRun=${DRY_RUN}) ===`);
console.log(`mikey_pairs: 确认清除 ${purgePairItems.length} 条 | 复核保留 ${keptPairItems.length} 条 | 清洗后总计: ${pairs.length - purgePairItems.length} 条`);
console.log("清除阶段分布:", byStage);
console.log("清除线索分布:", byFlag);
console.log(`playbook   : 确认清除 ${purgePbItems.length} 条 | 复核保留 ${keptPbItems.length} 条`);

console.log("\n抽样 20 条确认清除的 pairs 毒饵:");
for (const p of purgePairItems.slice(0, 20)) {
  console.log(`  [PURGE ${p.id}][${p.stage}] 她「${p.her}」 -> 回「${p.reply}」 | ${p.judge_reason}`);
}
if (purgePbItems.length) {
  console.log("\n确认清除的 playbook 规则:");
  for (const r of purgePbItems.slice(0, 10)) {
    console.log(`  [PURGE ${r.id}][${r.stage}] when: ${r.when} -> do: ${r.do} | ${r.judge_reason}`);
  }
}
console.log("\n抽样 10 条边界复核保留的 pairs:");
for (const p of keptPairItems.slice(0, 10)) {
  console.log(`  [KEEP  ${p.id}][${p.stage}] 她「${p.her}」 -> 回「${p.reply}」 | ${p.judge_reason}`);
}

if (DRY_RUN) {
  console.log("\n✅ --dry-run 完成。确认无误后运行 `node tools/purge_corpus_poison.mjs --apply --from-audit` 执行云端清理。");
  process.exit(0);
}

// ---------- 执行本地 + 远程 D1 + 远程 Vectorize 清理 ----------
const purgePairIds = new Set(purgePairItems.map((x) => x.id));
const purgePbIds = new Set(purgePbItems.map((x) => x.id));

if (purgePairIds.size > 0) {
  const cleanPairs = pairs.filter((p) => !purgePairIds.has(p.id));
  fs.writeFileSync(pairsFile, JSON.stringify({ version: 1, count: cleanPairs.length, items: cleanPairs }, null, 2) + "\n", "utf8");
  console.log(`\n✅ 已更新本地 ${pairsFile}: ${pairs.length} -> ${cleanPairs.length} 条`);

  const sqlDir = path.join(ROOT, ".tmp/d1_purge");
  fs.mkdirSync(sqlDir, { recursive: true });
  const sqlPath = path.join(sqlDir, "01_purge_pairs.sql");
  const idList = [...purgePairIds];
  const stmts = [];
  for (let i = 0; i < idList.length; i += 80) {
    const chunk = idList.slice(i, i + 80).map(sqlStr).join(",");
    stmts.push(`DELETE FROM pair_items WHERE id IN (${chunk});`);
  }
  fs.writeFileSync(sqlPath, stmts.join("\n") + "\n", "utf8");
  console.log(`正在从远程 D1 banju-api (pair_items) 删除 ${idList.length} 条毒饵...`);
  execWrangler(["d1", "execute", "banju-api", "--remote", "--file", sqlPath]);

  console.log(`正在从远程 Cloudflare Vectorize banju-pairs 删除 ${idList.length} 条向量...`);
  for (let i = 0; i < idList.length; i += 100) {
    const chunk = idList.slice(i, i + 100);
    execWrangler(["vectorize", "delete-vectors", "banju-pairs", "--ids", ...chunk]);
  }
  console.log(`✅ banju-pairs 云端毒饵清扫完成！`);
}

if (purgePbIds.size > 0) {
  const cleanPb = pbList.filter((r) => !purgePbIds.has(r.id));
  const nextPbPayload = pbKey
    ? { ...pbRaw, ...(typeof pbRaw.count === "number" ? { count: cleanPb.length } : {}), [pbKey]: cleanPb }
    : cleanPb;
  fs.writeFileSync(pbFile, JSON.stringify(nextPbPayload, null, 2) + "\n", "utf8");
  console.log(`\n✅ 已更新本地 ${pbFile}: ${pbList.length} -> ${cleanPb.length} 条`);

  const sqlDir = path.join(ROOT, ".tmp/d1_purge");
  fs.mkdirSync(sqlDir, { recursive: true });
  const sqlPath = path.join(sqlDir, "02_purge_pb.sql");
  const idList = [...purgePbIds];
  const stmts = [];
  for (let i = 0; i < idList.length; i += 80) {
    const chunk = idList.slice(i, i + 80).map(sqlStr).join(",");
    stmts.push(`DELETE FROM pb_rules WHERE id IN (${chunk});`);
  }
  fs.writeFileSync(sqlPath, stmts.join("\n") + "\n", "utf8");
  console.log(`正在从远程 D1 banju-api (pb_rules) 删除 ${idList.length} 条毒饵规则...`);
  execWrangler(["d1", "execute", "banju-api", "--remote", "--file", sqlPath]);

  console.log(`正在从远程 Cloudflare Vectorize banju-pb 删除 ${idList.length} 条向量...`);
  for (let i = 0; i < idList.length; i += 100) {
    const chunk = idList.slice(i, i + 100);
    execWrangler(["vectorize", "delete-vectors", "banju-pb", "--ids", ...chunk]);
  }
  console.log(`✅ banju-pb 云端毒饵清扫完成！`);
}

console.log("\n🎉 云端旧库毒饵大清扫全部落地！");
