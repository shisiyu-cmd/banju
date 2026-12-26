import { useCallback, useEffect, useMemo, useState } from "react";
import type { Api } from "../api";
import type { FactItem, Turn } from "../types";
import { CAMPAIGN_GOALS, type Memory } from "../storage";
import { lockScroll } from "./Sheet";
import Select from "./Select";
import { MBTI_LIST, ZODIAC_LIST } from "../core/me";
import { coachReport, type CoachReport } from "../core/coach";
import { drillProgress, loadDrill, nextDrill } from "../core/drill";
import { loadShowcase, saveShowcase } from "../core/showcase";
import { BUCKET_LABEL, type Bucket } from "../core/vertical";
import { clearAllLocalVecs, localVecStats } from "../core/localvec";
import { buildRelationTimeline, buildTimelineReviewPrompt, type HeatPoint } from "../core/relationTimeline";
import {
  loadCachedCheckup,
  requestRelationshipReport,
  type StoredCheckup,
} from "../core/studioClient";

export type InspectorTab = "coach" | "timeline" | "profile" | "memory";

export interface InspectorDrawerProps {
  open: boolean;
  tab: InspectorTab;
  onTabChange: (tab: InspectorTab) => void;
  onClose: () => void;
  // 局势教练数据
  her: string;
  mine?: string;
  ctx: string[];
  turns: { her: string; mine?: string }[];
  /** 完整回合记录（含 14 维全息分析与 milestone），用于渲染自动关系时间线与热度曲线 */
  fullTurns?: Turn[];
  onDrill: () => void;
  /** 一键带入整条关系时间线让教练做全局复盘 */
  onReviewTimeline?: (prompt: string) => void;
  /** 从历史对话一键重扫补全关系档案 */
  onRescanProfile?: () => void;
  /** #5 触发 AI 人物画像增量蒸馏 */
  onDistillProfile?: () => void;
  distillBusy?: boolean;
  // 她的关系档案
  memory: Memory;
  onMemoryChange: (next: Memory) => void;
  // 长期记忆数据
  api: Api | null;
  localFacts?: () => FactItem[];
  fallbackFacts?: () => FactItem[];
  onClearLocalFacts?: () => void;
  conv: string;
  factCount: number;
  onToast: (msg: string) => void;
  onChanged?: () => void;
  /** 打开单联系人聊天记录脱敏导入与自动建档弹窗 */
  onOpenContactImport?: () => void;
}

const LEVEL_CLASS: Record<string, string> = { 开: "on", 半开: "half", 关: "off" };

const KIND_LABEL: Record<string, string> = {
  preference: "喜好",
  event: "经历",
  person: "人物",
  plan: "计划",
  boundary: "边界",
  state: "状态",
};

const MBTI_OPTIONS = [
  { value: "", label: "不知道，先不填" },
  ...MBTI_LIST.map((v) => ({ value: v, label: v })),
];

const ZODIAC_OPTIONS = [
  { value: "", label: "不知道，先不填" },
  ...ZODIAC_LIST.map((v) => ({ value: v, label: `${v}座` })),
];

function when(ts?: number): string {
  if (!ts) return "";
  const d = new Date(ts * 1000);
  const days = Math.floor((Date.now() - d.getTime()) / 86400000);
  if (days <= 0) return "今天";
  if (days === 1) return "昨天";
  if (days < 30) return `${days} 天前`;
  return `${d.getMonth() + 1}/${d.getDate()}`;
}

function copyText(line: string, onToast: (msg: string) => void) {
  const text = line.replace(/^「|」$/g, "");
  void (async () => {
    try {
      await navigator.clipboard.writeText(text);
      onToast("已复制");
    } catch {
      onToast("复制失败，长按这句自己选");
    }
  })();
}

function WindowBar({ score }: { score: number }) {
  return (
    <div className="coach-meter" role="img" aria-label={`窗口 ${score} / 100`}>
      <span style={{ width: `${score}%` }} />
    </div>
  );
}

