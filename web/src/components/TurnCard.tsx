import { useEffect, useMemo, useRef, useState } from "react";
import { motion } from "framer-motion";
import type { Turn, TurnTone } from "../types";
import { setVerdict, verdictOf, type Verdict } from "../feedback";
import { contributeTurnSample, reportTurn, samplesAllowed } from "../report";
import { humanizeError } from "../core/generate";
import { insightOf } from "../core/insight";

const TONE_OPTIONS: { key: TurnTone; label: string }[] = [
  { key: "playful", label: "更坏一点" },
  { key: "steady", label: "更稳一点" },
  { key: "aggressive", label: "强势进攻" },
  { key: "direct", label: "直接约" },
];

export interface TurnCardProps {
  turn: Turn;
  onCopy: (text: string, ids?: string[], her?: string, angle?: string, markSentNow?: boolean) => Promise<boolean>;
  /** 按需生成 3 句参考回复（判断与话术分离：用户看完判断，需要时再点） */
  onGenerateScripts?: () => void;
  /** 正在为这张判断卡按需生成话术 */
  genBusy?: boolean;
  /** 用同一句话再跑一次（换成别的说法） */
  onRetry?: (her: string) => void;
  /** 不多扣额度、按指定辣度/档位重算这一轮的话术 */
  onTone?: (tone: TurnTone) => void;
  /** 正在切档中 */
  toneBusy?: boolean;
  /** 就这一轮问教练（自动带上这句话和判断上下文） */
  onAsk?: () => void;
  /** 流式进行中：只渲染一半 */
  streaming?: boolean;
  /** 同一天里的连续消息：间距收紧、气泡连起来 */
  tight?: boolean;
  /** 是否显示时间（隔得近的就不重复显示） */
  showTime?: boolean;
  /** 当前会话名：判断反馈按会话存 */
  conv?: string;
  /** 需要登录才能用我们的模型时，给一个能点的入口 */
  onNeedLogin?: () => void;
  /** 当前是否已登录（已登录时，旧的未登录锁卡自动变为一键生成） */
  isLoggedIn?: boolean;
  /** 当日额度用完时，一键拉起会员/兑换码解锁弹窗 */
  onOpenMember?: () => void;
  /** 信息不够时，用户点了补充答案：把答案记下来，再重算这一轮 */
  onClarify?: (answer: string) => void;
}

function blockOf(turn: Turn, name: string): string {
  return turn.blocks?.find((b) => b.name === name)?.body ?? "";
}

