/**
 * 零成本双层开源多模态读图通道（POST /api/vision）：
 *   - 主力：智谱 `glm-4v-flash`（UPSTREAM_KEY · 官方长期免费，中文微信气泡 & 朋友圈最稳）
 *   - 备援：Groq `meta-llama/llama-4-scout-17b-16e-instruct`（GROQ_API_KEY · 免费 1,000 次/天，接住智谱并发 429）
 *   - 严格隔离：绝不触碰火山 Ark 付费余额，也绝不消耗 Cloudflare Workers AI 的 10,000 Neurons/天 检索重排池。
 *   - 防刷省流：图片内容 SHA-256 24 小时 D1 缓存 + 账号/IP 双重日限流 + 950KB 上限。
 *
 * 自动识别两种高频恋爱场景：
 *   1) kind = "chat"    ：微信/社交聊天截图 → 严格区分左白气泡（她）与右绿气泡（我）、表情包/语音条/时间间隔；
 *   2) kind = "moments" ：朋友圈截图 / 自拍 / 生活照 → 捕捉画面具体细节，输出 3 条不油腻有反差的破冰开场或评论。
 */
import { rateLimit } from "./ratelimit.js";

const ZHIPU_URL = "https://open.bigmodel.cn/api/paas/v4/chat/completions";
const GROQ_URL = "https://api.groq.com/openai/v1/chat/completions";
const MAX_IMAGE_BODY = 1_100_000; // ~1.05MB JSON body（前端已压缩至 <=1080px JPEG，通常 80-250KB）
const VISION_TIMEOUT_MS = 18_000;
export const CACHE_TTL_S = 86_400; // 24 小时同图免重复调用