function HeatSparkline({ points }: { points: HeatPoint[] }) {
  if (!points.length) return null;
  const W = 280;
  const H = 82;
  const padX = 12;
  const padY = 12;
  const spanX = W - padX * 2;
  const spanY = H - padY * 2;
  const coords = points.map((p, idx) => {
    const x = points.length === 1 ? W / 2 : padX + (idx / (points.length - 1)) * spanX;
    const y = padY + ((100 - p.score) / 100) * spanY;
    return { x: Number(x.toFixed(1)), y: Number(y.toFixed(1)), p };
  });
  const lineD = coords.map((c, i) => `${i === 0 ? "M" : "L"}${c.x},${c.y}`).join(" ");
  const areaD =
    coords.length > 1
      ? `${lineD} L${coords[coords.length - 1].x},${H - 4} L${coords[0].x},${H - 4} Z`
      : "";
  const dotColor = (score: number) => (score >= 70 ? "#fb7185" : score <= 36 ? "#60a5fa" : "#fbbf24");
  return (
    <svg className="tl-sparkline" viewBox={`0 0 ${W} ${H}`} role="img" aria-label="近期互动热度走势图">
      <defs>
        <linearGradient id="banjuHeatArea" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#fb7185" stopOpacity="0.30" />
          <stop offset="100%" stopColor="#38bdf8" stopOpacity="0.02" />
        </linearGradient>
      </defs>
      <line x1={padX} y1={padY + spanY * 0.5} x2={W - padX} y2={padY + spanY * 0.5} className="tl-midline" />
      {areaD ? <path d={areaD} fill="url(#banjuHeatArea)" /> : null}
      {coords.length > 1 ? <path d={lineD} className="tl-line" fill="none" /> : null}
      {coords.map((c, i) => (
        <circle
          key={`${c.p.ts}-${i}`}
          cx={c.x}
          cy={c.y}
          r={i === coords.length - 1 ? 4 : 2.6}
          fill={dotColor(c.p.score)}
          className="tl-pt"
        >
          <title>{`${c.p.timeText || `第${i + 1}轮`} · 热度 ${c.p.score}${c.p.intent ? ` · ${c.p.intent}` : ""}`}</title>
        </circle>
      ))}
    </svg>
  );
}