function hhmm(ts?: number): string {
  if (!ts) return "";
  const d = new Date(ts * 1000);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

interface JudgeKvItem {
  label: string;
  value: string;
  full?: boolean;
}

const JUDGE_KEY_RE =
  /(温度|吸引|已知|推测|未知|阶段|阶梯|这一档|别说|主体|这一轮动作|动作|时机|剧本|打法|硬约束|还差一句)[:：]/g;

const KEEP_JUDGE_KEYS = new Set(["打法", "还差一句"]);

/**
 * 精简判断依据抽屉：只保留真正对用户有价值的「核心打法」与「补充建议」，
 * 彻底隐藏老规则体系里机械、死板或互相打架的内部字段（温度/吸引/阶梯/硬约束/固定话术剧本/UTC时机）。
 */
function parseJudgeKv(judge: string, next: string): JudgeKvItem[] {
  const items: JudgeKvItem[] = [];
  const collect = (raw: string) => {
    const clean = raw.trim();
    if (!clean) return;
    const matches = [...clean.matchAll(JUDGE_KEY_RE)];
    if (!matches.length) return;
    for (let i = 0; i < matches.length; i++) {
      const m = matches[i];
      const key = m[1];
      if (!KEEP_JUDGE_KEYS.has(key)) continue;
      const start = (m.index ?? 0) + m[0].length;
      const end = i + 1 < matches.length ? (matches[i + 1].index ?? clean.length) : clean.length;
      let val = clean
        .slice(start, end)
        .replace(/\[[A-Z]\d{3,4}\]\s*/g, "")
        .replace(/^[；;。、\s]+|[；;。、\s]+$/g, "")
        .trim();
      if (!val || /^(未知|—|无)$/.test(val)) continue;
      if (key === "还差一句") {
        val = val.replace(/温度会判得更准/g, "判断会更贴合语境");
      }
      items.push({ label: key === "打法" ? "核心思路" : "补充建议", value: val, full: true });
    }
  };
  collect(judge);
  if (next) collect(next);
  return items;
}

export function TurnCard({
  turn,
  onCopy,
  onGenerateScripts,
  genBusy,
  onRetry,
  onTone,
  toneBusy,
  onAsk,
  streaming,
  tight,
  showTime = true,
  conv,
  onNeedLogin,
  isLoggedIn,
  onOpenMember,
  onClarify,
}: TurnCardProps) {
  const [fb, setFb] = useState<Verdict | null>(null);
  const [fbReason, setFbReason] = useState<string>("");
  const [contributed, setContributed] = useState(false);
  const [copiedIdx, setCopiedIdx] = useState<number | null>(null);
  const [editingIdx, setEditingIdx] = useState<number | null>(null);
  const [editDraft, setEditDraft] = useState<string>("");
  const [lookaheadOpen, setLookaheadOpen] = useState(false);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!conv || streaming) return;
    let alive = true;
    void verdictOf(conv, turn.her, turn.ts).then((v) => {
      if (alive) setFb(v);
    });
    return () => {
      alive = false;
    };
  }, [conv, turn.her, turn.ts, streaming]);

  function mark(v: Verdict) {
    if (!conv) return;
    void setVerdict({
      conv,
      her: turn.her,
      ts: turn.ts,
      verdict: v,
      temp: turn.analysis?.temp ?? undefined,
      attract: turn.analysis?.attract ?? undefined,
      type: turn.analysis?.type ?? undefined,
      script: turn.generation?.scripts?.[0],
    }).then((next) => {
      setFb(next);
      if (next !== "down") setFbReason("");
      reportTurn({
        action: next === "up" ? "verdict_up" : next === "down" ? "verdict_down" : "verdict_clear",
        turn,
        conv,
      });
    });
  }

  function pickDownReason(reason: string) {
    if (!conv || fb !== "down") return;
    setFbReason(reason);
    reportTurn({
      action: "verdict_down",
      turn,
      conv,
      reason,
    });
  }

  const verdict = blockOf(turn, "回不回");
  const judge = blockOf(turn, "判断");
  const next = blockOf(turn, "下一步");
  const should = turn.analysis?.reply?.should !== false;
  const scripts = turn.generation?.scripts ?? [];
  const genError = turn.generation?.error;
  const rejected = (turn.generation as { rejected?: string } | undefined)?.rejected;
  const isOnDemand = !genError && scripts.length === 0 && turn.generation?.provider === "on_demand";
  const historical = !genError && !isOnDemand && scripts.length === 0 && !(turn.generation && turn.generation.provider);
  const insight = turn.insight ?? turn.generation?.insight ??
    (turn.analysis
      ? insightOf({
          text: turn.her,
          analysis: turn.analysis as never,
          context: [turn.her],
          mem: {
            stage: turn.analysis.stage?.stage ?? "",
            taboo: "",
            count: 1,
          },
        })
      : null);
  const needsLogin = !!genError && /登录|账号码/.test(genError);
  const quotaExhausted = !!genError && /额度用完|次数.*用完|今日.*用完|429/.test(genError);
  const judgeKv = useMemo(() => (judge || next ? parseJudgeKv(judge, next) : []), [judge, next]);

  return (
    <motion.article
      layout="position"
      initial={{ opacity: 0, y: 10, scale: 0.995 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      transition={{ type: "spring", stiffness: 420, damping: 36, mass: 0.7 }}
      className={"turn" + (streaming ? " streaming" : "") + (tight ? " tight" : "")}
    >
      {/* Layer 1: 她的原话（中性气泡） */}
      <div className="bubble-row">
        <motion.div
          className="bubble her"
          initial={{ opacity: 0, y: 6, scale: 0.97 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          transition={{ type: "spring", stiffness: 460, damping: 32 }}
        >
          {turn.her}
        </motion.div>
        {turn.ts && showTime ? <span className="turn-time">{hhmm(turn.ts)}</span> : null}
      </div>

      <div className="answer">
        {/* Layer 2: 紧凑研判条 + 统一徽章 */}
        {verdict ? (
          <div className={"verdict-bar " + (should ? "yes" : "no")}>
            <span className="tag">研判</span>
            <strong>{verdict}</strong>
            {turn.analysis?.reply?.reason ? <em>{turn.analysis.reply.reason}</em> : null}
          </div>
        ) : (
          <div className="verdict-bar pending">
            <span className="tag">研判</span>
            <strong>判断中…</strong>
          </div>
        )}

        {/* 精简情绪张力态势条：去掉机械且易误判的「情绪✓ / 吸引? / 吸引✗」多指标，只给最核心的情绪波动与防平淡信号 */}
        {(() => {
          const a = turn.analysis;
          if (!a) return null;
          const t = a.tension;
          let pillText = "";
          let pillCls = "is-ok";
          if (a.stop_contact || t === "真降温") {
            pillText = "情绪降温 · 别硬追";
            pillCls = "is-bad";
          } else if (a.fast_track || t === "高张力") {
            pillText = a.fast_track ? "张力到位 · 可直接推进" : "情绪张力足 · 窗口已开";
            pillCls = "is-ok";
          } else if (t === "偏平淡") {
            pillText = "对话偏平淡 · 需制造情绪波动防掉吸引";
            pillCls = "is-warn";
          } else if (t === "有波动") {
            pillText = "有情绪波动 · 活局可拉扯";
            pillCls = "is-ok";
          } else if (a.temp === "凉") {
            pillText = "偏冷抽离 · 别硬追";
            pillCls = "is-bad";
          } else if (a.temp === "热") {
            pillText = "有情绪波动 · 活局可拉扯";
            pillCls = "is-ok";
          } else if (a.temp === "温") {
            pillText = "略显平淡 · 建议带点推拉波动";
            pillCls = "is-warn";
          }
          if (!pillText) return null;
          const intentLabel = insight?.intent || a.intent;
          const powerLabel = insight?.power || a.power;
          const trendLabel = insight?.trend || a.trend;
          const windowLabel = insight?.window || a.window;
          const depthCtx = insight?.context_depth;
          const depthMem = insight?.memory_depth;
          const replyGap = insight?.reply_gap;
          const confLabel = insight?.confidence;
          const isUnilateral = Boolean(insight?.unilateral);
          const isL1Fallback =
            turn.arbiter === "l1_rules" &&
            !turn.refining &&
            !a.stop_contact &&
            a.type !== "N";
          const trendPrefix = trendLabel === "持续升温" || trendLabel === "触底反弹" ? "↗ " : trendLabel === "突然转冷" ? "↘ " : "";
          return (
            <div className="gate-row">
              <span className={"gate-pill " + pillCls}>{pillText}</span>
              {intentLabel ? <span className="gate-pill is-meta">{intentLabel}</span> : null}
              {powerLabel ? <span className={"gate-pill " + (/低位/.test(powerLabel) ? "is-warn" : "is-meta")}>{powerLabel}</span> : null}
              {trendLabel ? <span className={"gate-pill " + (trendLabel === "突然转冷" ? "is-bad" : "is-meta")}>{trendPrefix}{trendLabel}</span> : null}
              {replyGap ? <span className={"gate-pill " + (/轮回|断联/.test(replyGap) ? "is-warn" : "is-meta")}>回速：{replyGap}</span> : null}
              {windowLabel ? <span className="gate-pill is-meta">时机：{windowLabel}</span> : null}
              {confLabel === "需补信息" ? (
                <span className="gate-pill is-warn" title="当前上下文较少或信息不全，补一句背景会更准">
                  需补信息
                </span>
              ) : null}
              {isUnilateral ? (
                <span className="gate-pill is-warn" title="仅记录到她方发言，输入「我：…」可补录你发的话">
                  单边视角
                </span>
              ) : null}
              {isL1Fallback ? (
                <span className="gate-pill is-depth" title="本轮由本地/基础规则完成研判">
                  基础规则
                </span>
              ) : null}
              {typeof depthCtx === "number" && depthCtx > 0 ? (
                <span className="gate-pill is-depth" title="本轮判断已读取的历史对话与长期记忆深度">
                  已读 {depthCtx} 句{depthMem ? ` · ${depthMem} 记忆` : ""}
                </span>
              ) : null}
              {turn.refining ? (
                <span className="gate-pill is-refining" role="status" aria-live="polite">
                  <i className="refining-dot" aria-hidden="true" />
                  深度研判中…
                </span>
              ) : null}
            </div>
          );
        })()}

        {/* Layer 3: 双列网格潜台词与这一步（叠加模型当轮判出的精准 4~8 字潜台词标签） */}
        {(() => {
          const liveSubtext = (turn.generation?.scriptMeta ?? []).find((m) => m?.subtext)?.subtext;
          if (!liveSubtext && !(insight && (insight.subtext || insight.move))) return null;
          return (
            <div className="insight">
              {liveSubtext || insight?.subtext ? (
                <p className="insight-line">
                  <span className="tag">她其实在说</span>
                  <span>
                    {liveSubtext ? <span className="subtext-live-pill">{liveSubtext}</span> : null}
                    {insight?.subtext || ""}
                  </span>
                </p>
              ) : null}
              {insight?.move ? (
                <p className="insight-line move">
                  <span className="tag">这一步</span>
                  <span>{insight.move}</span>
                </p>
              ) : null}
              {insight?.evidence?.length ? (
                <p className="insight-line evidence">
                  <span className="tag">判断依据</span>
                  <span>{insight.evidence.join("；")}</span>
                </p>
              ) : null}
              {insight?.hooks?.length ? (
                <div className="insight-line hooks">
                  <span className="tag">可用伏笔</span>
                  <div className="insight-hooks">
                    {insight.hooks.slice(0, 3).map((hk) => (
                      <span className="hook-chip" key={hk}>{hk}</span>
                    ))}
                  </div>
                </div>
              ) : null}
              {insight?.missing ? (
                <p className="insight-missing">
                  <span>补齐更准：</span>
                  {insight.missing}
                </p>
              ) : null}
              {should && (insight?.if_warm || insight?.if_cold) ? (
                <div className={"insight-lookahead-wrap" + (lookaheadOpen ? " is-open" : "")}>
                  <button
                    type="button"
                    className="lookahead-toggle"
                    aria-expanded={lookaheadOpen}
                    onClick={() => setLookaheadOpen((v) => !v)}
                  >
                    <span>下两步预案</span>
                    <span className="lookahead-caret" aria-hidden="true">{lookaheadOpen ? "收起" : "展开"}</span>
                  </button>
                  <div className="insight-lookahead" aria-label="下两步预案">
                    {insight?.if_warm ? (
                      <p className="lookahead-row warm">
                        <span className="la-tag">若顺接</span>
                        <span>{insight.if_warm}</span>
                      </p>
                    ) : null}
                    {insight?.if_cold ? (
                      <p className="lookahead-row cold">
                        <span className="la-tag">若冷掉</span>
                        <span>{insight.if_cold}</span>
                      </p>
                    ) : null}
                  </div>
                </div>
              ) : null}
            </div>
          );
        })()}

        {/* L5：缺关键信息点选补齐（紧接「这一步」下方，选准语境后再按需生成话术） */}
        {insight?.ask && onClarify ? (
          <div className="clarify">
            <p className="clarify-q">{insight.ask}</p>
            {(insight.askOptions ?? []).length ? (
              <div className="clarify-opts">
                {(insight.askOptions ?? []).map((o) => (
                  <button className="clarify-chip" type="button" key={o} onClick={() => onClarify(o)}>
                    {o}
                  </button>
                ))}
              </div>
            ) : null}
          </div>
        ) : null}

        {/* Layer 4: 我的半句回复话术（绝对视觉主角） */}
        {should ? (
          <div className="reply">
            {scripts.length > 0 ? (
              scripts.map((s, i) => {
                const sm = turn.generation?.scriptMeta?.[i];
                const cleanMove = sm?.move
                  ? sm.move
                      .replace(/^[Ff]\d+\s*[+·\-／/]\s*/u, "")
                      .replace(/(?:零假设|白名单|ASD|F[1-6])\s*[+·\-]?/giu, "")
                      .trim()
                  : "";
                const badgeText = sm?.angle
                  ? `${i === 0 ? "首选 · " : ""}${sm.angle}${cleanMove ? ` · ${cleanMove}` : ""}`
                  : i === 0
                    ? "首选推荐"
                    : `备选 ${i + 1}`;
                const triggerCopy = async (customText?: string, markSentNow = false) => {
                  const finalText = (customText ?? s).trim();
                  if (!finalText) return;
                  if (!await onCopy(finalText, turn.analysis?.mentor_ids, turn.her, sm?.angle, markSentNow)) return;
                  reportTurn({ action: "copy", turn, conv, chosen: i });
                  setCopiedIdx(i);
                  if (markSentNow) setEditingIdx(null);
                  if (copyTimerRef.current !== null) {
                    window.clearTimeout(copyTimerRef.current);
                  }
                  copyTimerRef.current = window.setTimeout(() => {
                    setCopiedIdx(null);
                  }, 1500);
                };
                const isEditing = editingIdx === i;
                return (
                  <motion.div
                    className={"say say-clickable" + (i === 0 ? " main" : "") + (copiedIdx === i ? " is-copied" : "") + (isEditing ? " is-editing" : "")}
                    key={`${i}-${s}`}
                    title={isEditing ? "改完按回车复制并记为我发" : `点击整条即可复制（快捷键 Alt+${i + 1}）`}
                    initial={{ opacity: 0, y: 8 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{
                      duration: 0.2,
                      ease: [0.22, 1, 0.36, 1],
                      delay: streaming ? 0 : i * 0.04,
                    }}
                    onClick={() => {
                      if (isEditing) return;
                      const sel = typeof window !== "undefined" ? window.getSelection()?.toString() : "";
                      if (sel && sel.trim().length > 0) return;
                      void triggerCopy();
                    }}
                  >
                    {isEditing ? (
                      <div className="say-edit-row" onClick={(e) => e.stopPropagation()}>
                        <input
                          type="text"
                          className="say-edit-input"
                          value={editDraft}
                          maxLength={120}
                          autoFocus
                          onChange={(e) => setEditDraft(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") {
                              e.preventDefault();
                              void triggerCopy(editDraft, true);
                            } else if (e.key === "Escape") {
                              setEditingIdx(null);
                            }
                          }}
                        />
                        <div className="say-edit-btns">
                          <button
                            type="button"
                            className="copy primary"
                            onClick={() => void triggerCopy(editDraft, true)}
                          >
                            复制并记下
                          </button>
                          <button
                            type="button"
                            className="say-edit-cancel"
                            onClick={() => setEditingIdx(null)}
                          >
                            取消
                          </button>
                        </div>
                      </div>
                    ) : (
                      <>
                        <span className="say-body">
                          {scripts.length > 1 || sm?.angle ? (
                            <span className={"say-badge" + (i === 0 ? " primary" : "")}>
                              {badgeText}
                            </span>
                          ) : null}
                          <span className="txt">{s}</span>
                        </span>
                        <div className="say-actions" onClick={(e) => e.stopPropagation()}>
                          <button
                            type="button"
                            className="say-edit-btn"
                            title="微调几个字后再复制，并自动记为我方真实发言"
                            onClick={() => {
                              setEditingIdx(i);
                              setEditDraft(s);
                            }}
                          >
                            改字
                          </button>
                          <motion.button
                            className={"copy" + (copiedIdx === i ? " copied" : "")}
                            type="button"
                            whileTap={{ scale: 0.95 }}
                            onClick={() => void triggerCopy()}
                          >
                            {copiedIdx === i ? "已复制" : "复制"}
                          </motion.button>
                        </div>
                      </>
                    )}
                  </motion.div>
                );
              })
            ) : streaming || genBusy ? (
              <div className="say main say-generating">
                <span className="txt typing">
                  <i /> <i /> <i />
                </span>
                <span className="say-gen-hint">正在按「这一步」写 3 句参考回复…</span>
              </div>
            ) : isOnDemand && onGenerateScripts ? (
              <div className="reply-ondemand">
                <div className="reply-ondemand-copy">
                  <strong>需要参考回复吗？</strong>
                  <span>
                    {isLoggedIn
                      ? "看完判断自己回最自然 · 点此生成耗 1 次额度"
                      : "判断免费不限次 · 登录后可按需生成（试用 7 天）"}
                  </span>
                </div>
                <button
                  className="btn primary pill reply-ondemand-btn"
                  type="button"
                  disabled={Boolean(turn.refining)}
                  onClick={onGenerateScripts}
                >
                  <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M11.5 2.5a1.8 1.8 0 0 1 2.5 2.5L6.2 12.8 3 13.5l.7-3.2 7.8-7.8Z" />
                  </svg>
                  {turn.refining
                    ? "深度研判中…"
                    : isLoggedIn
                      ? "帮我写 3 句参考回复"
                      : "登录并写 3 句参考回复"}
                </button>
              </div>
            ) : historical ? (
              <p className="hint">历史记录（导入的聊天，没有生成过话术）</p>
            ) : needsLogin && (onNeedLogin || (isLoggedIn && (onGenerateScripts || onRetry))) ? (
              <div className="reply-locked">
                <div className="reply-locked-ghosts" aria-hidden="true">
                  {["推拉调侃", "高框架松弛", "顺势推进"].map((tag) => (
                    <div className="reply-locked-ghost" key={tag}>
                      <span className="reply-locked-tag">{tag}</span>
                      <span className="reply-locked-bar" />
                    </div>
                  ))}
                </div>
                <div className="reply-locked-cta">
                  {isLoggedIn && (onGenerateScripts || onRetry) ? (
                    <>
                      <strong>已登录 · 点击立即生成回复</strong>
                      <span>按当前账号实时写出推拉、松弛与推进三条参考回复</span>
                      <button
                        className="btn primary pill"
                        type="button"
                        onClick={() => (onGenerateScripts ? onGenerateScripts() : onRetry?.(turn.her))}
                      >
                        立即生成 3 条回复
                      </button>
                    </>
                  ) : (
                    <>
                      <strong>登录后生成你的 3 条参考回复</strong>
                      <span>针对她这一句实时写出推拉、松弛与推进三个角度</span>
                      <button className="btn primary pill" type="button" onClick={onNeedLogin}>
                        登录 / 免费试用 7 天（每天 15 次）
                      </button>
                    </>
                  )}
                </div>
              </div>
            ) : quotaExhausted && onOpenMember ? (
              <div className="reply-locked">
                <div className="reply-locked-ghosts" aria-hidden="true">
                  {["推拉调侃", "高框架松弛", "顺势推进"].map((tag) => (
                    <div className="reply-locked-ghost" key={tag}>
                      <span className="reply-locked-tag">{tag}</span>
                      <span className="reply-locked-bar" />
                    </div>
                  ))}
                </div>
                <div className="reply-locked-cta">
                  <strong>今日额度已用完</strong>
                  <span>粘贴兑换码 5 秒解锁，或升级会员每天畅聊不卡节奏</span>
                  <button className="btn primary pill" type="button" onClick={onOpenMember}>
                    解锁额度 / 粘贴兑换码
                  </button>
                </div>
              </div>
            ) : (
              <p className="hint" title={genError ?? undefined}>
                {genError
                  ? `没生成话术：${humanizeError(genError)}`
                  : rejected
                    ? `这句被质量闸门拦下了（${rejected}）。点「换个说法」再试一次，或者把她的原话写得更完整一点。`
                    : "这一轮没生成合格的话术"}
              </p>
            )}
          </div>
        ) : (
          <p className="hint">判断为不回，按契约不生成话术，也不花这一次额度。</p>
        )}

        {/* Layer 5: 单行克制操作栏 */}
        {!streaming && scripts.length > 0 && genError && <p className="hint" role="status">{genError}</p>}
        {!streaming && (onRetry || onTone || conv) ? (
          <div className="turn-actions">
            {!historical && onTone && scripts.length > 0 ? (
              <span className="tone-group" title="同卡重算，不多扣当日次数">
                {TONE_OPTIONS.map((t) => (
                  <button
                    key={t.key}
                    type="button"
                    disabled={toneBusy}
                    aria-pressed={turn.generation?.tone === t.key}
                    className={"tone-chip" + (turn.generation?.tone === t.key ? " on" : "")}
                    onClick={() => onTone(t.key)}
                  >
                    {t.label}
                  </button>
                ))}
              </span>
            ) : null}
            {onRetry && (scripts.length > 0 || (genError && !needsLogin && !quotaExhausted)) ? (
              <button
                className="link-btn"
                type="button"
                disabled={toneBusy || genBusy}
                onClick={() => {
                  reportTurn({ action: "retry", turn, conv });
                  onRetry(turn.her);
                }}
              >
                换个说法
              </button>
            ) : null}
            {onAsk ? (
              <button
                className="link-btn"
                type="button"
                onClick={() => {
                  reportTurn({ action: "ask", turn, conv });
                  onAsk();
                }}
              >
                追问
              </button>
            ) : null}
            {conv ? (
              <span className="fb-group" title="这一轮准不准？帮助我们持续校准回复">
                <button
                  className={"fb-btn" + (fb === "up" ? " on" : "")}
                  type="button"
                  aria-pressed={fb === "up"}
                  onClick={() => mark("up")}
                >
                  准
                </button>
                <button
                  className={"fb-btn" + (fb === "down" ? " on down" : "")}
                  type="button"
                  aria-pressed={fb === "down"}
                  onClick={() => mark("down")}
                >
                  不准
                </button>
              </span>
            ) : null}
          </div>
        ) : null}

        {conv && fb === "down" ? (
          <div className="fb-reasons" role="group" aria-label="不准原因">
            <span className="fb-reasons-label">{fbReason ? `已记录「${fbReason}」` : "哪里不对？（选填）"}</span>
            {["判断偏了", "太油·像AI", "不符性格", "编造事实", "太客气"].map((r) => (
              <button
                key={r}
                type="button"
                className={"fb-reason-chip" + (fbReason === r ? " on" : "")}
                onClick={() => pickDownReason(r)}
              >
                {r}
              </button>
            ))}
          </div>
        ) : null}

        {conv && fb && !samplesAllowed() ? (
          <div className="fb-contribute-row">
            {contributed ? (
              <span className="fb-contribute-done">已在本机脱敏并匿名贡献此轮样本，感谢支持优化！</span>
            ) : (
              <button
                type="button"
                className="fb-contribute-btn"
                onClick={() => {
                  setContributed(true);
                  void contributeTurnSample({
                    turn,
                    userVerdict: fb === "up" ? "up" : "down",
                    reason: fbReason || undefined,
                  });
                }}
              >
                愿意匿名贡献这轮脱敏记录，帮半句判得更准
              </button>
            )}
          </div>
        ) : null}

        {/* Layer 6: 避坑示例与结构化 KV 判断依据（前文伏笔已前置透出至主洞察卡） */}
        {insight?.avoid?.length ? (
          <details className="avoid">
            <summary>
              <span>千万别这么回</span>
              <svg className="disclosure-caret" width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="m3 4.5 3 3 3-3" />
              </svg>
            </summary>
            <ul>
              {insight.avoid.map((x, i) => (
                <li key={`${i}-${x.text}`}>
                  <span className="avoid-text">{x.text}</span>
                  <em>{x.why}</em>
                </li>
              ))}
            </ul>
          </details>
        ) : null}

        {judgeKv.length > 0 ? (
          <details className="detail">
            <summary>
              <span>判断依据</span>
              <svg className="disclosure-caret" width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="m3 4.5 3 3 3-3" />
              </svg>
            </summary>
            <dl className="judge-kv">
              {judgeKv.map((item, idx) => (
                <div className={"judge-kv-item" + (item.full ? " full" : "")} key={`${idx}-${item.label}`}>
                  <dt>{item.label}</dt>
                  <dd>{item.value}</dd>
                </div>
              ))}
            </dl>
          </details>
        ) : null}
      </div>
    </motion.article>
  );
}
