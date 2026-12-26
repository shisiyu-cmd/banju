// 直连模型：从浏览器直接调 OpenAI 兼容接口，不经过我们的服务器。
// 对应 `server/fusion_model.py::generate` 的非流式部分。
//
// 为什么客户端要能直连
// --------------------
// App 的承诺是「数据不出设备」。判断已经在本地跑完，
// 剩下唯一必须联网的就是「让模型写那句话」——
// 这一步用**用户自己的 key** 直连模型厂商，我们服务器完全不参与。

import { SYSTEM_ALT, SYSTEM_MULTI, buildSystem, profilePrefix, RULES_LOCAL, type ProfileCtx, isBad, sanitizeScript, scriptCap, timeBlock, timeConflict, earlyDetail, MEET_RE, TO_HER_RE, stageName, sheAskedMeet, recentMeet, recentInvite, INVITE_PLAN, MEET_TOPIC, herRefusedMeet, avoidHit } from "./prompts";
import { readiness } from "./meet";
import { rank } from "./rank";
import { deviceId, HOSTED_MODEL, hostedServer } from "../providercfg";
import { modeHint, toneHint, type ChatMode, type ChatSub, type Tone } from "./mode";

export interface ProviderConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
  /** 温度，默认 0.85（与服务器侧一致） */
  temperature?: number;
  /** 可选：模型转发地址。跨域被拦的厂商（OpenCode Go / OpenAI）靠它 */
  relayUrl?: string;
  /** 可选：转发服务的邀请码 */
  relayToken?: string;
}

import type { Insight } from "./insight";

export interface GenerateResult {
  scripts: string[];
  methods: string[];
  provider: string;
  error: string | null;
  rejected: string;
  ms: number;
  /** L2/L6 派生：她其实在说什么 + 这一步该干什么 + 千万别这么回 */
  insight?: Insight;
}

/**
 * OpenCode Go 要求每个对话带一个稳定的会话 id（x-opencode-session），
 * 不带会直接 400 MissingSessionID。这里生成一次并存在本机，
 * 之后所有请求复用 —— 对方靠它做路由和提示词缓存。
 */
export function sessionId(): string {
  const KEY = "mrw_oc_session";
  try {
    const cur = localStorage.getItem(KEY);
    if (cur) return cur;
    const id =
      typeof crypto !== "undefined" && "randomUUID" in crypto
        ? crypto.randomUUID()
        : "banju-" + Math.random().toString(36).slice(2) + Date.now().toString(36);
    localStorage.setItem(KEY, id);
    return id;
  } catch {
    return "banju-" + Math.random().toString(36).slice(2);
  }
}

export const DEFAULT_TEMPERATURE = 0.85;

function normalizeBase(baseUrl: string): string {
  const b = (baseUrl || "").trim().replace(/\/+$/, "");
  if (!b) return "";
  return b.endsWith("/v1") ? b : `${b}/v1`;
}

/** 从模型输出里抽「方法 / 话术」。模型经常多写解释，尽量宽容。 */
export function parseReply(raw: string): { method: string; script: string } {
  const text = (raw || "").trim();
  let method = "";
  let script = "";

  for (const line of text.split(/\r?\n/)) {
    const l = line.trim();
    if (!l) continue;
    const m = /^方法[:：]\s*(.+)$/.exec(l);
    if (m) {
      method = m[1].trim();
      continue;
    }
    const s = /^话术[:：]\s*(.+)$/.exec(l);
    if (s) {
      script = s[1].trim();
      continue;
    }
    if (!script && !/^方法|^话术/.test(l) && l.length <= 40) script = l;
  }
  // 模型只给了一句、没有前缀的情况
  if (!script) {
    script = text.split(/\r?\n/).map((x) => x.trim()).filter(Boolean).pop() ?? "";
  }
  return { method, script: script.replace(/^["“「]|["”」]$/g, "").trim() };
}

