import { useEffect, useRef, useState } from "react";
import type { Conversation } from "../types";

export interface SidebarProps {
  convs: Conversation[];
  active: string;
  memoryNames: Set<string>;
  onSelect: (name: string) => void;
  onCreate: () => void;
  onRename: (from: string, to: string) => void;
  onDelete: (name: string) => void;
  /** 长按拖动后的新顺序（完整列表） */
  onReorder?: (order: string[]) => void;
  collapsed: boolean;
  onToggle: () => void;
  open?: boolean;
  onCloseOverlay?: () => void;
  /** 导出全部记录（本地文件） */
  onExport?: () => void;
  /** 选择备份文件后回调 */
  onImportFile?: (file: File) => void;
  /** 打开按对象脱敏导入并自动建档弹窗 */
  onImportContact?: () => void;
  /** 左下角 Agent 工作台入口：账号、额度、设置、反馈 */
  accountEmail?: string | null;
  quotaLeft?: number | null;
  quotaTotal?: number | null;
  onAuthClick?: () => void;
  onOpenSettings?: () => void;
  onOpenSupport?: () => void;
}

function relTime(ts?: number): string {
  if (!ts) return "";
  const d = new Date(ts * 1000);
  const now = new Date();
  const sameDay = d.toDateString() === now.toDateString();
  if (sameDay) {
    return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  }
  const diff = Math.floor((now.getTime() - d.getTime()) / 86400000);
  if (diff < 7) return `${diff} 天前`;
  return `${d.getMonth() + 1}/${d.getDate()}`;
}

