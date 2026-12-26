// 本地模式：判断、路由、投影、渲染全在浏览器里跑，只把「写那句话」发出去。
//
// 这是 App 的运行时：没有 Python、没有我们的服务器。
// 对应服务器侧 `server/fusion_pipeline.py::analyze` 的一条完整链路。

import { prepare, type Prepared } from "./core/prepare";
import { remotePrep } from "./core/remote";
import { buildPrompt } from "./core/prompt";
import { pickExample } from "./core/example";
import { meBlock, profileOf, type MeProfile } from "./core/me";
import { insightOf, type Insight } from "./core/insight";
import { loadMemory } from "./storage";
import { convMemo } from "./core/memo";
import { loadChat, parseTurns } from "./core/chatlog";
import { assemble } from "./core/render";
import { generate, type GenerateResult } from "./core/generate";
import { isBad, askable, collectAvoids, RULES_LOCAL } from "./core/prompts";
import { inferMode, inferTone, type ChatMode, type ChatSub, type TonePick } from "./core/mode";
import { record as recordErr } from "./diagnostics";


export interface LocalAnalysisResult {
  blocks: { name: string; body: string }[];
  output: string;
  analysis: unknown;
  selected: unknown;
  forModel: Record<string, unknown>;
  generation: GenerateResult | null;
  provider: string;
  elapsed_ms: number;
  mode: "local";
}

export type StoredProvider = LocalCfg;

export { loadCfg as loadProvider, saveCfg as saveProvider, ready as localReady } from "./providercfg";
import { type LocalCfg, ready as cfgReady } from "./providercfg";

function localReady(cfg: LocalCfg): boolean {
  return cfgReady(cfg);
}

/**
 * 只写话术：判断已经拿到了（本机引擎 / 引擎 Worker / 服务端模式都行），
 * 用同一套提示词在浏览器里调模型。服务端模式（不勾本地模式）以前完全
 * 不写话术，卡片上只剩「历史记录…」；接上这个函数后两条模式等价。
 */