const VISION_SYSTEM = `你是「半句」的恋爱聊天截图与朋友圈多模态识别助手。看懂用户发来的图片，严格按单行 JSON 输出（禁止解释、禁止 Markdown 代码块）。

先判断图片类型：
【类型 A：社交聊天截图（微信/QQ/小红书/探探/Soul/短信对话界面）】
- 必须按从上到下时间顺序逐条提取所有清晰可读的气泡（最多 50 条）；
- 严格区分说话人：左侧气泡（白底/深灰底）一定是 "她"，右侧气泡（绿底/蓝底）一定是 "我"；
- 忽略顶部手机电量/信号状态栏、底部输入框和键盘按钮；顶部居中对方昵称填到 contact_name；
- 重点精读非文字视觉线索（决定恋爱判断准确度的关键）：
  1) 表情包/贴纸/大表情：写出具体形象与情绪，例如 [表情包:委屈巴巴小猫抹眼泪]、[表情包:翻白眼无语]、[表情包:害羞捂脸笑]、[表情包:摸头比心]；
  2) 聊天内发送的照片/视频：写出具体画面，例如 [图片:窗边冰美式和橘猫]、[图片:对镜穿搭自拍]、[视频:夜市烤串摊]；
  3) 撤回/拍一拍/语音/通话/转账：用方括号保留，例如 [她撤回了一条消息]、[拍了拍你]、[语音 12"]、[语音通话 18分]、[转账]；
- 如有可见时间分隔条（如 22:15、昨天 23:40），填到该条消息的 time 字段；
- visual_summary：若截图里有表情包、图片、撤回、语音或明显时间拉长，用 14-48 字概括画面情绪信号（如：她连发两张委屈小猫表情包并撤回一条，明显带撒娇求哄信号）；若纯文字无视觉元素则填 ""；
- mood_signal：从 "热/粘人"、"温/俏皮"、"试探/傲娇"、"凉/敷衍"、"脆弱/求安慰" 中选最贴合的一项（拿不准填空串）；
- 输出格式：
{"kind":"chat","contact_name":"顶部昵称或空串","note":"10-24字节奏/情绪观察","visual_summary":"非文字视觉/表情包情绪概括或空串","mood_signal":"热/粘人|温/俏皮|试探/傲娇|凉/敷衍|脆弱/求安慰|空串","msgs":[{"side":"她或我","text":"气泡原话或方括号视觉标注","time":"可选时间"}]}

【类型 B：朋友圈截图 / 女生自拍 / 生活照 / 美食风景宠物照】
- 找出画面里最容易聊开的具体细节（3-5 个，如：窗边美式咖啡、桌上胶片相机、手里抱着银渐层猫、深夜灯光微醺、配文说周末放空），严禁空泛夸"好看/漂亮"；
- 若确实是个人朋友圈主页，提取页头昵称到 contact_name。interests 只填文案明确表达的偏好或画面反复出现的爱好；一张照片里的物品只进 details；
- subtext：10-30 字读懂她发这条动态真正想展示/试探的潜台词（例如：深夜晒微醺独酌图，核心是在放窗口等懂她的人来搭话）；
- comments：写 2 条发在朋友圈评论区的极短高情商评论（每条 5-14 字，轻描淡写、不跪舔、严禁「好美/女神/绝配/小姐姐/！」）：
  1) angle="轻调侃"
  2) angle="细节梗"
- openers：写 3 条私聊切入的破冰开场（每条 8-18 字，像真人随手发微信，自然口语逗号停顿，句尾不加句号和感叹号，紧扣画面一个具体细节制造轻松波动，禁止空夸外貌和客服舔狗腔）：
  1) angle="调侃反差"：抓画面一个小细节轻幽默吐槽或反差调侃，看完忍不住笑（例如：这咖啡看着比我昨天加班还苦）；
  2) angle="细节切入"：只点画面里别人容易忽略的鲜活切面，自然松弛（例如：桌角那台胶片机倒是挺抢镜）；
  3) angle="顺势勾搭"：给自然有画面感的共同场景或低压力顺手小钩子（例如：这家店我也惦记好久了，下次带路去尝尝）；
- avoid：1-2 条针对这张图最容易踩死的舔狗/油腻雷区评论（每条 10-28 字，例如：别评「好美」「女神」——一眼低位跪舔直接降维）；
- 输出格式：
{"kind":"moments","contact_name":"","caption":"朋友圈文案或空串","vibe":"6-14字画面氛围","subtext":"10-30字她发这条的潜台词/展示意图","details":["细节1","细节2","细节3"],"interests":[],"comments":[{"angle":"轻调侃","text":"评论1"},{"angle":"细节梗","text":"评论2"}],"openers":[{"angle":"调侃反差","text":"私聊1"},{"angle":"细节切入","text":"私聊2"},{"angle":"强势勾搭","text":"私聊3"}],"avoid":["雷区1","雷区2"]}`;

const PROFILE_SYSTEM = `你是朋友圈展示面编辑。用户主动上传的是自己的朋友圈主页，请按 Mikey 展示面框架审阅截图。
看首屏有没有清楚的封面与人物照片、真实生活切面、可见的兴趣和自然社交场景。指出照片重复、过于摆拍或记流水账等具体问题，优先提供能用真实生活取材的替换方案，说明选图、画面与排序。
评价只基于清楚可见的内容。不根据外貌、消费水平或朋友数量推断价值，截图未展示的内容只说明观察范围。
只输出单行 JSON：{"kind":"profile","summary":"80字内总体观察","findings":[{"item":"能定位的照片或区域","observation":"保留或调整的具体原因","suggestion":"可执行的替换或排序建议"}]}。最多三项。图片不适合时输出 {"kind":"not_profile"}。`;

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, x-banju-token, x-banju-demo-key",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function json(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { ...CORS, "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
  });
}

async function sha256Hex(str) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(str));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

let cacheTableReady = false;
async function ensureVisionCache(env) {
  if (!env.DB || cacheTableReady) return;
  try {
    await env.DB.prepare(
      "CREATE TABLE IF NOT EXISTS vision_cache (hash TEXT PRIMARY KEY, result TEXT NOT NULL, provider TEXT NOT NULL, created_at INTEGER NOT NULL)",
    ).run();
    cacheTableReady = true;
  } catch {
    /* 建表失败不阻断读图 */
  }
}