export function Sidebar({
  convs,
  active,
  memoryNames,
  onSelect,
  onCreate,
  onRename,
  onDelete,
  onReorder,
  collapsed,
  onToggle,
  open = false,
  onCloseOverlay,
  onExport,
  onImportFile,
  onImportContact,
  accountEmail,
  quotaLeft,
  quotaTotal,
  onAuthClick,
  onOpenSettings,
  onOpenSupport,
}: SidebarProps) {
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [confirming, setConfirming] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const onPickFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    e.target.value = "";
    if (f) onImportFile?.(f);
  };

  // ---- 长按拖动排序 ----
  const [localOrder, setLocalOrder] = useState<string[] | null>(null);
  const [dragging, setDragging] = useState<string | null>(null);
  const pressTimer = useRef<number | null>(null);
  const startY = useRef(0);
  const dragName = useRef<string | null>(null);
  const listRef = useRef<HTMLElement | null>(null);

  const order = localOrder ?? convs.map((c) => c.name);
  const orderedConvs = order
    .map((n) => convs.find((c) => c.name === n))
    .filter((c): c is NonNullable<typeof c> => Boolean(c));
  const shown = orderedConvs.length < convs.length
    ? orderedConvs.concat(convs.filter((c) => !order.includes(c.name)))
    : orderedConvs;

  useEffect(() => {
    setLocalOrder(null);
  }, [convs]);

  function moveBy(name: string, delta: number) {
    const list = shown.map((c) => c.name);
    const i = list.indexOf(name);
    const j = i + delta;
    if (i < 0 || j < 0 || j >= list.length) return;
    const next = list.slice();
    next.splice(j, 0, next.splice(i, 1)[0]);
    setLocalOrder(next);
    onReorder?.(next);
  }

  function clearPress() {
    if (pressTimer.current !== null) {
      window.clearTimeout(pressTimer.current);
      pressTimer.current = null;
    }
  }

  function onItemPointerDown(e: React.PointerEvent, name: string) {
    if (e.button !== 0) return;
    startY.current = e.clientY;
    dragName.current = name;
    clearPress();
    pressTimer.current = window.setTimeout(() => {
      setDragging(name);
      setLocalOrder(convs.map((c) => c.name));
      if (navigator.vibrate) navigator.vibrate(12);
    }, 450);
  }

  function onListPointerMove(e: React.PointerEvent) {
    if (!dragging) {
      if (pressTimer.current !== null && Math.abs(e.clientY - startY.current) > 8) {
        clearPress();
      }
      return;
    }
    e.preventDefault();
    const items = Array.from(
      listRef.current?.querySelectorAll<HTMLElement>(".conv-item") ?? [],
    );
    const y = e.clientY;
    let target = items.length - 1;
    for (let i = 0; i < items.length; i++) {
      const r = items[i].getBoundingClientRect();
      if (y < r.top + r.height / 2) {
        target = i;
        break;
      }
    }
    const cur = order.indexOf(dragging);
    if (cur < 0 || target === cur) return;
    const next = order.slice();
    next.splice(cur, 1);
    next.splice(target, 0, dragging);
    setLocalOrder(next);
  }

  function onListPointerUp() {
    clearPress();
    if (dragging) {
      const name = dragging;
      setDragging(null);
      if (localOrder && localOrder[0] !== undefined) {
        onReorder?.(localOrder);
      }
      void name;
    }
    dragName.current = null;
  }

  useEffect(() => {
    if (editing) inputRef.current?.focus();
  }, [editing]);

  function beginRename(name: string) {
    setConfirming(null);
    setEditing(name);
    setDraft(name);
  }

  function commitRename() {
    if (editing && draft.trim() && draft.trim() !== editing) {
      onRename(editing, draft.trim());
    }
    setEditing(null);
  }

  const isRail = collapsed && !open;

  return (
    <>
      {open ? <div className="sidebar-scrim" onClick={onCloseOverlay} /> : null}
      <aside className={`sidebar${isRail ? " collapsed" : ""}${open ? " open" : ""}`}>
        <div className="sidebar-head">
          <div className="brand">
            <span className="brand-mark" aria-hidden="true">半</span>
            {!isRail && (
              <span className="brand-text">
                半句
                <em>她说半句，你接下半句</em>
              </span>
            )}
          </div>
          <button
            className="icon-btn sidebar-toggle"
            type="button"
            onClick={() => (open && onCloseOverlay ? onCloseOverlay() : onToggle())}
            title={open ? "关闭侧栏" : isRail ? "展开侧栏" : "收起侧栏"}
            aria-label={open ? "关闭侧栏" : isRail ? "展开侧栏" : "收起侧栏"}
          >
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              {isRail ? <path d="m9 5 7 7-7 7" /> : <path d="m15 5-7 7 7 7" />}
            </svg>
          </button>
        </div>

        <button className="new-conv" type="button" onClick={onCreate} title="新建对话" aria-label="新建对话">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" aria-hidden="true">
            <path d="M12 5v14M5 12h14" />
          </svg>
          {!isRail && <span>新建对话</span>}
        </button>

        <nav
          className={"conv-list" + (dragging ? " dragging" : "")}
          aria-label="对话列表"
          ref={listRef}
          onPointerMove={onListPointerMove}
          onPointerUp={onListPointerUp}
          onPointerCancel={onListPointerUp}
        >
          {dragging ? (
            <p className="conv-hint">拖动调整顺序，松手保存</p>
          ) : null}
          {convs.length === 0 && !isRail && (
            <div className="conv-empty">
              <span className="conv-empty-icon" aria-hidden="true">
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M20 15a3 3 0 0 1-3 3H9l-5 3V6a3 3 0 0 1 3-3h10a3 3 0 0 1 3 3Z" />
                  <path d="M8 9h8M8 13h5" />
                </svg>
              </span>
              <strong>还没有对话</strong>
              <span>点击上方「新建对话」开始</span>
            </div>
          )}
          {shown.map((c) => {
            const isActive = c.name === active;
            const isEditing = editing === c.name;
            const isConfirming = confirming === c.name;
            return (
              <div
                key={c.name}
                data-initial={c.name.slice(0, 1)}
                className={
                  `conv-item${isActive ? " active" : ""}` +
                  (dragging === c.name ? " dragging" : "") +
                  (dragging && dragging !== c.name ? " dim" : "")
                }
                onPointerDown={(e) => onItemPointerDown(e, c.name)}
                onClick={() => !isEditing && !dragging && onSelect(c.name)}
                title={dragging ? "松手保存顺序" : c.name}
                aria-label={c.name}
              >
                {isRail ? (
                  <>
                    <span className="conv-rail-avatar" aria-hidden="true">
                      {(c.name.trim() || "对").slice(0, 1)}
                    </span>
                    {memoryNames.has(c.name) ? (
                      <span className="conv-rail-mem" aria-hidden="true" />
                    ) : null}
                  </>
                ) : (
                  <>
                    <span className="conv-dot" aria-hidden="true" />
                    <span className="conv-main">
                      {isEditing ? (
                        <input
                          ref={inputRef}
                          className="conv-rename"
                          value={draft}
                          maxLength={40}
                          aria-label={`重命名对话 ${c.name}`}
                          onChange={(e) => setDraft(e.target.value)}
                          onBlur={commitRename}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") commitRename();
                            if (e.key === "Escape") setEditing(null);
                          }}
                          onClick={(e) => e.stopPropagation()}
                        />
                      ) : (
                        <>
                          <span className="conv-name">{c.name}</span>
                          <span className="conv-meta">
                            {relTime(c.seen)}
                            {memoryNames.has(c.name) ? " · 有档案" : ""}
                          </span>
                        </>
                      )}
                    </span>
                  </>
                )}
                {!isEditing && !isRail && (
                  <span className="conv-move">
                    <button
                      type="button"
                      className="mini move"
                      title="上移"
                      aria-label={`上移 ${c.name}`}
                      disabled={shown[0]?.name === c.name}
                      onClick={(e) => {
                        e.stopPropagation();
                        moveBy(c.name, -1);
                      }}
                    >
                      <svg width="11" height="11" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <path d="m2.5 7.5 3.5-3.5 3.5 3.5" />
                      </svg>
                    </button>
                    <button
                      type="button"
                      className="mini move"
                      title="下移"
                      aria-label={`下移 ${c.name}`}
                      disabled={shown[shown.length - 1]?.name === c.name}
                      onClick={(e) => {
                        e.stopPropagation();
                        moveBy(c.name, 1);
                      }}
                    >
                      <svg width="11" height="11" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <path d="m2.5 4.5 3.5 3.5 3.5-3.5" />
                      </svg>
                    </button>
                  </span>
                )}
                {!isEditing && !isRail && (
                  <span className="conv-actions">
                    <button
                      type="button"
                      className="mini"
                      title="重命名"
                      aria-label={`重命名 ${c.name}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        beginRename(c.name);
                      }}
                    >
                      <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <path d="M12 20h9" />
                        <path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z" />
                      </svg>
                    </button>
                    <button
                      type="button"
                      className="mini danger"
                      title="删除"
                      aria-label={`删除 ${c.name}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        setConfirming(isConfirming ? null : c.name);
                      }}
                    >
                      <svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
                        <path d="M4 4l8 8M12 4l-8 8" />
                      </svg>
                    </button>
                  </span>
                )}
                {isConfirming && (
                  <div className="conv-confirm" onClick={(e) => e.stopPropagation()}>
                    <span>删掉「{c.name}」及其消息？</span>
                    <button
                      type="button"
                      className="mini danger"
                      onClick={() => {
                        onDelete(c.name);
                        setConfirming(null);
                      }}
                    >
                      删
                    </button>
                    <button type="button" className="mini" onClick={() => setConfirming(null)}>
                      留
                    </button>
                  </div>
                )}
              </div>
            );
          })}
        </nav>

        {!isRail ? (
          <div className="sidebar-foot">
            <div className="foot-actions">
              {onImportContact ? (
                <button
                  type="button"
                  className="mini"
                  onClick={onImportContact}
                  title="读取并多选聊天对象，本地脱敏并自动建档"
                >
                  导入对象
                </button>
              ) : null}
              <button type="button" className="mini" onClick={onExport} title="把记录存成文件">
                导出
              </button>
              <button
                type="button"
                className="mini"
                onClick={() => fileRef.current?.click()}
                title="从备份文件恢复"
              >
                恢复
              </button>
              <input
                ref={fileRef}
                type="file"
                accept="application/json,.json"
                hidden
                onChange={onPickFile}
              />
            </div>

            <div className="sidebar-agent-dock">
              <button
                type="button"
                className="sidebar-user-btn"
                onClick={() => {
                  onCloseOverlay?.();
                  onAuthClick?.();
                }}
                title={accountEmail ? `管理账号：${accountEmail}` : "登录或免费试用 7 天"}
              >
                <span className={"sidebar-user-avatar" + (accountEmail ? " logged-in" : "")} aria-hidden="true">
                  {accountEmail ? (
                    accountEmail.slice(0, 1).toUpperCase()
                  ) : (
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                      <circle cx="12" cy="8" r="4" />
                      <path d="M5 20a7 7 0 0 1 14 0" />
                    </svg>
                  )}
                </span>
                <span className="sidebar-user-meta">
                  <strong>{accountEmail || "登录 / 注册"}</strong>
                  <em>
                    {accountEmail && quotaTotal !== null && quotaTotal !== undefined && quotaTotal > 0
                      ? `余 ${quotaLeft ?? 0} / ${quotaTotal}`
                      : accountEmail
                        ? "已登录 · 随账号走"
                        : "试用 7 天 · 15次/天"}
                  </em>
                </span>
              </button>
              <div className="sidebar-dock-icons">
                {onOpenSupport ? (
                  <button
                    type="button"
                    className="sidebar-dock-btn"
                    title="反馈与客服"
                    aria-label="反馈与客服"
                    onClick={() => {
                      onCloseOverlay?.();
                      onOpenSupport();
                    }}
                  >
                    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5Z" />
                    </svg>
                  </button>
                ) : null}
                {onOpenSettings ? (
                  <button
                    type="button"
                    className="sidebar-dock-btn"
                    title="设置与我的档案"
                    aria-label="设置与我的档案"
                    onClick={() => {
                      onCloseOverlay?.();
                      onOpenSettings();
                    }}
                  >
                    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <circle cx="12" cy="12" r="3" />
                      <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.01a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.01a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z" />
                    </svg>
                  </button>
                ) : null}
              </div>
            </div>

            <div className="sidebar-foot-links">
              <a className="foot-link" href="#/welcome" target="_blank" rel="noopener">
                产品介绍
              </a>
              {!(typeof window !== "undefined" && (window as { banjuDesktop?: { isDesktop?: boolean } }).banjuDesktop?.isDesktop) ? (
                <a
                  className="foot-link"
                  href="#/welcome"
                  onClick={() => {
                    window.setTimeout(() => {
                      document.getElementById("desktop")?.scrollIntoView({ behavior: "smooth" });
                    }, 120);
                  }}
                >
                  下载桌面端
                </a>
              ) : null}
            </div>
          </div>
        ) : (
          <div className="sidebar-rail-foot">
            <button
              type="button"
              className="sidebar-dock-btn"
              title={accountEmail ? `账号：${accountEmail}` : "登录 / 注册"}
              aria-label={accountEmail ? `账号：${accountEmail}` : "登录 / 注册"}
              onClick={onAuthClick}
            >
              <span className={"sidebar-rail-dot" + (accountEmail ? " on" : "")}>
                {accountEmail ? accountEmail.slice(0, 1).toUpperCase() : "登"}
              </span>
            </button>
            {onOpenSettings ? (
              <button
                type="button"
                className="sidebar-dock-btn"
                title="设置与我的档案"
                aria-label="设置与我的档案"
                onClick={onOpenSettings}
              >
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <circle cx="12" cy="12" r="3" />
                  <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.01a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.01a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z" />
                </svg>
              </button>
            ) : null}
          </div>
        )}
      </aside>
    </>
  );
}