/**
 * 从错误响应里抠出人能读的一句话。
 * 转发服务（banju-relay）回的是 `{"error":"不支持的厂商：xxx"}`，直接把 raw 丢给界面
 * 等于让用户读代码 —— 先拆包，再交给 humanizeError 文案表。
 */
function errorMessage(raw: string): string {
  const s = (raw || "").trim();
  if (!s.startsWith("{")) return s;
  try {
    const j = JSON.parse(s) as { error?: string | { message?: string }; message?: string };
    if (typeof j.error === "string") return j.error;
    if (j.error && typeof j.error === "object" && typeof j.error.message === "string") {
      return j.error.message;
    }
    if (typeof j.message === "string") return j.message;
  } catch {
    /* 不是合法 JSON 就按原文处理 */
  }
  return s;
}

export function humanizeError(raw: string): string {
  const s = errorMessage(raw);
  if (!s) return "模型没有返回内容";
  const low = s.toLowerCase();
  // 转发服务自己的几种拒绝，先于 HTTP 状态码判断（它们也带 4xx，但原因不是厂商）
  if (s.includes("不支持的厂商") || s.includes("厂商地址")) {
    return "模型地址填错了：设置里要填厂商给的 https 接口地址";
  }
  if (s.includes("需要自带") || low.includes("x-relay-key")) {
    return "还没填 API Key：转发服务要用你自己的 Key";
  }
  if (s.includes("人机验证")) return "人机验证没通过，刷新页面再试一次";
  if (s.includes("额度")) return "今天的额度用完了，明天再来";
  if (low.includes("insufficient balance") || low.includes("402")) {
    return "模型账户余额不足";
  }
  if (low.includes("401") || low.includes("invalid api key") || low.includes("authentication")) {
    return "API Key 无效或已过期";
  }
  if (low.includes("timed out") || low.includes("timeout")) return "模型响应超时，可以再试一次";
  if (low.includes("429") || low.includes("rate limit") || low.includes("too many")) {
    return "请求太频繁（供应商限流），等十几秒再试";
  }
  if (low.includes("failed to fetch") || low.includes("networkerror")) {
    return "连不上模型服务（检查地址 / 网络 / 是否被浏览器拦了跨域）";
  }
  return s.slice(0, 120);
}

interface ChatChoice {
  message?: { content?: string };
}