export async function generateTurn(
  text: string,
  context: string[],
  prep: { analysis: unknown; routed: unknown; selected: unknown },
  cfg: StoredProvider,
  opts: {
    prefs?: { mode?: ChatMode | null; sub?: ChatSub | null; tone?: TonePick | null };
    me?: MeProfile | null;
    conv?: string;
    rel?: string | null;
    /** 用户自己写好的那句：生成时保留意思、只改到自然 */
    draft?: string;
    /** 服务端下发的系统提示词（远程构建里本地规则为空，只能靠它） */
    systems?: { system: string; alt?: string; multi?: string } | null;
    /** 服务端算好的「她其实在说什么」：远程构建里本地判定表已不在包里 */
    insight?: Insight | null;
  } = {},
): Promise<GenerateResult> {
  const { prefs, me, conv, rel, draft, systems, insight: remoteInsight } = opts;
  const a = (prep.analysis ?? {}) as {
    type?: string | null;
    temp?: string | null;
    attract?: string | null;
    stop_contact?: boolean;
    reply?: { should?: boolean };
  };
  const r = (prep.routed ?? {}) as { intent?: string; subtext?: { kind?: string } | null };
  // 判断为「不回」时不需要写；这一轮本来就没话术。
  if (!(a.reply?.should ?? false)) {
    const memCard0 = conv ? loadMemory(conv) : null;
    return {
      scripts: [], methods: [], provider: cfg.model, error: null, rejected: "", ms: 0,
      insight:
        (remoteInsight as Insight | null) ??
        insightOf({
          text, analysis: a as never, context, routed: r as never,
          mem: { stage: memCard0?.stage ?? null, taboo: memCard0?.taboo ?? null, count: Math.max(0, context.length - 1) },
        }),
    };
  }
  // 模型这条路根本没配通。分两种说法，用户才知道下一步点哪儿。
  if (!localReady(cfg)) {
    return {
      scripts: [], methods: [], provider: cfg.model,
      error: cfgReady(cfg)
        ? "先登录账号，才能用站里的模型"
        : "还没配置模型：在设置里填厂商地址和 Key，或者打开本地模式",
      rejected: "", ms: 0,
    };
  }

  // 半句只有最近 12–20 条上下文；更早说过的事（学校、她不敢见面、我约过一次）
  // 从完整的本地时间线里补回来，否则一句「我不敢」滑出窗口就被当成没说过。
  const past = conv ? loadChat(conv) : [];
  const extra = parseTurns(context);
  const seen = new Set(past.map((m) => `${m.side}|${m.text}`));
  const memo = convMemo([...past, ...extra.filter((m) => !seen.has(`${m.side}|${m.text}`))]);

  // 她的资料卡 + 自动提炼的记忆合成一段「她这边」：资料卡是用户亲手填的，
  // 优先级高于自动抽取，所以放前面。
  const hers = [rel, memo.text].filter(Boolean).join("\n") || null;
  // 反问窄门：命中的导师规则本身处在「线下/亲密升级/冲突」阶段、
  // 且骨架就是二选一时，才允许写一个问号、上限放到 40 字；其余仍禁问号、35 字。
  const mentorHits = ((prep.selected as { mentor?: unknown[] }).mentor ?? []) as {
    stage?: string;
    skeletons?: string[];
  }[];
  const allowAsk = askable(mentorHits);
  const prompt = buildPrompt(
    { text },
    prep.selected as never,
    context,
    null,
    undefined,
    meBlock(me ?? null),
    allowAsk,
    hers, // 「她这边」= 用户填的资料卡 + 从完整时间线提炼的画像与雷区
    pickExample(text)?.text ?? null,
  );
  const allowApology =
    ["fake_ok", "protest"].includes(String(r.subtext?.kind ?? "")) ||
    r.intent === "conflict_repair";

  // 用户点过分型就以他为准，没点就按判断结果推一个
  const guessMode = inferMode({
    type: a.type ?? null,
    intent: r.intent,
    stop_contact: a.stop_contact,
    context,
  });
  const useMode = prefs?.mode ?? guessMode.mode;
  const useSub = prefs?.mode ? (prefs.sub ?? guessMode.sub) : guessMode.sub;
  // 语气同样：点过就听用户的，没点就按她当下的状态配一个
  const useTone =
    prefs?.tone && prefs.tone !== "auto"
      ? prefs.tone
      : inferTone({
          type: a.type ?? null,
          temp: a.temp ?? null,
          attract: a.attract ?? null,
          intent: r.intent,
          stop_contact: a.stop_contact,
        });

  const generation = await generate(prompt, cfg, a as never, allowApology, {
    mode: useMode,
    sub: useSub,
    tone: useTone,
    count: 3,
    allowAsk,
    // 导师 avoid 的硬闸：命中就退回重写，不再只是提示词里的软约束
    avoids: collectAvoids(prep.selected as never),
    // 复读惩罚要用「这段对话里说过的话」，不是只比这一条
    history: context.slice(-8),
    // 已知事实（城市等）传给排序器，挡「来广州了」这类编造
    memory: [meBlock(me ?? null), hers].filter(Boolean).join("\n"),
    // 她拒绝过见面 → 生成层硬闸（哪怕那句已经滑出上下文窗口）
    refused: memo.refused,
    // 用户自己的处境：只填了的部分才进提示词
    profile: profileOf(me ?? null),
    // 他粘进来的草稿：这条指令让模型「改」而不是「另写一套」
    draft,
    // 系统提示词：远程构建由服务端下发，本地构建这里是 undefined（用本地规则）
    systems,
  });
  // L2/L6：把判断翻成两句人话（她其实在说什么 / 这一步该干什么）+ 千万别这么回
  const memCard = conv ? loadMemory(conv) : null;
  const insight =
    (remoteInsight as Insight | null) ??
    insightOf({
      text,
      analysis: a as never,
      context,
      routed: r as never,
      mem: { stage: memCard?.stage ?? null, taboo: memCard?.taboo ?? null, count: Math.max(0, context.length - 1) },
      refused: memo.refused,
    });
  if (generation.error) void recordErr("model", generation.error, cfg.model);
  return { ...generation, insight };
}

