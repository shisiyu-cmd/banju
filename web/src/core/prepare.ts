// 一轮完整的前置处理：判断 → 门槛 → 路由 → 投影。
// 对应 `server/fusion_pipeline.py::prepare` 的前半段（不含落库与模型调用）。
//
// 这是 App 的主入口：给一句话和上文，产出
//   analysis   判断结果（给界面和四段输出）
//   routed     内部路由（场景 / 能力 / 动作 / 导师）
//   for_model  真正发给模型的投影（白名单之后的）
//   client     给浏览器的投影（方法全部剥离）

import { analyze, type Analysis } from "./judge";
import { advanceGate } from "./decide";
import { route, type Routed } from "./route";
import { projectSelected, clientView, type Selected } from "./policy";
import { search as knowledgeSearch, type Hit } from "./knowledge";
import { curve as curveOf, turnsTimeline, type Curve } from "./timeline";
import { chatTimeline } from "./chatlog";

export interface PrepareInput {
  text: string;
  context?: string[] | null;
  lastActivity?: number | null;
  now?: number;
  /** 客户端带上来、已经在本地存过的事实（她说过的事） */
  facts?: { text?: string; kind?: string; valid_from?: number }[] | null;
  /** 关系档案：stage / channel / inside / taboo / mine_streak / her_msgs / me_msgs。
   *  以前只有浏览器界面自己用，判断链拿不到，于是「你们的梗」这种只有档案里才有的
   *  东西永远进不了剧本 —— 服务端 `_rec["memory"]` 一直是有值的。 */
  memory?: Record<string, unknown> | null;
  /** 关掉知识检索（测试用） */
  withKnowledge?: boolean;
  /** 会话名；给了就从本地聊天记录切会话、算投入曲线 */
  conv?: string;
  /**
   * 检索走两路融合（2-gram ⊕ 3-gram，RRF）。
   * 默认关，且目前没有任何调用点打开它：主通道要和 Python 内核逐项对拍，
   * 融合实测是中性（287 条里 top1 只变 2 条），等换成向量重排再一起开。
   * 见 docs/QUALITY.md「检索：为什么同步 RRF 不够」。
   */
  hybrid?: boolean;
  /**
   * 外部已经算好的命中（worker 层用 bge-reranker 重排过）。
   * 给了就用它，跳过字面检索；但不改 route / 投影，内核默认路径（不传）完全不变。
   */
  hits?: Hit[] | null;
}

export interface Prepared {
  analysis: Analysis;
  routed: Routed;
  selected: Selected;
  forModel: Record<string, unknown>;
  client: Record<string, unknown>;
  kHits: Hit[];
}

/** 检索用的查询串：她这句 + 上文最后两条。worker 层重排要用同一句，抽出来共用。 */
export function knowledgeQuery(text: string, ctx: string[]): string {
  return ctx.length ? `${text} ${ctx.slice(-2).join(" ")}` : text;
}

export function prepare(input: PrepareInput): Prepared {
  const ctx = (input.context ?? []).map(String).filter((x) => x.trim());
  const analysis = analyze(input.text, ctx, input.lastActivity ?? null, [], input.now);
  // 档案并进判断结果：服务端 `_rec["memory"]` 一直是档案本身，剧本/开场/阶梯
  // 都从这里读 stage / inside / taboo。之前 TS 侧只有界面在用，判断链读不到。
  if (input.memory && Object.keys(input.memory).length) {
    (analysis as Analysis & { memory?: Record<string, unknown> }).memory = {
      ...((analysis as Analysis & { memory?: Record<string, unknown> }).memory ?? {}),
      ...input.memory,
    };
  }
  // 上层（route / controls）要读上文：双句「明天再说吧」在吵过架和刚聊热时含义相反
  (analysis as Analysis & { context?: string[] }).context = ctx;
  analysis.signals.has_context = ctx.length > 0;

  // 投入曲线：优先用导入时打了时间戳的聊天记录；老记录没有 `at`，
  // 就拿回合记录的 `ts` 兜底（见 timeline.turnsTimeline）。两条都没有就留空。
  if (input.conv) {
    try {
      const msgs = chatTimeline(input.conv);
      const fallback = msgs.length >= 2 ? msgs : turnsTimeline(input.conv);
      (analysis as Analysis & { slope?: Curve }).slope = curveOf(fallback, input.conv);
    } catch {
      (analysis as Analysis & { slope?: Curve }).slope = null as unknown as Curve;
    }
  }

  // 门槛：情绪和吸引都到位才允许推进；不过就把「推进」摘掉，
  // 免得模型自己加戏去约。
  analysis.gate = advanceGate(analysis);
  if (!analysis.gate.advance) {
    (analysis.signals as Record<string, boolean>).advance = false;
  }
  (analysis.signals as Record<string, boolean>).has_context = ctx.length > 0;

  // 两遍路由：第一遍只有规则票，用来决定「要不要花时间检索」。
  const first = route(analysis, input.text);

  // 检索是全局的（不带场景过滤）—— 加了过滤就只能确认，永远推翻不了规则。
  let kHits: Hit[] = [];
  if (input.withKnowledge !== false && first.systems.knowledge.enabled) {
    const query = knowledgeQuery(input.text, ctx);
    kHits = input.hits && input.hits.length
      ? input.hits.slice(0, 8)
      : knowledgeSearch(query, { k: 8, fuse: input.hybrid }).hits;
  }

  const routed = kHits.length ? route(analysis, input.text, kHits) : first;
  routed.k_hits = kHits;

  const selected = projectSelected(
    {
      ...routed,
      // 事实放在最后一次路由之后挂上去：中途重路由会把它丢掉
      facts: (input.facts ?? []) as unknown[],
    },
    analysis,
  );

  const forModel = { ...selected, owner: undefined };
  delete (forModel as Record<string, unknown>).owner;

  return {
    analysis,
    routed,
    selected,
    forModel: forModel as Record<string, unknown>,
    client: clientView(selected as unknown as Record<string, unknown>),
    kHits,
  };
}