async function once(
  cfg: ProviderConfig,
  system: string,
  user: string,
  round?: string,
): Promise<{ text: string; error: string | null }> {
  // 用我们服务端的 API：走我们的转发、没填自己的 Key。
  // 这条路径上地址/Key/模型都不用用户填——模型锁死 HOSTED_MODEL，
  // 服务端（relay）还会再把 body.model 改写一遍，手改请求也换不掉。
  const hosted = hostedServer(cfg);
  const base = normalizeBase(cfg.baseUrl);
  if (!hosted && (!base || !cfg.apiKey)) {
    return { text: "", error: "还没填 API 地址或 Key" };
  }
  // 我们的兜底 Key 只给登录账号用：没账号码就别发请求，省得白等一次往返
  if (hosted && !(cfg.relayToken || "").trim()) {
    return { text: "", error: "先登录账号，才能用站里的模型" };
  }
  // 走转发还是直连？
  //
  // 直连：DeepSeek / OpenRouter 这类允许浏览器跨域的厂商
  // 转发：OpenCode Go / OpenAI（跨域被拦），以及要按设备计额度时
  const chatUrl = base ? `${base}/chat/completions` : "";
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  let url = chatUrl;
  if (cfg.relayUrl) {
    url = cfg.relayUrl;
    // 托管模式不告诉转发服务去哪儿、也不带 Key：目标地址和兜底 Key 都由服务端决定
    if (!hosted) {
      headers["x-relay-target"] = chatUrl;
      headers["x-relay-key"] = cfg.apiKey;
    }
    headers["x-relay-session"] = sessionId();
    headers["x-banju-device"] = deviceId();
    // 同一张判断卡的所有候选共用这个 id：服务端按它只扣一次额度
    if (round) headers["x-banju-round"] = round;
    if (cfg.relayToken) headers["x-banju-token"] = cfg.relayToken;
  } else {
    headers["Authorization"] = `Bearer ${cfg.apiKey}`;
    // OpenCode Go 必须有；其他厂商不认识这个头，会忽略
    headers["x-opencode-session"] = sessionId();
  }

  try {
    const res = await fetch(url, {
      method: "POST",
      headers,
      body: JSON.stringify({
        model: hosted ? HOSTED_MODEL : cfg.model,
        temperature: cfg.temperature ?? DEFAULT_TEMPERATURE,
        messages: [
          { role: "system", content: system },
          { role: "user", content: user },
        ],
      }),
    });
    // 转发服务会带回用量，存本机给设置页显示
    const usedH = res.headers.get("x-banju-used");
    const limitH = res.headers.get("x-banju-limit");
    if (usedH) {
      try {
        localStorage.setItem(
          "mrw_quota",
          JSON.stringify({ used: Number(usedH), limit: Number(limitH), at: Date.now() }),
        );
      } catch {
        /* 存不下就跳过 */
      }
    }

    const raw = await res.text();
    if (!res.ok) return { text: "", error: humanizeError(raw || String(res.status)) };
    let data: { choices?: ChatChoice[]; error?: { message?: string } };
    try {
      data = JSON.parse(raw);
    } catch {
      return { text: "", error: "模型返回的不是 JSON（地址可能填错了）" };
    }
    if (data.error?.message) return { text: "", error: humanizeError(data.error.message) };
    const text = data.choices?.[0]?.message?.content ?? "";
    return { text, error: text ? null : "模型返回了空内容" };
  } catch (e) {
    return { text: "", error: humanizeError(String((e as Error)?.message ?? e)) };
  }
}

/**
 * 生成话术：先按主提示写一条，被闸门拦下就换角度再写一条。
 * 与服务器侧一致：两条都不过就如实返回第一个驳回理由。
 */