export function InspectorDrawer({
  open,
  tab,
  onTabChange,
  onClose,
  her,
  mine,
  ctx,
  turns,
  fullTurns,
  onDrill,
  onReviewTimeline,
  onRescanProfile,
  onDistillProfile,
  distillBusy,
  memory,
  onMemoryChange,
  api,
  localFacts,
  fallbackFacts,
  onClearLocalFacts,
  conv,
  factCount,
  onToast,
  onChanged,
  onOpenContactImport,
}: InspectorDrawerProps) {
  const [sent, setSent] = useState(mine ?? "");
  useEffect(() => {
    if (open) setSent(mine ?? "");
  }, [open, mine, her]);

  const [showcase, setShowcase] = useState<string[]>(() => loadShowcase());
  const [draft, setDraft] = useState<string>(() => loadShowcase().join("\n"));

  const [items, setItems] = useState<FactItem[] | null>(null);
  const [showExpired, setShowExpired] = useState(false);
  const [memBusy, setMemBusy] = useState(false);
  const [memErr, setMemErr] = useState("");
  const [vecTick, setVecTick] = useState(0);
  const [ddOpen, setDdOpen] = useState(false);
  const [checkup, setCheckup] = useState<StoredCheckup | null>(null);
  const [checkupBusy, setCheckupBusy] = useState(false);
  const [checkupErr, setCheckupErr] = useState("");

  useEffect(() => {
    if (open && tab === "timeline") {
      setCheckup(loadCachedCheckup(conv));
      setCheckupErr("");
    }
  }, [open, tab, conv]);

  async function runCheckup() {
    if (checkupBusy) return;
    setCheckupBusy(true);
    setCheckupErr("");
    try {
      const res = await requestRelationshipReport({
        conv,
        turns: fullTurns ?? [],
        memory,
      });
      setCheckup(res);
      onToast(`关系体检完成：${res.report.grade} 级（${res.report.score} 分）`);
    } catch (e) {
      setCheckupErr(e instanceof Error ? e.message : "生成体检报告失败");
    } finally {
      setCheckupBusy(false);
    }
  }

  // Esc 关闭右侧检查器（下拉开启时先收下拉）
  useEffect(() => {
    if (!open) return;
    const unlock = lockScroll(true);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !ddOpen) onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => {
      unlock();
      document.removeEventListener("keydown", onKey);
    };
  }, [open, ddOpen, onClose]);

  const loadFacts = useCallback(async () => {
    if (localFacts) {
      setItems(localFacts());
      setVecTick((v) => v + 1);
      return;
    }
    if (!api) return;
    setMemErr("");
    try {
      const r = await api.facts(conv, showExpired);
      setItems(r.items ?? []);
    } catch (e) {
      if (fallbackFacts) {
        setItems(fallbackFacts());
        setMemErr("");
      } else {
        setMemErr(e instanceof Error ? e.message : String(e));
        setItems([]);
      }
    } finally {
      setVecTick((v) => v + 1);
    }
  }, [api, conv, showExpired, localFacts, fallbackFacts]);

  useEffect(() => {
    if (open && tab === "memory") void loadFacts();
  }, [open, tab, loadFacts]);

  const report: CoachReport = useMemo(
    () => coachReport({ her, mine: sent, ctx, memory, turns, showcase }),
    [her, sent, ctx, memory, turns, showcase],
  );
  const timeline = useMemo(
    () => buildRelationTimeline(fullTurns ?? [], memory),
    [fullTurns, memory],
  );
  const drill = useMemo(() => {
    const st = loadDrill();
    return { state: st, prog: drillProgress(st.done), next: nextDrill(st.done) };
  }, [open]);

  const vecStats = useMemo(() => {
    void vecTick;
    void factCount;
    return localVecStats(conv);
  }, [conv, factCount, open, vecTick]);

  if (!open) return null;

  const live = (items ?? []).filter((f) => !f.valid_to);
  const expired = (items ?? []).filter((f) => f.valid_to);

  async function clearAllFacts() {
    setMemBusy(true);
    try {
      onClearLocalFacts?.();
      if (!localFacts && api) {
        await api.clearFacts(conv).catch(() => undefined);
      }
      onToast("已清空这段关系的记忆");
      await loadFacts();
      onChanged?.();
    } catch (e) {
      setMemErr(e instanceof Error ? e.message : String(e));
    } finally {
      setMemBusy(false);
    }
  }

  return (
    <div className="inspector-overlay" onClick={onClose}>
      <aside
        className="inspector-panel"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-label="关系与局势检查器"
      >
        <header className="inspector-head">
          <div className="inspector-tabs" role="tablist" aria-label="检查器视图">
            <button
              type="button"
              role="tab"
              aria-selected={tab === "coach"}
              className={"inspector-tab" + (tab === "coach" ? " on" : "")}
              onClick={() => onTabChange("coach")}
            >
              局势
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === "timeline"}
              className={"inspector-tab" + (tab === "timeline" ? " on" : "")}
              onClick={() => onTabChange("timeline")}
            >
              <span>时间线</span>
              {timeline.milestones.length > 0 ? (
                <span className="inspector-badge">{timeline.milestones.length}</span>
              ) : null}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === "profile"}
              className={"inspector-tab" + (tab === "profile" ? " on" : "")}
              onClick={() => onTabChange("profile")}
            >
              她的档案
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === "memory"}
              className={"inspector-tab" + (tab === "memory" ? " on" : "")}
              onClick={() => onTabChange("memory")}
            >
              <span>记住的事</span>
              {factCount > 0 ? <span className="inspector-badge">{factCount}</span> : null}
            </button>
          </div>
          <button className="icon-btn" type="button" onClick={onClose} aria-label="关闭检查器" title="按 Esc 关闭">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" aria-hidden="true">
              <path d="m6 6 12 12M18 6 6 18" />
            </svg>
          </button>
        </header>

        <div className="inspector-body">
          {tab === "coach" ? (
            <>
              <p className="coach-sub">按「开场 → 筛选 → 收尾」读这一局：先看窗口，再决定要不要推。</p>

              <section className="coach-card">
                <div className="coach-row">
                  <span className="coach-label">阶段</span>
                  <span className="coach-phase">{report.phase}</span>
                  <span className={"coach-chip win-" + LEVEL_CLASS[report.window.level]}>
                    窗口 {report.window.level} · {report.window.score}
                  </span>
                </div>
                <p className="coach-why">{report.phaseWhy}</p>
                <WindowBar score={report.window.score} />
                <ul className="coach-ev">
                  {report.window.evidence.slice(0, 4).map((e) => (
                    <li key={e}>{e}</li>
                  ))}
                </ul>
              </section>

              <section className="coach-card">
                <div className="coach-row">
                  <span className="coach-label">投资</span>
                  <span className="coach-ratio">{report.investment.label}</span>
                  <span className="coach-num">她 {report.investment.hers} / 你 {report.investment.mine}</span>
                </div>
                <div className="coach-duo">
                  <div>
                    <span className="coach-mini">她</span>
                    <div className="coach-meter her"><span style={{ width: `${report.investment.hers}%` }} /></div>
                  </div>
                  <div>
                    <span className="coach-mini">你</span>
                    <div className="coach-meter mine"><span style={{ width: `${report.investment.mine}%` }} /></div>
                  </div>
                </div>
                <p className="coach-why">{report.investment.advice}</p>
                <input
                  className="coach-input"
                  value={sent}
                  onChange={(e) => setSent(e.target.value)}
                  placeholder="你实际发出去的是哪句？（可选，填了投资比更准）"
                  aria-label="你实际发出去的那句"
                />
              </section>

              <section className="coach-card">
                <div className="coach-row">
                  <span className="coach-label">三段</span>
                  <span className="coach-hint">聊我 · 聊你 · 聊我们</span>
                </div>
                <div className="coach-buckets">
                  {(["我", "你", "我们"] as Bucket[]).map((b) => (
                    <span
                      key={b}
                      className={"coach-bucket" + (report.rhythm.buckets.includes(b) ? " on" : "")}
                      title={report.rhythm.buckets.includes(b) ? "这一轮覆盖到了" : "这一轮缺这段"}
                    >
                      {BUCKET_LABEL[b]}
                    </span>
                  ))}
                </div>
                <p className="coach-why">{report.rhythm.note}</p>
              </section>

              <section className="coach-card">
                <div className="coach-row">
                  <span className="coach-label">节奏</span>
                  <span
                    className={
                      "coach-chip cad-" +
                      (report.cadence.giveNow === "给" ? "on" : report.cadence.giveNow === "收" ? "off" : "half")
                    }
                  >
                    {report.cadence.giveNow === "给" ? "该给一口" : report.cadence.giveNow === "收" ? "该收回" : "持平"}
                  </span>
                  <span className="coach-num">
                    {report.cadence.spark.length ? `${report.cadence.spark.length} 轮 · ${report.cadence.trend}` : "还没记录"}
                  </span>
                </div>
                {report.cadence.spark.length ? (
                  <div className="coach-spark" role="img" aria-label="她最近几轮的投入（左旧右新）">
                    {report.cadence.spark.map((v, i) => (
                      <span key={i} style={{ height: `${Math.max(8, v)}%` }} title={`${v}`} />
                    ))}
                  </div>
                ) : null}
                <p className="coach-why">{report.cadence.advice}</p>
              </section>

              <section className="coach-card">
                <div className="coach-row">
                  <span className="coach-label">展示面</span>
                  <span
                    className={
                      report.showcase.count
                        ? "coach-chip gate-" +
                          (report.showcase.verdict === "够用" ? "on" : report.showcase.verdict === "偏薄" ? "half" : "off")
                        : "coach-chip"
                    }
                  >
                    {report.showcase.count ? `${report.showcase.verdict} · ${report.showcase.score}` : "未填"}
                  </span>
                  <span className="coach-num">{report.showcase.count} 条</span>
                </div>
                <textarea
                  className="coach-area"
                  rows={3}
                  value={draft}
                  onChange={(e) => {
                    const v = e.target.value;
                    setDraft(v);
                    setShowcase(saveShowcase(v.split("\n")));
                  }}
                  placeholder={"你主页上有什么？一行一条：\n周末爬山\n和朋友吃火锅\n自己做的一顿饭"}
                  aria-label="你的展示面（主页上有什么）"
                />
                <div className="coach-facets">
                  {report.showcase.facets.length ? (
                    report.showcase.facets.map((f) => (
                      <span className="coach-facet" key={f}>
                        {f}
                      </span>
                    ))
                  ) : (
                    <span className="coach-hint">不填就不判门槛：这里只存在你自己的浏览器里。</span>
                  )}
                </div>
                <p className="coach-why">{report.showcase.advice}</p>
              </section>

              {report.date ? (
                <section className="coach-card">
                  <div className="coach-row">
                    <span className="coach-label">线下</span>
                    <span
                      className={
                        "coach-chip gate-" +
                        (report.date.availability.level === "给一点"
                          ? "half"
                          : report.date.availability.level === "不给"
                            ? "off"
                            : "on")
                      }
                    >
                      可得性 {report.date.availability.level}
                    </span>
                    <span className="coach-num">她 {report.date.herConfidence.level}</span>
                  </div>
                  <p className="coach-why">{report.date.availability.why}</p>
                  <p className="coach-hint">{report.date.availability.move}</p>
                  {report.date.testing.on || report.date.touchUpgrade.on ? (
                    <ul className="coach-flags">
                      {report.date.testing.on ? (
                        <li>
                          <b>在测她（{report.date.testing.hit}）</b>
                          <span>{report.date.testing.fix}</span>
                        </li>
                      ) : null}
                      {report.date.touchUpgrade.on ? (
                        <li>
                          <b>用身体推进（{report.date.touchUpgrade.hit}）</b>
                          <span>{report.date.touchUpgrade.fix}</span>
                        </li>
                      ) : null}
                    </ul>
                  ) : null}
                  <div className="coach-plans">
                    {report.date.moves.map((m) => (
                      <div className="coach-plan" key={m.key}>
                        <div className="coach-plan-head">
                          <b>{m.title}</b>
                          <button className="link-btn" type="button" onClick={() => copyText(m.line, onToast)}>
                            复制
                          </button>
                        </div>
                        <p className="coach-line">{m.line}</p>
                      </div>
                    ))}
                  </div>
                </section>
              ) : null}

              <section className="coach-card">
                <div className="coach-row">
                  <span className="coach-label">下一步</span>
                  <span className="coach-hint">三条选一条，发完就停</span>
                </div>
                <div className="coach-plans">
                  {report.plans.map((p) => (
                    <div className="coach-plan" key={p.key}>
                      <div className="coach-plan-head">
                        <b>{p.title}</b>
                        <span className="coach-tag">{p.bucket ? BUCKET_LABEL[p.bucket] : "—"}</span>
                        <button className="link-btn" type="button" onClick={() => copyText(p.line, onToast)}>
                          复制
                        </button>
                      </div>
                      <p className="coach-line">{p.line}</p>
                      <p className="coach-note">{p.note}</p>
                    </div>
                  ))}
                </div>
              </section>

              {report.redFlags.length ? (
                <section className="coach-card">
                  <div className="coach-row">
                    <span className="coach-label">红灯</span>
                    <span className="coach-hint">这几处先改，再谈技巧</span>
                  </div>
                  <ul className="coach-flags">
                    {report.redFlags.map((f) => (
                      <li key={f.code}>
                        <b>{f.label}</b>
                        <span>{f.fix}</span>
                      </li>
                    ))}
                  </ul>
                </section>
              ) : null}

              {!report.consistency.ok ? (
                <section className="coach-card">
                  <div className="coach-row">
                    <span className="coach-label">一致性</span>
                    <span className="coach-hint">说的和做的对不上，最伤信任</span>
                  </div>
                  <ul className="coach-flags">
                    {report.consistency.issues.map((t) => (
                      <li key={t}>
                        <span>{t}</span>
                      </li>
                    ))}
                  </ul>
                </section>
              ) : null}

              <section className="coach-card coach-drill">
                <div className="coach-row">
                  <span className="coach-label">训练</span>
                  <span className="coach-num">
                    九周任务 {drill.prog.done}/{drill.prog.total}
                  </span>
                </div>
                <div className="coach-meter drill">
                  <span style={{ width: `${drill.prog.pct}%` }} />
                </div>
                {drill.next ? (
                  <p className="coach-why">
                    今天练：<b>{drill.next.task.text}</b>
                  </p>
                ) : null}
                <button className="btn ghost" type="button" onClick={onDrill}>
                  打开训练场
                </button>
              </section>

              <p className="coach-headline">{report.headline}</p>
            </>
          ) : tab === "timeline" ? (
            <>
              <p className="coach-sub">
                自动追踪「{memory.name || conv || "她"}」的阶段跃迁、热度走势与关键博弈拐点（纯本地保存）。
              </p>

              <section className="coach-card tl-stage-card">
                <div className="coach-row">
                  <span className="coach-label">阶段轨</span>
                  <span className="coach-phase">{timeline.currentStage}</span>
                  {timeline.inFriction ? (
                    <span className="coach-chip win-off">摩擦波动期</span>
                  ) : timeline.latestPower ? (
                    <span className="coach-chip win-half">{timeline.latestPower}</span>
                  ) : null}
                </div>
                <div className="tl-stage-track" aria-label="关系推进阶梯">
                  {timeline.stageSteps.map((st, idx) => (
                    <div key={st.name} className={"tl-stage-node is-" + st.state}>
                      <span className="tl-stage-dot" />
                      <span className="tl-stage-name">{st.name}</span>
                      {idx < timeline.stageSteps.length - 1 ? <span className="tl-stage-bar" aria-hidden="true" /> : null}
                    </div>
                  ))}
                </div>
              </section>

              <section className="coach-card tl-heat-card">
                <div className="coach-row">
                  <span className="coach-label">热度走势</span>
                  <span className={"tl-trend-pill is-" + timeline.trendTone}>{timeline.trendLabel}</span>
                  {timeline.latestHeat !== null ? (
                    <span className="coach-num">
                      当前 {timeline.latestHeat} / 均 {timeline.avgHeat}
                    </span>
                  ) : null}
                </div>
                {timeline.heatPoints.length >= 2 ? (
                  <HeatSparkline points={timeline.heatPoints} />
                ) : (
                  <p className="coach-why">
                    {timeline.heatPoints.length === 1
                      ? "已记录 1 轮热度，继续聊 1-2 轮就会自动画出完整温度曲线。"
                      : "发几轮她的话或导入聊天记录后，这里会自动生成关系热度曲线。"}
                  </p>
                )}
                {onReviewTimeline && timeline.analyzedTurns >= 2 ? (
                  <button
                    type="button"
                    className="btn ghost tl-review-btn"
                    onClick={() => onReviewTimeline(buildTimelineReviewPrompt(conv, timeline, memory))}
                  >
                    让教练复盘整条关系走势
                  </button>
                ) : null}
              </section>

              <section className="coach-card checkup-card">
                <div className="coach-row">
                  <span className="coach-label">关系体检</span>
                  {checkup ? (
                    <span className={"checkup-grade grade-" + checkup.report.grade}>
                      {checkup.report.grade} · {checkup.report.score}分
                    </span>
                  ) : null}
                  <button
                    type="button"
                    className="mini checkup-btn"
                    disabled={checkupBusy}
                    onClick={() => void runCheckup()}
                  >
                    {checkupBusy ? "体检中…" : checkup ? "重新体检" : "一键生成报告"}
                  </button>
                </div>
                {checkupErr ? <p className="ocr-err">{checkupErr}</p> : null}
                {checkup ? (
                  <div className="checkup-body">
                    <p className="checkup-verdict">{checkup.report.verdict}</p>
                    <div className="checkup-kpis">
                      <span><b>{checkup.metrics.totalMsgs}</b>条记录</span>
                      <span>她投入<b>{checkup.metrics.herCharRatio}%</b></span>
                      <span>{checkup.metrics.avgReplyMin !== null ? <>首回<b>{checkup.metrics.avgReplyMin}分</b></> : <>热度<b>{checkup.metrics.avgHeat}</b></>}</span>
                      <span>阶段<b>{checkup.metrics.currentStage}</b></span>
                    </div>
                    {checkup.report.best_styles.length ? (
                      <div className="checkup-sec">
                        <h4>她最吃你的话术风格</h4>
                        {checkup.report.best_styles.map((st, i) => (
                          <div className="checkup-item" key={i}>
                            <strong>{st.style}</strong>
                            <p>{st.why}</p>
                            {st.example ? (
                              <button type="button" className="checkup-ex" onClick={() => copyText(st.example, onToast)}>
                                示范：{st.example}
                              </button>
                            ) : null}
                          </div>
                        ))}
                      </div>
                    ) : null}
                    {checkup.report.top_mistakes.length ? (
                      <div className="checkup-sec">
                        <h4>最掉分复盘 & 当时怎么回</h4>
                        {checkup.report.top_mistakes.map((ms, i) => (
                          <div className="checkup-item is-warn" key={i}>
                            <strong>{ms.moment || `失误 ${i + 1}`}</strong>
                            {ms.her_said ? <p className="checkup-her">她：{ms.her_said}</p> : null}
                            <p>{ms.my_mistake}</p>
                            <p className="checkup-fix">改回：{ms.better_reply}</p>
                          </div>
                        ))}
                      </div>
                    ) : null}
                    {checkup.report.roadmap.length ? (
                      <div className="checkup-sec">
                        <h4>下一阶段破局路线图</h4>
                        {checkup.report.roadmap.map((rm, i) => (
                          <div className="checkup-item" key={i}>
                            <strong>{rm.step} · {rm.goal}</strong>
                            <p>{rm.action}</p>
                            {rm.red_line ? <p className="checkup-red">红线：{rm.red_line}</p> : null}
                          </div>
                        ))}
                      </div>
                    ) : null}
                    {checkup.report.window_advice ? (
                      <p className="checkup-win"><b>出击窗口：</b>{checkup.report.window_advice}</p>
                    ) : null}
                  </div>
                ) : (
                  <p className="coach-why">
                    基于本地全部聊天记录，一键诊断双边投入比、她最吃的话术风格、最掉分 3 次复盘与下一阶段破局路线图（不扣写话术额度）。
                  </p>
                )}
              </section>

              <section className="coach-card tl-milestones-card">
                <div className="coach-row">
                  <span className="coach-label">关键拐点</span>
                  <span className="coach-num">共 {timeline.milestones.length} 处</span>
                </div>
                {timeline.milestones.length === 0 ? (
                  <p className="coach-why">
                    当对话出现主动抛窗、吃醋反话、私密矜持、冷战破冰或阶段跃迁时，系统会自动把关键节点沉淀到这里。
                  </p>
                ) : (
                  <ol className="tl-list">
                    {timeline.milestones.map((m) => (
                      <li key={m.id} className={"tl-item is-" + m.tone}>
                        <span className="tl-dot" aria-hidden="true" />
                        <div className="tl-item-body">
                          <div className="tl-item-head">
                            <strong>{m.title}</strong>
                            <span className={"tl-badge is-" + m.tone}>{m.badge}</span>
                            {m.timeText ? <span className="tl-time">{m.timeText}</span> : null}
                          </div>
                          {m.her ? <p className="tl-quote">她：{m.her}</p> : null}
                          {m.subtext ? <p className="tl-sub">{m.subtext}</p> : null}
                        </div>
                      </li>
                    ))}
                  </ol>
                )}
              </section>
            </>
          ) : tab === "profile" ? (
            <>
              <p className="coach-sub">只保存在你自己的浏览器本地，聊的过程中会自动补全喜好、MBTI、星座、雷区与阶段，修改后立即生效。</p>
              {onOpenContactImport || onRescanProfile || onDistillProfile ? (
                <div className="ci-entry-card">
                  <div>
                    <strong>自动建档与动态画像蒸馏</strong>
                    <p>每聊满 15 句会自动静默蒸馏她的作息/软肋/约定/踩坑复盘，并淘汰过期记忆。</p>
                  </div>
                  <div className="ci-entry-actions">
                    {onDistillProfile ? (
                      <button type="button" className="btn primary" disabled={distillBusy} onClick={onDistillProfile}>
                        {distillBusy ? "蒸馏中…" : "AI 蒸馏动态画像"}
                      </button>
                    ) : null}
                    {onRescanProfile ? (
                      <button type="button" className="btn ghost" onClick={onRescanProfile}>
                        本地重扫
                      </button>
                    ) : null}
                    {onOpenContactImport ? (
                      <button type="button" className="btn ghost" onClick={onOpenContactImport}>
                        导入记录
                      </button>
                    ) : null}
                  </div>
                </div>
              ) : null}
              {memory.distill_summary ? (
                <div className="dyn-persona-banner">
                  <span className="dyn-persona-tag">动态人物卡</span>
                  <p>{memory.distill_summary}</p>
                </div>
              ) : null}
              <div className="inspector-profile-grid">
                <label className="field">
                  <span className="label">她的名字</span>
                  <input
                    type="text"
                    maxLength={24}
                    value={memory.name ?? ""}
                    placeholder="小雨 / 小林（昵称也行）"
                    onChange={(e) => onMemoryChange({ ...memory, name: e.target.value })}
                  />
                </label>
                <label className="field">
                  <span className="label">年龄</span>
                  <input
                    type="text"
                    inputMode="numeric"
                    maxLength={3}
                    value={memory.age ?? ""}
                    placeholder="26"
                    onChange={(e) => onMemoryChange({ ...memory, age: e.target.value })}
                  />
                </label>
                <div className="field">
                  <span className="label">MBTI</span>
                  <Select
                    value={(memory.mbti ?? "").trim().toUpperCase()}
                    options={MBTI_OPTIONS}
                    onChange={(v) => onMemoryChange({ ...memory, mbti: v })}
                    onOpenChange={setDdOpen}
                    placeholder="不知道，先不填"
                    ariaLabel="她的 MBTI"
                  />
                </div>
                <div className="field">
                  <span className="label">星座</span>
                  <Select
                    value={(memory.zodiac ?? "").trim().replace(/座$/, "")}
                    options={ZODIAC_OPTIONS}
                    onChange={(v) => onMemoryChange({ ...memory, zodiac: v })}
                    onOpenChange={setDdOpen}
                    placeholder="不知道，先不填"
                    ariaLabel="她的星座"
                  />
                </div>
                <label className="field full">
                  <span className="label">她是谁</span>
                  <input
                    type="text"
                    maxLength={80}
                    value={memory.profile}
                    placeholder="在读大三，住学校附近，养了只猫"
                    onChange={(e) => onMemoryChange({ ...memory, profile: e.target.value })}
                  />
                </label>
                <div className="field full">
                  <span className="label">本阶段推进目标（多轮布局，L2 / 写手 / 教练同步围绕推进）</span>
                  <div className="goal-pills" role="group" aria-label="本阶段推进目标">
                    {CAMPAIGN_GOALS.map((g) => {
                      const active = (memory.goal || "自动推进") === g;
                      return (
                        <button
                          key={g}
                          type="button"
                          aria-pressed={active}
                          className={"goal-pill" + (active ? " on" : "")}
                          onClick={() => onMemoryChange({ ...memory, goal: g === "自动推进" ? "" : g })}
                        >
                          {g}
                        </button>
                      );
                    })}
                  </div>
                </div>
                {memory.style_stats && Object.keys(memory.style_stats).length > 0 ? (
                  <div className="field full style-stats-box">
                    <div className="style-stats-head">
                      <span className="label">对她实测有效风格（按她下一句真实反应自动学习）</span>
                      <button
                        type="button"
                        className="link-btn"
                        onClick={() =>
                          onMemoryChange({
                            ...memory,
                            style_stats: undefined,
                            style_summary: "",
                            last_sent_angle: undefined,
                          })
                        }
                      >
                        重置统计
                      </button>
                    </div>
                    <div className="style-stats-list">
                      {Object.entries(memory.style_stats).map(([ang, st]) => {
                        const net = (st.wins || 0) - (st.losses || 0);
                        return (
                          <span
                            key={ang}
                            className={"style-stat-chip" + (net > 0 ? " is-good" : net < 0 ? " is-bad" : "")}
                          >
                            {ang} {net > 0 ? `+${net}` : net}
                          </span>
                        );
                      })}
                    </div>
                  </div>
                ) : null}
                <label className="field full">
                  <span className="label">到哪一步了</span>
                  <input
                    type="text"
                    maxLength={80}
                    value={memory.stage}
                    placeholder="加了微信，聊过三次"
                    onChange={(e) => onMemoryChange({ ...memory, stage: e.target.value })}
                  />
                </label>
                <label className="field full">
                  <span className="label">喜欢什么</span>
                  <input
                    type="text"
                    maxLength={60}
                    value={memory.likes ?? ""}
                    placeholder="火锅、猫、看展，讨厌香菜"
                    onChange={(e) => onMemoryChange({ ...memory, likes: e.target.value })}
                  />
                </label>
                <label className="field full">
                  <span className="label">怎么认识的</span>
                  <input
                    type="text"
                    maxLength={40}
                    value={memory.met ?? ""}
                    placeholder="朋友介绍 / 探探 / 同事"
                    onChange={(e) => onMemoryChange({ ...memory, met: e.target.value })}
                  />
                </label>
                <label className="field full">
                  <span className="label">不能碰的</span>
                  <input
                    type="text"
                    maxLength={80}
                    value={memory.taboo}
                    placeholder="别提前任"
                    onChange={(e) => onMemoryChange({ ...memory, taboo: e.target.value })}
                  />
                </label>
                <label className="field full">
                  <span className="label">工作作息（动态蒸馏）</span>
                  <input
                    type="text"
                    maxLength={80}
                    value={memory.schedule ?? ""}
                    placeholder="平时常加班到 9 点，周末爱睡懒觉"
                    onChange={(e) => onMemoryChange({ ...memory, schedule: e.target.value })}
                  />
                </label>
                <label className="field full">
                  <span className="label">情绪软肋 / 最吃哪套</span>
                  <input
                    type="text"
                    maxLength={80}
                    value={memory.soft_spots ?? ""}
                    placeholder="吃轻松调侃和具体细节关心，反感说教"
                    onChange={(e) => onMemoryChange({ ...memory, soft_spots: e.target.value })}
                  />
                </label>
                <label className="field full">
                  <span className="label">未兑现约定</span>
                  <input
                    type="text"
                    maxLength={120}
                    value={memory.promises ?? ""}
                    placeholder="欠她一顿寿喜烧；说好一起去看展"
                    onChange={(e) => onMemoryChange({ ...memory, promises: e.target.value })}
                  />
                </label>
                <label className="field full">
                  <span className="label">过往踩坑复盘</span>
                  <input
                    type="text"
                    maxLength={140}
                    value={memory.lessons ?? ""}
                    placeholder="上次连发追问她直接变冷，压缩字数后回暖"
                    onChange={(e) => onMemoryChange({ ...memory, lessons: e.target.value })}
                  />
                </label>
              </div>
            </>
          ) : (
            <>
              <p className="coach-sub">
                「{conv || "默认"}」里她说过的事。记错了可以清掉，不影响已有对话记录。
              </p>

              {memErr ? <div className="mem-err">读取失败：{memErr}</div> : null}

              {items === null ? (
                <div className="mem-empty">读取中…</div>
              ) : live.length === 0 ? (
                <div className="mem-empty">
                  还没有记住任何事。
                  <br />
                  聊几轮之后，她提到的喜好、人物、计划会自动出现在这里。
                </div>
              ) : (
                <ul className="mem-list">
                  {live.map((f) => (
                    <li key={f.id}>
                      <span className={"mem-kind k-" + f.kind}>{KIND_LABEL[f.kind] ?? "其他"}</span>
                      <span className="mem-text">{f.text}</span>
                      <span className="mem-when">{when(f.valid_from)}</span>
                    </li>
                  ))}
                </ul>
              )}

              <div className="mem-foot">
                <label className="mem-toggle">
                  <input
                    type="checkbox"
                    checked={showExpired}
                    onChange={(e) => setShowExpired(e.target.checked)}
                  />
                  显示已失效（改口过的）
                </label>
                <div className="mem-actions">
                  <button className="chip" type="button" onClick={() => void loadFacts()} disabled={memBusy}>
                    刷新
                  </button>
                  <button className="chip danger" type="button" onClick={() => void clearAllFacts()} disabled={memBusy}>
                    清空这段
                  </button>
                </div>
              </div>

              {showExpired && expired.length > 0 ? (
                <ul className="mem-list expired">
                  {expired.map((f) => (
                    <li key={f.id}>
                      <span className="mem-kind">失效</span>
                      <span className="mem-text">{f.text}</span>
                      <span className="mem-when">{when(f.valid_from)}</span>
                    </li>
                  ))}
                </ul>
              ) : null}

              <div className="vec-mem-bar">
                <span className="vec-mem-info">
                  本机向量记忆 · 当前对话 {vecStats.convCount} 条 / 采纳风格 {vecStats.styleCount} 条（0 云端占用）
                </span>
                {vecStats.total > 0 ? (
                  <button
                    className="vec-mem-clear"
                    type="button"
                    disabled={memBusy}
                    onClick={() => {
                      void clearAllLocalVecs().then(() => {
                        setVecTick((v) => v + 1);
                        onToast("已物理清空全部本机向量");
                      });
                    }}
                  >
                    清空向量
                  </button>
                ) : null}
              </div>
            </>
          )}
        </div>
      </aside>
    </div>
  );
}
