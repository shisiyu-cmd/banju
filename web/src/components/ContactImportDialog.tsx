import { useEffect, useMemo, useRef, useState } from "react";
import { Sheet } from "./Sheet";
import type { ChatMsg } from "../core/chatlog";
import type { Relation } from "../core/relation";
import type {
  ocrLocal as OcrLocalFn,
  ocrWeChatContactList as OcrWeChatContactListFn,
} from "../core/ocrLocal";
import { parseTurns } from "../core/chatlog";
import { classifyWeChatChat, type WeChatFilterResult } from "../core/wechatFilter";
import {
  DEFAULT_SANITIZE,
  buildContactImportPreview,
  discoverContactsFromSource,
  type DiscoveredContact,
  type SanitizeOptions,
} from "../core/contactImport";

export interface ContactImportCommit {
  contactName: string;
  msgs: ChatMsg[];
  profile: Relation;
  facts: string[];
  redactedTotal: number;
}

interface SourceChunk {
  id: string;
  label: string;
  fileName?: string;
  rawText: string;
  fallbackName?: string;
  forcedVerdict?: WeChatFilterResult;
}

interface Props {
  open: boolean;
  onClose: () => void;
  /** 当前所在会话名（仅作回退，不强迫用户手输） */
  defaultContact: string;
  existingProfile?: Partial<Relation> | null;
  onCommit: (payload: ContactImportCommit | ContactImportCommit[]) => void;
}

const SANITIZE_ITEMS: { key: keyof SanitizeOptions; label: string }[] = [
  { key: "phones", label: "手机号" },
  { key: "idsAndCards", label: "证件/卡号" },
  { key: "emailsAndAccounts", label: "邮箱/微信号" },
  { key: "addresses", label: "详细地址" },
  { key: "money", label: "转账金额" },
  { key: "links", label: "网址链接" },
];