const MOOD_SIGNALS = new Set(["热/粘人", "温/俏皮", "试探/傲娇", "凉/敷衍", "脆弱/求安慰"]);

export function normalizeVisionPayload(parsed) {
  if (!parsed || typeof parsed !== "object") return null;
  if (parsed.kind === "chat") {
    const rawMsgs = Array.isArray(parsed.msgs) ? parsed.msgs : [];
    const msgs = [];
    for (const m of rawMsgs) {
      if (!m || typeof m !== "object") continue;
      const side = m.side === "我" || m.side === "me" ? "我" : "她";
      const text = String(m.text || "").trim().slice(0, 220);
      if (!text) continue;
      const time = m.time ? String(m.time).trim().slice(0, 24) : undefined;
      msgs.push(time ? { side, text, time } : { side, text });
      if (msgs.length >= 50) break;
    }
    if (!msgs.length) return null;
    const rawMood = String(parsed.mood_signal || "").trim();
    const mood_signal = MOOD_SIGNALS.has(rawMood) ? rawMood : "";
    const visual_summary = String(parsed.visual_summary || "").trim().slice(0, 80);
    return {
      kind: "chat",
      contact_name: String(parsed.contact_name || "").trim().slice(0, 32),
      note: String(parsed.note || "").trim().slice(0, 60),
      ...(visual_summary ? { visual_summary } : {}),
      ...(mood_signal ? { mood_signal } : {}),
      msgs,
      lines: msgs.map((m) => m.text),
      turns: msgs.map((m) => `${m.side}：${m.text}`),
    };
  }
  if (parsed.kind === "moments") {
    const details = (Array.isArray(parsed.details) ? parsed.details : [])
      .map((x) => String(x || "").trim().slice(0, 40))
      .filter(Boolean)
      .slice(0, 5);
    const comments = (Array.isArray(parsed.comments) ? parsed.comments : [])
      .map((c) => {
        if (!c || typeof c !== "object") return null;
        const text = String(c.text || "").trim().replace(/^["'「『]|["'」』]$/g, "").slice(0, 28);
        if (!text) return null;
        const angle = String(c.angle || "细节梗").trim().slice(0, 10);
        return { angle, text };
      })
      .filter(Boolean)
      .slice(0, 2);
    const openers = (Array.isArray(parsed.openers) ? parsed.openers : [])
      .map((o) => {
        if (!o || typeof o !== "object") return null;
        const text = String(o.text || "").trim().replace(/^["'「『]|["'」』]$/g, "").slice(0, 40);
        if (!text) return null;
        const angle = String(o.angle || "细节切入").trim().slice(0, 12);
        return { angle, text };
      })
      .filter(Boolean)
      .slice(0, 3);
    const avoid = (Array.isArray(parsed.avoid) ? parsed.avoid : [])
      .map((x) => String(x || "").trim().slice(0, 48))
      .filter(Boolean)
      .slice(0, 2);
    const subtext = String(parsed.subtext || "").trim().slice(0, 64);
    if (!details.length && !openers.length && !comments.length) return null;
    return {
      kind: "moments",
      contact_name: String(parsed.contact_name || "").trim().slice(0, 32),
      caption: String(parsed.caption || "").trim().slice(0, 140),
      vibe: String(parsed.vibe || "").trim().slice(0, 36),
      ...(subtext ? { subtext } : {}),
      details,
      interests: (Array.isArray(parsed.interests) ? parsed.interests : [])
        .filter((x) => typeof x === "string").map((x) => x.trim().slice(0, 24)).filter(Boolean).slice(0, 4),
      ...(comments.length ? { comments } : {}),
      openers,
      ...(avoid.length ? { avoid } : {}),
    };
  }
  if (parsed.kind === "profile") {
    const summary = typeof parsed.summary === "string" ? parsed.summary.trim().slice(0, 100) : "";
    const findings = (Array.isArray(parsed.findings) ? parsed.findings : []).map((row) => ({
      item: typeof row?.item === "string" ? row.item.trim().slice(0, 42) : "",
      observation: typeof row?.observation === "string" ? row.observation.trim().slice(0, 100) : "",
      suggestion: typeof row?.suggestion === "string" ? row.suggestion.trim().slice(0, 120) : "",
    })).filter((row) => row.item && row.observation && row.suggestion).slice(0, 3);
    return summary && findings.length ? { kind: "profile", summary, findings } : null;
  }
  return null;
}

function parseJsonFromModel(rawText) {
  const clean = String(rawText || "")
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

async function callProvider(target, dataUrl, hint) {
  const userText =
    hint === "profile"
      ? "请体检我的朋友圈主页，并给出针对截图的选图建议。"
      : hint === "chat"
      ? "这是一张社交聊天截图，请严格按左侧=她、右侧=我提取最多 50 条对话气泡，精准读出表情包情绪、图片内容、撤回与时间戳，输出规范 JSON。"
      : hint === "moments"
        ? "这是一张她的朋友圈截图或生活照/自拍，请解读她发这条的潜台词、提取画面细节，分别给出 2 条不舔狗的朋友圈评论、3 条私聊破冰开场和 1-2 条雷区避坑，输出规范 JSON。"
        : "请自动识别这张图是社交聊天截图还是朋友圈/生活照，完整读出表情包/图片情绪细节，并严格按要求输出单行 JSON。";

  const body = {
    model: target.model,
    temperature: 0.25,
    max_tokens: 1400,
    messages: [
      { role: "system", content: hint === "profile" ? PROFILE_SYSTEM : VISION_SYSTEM },
      {
        role: "user",
        content: [
          { type: "image_url", image_url: { url: dataUrl } },
          { type: "text", text: userText },
        ],
      },
    ],
  };

  const res = await fetch(target.url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${target.key}`,
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(VISION_TIMEOUT_MS),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    return { ok: false, status: res.status, detail: errText.slice(0, 160) };
  }
  const j = await res.json().catch(() => null);
  const content = j?.choices?.[0]?.message?.content;
  const parsed = parseJsonFromModel(content);
  if (hint === "profile" && parsed?.kind === "not_profile") return { ok: false, status: 422 };
  const norm = normalizeVisionPayload(parsed);
  if (!norm) {
    return { ok: false, status: 502, detail: "unparseable_vision_json" };
  }
  return { ok: true, data: norm, provider: target.label };
}

export async function handleVision(request, env) {
  if (request.method !== "POST") return json({ error: "只支持 POST" }, 405);

  const cl = Number(request.headers.get("content-length") || "0");
  if (cl > MAX_IMAGE_BODY) return json({ error: "图片太大，请压缩后再试（上限 1MB）" }, 413);

  // 鉴权：已登录用户或内部测试口令（避免公开匿名刷爆免费池）
  const code = (request.headers.get("x-banju-token") || "").trim();
  const demoKey = (request.headers.get("x-banju-demo-key") || "").trim();
  const isInternal = Boolean(demoKey && env.SEARCH_KEY && demoKey === env.SEARCH_KEY);
  let user = null;
  if (!isInternal) {
    if (!code) return json({ error: "云端视觉识别需要登录账号（未登录将自动使用本地文字识别）" }, 401);
    if (env.DB) {
      user = await env.DB.prepare("SELECT id, disabled FROM users WHERE token = ?").bind(code).first();
      if (!user) return json({ error: "账号码无效" }, 401);
      if (user.disabled) return json({ error: "账号已停用" }, 403);
    }
  }

  // 防刷限流：单账号 30 次/天、单 IP 60 次/天（不扣用户写话术额度）
  if (!isInternal) {
    const ipCap = await rateLimit(env, request, "vision_ip", Number(env.VISION_IP_LIMIT || "60"), 86400);
    if (!ipCap.ok) return json({ error: "今日读图次数已达上限，明天再来或直接粘贴文字" }, 429);
  }

  const rawBody = await request.text();
  if (rawBody.length > MAX_IMAGE_BODY) return json({ error: "图片太大，请压缩后再试" }, 413);
  let payload = {};
  try {
    payload = JSON.parse(rawBody);
  } catch {
    return json({ error: "body 不是合法 JSON" }, 400);
  }

  const dataUrl = String(payload.image || "").trim();
  if (!/^data:image\/(?:jpeg|jpg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(dataUrl)) {
    return json({ error: "图片格式无效（支持 JPG / PNG / WebP）" }, 400);
  }
  const hint = ["chat", "moments", "profile"].includes(payload.hint) ? payload.hint : "auto";

  // 1) 24h 内容哈希缓存：同图重复识别 0 消耗（v4 含表情包情绪直读与朋友圈评论/私聊双轨）
  const imgHash = await sha256Hex(`v4:${user?.id ?? (isInternal ? "internal" : code)}:${hint}:${dataUrl}`);
  if (env.DB) {
    await ensureVisionCache(env);
    try {
      const cached = await env.DB.prepare(
        "SELECT result, provider, created_at FROM vision_cache WHERE hash = ?",
      )
        .bind(imgHash)
        .first();
      const nowSec = Math.floor(Date.now() / 1000);
      if (cached && nowSec - Number(cached.created_at || 0) <= CACHE_TTL_S) {
        const parsed = JSON.parse(cached.result);
        return json({ ok: true, ...parsed, provider: cached.provider, cached: true });
      }
    } catch {
      /* 缓存读取失败忽略 */
    }
  }

  // IP 防刷仍在入口，只有未命中的有效图片消耗账号识别次数。
  if (user?.id) {
    const limit = Number(env.VISION_USER_LIMIT || "30");
    const uCap = await rateLimit(env, request, "vision_user", limit, 86400, `u:${user.id}`);
    if (!uCap.ok) return json({ error: `今日云端读图 ${limit} 次已用完，明天自动重置` }, 429);
  }
  // 2) 严格零成本双开源视觉小模型链：智谱 glm-4v-flash（永久免费）→ Groq llama-4-scout-17b（免费 1,000次/天）
  const targets = [];
  if (env.UPSTREAM_KEY) {
    targets.push({
      url: ZHIPU_URL,
      model: "glm-4v-flash",
      key: env.UPSTREAM_KEY,
      label: "智谱 GLM-4V-Flash",
    });
  }
  if (env.GROQ_API_KEY) {
    targets.push({
      url: GROQ_URL,
      model: "meta-llama/llama-4-scout-17b-16e-instruct",
      key: env.GROQ_API_KEY,
      label: "Groq Llama-4-Scout",
    });
  }
  if (!targets.length) {
    return json({ error: "服务端未配置免费视觉通道" }, 503);
  }

  const errors = [];
  for (const t of targets) {
    try {
      const r = await callProvider(t, dataUrl, hint);
      if (r.status === 422) return json({ error: "未看清朋友圈主页，请换一张包含主页首屏的截图" }, 422);
      if (r.ok && r.data && (hint === "profile" ? r.data.kind === "profile" : r.data.kind !== "profile")) {
        if (env.DB) {
          const nowSec = Math.floor(Date.now() / 1000);
          await env.DB.prepare(
            "INSERT OR REPLACE INTO vision_cache(hash, result, provider, created_at) VALUES(?,?,?,?)",
          )
            .bind(imgHash, JSON.stringify(r.data), r.provider, nowSec)
            .run()
            .catch(() => {});
        }
        return json({ ok: true, ...r.data, provider: r.provider, cached: false });
      }
      errors.push(`${t.label}:${r.status}`);
    } catch (e) {
      errors.push(`${t.label}:${e?.name || "err"}`);
    }
  }

  const error = hint === "profile" ? "朋友圈体检暂不可用，请稍后再试" : "云端读图通道暂时繁忙";
  return json({ error, detail: errors.join(", ") }, 502);
}
