import { useEffect, useState } from "react";
import { Sheet } from "./Sheet";
import { authBase } from "../account";
import { deviceId, loadCfg } from "../providercfg";
import { copyText } from "../storage";

declare const __MRW_VERSION__: string | undefined;

interface SupportConfig {
  email: string;
  hours: string;
  wechat: string;
  notice: string;
}

const DEFAULT_CFG: SupportConfig = {
  email: "support@banju.example.com",
  hours: "每天 10:00–22:00（邮件 24 小时内回复）",
  wechat: "",
  notice: "",
};

const CATEGORIES = [
  { id: "reply", label: "回复效果" },
  { id: "feature", label: "功能建议" },
  { id: "billing", label: "充值与卡密" },
  { id: "bug", label: "Bug 报错" },
  { id: "other", label: "其他" },
] as const;

interface Props {
  open: boolean;
  onClose: () => void;
  defaultContact?: string;
  notify?: (msg: string) => void;
}

export function SupportDialog({ open, onClose, defaultContact = "", notify }: Props) {
  const [cfg, setCfg] = useState<SupportConfig>(DEFAULT_CFG);
  const [category, setCategory] = useState<string>("reply");
  const [message, setMessage] = useState("");
  const [contact, setContact] = useState(defaultContact);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null);
  const [copiedKey, setCopiedKey] = useState<string>("");

  useEffect(() => {
    if (!open) return;
    setStatus(null);
    if (defaultContact && !contact) setContact(defaultContact);
    let alive = true;
    fetch(`${authBase()}/api/support-config`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d: Partial<SupportConfig> | null) => {
        if (!alive || !d) return;
        setCfg({
          email: d.email || DEFAULT_CFG.email,
          hours: d.hours || DEFAULT_CFG.hours,
          wechat: d.wechat || "",
          notice: d.notice || "",
        });
      })
      .catch(() => {
        /* 保持默认 support@banju.example.com */
      });
    return () => {
      alive = false;
    };
  }, [open, defaultContact]);

  const handleCopy = async (val: string, key: string, label: string) => {
    await copyText(val);
    setCopiedKey(key);
    notify?.(`已复制${label}`);
    window.setTimeout(() => setCopiedKey(""), 1600);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = message.trim();
    if (trimmed.length < 2) {
      setStatus({ ok: false, text: "请至少写 2 个字描述你的问题或建议" });
      return;
    }
    if (busy) return;
    setBusy(true);
    setStatus(null);
    try {
      const stored = loadCfg();
      const headers: Record<string, string> = {
        "content-type": "application/json",
        "x-banju-device": deviceId(),
      };
      const tok = (stored.relayToken || "").trim();
      if (tok) headers["x-banju-token"] = tok;

      const res = await fetch(`${authBase()}/api/ticket`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          category,
          message: trimmed,
          contact: contact.trim(),
          page: typeof location !== "undefined" ? location.hash || location.pathname : "",
          app_ver: typeof __MRW_VERSION__ === "string" ? __MRW_VERSION__ : "",
        }),
      });
      const data = (await res.json().catch(() => ({}))) as { ok?: boolean; id?: number; error?: string };
      if (!res.ok || !data.ok) {
        throw new Error(data.error || `提交失败（HTTP ${res.status}）`);
      }
      setMessage("");
      const okMsg = `已收到你的反馈（编号 #${data.id || ""}），直达开发团队后台，感谢！`;
      setStatus({ ok: true, text: okMsg });
      notify?.("反馈已提交，感谢支持");
    } catch (err) {
      setStatus({ ok: false, text: err instanceof Error ? err.message : "提交失败，请稍后重试或发邮件联系我们" });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet open={open} onClose={onClose} label="反馈与客服" className="support-sheet">
      <div className="sheet support-sheet-card">
        <button type="button" className="sheet-close-btn" aria-label="关闭" onClick={onClose}>
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
            <path d="M4 4l8 8M12 4l-8 8" />
          </svg>
        </button>

        <div className="sheet-head">
          <h2>反馈与客服</h2>
          <p>留言直达开发者后台，卡密与账号问题也可随时发邮件联系。</p>
        </div>

        <form className="support-form" onSubmit={(e) => void handleSubmit(e)}>
          <div className="support-cats" role="radiogroup" aria-label="反馈类型">
            {CATEGORIES.map((c) => (
              <button
                key={c.id}
                type="button"
                role="radio"
                aria-checked={category === c.id}
                className={"support-cat" + (category === c.id ? " on" : "")}
                onClick={() => setCategory(c.id)}
              >
                {c.label}
              </button>
            ))}
          </div>

          <div className="support-field">
            <textarea
              className="support-textarea"
              rows={4}
              maxLength={1500}
              placeholder="说说你遇到的问题、哪条话术不够自然，或想要的新功能…"
              value={message}
              onChange={(e) => setMessage(e.target.value)}
            />
            <span className="support-char-count">{message.length} / 1500</span>
          </div>

          <input
            className="support-input"
            type="text"
            maxLength={120}
            placeholder="联系方式：邮箱或微信号（选填，处理完方便回你）"
            value={contact}
            onChange={(e) => setContact(e.target.value)}
          />

          {status ? (
            <div className={"support-status " + (status.ok ? "ok" : "err")} role="status">
              {status.text}
            </div>
          ) : null}

          <button className="sheet-btn primary block support-submit-btn" type="submit" disabled={busy || !message.trim()}>
            {busy ? "提交中…" : "提交反馈"}
          </button>
        </form>

        <div className="support-divider" />

        <div className="support-contact-box">
          <div className="support-contact-head">
            <span className="support-contact-title">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <rect x="2" y="4" width="20" height="16" rx="2.5" />
                <path d="m22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7" />
              </svg>
              官方客服邮箱
            </span>
            <span className="support-hours">{cfg.hours}</span>
          </div>
          <div className="support-contact-row">
            <code className="support-email-code">{cfg.email}</code>
            <div className="support-contact-btns">
              <button
                type="button"
                className="support-mini-btn"
                onClick={() => void handleCopy(cfg.email, "email", "客服邮箱")}
              >
                {copiedKey === "email" ? "已复制" : "复制"}
              </button>
              <a className="support-mini-btn primary" href={`mailto:${cfg.email}?subject=${encodeURIComponent("半句客服咨询")}`}>
                发邮件
              </a>
            </div>
          </div>
          {cfg.wechat ? (
            <div className="support-contact-row support-wechat-row">
              <span className="support-hours">客服微信：<code className="support-email-code">{cfg.wechat}</code></span>
              <button
                type="button"
                className="support-mini-btn"
                onClick={() => void handleCopy(cfg.wechat, "wechat", "客服微信")}
              >
                {copiedKey === "wechat" ? "已复制" : "复制微信"}
              </button>
            </div>
          ) : null}
          {cfg.notice ? <p className="support-notice">{cfg.notice}</p> : null}
        </div>
      </div>
    </Sheet>
  );
}
