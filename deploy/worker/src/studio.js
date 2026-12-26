/**
 * 半句 4.3 · 无状态智能工作室端点（挂载于 banju-relay，绝不落盘用户对话原文）：
 *   1. POST /api/distill —— #5 自动人物画像增量蒸馏（工作作息 / 喜好 / 情绪软肋 / 绝对雷区 / 未兑现约定 / 踩坑复盘 + 自动淘汰过期事实）
 *   2. POST /api/report  —— #6 整段关系体检报告（双边投入诊断 / 她最吃你的话术风格 / 最掉分 3 次复盘 / 下一阶段 3 步破局路线图）
 *   3. POST /api/spar    —— #6 高难场景 6 轮 AI 对手沙盘陪练（6 大高难人设实时扮演 + 逐轮 0-100 打分纠偏 + 终局复盘）
 *
 * 额度与隐私：
 *   - 仅限登录账号或内部测试口令调用，各自独立日限流，不扣用户日常写话术额度；
 *   - 纯内存处理，不写聊天原文进 D1。
 */
import { rateLimit } from "./ratelimit.js";

const MAX_STUDIO_BODY = 256 * 1024;

export const SPAR_PERSONAS = {
  cool_alpha: {
    id: "cool_alpha",
    name: "高冷职场御姐",
    difficulty: "高难",
    tag: "反感查户口 · 吃平视反差",
    opening: "刚开完会，有事直接说",
    prompt: "你扮演一位 28 岁高冷理性、事业心强的职场御姐。微信回复简短克制（6-22字），极度反感查户口、跪舔夸好看、油腻土味和低位讨好；只有当男生展现松弛感、平视调侃、有自己节奏或幽默反差时，你才会慢慢松口、甚至反逗他。",
  },
  shit_tester: {
    id: "shit_tester",
    name: "高频废测女王",
    difficulty: "高难",
    tag: "专测框架 · 辩解就掉分",
    opening: "你是不是对每个女生都这么会聊啊",
    prompt: "你扮演一位聪明爱试探、经常抛一致性测试（废测）的女生。回复 6-24 字，带点坏笑和挑衅。男生只要急着发誓自证、解释辩白或低头认错，你就觉得无趣降温；只有他四两拨千斤、自信反调侃或大方认下反客为主时，你才觉得有趣并升温。",
  },
  jealous_irony: {
    id: "jealous_irony",
    name: "吃醋反话精",
    difficulty: "高难",
    tag: "嘴硬心软 · 顺着退就炸",
    opening: "行吧，你忙你的吧，不用管我",
    prompt: "你扮演一位刚刚因为男生晚回/和别人聚会而有点吃醋委屈、嘴上疯狂说反话的暧昧期女生。回复 6-24 字，表面冷硬说「没事」「随便」「挺好的」，其实想被轻哄和偏爱；男生如果真傻傻说「好那你早点睡」或讲大道理你就更冷，如果带着坏笑点破或霸道给偏爱你就口嫌体正直地软下来。",
  },
  private_asd: {
    id: "private_asd",
    name: "面子矜持叠甲",
    difficulty: "极难",
    tag: "假性矜持 · 需低压力台阶",
    opening: "去你那儿不太好吧，咱们进展是不是太快了哈哈",
    prompt: "你扮演一位对男生很有好感但爱面子、在升温约会或私密空间邀约时会下意识叠甲矜持的女生。回复 8-24 字。如果男生急着发誓「我什么都不会做」显得虚伪、或者硬逼、或者立刻怂了退缩，你就凉掉；如果他轻松调侃卸下压力、给一个体面随时能撤的小台阶，你就顺水推舟答应。",
  },
  cold_icebreak: {
    id: "cold_icebreak",
    name: "冷战破冰试探",
    difficulty: "高难",
    tag: "傲娇递台阶 · 别翻旧账",
    opening: "对了，我上次落你那儿的充电器还在吗",
    prompt: "你扮演一位和男生冷战两天后、拉不下脸直接道歉于是借小事主动递台阶破冰的女生。回复 6-22 字。男生只要翻旧账、阴阳怪气或低位卑微认错，你就会重新端起来；只要他松弛接梗、顺势幽默化解并给见面机会，氛围就迅速回暖。",
  },
  gold_tester: {
    id: "gold_tester",
    name: "抬价框架考验",
    difficulty: "极难",
    tag: "防舔狗买单 · 守住价值框架",
    opening: "闺蜜说新开那家 800 一位的日料超好吃，好想去呀",
    prompt: "你扮演一位习惯用高消费暗示测试男生框架与边界的漂亮女生。回复 8-24 字。如果男生急着拍胸脯说「我请你去」当冤大头，你会轻视他；如果他抠门说教「太贵了不值」，你会觉得小气；只有他轻松接梗幽默反转、守住价值不卑不亢，你才会高看他一眼。",
  },
};

