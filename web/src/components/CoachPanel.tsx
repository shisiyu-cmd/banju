import { useEffect, useMemo, useState } from "react";
import { coachReport, type CoachReport } from "../core/coach";
import { drillProgress, loadDrill, nextDrill } from "../core/drill";
import { loadShowcase, saveShowcase } from "../core/showcase";
import { BUCKET_LABEL, type Bucket } from "../core/vertical";
import type { Memory } from "../storage";

export interface CoachPanelProps {
  open: boolean;
  onClose: () => void;
  her: string;
  mine?: string;
  ctx: string[];
  memory: Memory;
  turns: { her: string; mine?: string }[];
  onToast: (msg: string) => void;
  onDrill: () => void;
}

const LEVEL_CLASS: Record<string, string> = { 开: "on", 半开: "half", 关: "off" };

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

export function CoachPanel({ open, onClose, her, mine, ctx, memory, turns, onToast, onDrill }: CoachPanelProps) {
  // 你实际发出去的那句：填了才敢算投资比，不填就只按她那侧估。
  const [sent, setSent] = useState(mine ?? "");
  useEffect(() => {
    if (open) setSent(mine ?? "");
  }, [open, mine, her]);

  // 展示面：她自己看不到你的主页，只能你自己填几条；存在本地，不上传。
  const [showcase, setShowcase] = useState<string[]>(() => loadShowcase());
  const [draft, setDraft] = useState<string>(() => loadShowcase().join("\n"));

  const report: CoachReport = useMemo(
    () => coachReport({ her, mine: sent, ctx, memory, turns, showcase }),
    [her, sent, ctx, memory, turns, showcase],
  );
  const drill = useMemo(() => {
    const st = loadDrill();
    return { state: st, prog: drillProgress(st.done), next: nextDrill(st.done) };
  }, [open]);

  if (!open) return null;

  return (
    <div className="coach-overlay" onClick={onClose}>
      <aside
        className="coach-panel"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-label="教练"
      >
        <header className="coach-head">
          <div>
            <h2>教练</h2>
            <p className="coach-sub">按「开场 → 筛选 → 收尾」读这一局：先看窗口，再决定要不要推。</p>
          </div>
          <button className="icon-btn" type="button" onClick={onClose} aria-label="关闭">
            ✕
          </button>
        </header>

        <div className="coach-body">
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
        </div>
      </aside>
    </div>
  );
}