export function ContactImportDialog({
  open,
  onClose,
  defaultContact,
  onCommit,
}: Props) {
  const [sources, setSources] = useState<SourceChunk[]>([]);
  const [pasteOpen, setPasteOpen] = useState(false);
  const [pasteText, setPasteText] = useState("");
  const [maxMessages, setMaxMessages] = useState(200);
  const [sanitize, setSanitize] = useState<SanitizeOptions>(DEFAULT_SANITIZE);
  const [sanitizeOpen, setSanitizeOpen] = useState(false);
  const [bridgeBusy, setBridgeBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  // 多选状态：支持全选、多选、单选或全不选
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [expandedId, setExpandedId] = useState<string | null>(null);
  // 针对单个对象的轻量微调（改名、剔除某条自动记忆）
  const [nameOverrides, setNameOverrides] = useState<Record<string, string>>({});
  const [removedFacts, setRemovedFacts] = useState<Record<string, Set<string>>>({});

  const fileRef = useRef<HTMLInputElement>(null);

  const hasDesktopBridge =
    typeof window !== "undefined" &&
    Boolean(
      (
        window as {
          banjuDesktop?: {
            captureWeChat?: (opts?: { bypassFilter?: boolean; includeContacts?: boolean }) => Promise<unknown>;
          };
        }
      ).banjuDesktop?.captureWeChat,
    );

  useEffect(() => {
    if (!open) return;
    setSources([]);
    setPasteOpen(false);
    setPasteText("");
    setMaxMessages(200);
    setSanitize(DEFAULT_SANITIZE);
    setSanitizeOpen(false);
    setBridgeBusy(false);
    setNotice(null);
    setSelectedIds(new Set());
    setExpandedId(null);
    setNameOverrides({});
    setRemovedFacts({});
  }, [open]);

  // 把所有来源（多文件 / 桌面微信桥接 / 粘贴记录）扫描成可勾选的聊天对象列表
  const discovered: DiscoveredContact[] = useMemo(() => {
    const allChunks: SourceChunk[] = [...sources];
    if (pasteText.trim()) {
      allChunks.push({
        id: "pasted-inline",
        label: "粘贴记录",
        rawText: pasteText,
        fallbackName: defaultContact && defaultContact !== "默认" ? defaultContact : undefined,
      });
    }
    const items: DiscoveredContact[] = [];
    for (const chunk of allChunks) {
      const found = discoverContactsFromSource({
        rawText: chunk.rawText,
        fileName: chunk.fileName,
        sourceLabel: chunk.label,
        fallbackName: chunk.fallbackName,
        maxMessages,
        sanitize,
        forcedVerdict: chunk.forcedVerdict,
      });
      items.push(...found);
    }
    return items;
  }, [sources, pasteText, defaultContact, maxMessages, sanitize]);

  // 新扫描出对象时，自动把合法私聊对象设为默认勾选（群聊/公众号默认不勾）
  const knownIdsRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    if (!open) {
      knownIdsRef.current = new Set();
      return;
    }
    const nextIds = new Set(discovered.map((d) => d.id));
    const newlyAdded = discovered.filter((d) => !knownIdsRef.current.has(d.id));
    if (newlyAdded.length > 0) {
      setSelectedIds((prev) => {
        const merged = new Set([...prev].filter((id) => nextIds.has(id)));
        for (const item of newlyAdded) {
          if (item.defaultSelected) merged.add(item.id);
        }
        return merged;
      });
    } else {
      setSelectedIds((prev) => new Set([...prev].filter((id) => nextIds.has(id))));
    }
    knownIdsRef.current = nextIds;
  }, [discovered, open]);

  const onPickFiles = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []);
    e.target.value = "";
    if (!files.length) return;
    setNotice(null);
    const added: SourceChunk[] = [];
    let skippedBig = 0;
    for (const f of files.slice(0, 20)) {
      if (f.size > 8 * 1024 * 1024) {
        skippedBig += 1;
        continue;
      }
      try {
        const text = await f.text();
        if (text.trim()) {
          added.push({
            id: `file-${f.name}-${f.lastModified}-${Math.random().toString(36).slice(2, 6)}`,
            label: f.name,
            fileName: f.name,
            rawText: text,
          });
        }
      } catch {
        /* 单个文件读失败跳过 */
      }
    }
    if (added.length) {
      setSources((prev) => [...prev, ...added]);
    }
    if (skippedBig > 0) {
      setNotice(`已跳过 ${skippedBig} 个超过 8MB 的大文件，建议导出单个或多个联系人的聊天记录文件`);
    }
  };

  // 桌面端桥接：无侵入读取 PC 微信左侧对象列表 + 当前打开的聊天记录，加入多选栏
  const readFromWeChatBridge = async () => {
    if (bridgeBusy) return;
    const desktop = (
      window as {
        banjuDesktop?: {
          captureWeChat?: (opts?: { bypassFilter?: boolean; includeContacts?: boolean }) => Promise<{
            ok?: boolean;
            error?: string;
            title?: string;
            headerDataUrl?: string;
            bodyDataUrl?: string;
            contactsDataUrl?: string;
          }>;
        };
      }
    ).banjuDesktop;
    if (!desktop?.captureWeChat) {
      setNotice("网页浏览器受沙盒限制无法直接读取本机微信进程；请直接选择导出文件（支持多选），或下载桌面端使用微信直读桥接。");
      return;
    }
    setBridgeBusy(true);
    setNotice("正在桥接读取 PC 微信聊天对象列表与当前对话…");
    try {
      const cap = await desktop.captureWeChat({ bypassFilter: true, includeContacts: true });
      if (!cap?.ok || !cap.bodyDataUrl) {
        setNotice(cap?.error || "未检测到微信聊天窗口，请先打开 PC 微信再试");
        return;
      }
      const mod = (await import("../core/ocrLocal")) as {
        ocrLocal: typeof OcrLocalFn;
        ocrWeChatContactList: typeof OcrWeChatContactListFn;
      };
      let title = String(cap.title || "").trim();
      if (!title && cap.headerDataUrl) {
        try {
          const hOcr = await mod.ocrLocal(cap.headerDataUrl);
          title = (hOcr.lines || []).join(" ").trim();
        } catch {
          /* ignore */
        }
      }

      const newChunks: SourceChunk[] = [];
      const got = await mod.ocrLocal(cap.bodyDataUrl);
      const msgs = got.msgs ?? parseTurns(got.turns ?? []);
      const activeTitle = title || "微信当前对象";
      let filteredTotal = 0;
      if (msgs.length) {
        const activeVerdict = classifyWeChatChat(activeTitle, msgs.map((m) => m.text));
        if (activeVerdict.blocked) filteredTotal += 1;
        const serialized = msgs.map((m) => `${m.side === "我" ? "我" : activeTitle}：${m.text}`).join("\n");
        newChunks.push({
          id: `wechat-bridge-active-${Date.now()}`,
          label: `微信当前窗口 · ${activeTitle}`,
          rawText: serialized,
          fallbackName: activeTitle,
          forcedVerdict: activeVerdict.blocked ? activeVerdict : undefined,
        });
      }

      // 用 2D 坐标配对「联系人名 + 消息预览」，精准过滤消息预览误识别以及群聊/公众号/服务号/企业微信
      let addedValidExtras = 0;
      if (cap.contactsDataUrl) {
        try {
          const scanned = await mod.ocrWeChatContactList(cap.contactsDataUrl);
          filteredTotal += scanned.filteredCount;
          const stamp = Date.now();
          for (const item of scanned.contacts) {
            if (item.name === activeTitle) continue;
            if (!item.verdict.blocked) addedValidExtras += 1;
            const previewLine = item.preview ? item.preview : "已通过 PC 微信桥接建立对象档案";
            newChunks.push({
              id: `wechat-bridge-list-${item.name}-${stamp}`,
              label: `微信侧栏 · ${item.name}`,
              rawText: `${item.name}：${previewLine}`,
              fallbackName: item.name,
              forcedVerdict: item.verdict.blocked ? item.verdict : undefined,
            });
          }
        } catch {
          /* 侧栏 OCR 失败不影响当前聊天导入 */
        }
      }

      if (!newChunks.length) {
        setNotice("当前微信窗口未识别到聊天对象，请确认微信窗口未被遮挡");
        return;
      }
      setSources((prev) => [...newChunks, ...prev]);
      const filterHint = filteredTotal > 0 ? `，已自动过滤 ${filteredTotal} 个群聊/公众号/服务号` : "";
      setNotice(
        addedValidExtras > 0
          ? `已读取当前对话「${activeTitle}」（${msgs.length} 条）及侧栏 ${addedValidExtras} 位私聊对象${filterHint}`
          : `已读取「${activeTitle}」（${msgs.length} 条）${filterHint}，可在下方勾选导入或切换好友继续读取`,
      );
    } catch (e) {
      setNotice(e instanceof Error ? e.message : "微信桥接读取失败");
    } finally {
      setBridgeBusy(false);
    }
  };

  const validContacts = useMemo(
    () => discovered.filter((d) => !d.preview.filterVerdict.blocked),
    [discovered],
  );
  const filteredContacts = useMemo(
    () => discovered.filter((d) => d.preview.filterVerdict.blocked),
    [discovered],
  );

  const toggleItem = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const selectAll = () => {
    setSelectedIds(new Set(validContacts.map((d) => d.id)));
  };

  const clearSelection = () => {
    setSelectedIds(new Set());
  };

  const selectedItems = discovered.filter((d) => selectedIds.has(d.id));

  const handleConfirm = () => {
    if (selectedItems.length === 0) {
      onClose();
      return;
    }
    const commits: ContactImportCommit[] = selectedItems.map((item) => {
      const customName = (nameOverrides[item.id] ?? item.contactName).trim() || item.contactName;
      const pv =
        customName !== item.preview.contactName
          ? buildContactImportPreview({
              contactName: customName,
              rawText: item.rawText,
              fileName: item.fileName,
              herSpeaker: item.herSpeaker,
              maxMessages,
              sanitize,
            })
          : item.preview;
      const dropped = removedFacts[item.id];
      const facts = dropped ? pv.facts.filter((f) => !dropped.has(f)) : pv.facts;
      return {
        contactName: customName,
        msgs: pv.msgs,
        profile: { ...pv.profile, name: customName },
        facts,
        redactedTotal: pv.redacted.total,
      };
    });
    onCommit(commits.length === 1 ? commits[0] : commits);
    onClose();
  };

  return (
    <Sheet
      open={open}
      onClose={onClose}
      label="导入聊天对象 · 本地脱敏建档"
      className="contact-import-sheet"
    >
      <div className="sheet ci-sheet">
        <button type="button" className="sheet-close-btn" onClick={onClose} aria-label="关闭">
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" aria-hidden="true">
            <path d="M4 4l8 8M12 4l-8 8" />
          </svg>
        </button>

        <div className="ci-head">
          <h2>读取并选择聊天对象</h2>
          <p>
            先读取聊天记录，自动识别所有聊天对象形成多选栏（可多选也可不选）。清洗脱敏与自动建档 <strong>100% 在本机完成，绝不上传服务器</strong>。
          </p>
        </div>

        <div className="ci-body">
          {/* 第 1 步：读取来源（桌面端微信桥接 / 多选导出文件 / 粘贴记录） */}
          <div className="ci-source-grid">
            <button
              type="button"
              className="ci-source-card primary"
              onClick={() => fileRef.current?.click()}
            >
              <span className="ci-source-ico" aria-hidden="true">
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                  <polyline points="17 8 12 3 7 8" />
                  <line x1="12" y1="3" x2="12" y2="15" />
                </svg>
              </span>
              <span className="ci-source-txt">
                <strong>选择微信导出文件（可多选）</strong>
                <em>支持 .txt / .csv / .json，自动拆出所有对象</em>
              </span>
            </button>
            <input
              ref={fileRef}
              type="file"
              multiple
              accept=".txt,.csv,.json,text/plain,text/csv,application/json"
              hidden
              onChange={(e) => void onPickFiles(e)}
            />

            <button
              type="button"
              className={"ci-source-card" + (hasDesktopBridge ? "" : " muted")}
              disabled={bridgeBusy}
              onClick={() => void readFromWeChatBridge()}
            >
              <span className="ci-source-ico" aria-hidden="true">
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                  <rect x="2" y="3" width="20" height="14" rx="2" />
                  <path d="M8 21h8M12 17v4" />
                </svg>
              </span>
              <span className="ci-source-txt">
                <strong>{bridgeBusy ? "正在桥接微信…" : "桥接读取 PC 微信对象"}</strong>
                <em>{hasDesktopBridge ? "无侵入读取当前微信聊天，加入下方多选栏" : "桌面端专属 · 点击了解或改用左侧文件导入"}</em>
              </span>
            </button>
          </div>

          <div className="ci-inline-tools">
            <button
              type="button"
              className={"ci-pill-toggle" + (pasteOpen ? " on" : "")}
              onClick={() => setPasteOpen((v) => !v)}
            >
              {pasteOpen ? "收起粘贴框" : "+ 直接粘贴聊天记录"}
            </button>
            <button
              type="button"
              className={"ci-pill-toggle" + (sanitizeOpen ? " on" : "")}
              onClick={() => setSanitizeOpen((v) => !v)}
            >
              脱敏规则（已开 {Object.values(sanitize).filter(Boolean).length}/6）· 最近 {maxMessages} 条
            </button>
          </div>

          {notice ? <div className="ci-notice">{notice}</div> : null}

          {pasteOpen ? (
            <textarea
              className="ci-textarea"
              rows={4}
              value={pasteText}
              onChange={(e) => setPasteText(e.target.value)}
              placeholder="直接粘贴微信 / QQ 聊天记录（含说话人名字会自动识别为多个可选对象）…"
            />
          ) : null}

          {sanitizeOpen ? (
            <div className="ci-sanitize-box">
              <div className="ci-sec-head">
                <span>本地隐私脱敏开关</span>
                <select
                  className="ci-limit-select"
                  value={maxMessages}
                  onChange={(e) => setMaxMessages(Number(e.target.value))}
                >
                  <option value={100}>每人最近 100 条</option>
                  <option value={200}>每人最近 200 条（推荐）</option>
                  <option value={300}>每人最近 300 条</option>
                </select>
              </div>
              <div className="ci-checks">
                {SANITIZE_ITEMS.map((item) => (
                  <label key={item.key} className="ci-check">
                    <input
                      type="checkbox"
                      checked={sanitize[item.key]}
                      onChange={(e) =>
                        setSanitize((prev) => ({ ...prev, [item.key]: e.target.checked }))
                      }
                    />
                    <span>{item.label}</span>
                  </label>
                ))}
              </div>
            </div>
          ) : null}

          {/* 第 2 步：自动发现的聊天对象多选栏（可多选，也可全不选） */}
          <div className="ci-picker">
            <div className="ci-picker-bar">
              <span className="ci-picker-title">
                聊天对象选择栏
                {discovered.length > 0 ? (
                  <em>
                    私聊 {validContacts.length} 位 · 已选 {selectedItems.length} 位
                    {filteredContacts.length > 0 ? ` · 已过滤 ${filteredContacts.length} 个非私聊` : ""}
                  </em>
                ) : null}
              </span>
              {validContacts.length > 0 ? (
                <div className="ci-picker-ops">
                  <button type="button" className="link-btn" onClick={selectAll}>
                    全选私聊
                  </button>
                  <button type="button" className="link-btn" onClick={clearSelection}>
                    全不选
                  </button>
                </div>
              ) : null}
            </div>

            {discovered.length === 0 ? (
              <div className="ci-picker-empty">
                <p>尚未读取到聊天对象</p>
                <span>选择上方导出文件、桥接 PC 微信或粘贴记录后，系统会自动过滤群聊/公众号/服务号，只列出私聊对象供你勾选。</span>
              </div>
            ) : (
              <div className="ci-contact-list" role="listbox" aria-multiselectable="true">
                {validContacts.length === 0 ? (
                  <div className="ci-picker-empty">
                    <p>本次识别到的条目均为群聊、公众号或服务号</p>
                    <span>已全部自动过滤在下方折叠区，如确需导入某个对象可展开手动勾选。</span>
                  </div>
                ) : null}
                {validContacts.map((item) => {
                  const checked = selectedIds.has(item.id);
                  const expanded = expandedId === item.id;
                  const displayName = nameOverrides[item.id] ?? item.contactName;
                  const dropped = removedFacts[item.id];
                  const facts = dropped
                    ? item.preview.facts.filter((f) => !dropped.has(f))
                    : item.preview.facts;
                  const tags = [
                    item.preview.profile.stage,
                    item.preview.profile.mbti,
                    item.preview.profile.zodiac ? `${item.preview.profile.zodiac}座` : "",
                  ].filter(Boolean);

                  return (
                    <div
                      key={item.id}
                      className={"ci-contact-card" + (checked ? " is-selected" : "")}
                    >
                      <div className="ci-contact-row">
                        <label className="ci-contact-check">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggleItem(item.id)}
                          />
                          <span className="ci-avatar" aria-hidden="true">
                            {(displayName || "她").slice(0, 1)}
                          </span>
                        </label>
                        <div
                          className="ci-contact-main"
                          onClick={() => toggleItem(item.id)}
                        >
                          <div className="ci-contact-top">
                            <strong>{displayName}</strong>
                            {item.preview.filterVerdict.blocked ? (
                              <span className="ci-badge warn">
                                疑似{item.preview.filterVerdict.label}
                              </span>
                            ) : null}
                            {item.preview.redacted.total > 0 ? (
                              <span className="ci-badge ok">
                                脱敏 {item.preview.redacted.total} 处
                              </span>
                            ) : null}
                          </div>
                          <div className="ci-contact-meta">
                            <span>
                              {item.preview.msgs.length} 条（她 {item.preview.herCount} / 我 {item.preview.myCount}）
                            </span>
                            {tags.length ? <span>· {tags.join(" · ")}</span> : null}
                          </div>
                        </div>
                        <button
                          type="button"
                          className="ci-detail-btn"
                          onClick={() => setExpandedId(expanded ? null : item.id)}
                        >
                          {expanded ? "收起" : "预览"}
                        </button>
                      </div>

                      {expanded ? (
                        <div className="ci-contact-detail">
                          <label className="ci-inline-rename">
                            <span>会话显示名</span>
                            <input
                              type="text"
                              maxLength={24}
                              value={displayName}
                              onChange={(e) =>
                                setNameOverrides((prev) => ({
                                  ...prev,
                                  [item.id]: e.target.value,
                                }))
                              }
                            />
                          </label>
                          {facts.length > 0 ? (
                            <div className="ci-fact-chips">
                              {facts.map((f) => (
                                <span className="ci-fact-chip" key={f}>
                                  <span>{f}</span>
                                  <button
                                    type="button"
                                    aria-label="移除这条记忆"
                                    onClick={() =>
                                      setRemovedFacts((prev) => {
                                        const cur = new Set(prev[item.id] ?? []);
                                        cur.add(f);
                                        return { ...prev, [item.id]: cur };
                                      })
                                    }
                                  >
                                    ×
                                  </button>
                                </span>
                              ))}
                            </div>
                          ) : null}
                          <div className="ci-sample">
                            {item.preview.msgs.slice(-3).map((m, idx) => (
                              <div className="ci-sample-line" key={`${idx}-${m.text}`}>
                                <b className={m.side === "我" ? "me" : "her"}>{m.side}</b>
                                <span>{m.text}</span>
                              </div>
                            ))}
                          </div>
                        </div>
                      ) : null}
                    </div>
                  );
                })}
                {filteredContacts.length > 0 ? (
                  <details className="ci-filtered-box">
                    <summary>
                      已自动过滤 {filteredContacts.length} 个群聊 / 公众号 / 服务号 / 企业微信（点击查看）
                    </summary>
                    <div className="ci-filtered-list">
                      {filteredContacts.map((item) => {
                        const checked = selectedIds.has(item.id);
                        const displayName = nameOverrides[item.id] ?? item.contactName;
                        return (
                          <div
                            key={item.id}
                            className={"ci-contact-card is-filtered" + (checked ? " is-selected" : "")}
                          >
                            <div className="ci-contact-row">
                              <label className="ci-contact-check">
                                <input
                                  type="checkbox"
                                  checked={checked}
                                  onChange={() => toggleItem(item.id)}
                                />
                                <span className="ci-avatar" aria-hidden="true">
                                  {(displayName || "群").slice(0, 1)}
                                </span>
                              </label>
                              <div className="ci-contact-main" onClick={() => toggleItem(item.id)}>
                                <div className="ci-contact-top">
                                  <strong>{displayName}</strong>
                                  <span className="ci-badge warn">
                                    已过滤 · {item.preview.filterVerdict.label}
                                  </span>
                                </div>
                                <div className="ci-contact-meta">
                                  <span>{item.preview.filterVerdict.reason || "命中非私聊过滤规则"}</span>
                                </div>
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </details>
                ) : null}
              </div>
            )}
          </div>

          <div className="ci-foot">
            <button type="button" className="btn ghost" onClick={onClose}>
              取消
            </button>
            <button
              type="button"
              className="btn primary"
              onClick={handleConfirm}
            >
              {selectedItems.length > 0
                ? `导入已选的 ${selectedItems.length} 位对象`
                : "暂不导入，关闭"}
            </button>
          </div>
        </div>
      </div>
    </Sheet>
  );
}