const DISTILL_SYSTEM = `你是「半句」的恋爱长期记忆与人物画像蒸馏专家。
你的任务是从一段真实的微信聊天记录与已有档案里，做一次冷静、精准、绝不脑补的「增量人物画像蒸馏」，输出严格单行 JSON（禁止 Markdown 代码块与额外解释）。

严格原则：
1. 只提炼对话中**明确出现**的客观信息，宁缺毋滥，绝不编造她没说过的职业、喜好、MBTI 或约定；
2. 把「她」的信息和「我」的信息严格区分，只沉淀关于「她」的画像；
3. 自动排查已有记忆（existing_facts）中已经过期、翻篇、已被新情况取代或明显是误记的条目，放入 stale_facts 供自动淘汰；
4. 每条保持极短高密度中文，方便直接注入后续每轮判断和写话术提示词。

输出严格 JSON 格式：
{"summary":"20-50字她的核心气质、说话风格与互动特征","schedule":"10-36字她的工作/学习与作息规律（无明确信息填空串）","likes":["宠物/美食/爱好，最多8项"],"soft_spots":"12-40字她的情绪软肋与最吃哪一套互动方式","taboo":["绝对雷区/忌口/讨厌的点，最多6项"],"promises":["对话里尚未兑现的约定或口头承诺，最多5项"],"lessons":["从历史互动看出的踩坑教训或加分规律，最多4项"],"mbti":"16型或空串","zodiac":"星座名不含座或空串","stage":"初识|网聊|暧昧|约会|关系|摩擦|空串","stale_facts":["existing_facts中已过期或应淘汰的原句，最多6项"]}`;

const REPORT_SYSTEM = `你是「半句」的顶级 1 对 1 恋爱关系体检与复盘顾问（Mikey 实战体系，犀利、说人话、直击本质、绝不灌鸡汤）。
你会收到这段关系的量化数据（总记录数、她投入比、首回延迟、热度走势）、采纳统计、关键拐点以及对话抽样。
请生成一份一针见血的「整段关系体检报告」，输出严格单行 JSON（禁止 Markdown 代码块与额外解释）：
{"grade":"S|A|B|C|D","score":72,"verdict":"14-38字犀利精准的关系总评","best_styles":[{"style":"4-10字风格名","why":"14-34字为什么她吃这一套","example":"8-22字示范句"}],"top_mistakes":[{"moment":"6-14字当时场景","her_said":"她当时说了什么（<=28字）","my_mistake":"12-30字哪里丢分/低位了","better_reply":"8-22字高手示范当时怎么回"}],"roadmap":[{"step":"第1步","goal":"6-12字阶段目标","action":"14-38字具体动作","red_line":"10-26字这步绝对不能碰的红线"}],"window_advice":"16-48字当前出击窗口与整体节奏建议"}

要求：
- best_styles 给 2-3 条，紧扣她的性格和记录里的真实正反馈；
- top_mistakes 最多 3 条，必须基于提供的对话或低分节点，没明显大错就指出可以更进一步的细节；
- roadmap 固定 3 步（第1步/第2步/第3步），可执行、不空泛；
- 所有示范句严格遵守半句 Prompt OS 活人微信口语法（6–18字为主，不加句号、不油腻、不说教、不用网课对联腔，严禁喝温水/早点睡/先聊着/改天你定等套话）。`;

const VALID_MBTI = new Set([
  "INTJ", "INTP", "ENTJ", "ENTP", "INFJ", "INFP", "ENFJ", "ENFP",
  "ISTJ", "ISFJ", "ESTJ", "ESFJ", "ISTP", "ISFP", "ESTP", "ESFP",
]);
const VALID_ZODIAC = new Set([
  "白羊", "金牛", "双子", "巨蟹", "狮子", "处女", "天秤", "天蝎", "射手", "摩羯", "水瓶", "双鱼",
]);
const VALID_STAGES = new Set(["初识", "网聊", "暧昧", "约会", "关系", "摩擦"]);

