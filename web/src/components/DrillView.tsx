import { useEffect, useRef, useState } from "react";
import { DRILL_WEEKS, drillProgress, loadDrill, setDrill, type DrillState } from "../core/drill";
import {
  SPAR_PERSONA_LIST,
  requestSparTurn,
  type SparFinalSummary,
  type SparPersona,
} from "../core/studioClient";

export interface DrillViewProps {
  open: boolean;
  onClose: () => void;
  onToast: (msg: string) => void;
}

interface SparMessage {
  role: "her" | "me";
  text: string;
  score?: number;
  heatDelta?: number;
  critique?: string;
  betterReply?: string;
}

export function DrillView({ open, onClose, onToast }: DrillViewProps) {
  const [mode, setMode] = useState<"spar" | "weeks">("spar");
  const [state, setState] = useState<DrillState>({ done: [], startedAt: null });
  const [openWeek, setOpenWeek] = useState<number>(1);

  // #6 AI 对手沙盘状态
  const [persona, setPersona] = useState<SparPersona | null>(null);
  const [msgs, setMsgs] = useState<SparMessage[]>([]);
  const [turnNo, setTurnNo] = useState<number>(1);
  const [heat, setHeat] = useState<number>(50);
  const [draft, setDraft] = useState<string>("");
  const [sparBusy, setSparBusy] = useState<boolean>(false);
  const [sparErr, setSparErr] = useState<string>("");
  const [summary, setSummary] = useState<SparFinalSummary | null>(null);
  const chatEndRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const st = loadDrill();
    setState(st);
    const firstUndone = DRILL_WEEKS.find((w) => !w.tasks.every((t) => st.done.includes(t.id)));
    setOpenWeek(firstUndone?.week ?? DRILL_WEEKS.length);
  }, [open]);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [msgs, summary]);

  if (!open) return null;

  const prog = drillProgress(state.done);
  const set = new Set(state.done);

  function onCheck(id: string, on: boolean) {
    const next = setDrill(id, on);
    setState(next);
    onToast(on ? "记下了" : "已取消");
  }

  function startPersona(p: SparPersona) {
    setPersona(p);
    setMsgs([{ role: "her", text: p.opening }]);
    setTurnNo(1);
    setHeat(p.initialHeat);
    setDraft("");
    setSparErr("");
    setSummary(null);
  }

  async function sendSpar() {
    if (!persona || sparBusy || summary) return;
    const text = draft.trim();
    if (!text) return;
    setSparBusy(true);
    setSparErr("");
    const historyPayload = msgs.map((m) => ({ role: m.role, text: m.text }));
    try {
      const res = await requestSparTurn({
        personaId: persona.id,
        turnNo,
        heat,
        history: historyPayload,
        userReply: text,
      });
      setDraft("");
      setHeat(res.new_heat);
      setMsgs((prev) => [
        ...prev,
        {
          role: "me",
          text,
          score: res.score,
          heatDelta: res.heat_delta,
          critique: res.critique,
          betterReply: res.better_reply,
        },
        { role: "her", text: res.her_next },
      ]);
      if (res.final_summary) {
        setSummary(res.final_summary);
      } else {
        setTurnNo((n) => Math.min(6, n + 1));
      }
    } catch (e) {
      setSparErr(e instanceof Error ? e.message : "沙盘请求失败");
    } finally {
      setSparBusy(false);
    }
  }

  const avgScore = (() => {
    const scored = msgs.filter((m) => typeof m.score === "number").map((m) => m.score as number);
    return scored.length ? Math.round(scored.reduce((a, b) => a + b, 0) / scored.length) : null;
  })();

  return (
    <div className="coach-overlay" onClick={onClose}>
      <div
        className="drill-panel"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-label="实战训练场"
      >
        <header className="coach-head">
          <div>
            <h2>实战训练场</h2>
            <p className="coach-sub">
              高难人设 6 轮 AI 沙盘对打（实时打分纠偏，不扣日常写话术额度）或九周基础打卡。
            </p>
          </div>
          <button className="icon-btn" type="button" onClick={onClose} aria-label="关闭">
            ✕
          </button>
        </header>

        <div className="spar-mode-tabs" role="tablist" aria-label="训练模式">
          <button
            type="button"
            role="tab"
            aria-selected={mode === "spar"}
            className={"spar-mode-tab" + (mode === "spar" ? " on" : "")}
            onClick={() => setMode("spar")}
          >
            AI 对手沙盘（6 轮实战）
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === "weeks"}
            className={"spar-mode-tab" + (mode === "weeks" ? " on" : "")}
            onClick={() => setMode("weeks")}
          >
            九周基础打卡 ({prog.done}/{prog.total})
          </button>
        </div>

        {mode === "spar" ? (
          !persona ? (
            <div className="spar-picker">
              <p className="spar-picker-hint">选一位高难对手开局，连打 6 轮微信实操，每句实时给分与高手示范：</p>
              <div className="spar-grid">
                {SPAR_PERSONA_LIST.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    className="spar-persona-card"
                    onClick={() => startPersona(p)}
                  >
                    <div className="spar-persona-head">
                      <strong>{p.name}</strong>
                      <span className={"spar-diff" + (p.difficulty === "极难" ? " hard" : "")}>{p.difficulty}</span>
                    </div>
                    <span className="spar-persona-tag">{p.tag}</span>
                    <p className="spar-persona-open">「{p.opening}」</p>
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <div className="spar-arena">
              <div className="spar-status-bar">
                <div className="spar-status-meta">
                  <strong>{persona.name}</strong>
                  <span className="spar-round-chip">
                    {summary ? "已完成 6/6 轮" : `第 ${turnNo}/6 轮`}
                  </span>
                  {avgScore !== null ? <span className="spar-score-chip">均分 {avgScore}</span> : null}
                </div>
                <div className="spar-heat-wrap" title={`当前互动热度 ${heat}/100`}>
                  <span className="spar-heat-label">热度 {heat}</span>
                  <div className="spar-heat-bar">
                    <span
                      style={{
                        width: `${heat}%`,
                        background: heat >= 70 ? "#fb7185" : heat <= 35 ? "#60a5fa" : "#fbbf24",
                      }}
                    />
                  </div>
                </div>
                <button
                  type="button"
                  className="mini"
                  onClick={() => {
                    setPersona(null);
                    setSummary(null);
                    setSparErr("");
                  }}
                >
                  换对手
                </button>
              </div>

              <div className="spar-chat">
                {msgs.map((m, idx) => (
                  <div key={idx} className={"spar-msg is-" + m.role}>
                    <div className="spar-bubble">{m.text}</div>
                    {m.role === "me" && typeof m.score === "number" ? (
                      <div className="spar-feedback">
                        <div className="spar-fb-top">
                          <span className={"spar-fb-score" + (m.score >= 80 ? " hi" : m.score <= 55 ? " lo" : "")}>
                            {m.score} 分
                          </span>
                          {typeof m.heatDelta === "number" ? (
                            <span className={"spar-fb-delta" + (m.heatDelta >= 0 ? " up" : " dn")}>
                              热度 {m.heatDelta >= 0 ? `+${m.heatDelta}` : m.heatDelta}
                            </span>
                          ) : null}
                          <span className="spar-fb-crit">{m.critique}</span>
                        </div>
                        {m.betterReply ? (
                          <div className="spar-fb-better">
                            <span>更优一拍：</span>
                            <strong>{m.betterReply}</strong>
                          </div>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                ))}

                {summary ? (
                  <div className="spar-summary">
                    <div className="spar-summary-head">
                      <span className={"spar-rank rank-" + summary.rank}>{summary.rank}</span>
                      <div>
                        <strong>6 轮实战总评{avgScore !== null ? ` · 均分 ${avgScore}` : ""}</strong>
                        <p>{summary.verdict}</p>
                      </div>
                    </div>
                    {summary.strengths.length ? (
                      <p className="spar-sum-row"><b>亮点：</b>{summary.strengths.join("；")}</p>
                    ) : null}
                    {summary.weaknesses.length ? (
                      <p className="spar-sum-row"><b>短板：</b>{summary.weaknesses.join("；")}</p>
                    ) : null}
                    {summary.next_drill ? (
                      <p className="spar-sum-row"><b>下轮重点：</b>{summary.next_drill}</p>
                    ) : null}
                    <div className="spar-sum-actions">
                      <button type="button" className="btn primary" onClick={() => startPersona(persona)}>
                        再打一局
                      </button>
                      <button type="button" className="btn ghost" onClick={() => setPersona(null)}>
                        换个高难对手
                      </button>
                    </div>
                  </div>
                ) : null}
                <div ref={chatEndRef} />
              </div>

              {sparErr ? <div className="ocr-err">{sparErr}</div> : null}

              {!summary ? (
                <div className="spar-input-row">
                  <input
                    type="text"
                    maxLength={120}
                    value={draft}
                    disabled={sparBusy}
                    placeholder={sparBusy ? "对手思考 & 教练打分中…" : "输入你准备发给她的微信回复（回车发送）"}
                    onChange={(e) => setDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && !e.shiftKey) {
                        e.preventDefault();
                        void sendSpar();
                      }
                    }}
                  />
                  <button
                    type="button"
                    className="btn primary"
                    disabled={sparBusy || !draft.trim()}
                    onClick={() => void sendSpar()}
                  >
                    {sparBusy ? "出招中…" : "发招"}
                  </button>
                </div>
              ) : null}
            </div>
          )
        ) : (
          <>
            <div className="drill-prog">
              <div className="coach-meter drill">
                <span style={{ width: `${prog.pct}%` }} />
              </div>
              <span className="coach-num">
                {prog.done}/{prog.total} · 完成 {prog.weeks}/9 周
              </span>
            </div>

            <div className="drill-weeks">
              {DRILL_WEEKS.map((w) => {
                const doneN = w.tasks.filter((t) => set.has(t.id)).length;
                const expanded = openWeek === w.week;
                return (
                  <section className={"drill-week" + (expanded ? " open" : "")} key={w.week}>
                    <button
                      type="button"
                      className="drill-week-head"
                      onClick={() => setOpenWeek(expanded ? 0 : w.week)}
                      aria-expanded={expanded}
                    >
                      <span className="drill-wk">第 {w.week} 周</span>
                      <b>{w.title}</b>
                      <span className="drill-count">
                        {doneN}/{w.tasks.length}
                      </span>
                    </button>
                    {expanded ? (
                      <div className="drill-week-body">
                        <p className="coach-why">{w.goal}</p>
                        <ul className="drill-tasks">
                          {w.tasks.map((t) => (
                            <li key={t.id} className={set.has(t.id) ? "done" : ""}>
                              <label>
                                <input
                                  type="checkbox"
                                  checked={set.has(t.id)}
                                  onChange={(e) => onCheck(t.id, e.target.checked)}
                                />
                                <span>
                                  <span className="drill-text">{t.text}</span>
                                  <span className="drill-why">{t.why}</span>
                                  {t.fallback ? <span className="drill-fb">做不完就退到：{t.fallback}</span> : null}
                                </span>
                              </label>
                            </li>
                          ))}
                        </ul>
                      </div>
                    ) : null}
                  </section>
                );
              })}
            </div>

            <p className="drill-foot">
              这一套的顺序来自课件：社交基础 → 开场/筛选/收尾 → 话术结构 → 投资节奏 → 升级关系地图。
              跳过前两周直接练话术，通常两周就回到原点。
            </p>
          </>
        )}
      </div>
    </div>
  );
}