/** 跑一轮：判断 → 路由 → 渲染；「要回」时才调模型。 */
export async function analyzeLocal(
  text: string,
  context: string[],
  cfg: StoredProvider,
  facts?: { text?: string; kind?: string; valid_from?: number }[],
  prefs?: { mode?: ChatMode | null; sub?: ChatSub | null; tone?: TonePick | null },
  me?: MeProfile | null,
  conv?: string,
  // 她的资料卡（名字/年龄/MBTI/星座/喜欢/怎么认识 + 三段档案）。
  // 之前本地模式完全没带档案：服务端模式有，网页离线跑就没有，同一个会话两套判断。
  rel?: string | null,
  /** 关系档案（stage / channel / inside / taboo / mine_streak…）：判断链要读 */
  memory?: Record<string, unknown> | null,
  /** 用户写的草稿（输入里带着「我想回：…」）：生成按「改这句」走 */
  draft?: string,
  accountToken?: string,
): Promise<LocalAnalysisResult> {
  // 发布版没有浏览器内核（判断链 / 规则 / 洞察 / 写话术都在 Worker 上）。
  // 界面已经把「断网兜底」开关去掉了，这里再兜一层，别让旧调用点悄悄走这条路。
  if (!RULES_LOCAL) {
    throw new Error("这个版本没有浏览器内核：判断和写话术都在服务器上算");
  }
  const t0 = Date.now();
  let prep: Prepared;
  let serverScripts: string[] = [];
  // 引擎放在服务端时，判断/检索/渲染都在那边跑完，这里只负责显示。
  // 先问服务端：没配地址、断网、服务端故障才退回本地跑 —— 用户不该因为
  // 「服务器今天不在」就用不了；但额度用完/验证码失败绝不能静默退本地，
  // 那样等于绕过额度。
  const remote = await remotePrep({
    conv, accountToken,
    text,
    ctx: context,
    profile: memory ?? null,
    // 服务端要按「我是谁」拼系统提示词：客户端远程构建里规则是空壳
    me: (me ?? null) as unknown as Record<string, unknown> | null,
    now: Date.now(),
  });
  if (!remote.ok) {
    if (remote.reason === "quota") {
      const q = remote.quota;
      throw new Error(
        q && q.left === 0
          ? `今天的额度用完了（${q.free} 次）。明天再来，或者在设置里把服务地址改成 off 用本地引擎`
          : "今天的额度用完了。明天再来，或者在设置里把服务地址改成 off 用本地引擎",
      );
    }
    if (remote.reason === "captcha") {
      throw new Error("额度用完，需要过人机验证才能继续；验证没加载出来，刷新页面试试");
    }
    // network / server / no_base：本地构建退回本地引擎；远程构建没有判断链了
    // （judge / route / policy 都不在包里），直接说清楚 —— 这是把判断搬服务端
    // 换来的代价，不能糊弄成「今天用不了」。
    if (!RULES_LOCAL) {
      throw new Error("连不上服务端：这个版本的判断在服务器上算，联网才能用");
    }
    prep = prepare({ text, context, facts, memory: memory ?? null });
  } else {
    prep = {
      analysis: remote.prep.analysis as never,
      routed: remote.prep.routed as never,
      selected: remote.prep.selected as never,
      forModel: remote.prep.forModel,
      client: {},
      kHits: [],
    };
    serverScripts = remote.prep.scripts;
  }
  // 上下文补全与「她这边」的合成都在 generateTurn 里做：两条模式共用一份逻辑。
  let generation: GenerateResult | null = null;
  let scripts: string[] = [];

  // 服务端已经写好了话术就直接用：少一次模型调用，也少一次密钥外发。
  if (serverScripts.length) {
    scripts = serverScripts;
    generation = {
      scripts,
      methods: [],
      provider: `server${remote.ok && remote.prep.version ? `:${remote.prep.version}` : ""}`,
      error: null,
      rejected: "",
      ms: 0,
    };
  } else if (prep.analysis.reply.should) {
    // 写话术这段抽成 generateTurn：服务端模式（不勾本地模式）也要用同一套提示词
    generation = await generateTurn(text, context, prep, cfg, {
      prefs, me, conv, rel, draft,
      systems: remote.ok ? (remote.prep.prompt ?? null) : null,
      insight: remote.ok ? ((remote.prep.insight ?? null) as Insight | null) : null,
    });
    scripts = generation.scripts;
  }

  const gate = prep.analysis.gate;
  // 四段文案：能连服务端就用它下发的那份；只有本地构建才自己拼。
  let output: string;
  let blocks: { name: string; body: string }[];
  if (remote.ok) {
    output = remote.prep.output ?? "";
    blocks = remote.prep.blocks ?? [];
  } else {
    const built = assemble(
      prep.analysis,
      prep.routed,
      prep.selected as never,
      { scripts, error: generation?.error ?? null, usage: null },
      gate as never,
    );
    output = built.output;
    blocks = built.blocks;
  }

  return {
    blocks,
    output,
    analysis: prep.analysis,
    selected: prep.selected,
    forModel: prep.forModel,
    generation,
    provider: cfg.model,
    elapsed_ms: Date.now() - t0,
    mode: "local",
  };
}

export { isBad };
