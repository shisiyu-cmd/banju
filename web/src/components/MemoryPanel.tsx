import { useCallback, useEffect, useState } from "react";
import type { Api } from "../api";
import type { FactItem } from "../types";

const KIND_LABEL: Record<string, string> = {
  preference: "喜好",
  event: "经历",
  person: "人物",
  plan: "计划",
  boundary: "边界",
  state: "状态",
};

function when(ts?: number): string {
  if (!ts) return "";
  const d = new Date(ts * 1000);
  const days = Math.floor((Date.now() - d.getTime()) / 86400000);
  if (days <= 0) return "今天";
  if (days === 1) return "昨天";
  if (days < 30) return `${days} 天前`;
  return `${d.getMonth() + 1}/${d.getDate()}`;
}

export interface MemoryPanelProps {
  /** 本地模式：事实存在浏览器里，不查服务端 */
  localFacts?: () => FactItem[];
  api: Api | null;
  conv: string;
  open: boolean;
  onClose: () => void;
  onToast: (msg: string) => void;
  /** 记忆被改动后通知父组件刷新顶栏计数 */
  onChanged?: () => void;
}

/**
 * 记忆面板：把「系统记住了什么」摆到明面。
 *
 * 这一层的意义不是展示，是**可纠错**：如果它记错了（把玩笑当事实），
 * 用户必须能看见、能删掉，否则记忆会一路污染后面每一轮。
 */
export function MemoryPanel({ api, conv, open, onClose, onToast, onChanged, localFacts }: MemoryPanelProps) {
  const [items, setItems] = useState<FactItem[] | null>(null);
  const [showExpired, setShowExpired] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  const load = useCallback(async () => {
    if (localFacts) {
      setItems(localFacts());
      return;
    }
    if (!api) return;
    setErr("");
    try {
      const r = await api.facts(conv, showExpired);
      setItems(r.items ?? []);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
      setItems([]);
    }
  }, [api, conv, showExpired, localFacts]);

  useEffect(() => {
    if (open) void load();
  }, [open, load]);

  if (!open) return null;

  const live = (items ?? []).filter((f) => !f.valid_to);
  const expired = (items ?? []).filter((f) => f.valid_to);

  async function clearAll() {
    if (!api) return;
    setBusy(true);
    try {
      await api.clearFacts(conv);
      showToastNow("已清空这段关系的记忆");
      await load();
      onChanged?.();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  function showToastNow(msg: string) {
    onToast(msg);
  }

  return (
    <div className="mem-overlay" onClick={onClose}>
      <div
        className="mem-panel"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-label="长期记忆"
      >
        <header className="mem-head">
          <div>
            <h2>长期记忆</h2>
            <p className="mem-sub">
              「{conv || "默认"}」里她说过的事。记错了可以删，删了不影响已有对话。
            </p>
          </div>
          <button className="icon-btn" type="button" onClick={onClose} aria-label="关闭">
            ✕
          </button>
        </header>

        {err ? <div className="mem-err">读取失败：{err}</div> : null}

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
            <button className="chip" type="button" onClick={() => void load()} disabled={busy}>
              刷新
            </button>
            <button className="chip danger" type="button" onClick={() => void clearAll()} disabled={busy}>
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
      </div>
    </div>
  );
}