/** 一次要好几条时，模型可能带编号、带「话术：」前缀、带分析行；这里只留句子。 */
function parseMulti(raw: string): string[] {
  return String(raw ?? "")
    .split(/\r?\n/)
    .map((l) => l.replace(/^\s*(?:[-*·]|\d+\s*[.)、])\s*/, "").trim())
    .filter((l) => l && !/^(方法|思路|角度|为什么)[:：]/.test(l))
    .map((l) => l.replace(/^(?:话术|说法|回复|第[一二三四]条)[:：]\s*/, ""))
    .map((l) => l.replace(/^[「“\"']+|[」”\"']+$/g, "").trim())
    .filter((l) => [...l].length >= 2);
}

export interface GenerateOptions {
  /** 显式分型：开场 / 回她 / 收尾（不给就只按用户原话写） */
  mode?: ChatMode | null;
  sub?: ChatSub | null;
  /** 语气档：只决定听起来像谁 */
  tone?: Tone | null;
  /** 要几条备选，默认 3 */
  count?: number;
  /** 反问窄门：允许一个二选一问句，上限 40 字（由 localmode 按阶段+骨架判定） */
  allowAsk?: boolean;
  /** 这一轮的「别做」清单：命中就退回重写（软提示之外的硬闸） */
  avoids?: string[];
  /** 这段对话最近说过的话（用于复读惩罚，取记忆里的几句即可） */
  history?: string[];
  /** 已知事实（城市/学校），用来挡「编了个城市」这类冲突 */
  memory?: string;
  /** 她已经拒绝过见面（由完整时间线判出，不受上下文窗口限制） */
  refused?: boolean;
  /** 用户自己的真实处境（城市/目标/加没加微信…）：系统提示词按它条件拼装 */
  profile?: ProfileCtx;
  /** 用户已经想好的那句：这条指令让模型「改」而不是「另写一套」 */
  draft?: string;
  /**
   * 服务端下发的系统提示词（远程构建里本地规则是空的，只能靠这个）。
   * 三个字段都是「已经按档案拼好的整段」，前端拿到直接用，不再二次拼。
   */
  systems?: { system: string; alt?: string; multi?: string } | null;
}

/** 把分型与语气拼成两行指令，附在用户输入后面。 */
function withDirectives(
  userPrompt: string,
  o: GenerateOptions,
  extra?: string,
): string {
  const lines: string[] = [];
  if (o.mode && o.sub) lines.push(`这一步：${modeHint(o.mode, o.sub)}`);
  if (o.tone) lines.push(`语气：${toneHint(o.tone)}`);
  // 他自己写了一版：改，不是重写。否则用户会觉得「我说的它完全没管」。
  if (o.draft) {
    lines.push(`我打算这么回：${o.draft}`);
    lines.push("→ 保留我的意思和语气，只改到更像随口说的、更顺；别换成另一套说法");
  }
  if (extra) lines.push(extra);
  if (!lines.length) return userPrompt;
  return `${userPrompt}\n\n${lines.join("\n")}`;
}

function readinessOf(analysis: unknown): number {
  const a = (analysis ?? {}) as {
    text?: string | null;
    temp?: string | null;
    attract?: string | null;
    personaSig?: Record<string, unknown> | null;
    sig?: Record<string, unknown> | null;
  };
  return readiness(a.text, a.personaSig ?? a.sig ?? {}, a.temp, a.attract);
}

export async function generate(
  userPrompt: string,
  cfg: ProviderConfig,
  analysis?: { message_function?: string | null; text?: string | null } | null,
  allowApology = false,
  opts: GenerateOptions = {},
): Promise<GenerateResult> {
  const t0 = Date.now();
  const scripts: string[] = [];
  const methods: string[] = [];
  let rejected = "";
  let tooLong = "";
  let lastError: string | null = null;
  const want = Math.max(1, Math.min(3, opts.count ?? 3));
  const allowAsk = opts.allowAsk === true;
  const cap = scriptCap([...String(analysis?.text ?? "")].length, allowAsk);
  const gateOpts = { allowAsk, cap };
  const actxAll = (analysis as { context?: string[] | null; text?: string | null } | null | undefined);
  const refusedAll = opts.refused === true || herRefusedMeet(actxAll?.context, actxAll?.text);
  const tb = timeBlock();
  const early = earlyDetail(analysis);
  const layer = early
    ? "注意：她问学校或位置时，只给粗的一层（在哪个城市、在读大学），不要提学校名、校区、区名、专业、宿舍。"
    : "";
  const base = withDirectives(userPrompt, opts);
  const prompt = [tb, base, layer].filter(Boolean).join("\n");
  // 系统提示词按档案条件拼装：没填的城市/目标那几条根本不会出现，
  // 也不会把别人的处境（某个城市、某个学校）硬塞给新用户。
  // 远程构建里本地规则是空壳：优先用服务端随响应下发的那份（systems）。
  // 一张卡 = 一个 round：多轮候选共用，服务端据此只扣一次额度
  const round =
    typeof crypto !== "undefined" && "randomUUID" in crypto
      ? crypto.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  const prof = opts.profile ?? {};
  const sys = opts.systems?.system || buildSystem(prof);
  const sysAlt = opts.systems?.alt || profilePrefix(prof) + SYSTEM_ALT;
  const sysMulti = opts.systems?.multi || profilePrefix(prof) + SYSTEM_MULTI;

  // 本地没有规则、服务端也没给（断网 / 老服务端）：别把空 system 发出去，
  // 那会得到一堆没有约束的话术 —— 直接说清原因，让用户联网重试。
  if (!RULES_LOCAL && !sys) {
    return {
      scripts: [],
      methods: [],
      provider: cfg.model || "",
      error: "这个版本的提示词在服务端，联网才能写话术（判断不受影响）",
      rejected: "",
      ms: 0,
    };
  }

  const gate = (s: string) => {
    if (TO_HER_RE.test(s)) return "还没到能说「我过去找你」的阶段";
    if (MEET_RE.test(s) && !sheAskedMeet(analysis)) {
      const st = stageName(analysis);
      const allowed = st === "约会" || st === "关系" || readinessOf(analysis) >= 2;
      if (!allowed) {
        if (recentMeet((analysis as { context?: string[] | null } | null | undefined)?.context)) return "刚提过见面，别催";
        if (st === "初识") return "阶段太早，别邀约";
        return "刚加微信，先别急着约";
      }
    }
    const clash = timeConflict(s);
    if (clash) return `这个点说「${clash}」不合适`;
    // 她说了「我不敢」之后还在提食堂/时间/先到，是最招人烦的一种——直接退回。
    if (refusedAll && MEET_TOPIC.test(s)) {
      return "她说了不敢见，连提都别提";
    }
    // 约过一次就够：她没接这个话头（或还没回），第二遍就是催。
    if (INVITE_PLAN.test(s) && !sheAskedMeet(analysis)
        && recentInvite((analysis as { context?: string[] | null } | null | undefined)?.context)) {
      return "刚约过，别再约";
    }
    // 导师 avoid 的硬闸：命中就把这一条退回，第三轮会带着「踩了…」重写
    const vio = avoidHit(s, opts.avoids);
    if (vio) return `踩了「${vio}」`;
    return isBad(s, analysis, allowApology, gateOpts);
  };

  // L3：一次多要几条、四条各走一个角度。比「一条被拒再换角度」更容易出
  // 真正不同的话，也省往返；不过闸门的照样丢。
  if (want >= 3) {
    const multi = await once(cfg, sysMulti, prompt, round);
    if (multi.error) {
      lastError = lastError ?? multi.error;
    } else {
      for (const raw of parseMulti(multi.text)) {
        const s0 = sanitizeScript(raw);
        if ([...s0].length > cap) { tooLong = tooLong || s0; continue; }
        if (gate(s0)) continue;
        if (scripts.some((x) => x.replace(/\s/g, "") === s0.replace(/\s/g, ""))) continue;
        scripts.push(s0);
        methods.push("多角度");
        if (scripts.length >= want) break;
      }
    }
  }

  const first = scripts.length >= want
    ? { text: "", error: null as string | null }
    : await once(cfg, sys, prompt, round);
  if (first.error) {
    return {
      scripts: [], methods: [], provider: cfg.model, error: first.error,
      rejected: "", ms: Date.now() - t0,
    };
  }
  const p1 = parseReply(first.text);
  // 只修标点，不按 cap 切：切了之后长度闸门永远为假，超长会被静默截断。
  p1.script = sanitizeScript(p1.script);
  if ([...p1.script].length > cap) tooLong = p1.script;
  const bad1 = gate(p1.script);
  if (!bad1) {
    scripts.push(p1.script);
    methods.push(p1.method);
  } else {
    rejected = bad1;
  }

  if (!scripts.length) {
    const second = await once(cfg, sysAlt, prompt, round);
    if (!second.error) {
      const p2 = parseReply(second.text);
      p2.script = sanitizeScript(p2.script);
  if ([...p2.script].length > cap) tooLong = p2.script;
      const bad2 = gate(p2.script);
      if (!bad2) {
        scripts.push(p2.script);
        methods.push(p2.method);
        rejected = "";
      } else {
        rejected = bad2;
      }
    } else {
      lastError = second.error;
    }
  }

  // 第三轮：把被拦的原因直接告诉模型。前两轮是「换角度」，
  // 这一轮是「照着验收标准重写」—— 实测比盲换角度通过率高得多。
  if (!scripts.length && rejected) {
    const third = await once(
      cfg,
      sysAlt,
      `${prompt}\n\n上一版因为「${rejected}」被拒了。这次只改这一处，其它照旧。`,
      round,
    );
    if (!third.error) {
      const p3 = parseReply(third.text);
      p3.script = sanitizeScript(p3.script);
  if ([...p3.script].length > cap) tooLong = p3.script;
      const bad3 = gate(p3.script);
      if (!bad3) {
        scripts.push(p3.script);
        methods.push(p3.method);
        rejected = "";
      } else {
        rejected = bad3;
      }
    } else {
      lastError = third.error;
    }
  }

  // 她说了不敢见：前几轮会议历史会把它重新拽回食堂/门口，单独要一句无关的话。
  // 只收通过闸门的 —— 宁可空手，也不要再推一次约。
  if (refusedAll && !scripts.length) {
    const safe = await once(
      cfg,
      sysAlt,
      `${prompt}\n\n她刚说不敢见。只写一句 ${Math.max(6, Math.min(cap, 12))} 字以内的轻松话，接住她的情绪；不许提食堂、门口、时间、地点、等、约。`,
      round,
    );
    if (!safe.error) {
      const ps = parseReply(safe.text);
      ps.script = sanitizeScript(ps.script);
      if (!gate(ps.script)) {
        scripts.push(ps.script);
        methods.push(ps.method);
        rejected = "";
      }
    }
  }

  // 一句都没过、原因又是超长：把她那句截到上限再验一次，避免整轮空手。
  // 这是「静默截断」唯一被允许出现的地方 —— 前面几轮都是明确拒绝并要求重写。
  if (!scripts.length && tooLong) {
    const cand = sanitizeScript(tooLong, cap);
    if (cand && !(refusedAll && MEET_TOPIC.test(cand)) && !gate(cand)) {
      scripts.push(cand);
      methods.push("");
      rejected = "";
    }
  }

  // 要三条备选：第一条过了闸门之后再补写两条，每条都要求换个角度，
  // 避免三条其实是同一句的三种说法。多花的 token 只在这一步。
  let tries = 0;
  while (scripts.length && scripts.length < want && tries < want + 1) {
    tries += 1;
    const prev = scripts.join(" / ");
    const more = await once(
      cfg,
      sys,
      withDirectives(
        prompt,
        opts,
        `再写一条，必须和这几条不同角度，别只换词：${prev}`,
      ),
      round,
    );
    if (more.error) {
      lastError = more.error;
      break;
    }
    const pm = parseReply(more.text);
    pm.script = sanitizeScript(pm.script);
    if (!pm.script || scripts.includes(pm.script)) continue;
    const badM = gate(pm.script);
    if (!badM) {
      scripts.push(pm.script);
      methods.push(pm.method);
    }
  }

  // 还不到三条（模型一直写超长、闸门只放过一条）：把被拒的超长稿截到上限补位。
  // 排序器只有一条候选时等于没排序 —— 宁可给一条短一点的备选。
  if (scripts.length && scripts.length < want && tooLong) {
    const cand = sanitizeScript(tooLong, cap);
    if (cand && !scripts.includes(cand) && !(refusedAll && MEET_TOPIC.test(cand)) && !gate(cand)) {
      scripts.push(cand);
      methods.push("");
    }
  }

  // 三条候选按「像真人」重排：长度、有没有答到她问的点、问号数量、复读、编城市。
  // 只换顺序，不删 —— 另外两条还能点。
  const ordered = rank(
    scripts,
    String(analysis?.text ?? ""),
    cap,
    opts.history ?? [],
    opts.memory ?? "",
  );
  const sortedScripts = ordered.map((r) => r.text);
  const sortedMethods = sortedScripts.map((s) => methods[scripts.indexOf(s)] ?? "");

  return {
    scripts: sortedScripts,
    methods: sortedMethods,
    provider: cfg.model,
    error: lastError,
    rejected: scripts.length ? "" : rejected,
    ms: Date.now() - t0,
  };
}