function parseJsonLoose(raw) {
  const clean = String(raw || "")
    .replace(/<think>[\s\S]*?<\/think>/gi, "")
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/```$/i, "")
    .trim();
  const s = clean.indexOf("{");
  const e = clean.lastIndexOf("}");
  if (s < 0 || e <= s) return null;
  try {
    return JSON.parse(clean.slice(s, e + 1));
  } catch {
    return null;
  }
}

function cleanStrList(arr, maxItems, maxLen) {
  if (!Array.isArray(arr)) return [];
  const out = [];
  const seen = new Set();
  for (const x of arr) {
    const s = String(x || "").trim().replace(/^[「『"']|[」』"']$/g, "").slice(0, maxLen);
    if (s.length < 2 || /^(无|没有|暂无|未知)$/.test(s) || seen.has(s)) continue;
    seen.add(s);
    out.push(s);
    if (out.length >= maxItems) break;
  }
  return out;
}

export function normalizeDistillPayload(parsed) {
  if (!parsed || typeof parsed !== "object") return null;
  const rawMbti = String(parsed.mbti || "").trim().toUpperCase();
  const rawZodiac = String(parsed.zodiac || "").trim().replace(/座$/, "");
  const rawStage = String(parsed.stage || "").trim();
  return {
    summary: String(parsed.summary || "").trim().slice(0, 90),
    schedule: String(parsed.schedule || "").trim().slice(0, 64),
    likes: cleanStrList(parsed.likes, 8, 18),
    soft_spots: String(parsed.soft_spots || "").trim().slice(0, 72),
    taboo: cleanStrList(parsed.taboo, 6, 24),
    promises: cleanStrList(parsed.promises, 5, 32),
    lessons: cleanStrList(parsed.lessons, 4, 42),
    mbti: VALID_MBTI.has(rawMbti) ? rawMbti : "",
    zodiac: VALID_ZODIAC.has(rawZodiac) ? rawZodiac : "",
    stage: VALID_STAGES.has(rawStage) ? rawStage : "",
    stale_facts: cleanStrList(parsed.stale_facts, 6, 48),
  };
}

export function normalizeReportPayload(parsed) {
  if (!parsed || typeof parsed !== "object") return null;
  const rawGrade = String(parsed.grade || "B").trim().toUpperCase();
  const grade = ["S", "A", "B", "C", "D"].includes(rawGrade) ? rawGrade : "B";
  const rawScore = Number(parsed.score);
  const score = Number.isFinite(rawScore) ? Math.max(10, Math.min(99, Math.round(rawScore))) : 68;
  const verdict = String(parsed.verdict || "").trim().slice(0, 72);
  if (!verdict) return null;

  const best_styles = (Array.isArray(parsed.best_styles) ? parsed.best_styles : [])
    .map((x) => ({
      style: String(x?.style || "").trim().slice(0, 18),
      why: String(x?.why || "").trim().slice(0, 64),
      example: String(x?.example || "").trim().replace(/^[「『"']|[」』"']$/g, "").slice(0, 36),
    }))
    .filter((x) => x.style && x.why)
    .slice(0, 3);

  const top_mistakes = (Array.isArray(parsed.top_mistakes) ? parsed.top_mistakes : [])
    .map((x) => ({
      moment: String(x?.moment || "").trim().slice(0, 24),
      her_said: String(x?.her_said || "").trim().slice(0, 44),
      my_mistake: String(x?.my_mistake || "").trim().slice(0, 56),
      better_reply: String(x?.better_reply || "").trim().replace(/^[「『"']|[」』"']$/g, "").slice(0, 36),
    }))
    .filter((x) => x.my_mistake && x.better_reply)
    .slice(0, 3);

  const roadmap = (Array.isArray(parsed.roadmap) ? parsed.roadmap : [])
    .map((x, idx) => ({
      step: String(x?.step || `第${idx + 1}步`).trim().slice(0, 12),
      goal: String(x?.goal || "").trim().slice(0, 24),
      action: String(x?.action || "").trim().slice(0, 64),
      red_line: String(x?.red_line || "").trim().slice(0, 48),
    }))
    .filter((x) => x.goal && x.action)
    .slice(0, 3);

  return {
    grade,
    score,
    verdict,
    best_styles,
    top_mistakes,
    roadmap,
    window_advice: String(parsed.window_advice || "").trim().slice(0, 88),
  };
}

export function normalizeSparPayload(parsed, prevHeat, turnNo) {
  if (!parsed || typeof parsed !== "object") return null;
  const rawScore = Number(parsed.score);
  const score = Number.isFinite(rawScore) ? Math.max(0, Math.min(100, Math.round(rawScore))) : 65;
  const rawDelta = Number(parsed.heat_delta);
  const heat_delta = Number.isFinite(rawDelta)
    ? Math.max(-25, Math.min(25, Math.round(rawDelta)))
    : score >= 80
      ? 12
      : score <= 45
        ? -12
        : 2;
  const new_heat = Math.max(5, Math.min(100, Math.round((Number(prevHeat) || 50) + heat_delta)));
  const critique = String(parsed.critique || "").trim().slice(0, 68);
  const better_reply = String(parsed.better_reply || "").trim().replace(/^[「『"']|[」』"']$/g, "").slice(0, 36);
  const her_next = String(parsed.her_next || "").trim().replace(/^[「『"']|[」』"']$/g, "").slice(0, 64);
  if (!critique || !her_next) return null;

  let final_summary = null;
  if (turnNo >= 6 && parsed.final_summary && typeof parsed.final_summary === "object") {
    const fs = parsed.final_summary;
    const rk = String(fs.rank || "").trim().toUpperCase();
    final_summary = {
      rank: ["S", "A", "B", "C", "D"].includes(rk) ? rk : score >= 80 ? "A" : "B",
      verdict: String(fs.verdict || "").trim().slice(0, 72),
      strengths: cleanStrList(fs.strengths, 3, 36),
      weaknesses: cleanStrList(fs.weaknesses, 3, 36),
      next_drill: String(fs.next_drill || "").trim().slice(0, 56),
    };
  }
  return { score, heat_delta, new_heat, critique, better_reply, her_next, ...(final_summary ? { final_summary } : {}) };
}

async function authStudio(request, env, kind, limitPerDay) {
  const code = (request.headers.get("x-banju-token") || "").trim();
  const demoKey = (request.headers.get("x-banju-demo-key") || "").trim();
  const isInternal = Boolean(demoKey && env.SEARCH_KEY && demoKey === env.SEARCH_KEY);
  let user = null;
  if (!isInternal) {
    if (!code) return { ok: false, status: 401, error: "该功能需要登录账号（免费使用，不扣日常写话术额度）" };
    if (env.DB) {
      user = await env.DB.prepare("SELECT id, disabled FROM users WHERE token = ?").bind(code).first();
      if (!user) return { ok: false, status: 401, error: "账号码无效" };
      if (user.disabled) return { ok: false, status: 403, error: "这个账号已停用" };
    }
    const scope = user?.id ? `u:${user.id}` : undefined;
    const cap = await rateLimit(env, request, `studio_${kind}`, limitPerDay, 86400, scope);
    if (!cap.ok) return { ok: false, status: 429, error: `今日次数已达上限（${limitPerDay} 次），明天自动重置` };
  }
  return { ok: true, user, isInternal };
}

async function readStudioJson(request) {
  const cl = Number(request.headers.get("content-length") || "0");
  if (cl > MAX_STUDIO_BODY) return { error: "请求体太大", status: 413 };
  const raw = await request.text();
  if (raw.length > MAX_STUDIO_BODY) return { error: "请求体太大", status: 413 };
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { error: "body 必须是 JSON 对象", status: 400 };
    }
    return { body: parsed };
  } catch {
    return { error: "body 不是合法 JSON", status: 400 };
  }
}

async function runStudioLlm(deps, request, env, ctx, { system, user, maxTokens = 900, temperature = 0.25, tier = "arbiter" }) {
  const targets = deps.hostedTargetsFor(env, tier, false);
  if (!targets.length) return { ok: false, status: 503, error: "服务端未配置可用模型通道" };
  const payload = {
    temperature,
    max_tokens: maxTokens,
    enable_thinking: false,
    messages: [
      { role: "system", content: system },
      { role: "user", content: user },
    ],
  };
  const attempts = ctx ? [] : undefined;
  const { upstream, usedModel } = await deps.fetchUpstream(targets, request, payload, JSON.stringify(payload), tier, attempts);
  if (attempts?.length) ctx.waitUntil(deps.recordProviderAttempts(env, attempts));
  if (!upstream || !upstream.ok) {
    return { ok: false, status: 502, error: "模型通道暂时繁忙，请稍后再试" };
  }
  const j = await upstream.json().catch(() => null);
  const content = j?.choices?.[0]?.message?.content || "";
  const parsed = parseJsonLoose(content);
  if (!parsed) {
    return { ok: false, status: 502, error: "模型输出格式异常，请重试" };
  }
  return { ok: true, parsed, model: usedModel };
}

export async function handleDistill(request, env, ctx, deps) {
  if (request.method !== "POST") return deps.json({ error: "只支持 POST" }, 405);
  const gate = await authStudio(request, env, "distill", Number(env.STUDIO_DISTILL_LIMIT || "15"));
  if (!gate.ok) return deps.json({ error: gate.error }, gate.status);

  const got = await readStudioJson(request);
  if (got.error) return deps.json({ error: got.error }, got.status);
  const b = got.body;

  const messages = (Array.isArray(b.messages) ? b.messages : [])
    .map((m) => String(m || "").trim().slice(0, 240))
    .filter(Boolean)
    .slice(-140);
  if (messages.length < 3) {
    return deps.json({ error: "聊天记录太少（至少需要 3 句才能蒸馏动态画像）" }, 400);
  }
  const existingProfile = b.existing_profile && typeof b.existing_profile === "object" ? b.existing_profile : {};
  const existingFacts = (Array.isArray(b.existing_facts) ? b.existing_facts : [])
    .map((x) => String(x || "").trim().slice(0, 80))
    .filter(Boolean)
    .slice(-30);

  const userPrompt = [
    `【已有关系档案】：${JSON.stringify(existingProfile).slice(0, 900)}`,
    existingFacts.length ? `【已有长期记忆条目（请挑出已过期/翻篇的放进 stale_facts）】：\n- ${existingFacts.join("\n- ")}` : "",
    `【近期聊天记录（共 ${messages.length} 句，旧→新）】：\n${messages.join("\n").slice(0, 14000)}`,
    "请做一次精准的增量人物画像蒸馏，只保留确定有据的洞察并淘汰过期旧事实，输出单行 JSON。",
  ].filter(Boolean).join("\n\n");

  const r = await runStudioLlm(deps, request, env, ctx, {
    system: DISTILL_SYSTEM,
    user: userPrompt,
    maxTokens: 900,
    temperature: 0.18,
    tier: "arbiter",
  });
  if (!r.ok) return deps.json({ error: r.error }, r.status);
  const data = normalizeDistillPayload(r.parsed);
  if (!data) return deps.json({ error: "画像蒸馏解析失败，请重试" }, 502);
  return deps.json({ ok: true, distill: data, model: r.model, analyzed_messages: messages.length });
}

export async function handleReport(request, env, ctx, deps) {
  if (request.method !== "POST") return deps.json({ error: "只支持 POST" }, 405);
  const gate = await authStudio(request, env, "report", Number(env.STUDIO_REPORT_LIMIT || "10"));
  if (!gate.ok) return deps.json({ error: gate.error }, gate.status);

  const got = await readStudioJson(request);
  if (got.error) return deps.json({ error: got.error }, got.status);
  const b = got.body;

  const sample = (Array.isArray(b.sample_transcript) ? b.sample_transcript : [])
    .map((m) => String(m || "").trim().slice(0, 220))
    .filter(Boolean)
    .slice(-100);
  const metrics = b.metrics && typeof b.metrics === "object" ? b.metrics : {};
  const profile = b.profile && typeof b.profile === "object" ? b.profile : {};
  const lowTurns = (Array.isArray(b.low_turns) ? b.low_turns : []).slice(0, 6);

  if (sample.length < 3 && Number(metrics.totalMsgs || 0) < 3) {
    return deps.json({ error: "记录样本太少，先多聊几轮或导入历史记录再生成体检报告" }, 400);
  }

  const userPrompt = [
    `【对象档案】：${JSON.stringify(profile).slice(0, 800)}`,
    `【全量量化指标】：${JSON.stringify(metrics).slice(0, 1200)}`,
    lowTurns.length ? `【近期降温/低分/踩坑回合】：${JSON.stringify(lowTurns).slice(0, 1500)}` : "",
    sample.length ? `【代表性对话摘录（共 ${sample.length} 句）】：\n${sample.join("\n").slice(0, 12000)}` : "",
    "请生成一针见血的整段关系体检报告单行 JSON。",
  ].filter(Boolean).join("\n\n");

  const r = await runStudioLlm(deps, request, env, ctx, {
    system: REPORT_SYSTEM,
    user: userPrompt,
    maxTokens: 1100,
    temperature: 0.25,
    tier: "arbiter",
  });
  if (!r.ok) return deps.json({ error: r.error }, r.status);
  const report = normalizeReportPayload(r.parsed);
  if (!report) return deps.json({ error: "关系体检报告解析失败，请重试" }, 502);
  return deps.json({ ok: true, report, model: r.model });
}

export async function handleSpar(request, env, ctx, deps) {
  if (request.method !== "POST") return deps.json({ error: "只支持 POST" }, 405);
  const gate = await authStudio(request, env, "spar", Number(env.STUDIO_SPAR_LIMIT || "40"));
  if (!gate.ok) return deps.json({ error: gate.error }, gate.status);

  const got = await readStudioJson(request);
  if (got.error) return deps.json({ error: got.error }, got.status);
  const b = got.body;

  const personaId = String(b.persona_id || "cool_alpha").trim();
  const persona = SPAR_PERSONAS[personaId] || SPAR_PERSONAS.cool_alpha;
  const userReply = String(b.user_reply || "").trim().slice(0, 200);
  if (!userReply) return deps.json({ error: "先输入你要发给她的这一句" }, 400);

  const turnNo = Math.max(1, Math.min(6, Number(b.turn_no) || 1));
  const prevHeat = Math.max(5, Math.min(100, Number(b.heat) || 50));
  const history = (Array.isArray(b.history) ? b.history : [])
    .map((h) => ({
      role: h?.role === "me" ? "我" : "她",
      text: String(h?.text || "").trim().slice(0, 160),
    }))
    .filter((h) => h.text)
    .slice(-16);

  const sparSystem = `你在「半句」AI 对手沙盘陪练中同时担任两个角色：
1. 【实战对手】：${persona.prompt}
2. 【毒舌实战教练】：严格按半句 Prompt OS v5.1 高框架微信实战标准（松弛感、抓上文词反咬、具象生活画面、不跪舔、不查户口、不自证辩解、真难受时温暖共情零说教、善用轻调侃与低压力台阶）给男生刚发的这一句打 0-100 分，指出哪里好或踩了什么雷，并给一句 6-18 字活人示范回复（禁句号、禁网课对联、禁喝温水/先聊着/当撒娇收了等套话）。

严格输出单行 JSON（禁止 Markdown 代码块与额外解释）：
${
  turnNo >= 6
    ? '{"score":78,"heat_delta":8,"critique":"12-34字本轮一针见血点评","better_reply":"8-20字更优示范句","her_next":"她收到这句后的第6轮终局真实微信回复（6-26字）","final_summary":{"rank":"S|A|B|C|D","verdict":"14-36字6轮全局实战总评","strengths":["亮点1","亮点2"],"weaknesses":["短板1","短板2"],"next_drill":"下一步最值得针对练习的方向"}}'
    : '{"score":78,"heat_delta":8,"critique":"12-34字本轮一针见血点评","better_reply":"8-20字更优示范句","her_next":"她收到这句后的真实微信反应（6-26字，严格贴合人设，推动下一轮拉扯）"}'
}`;

  const histText = history.length
    ? history.map((h) => `${h.role}：${h.text}`).join("\n")
    : `她：${persona.opening}`;

  const userPrompt = [
    `当前第 ${turnNo}/6 轮，当前互动热度：${prevHeat}/100。`,
    `【沙盘对话上文】：\n${histText}`,
    `【男生刚发出的回复】：${userReply}`,
    "请先以教练视角严格客观打分点评（低位讨好/查户口/长篇辩解必须扣分，松弛反咬/高框架推进给高分），再以该人设视角给出她最真实的微信反应。",
  ].join("\n\n");

  const r = await runStudioLlm(deps, request, env, ctx, {
    system: sparSystem,
    user: userPrompt,
    maxTokens: turnNo >= 6 ? 750 : 480,
    temperature: 0.45,
    tier: "draft",
  });
  if (!r.ok) return deps.json({ error: r.error }, r.status);
  const turn = normalizeSparPayload(r.parsed, prevHeat, turnNo);
  if (!turn) return deps.json({ error: "沙盘陪练响应解析失败，请重试" }, 502);
  return deps.json({ ok: true, persona_id: persona.id, turn_no: turnNo, ...turn, model: r.model });
}
