import { useEffect, useRef, useState, type ReactNode } from "react";
import type { Health, User } from "../types";
import type { Theme } from "../storage";
import { CountUp } from "./ProcessTrace";

const THEME_LABEL: Record<Theme, string> = {
  light: "浅色",
  dark: "深色",
  system: "跟随系统",
};

const THEME_NEXT: Record<Theme, Theme> = {
  light: "dark",
  dark: "system",
  system: "light",
};

type LegacyUpdate = { current: string; latest: string; hasUpdate: boolean; url: string };
type WindowsUpdate = {
  current: string;
  latest: string;
  status: "idle" | "checking" | "available" | "downloading" | "ready" | "installing" | "error";
  percent: number;
  retry?: "check" | "download" | "install";
};
type DesktopUpdate = LegacyUpdate | WindowsUpdate;

export interface TopBarProps {
  provider: string;
  user: User | null;
  health: Health | null;
  quotaLeft: number | null;
  quotaTotal?: number | null;
  conv: string;
  memorySaved?: boolean;
  theme: Theme;
  onThemeChange: (t: Theme) => void;
  onOpenSidebar: () => void;
  onOpenSettings: () => void;
  onOpenSupport?: () => void;
  onAuthClick: () => void;
  accountEmail?: string | null;
  onOpenMemory: () => void;
  onOpenProfile: () => void;
  factCount: number;
  onOpenCoach: () => void;
  onReadWeChat?: () => void;
  wechatBusy?: boolean;
  busy?: boolean;
  centerSlot?: ReactNode;
}

export function TopBar({
  provider,
  user,
  health,
  quotaLeft,
  quotaTotal,
  conv,
  memorySaved,
  theme,
  onThemeChange,
  onOpenSidebar,
  onOpenSettings,
  onOpenSupport,
  onAuthClick,
  accountEmail,
  onOpenMemory,
  onOpenProfile,
  factCount,
  onOpenCoach,
  onReadWeChat,
  wechatBusy,
  busy,
  centerSlot,
}: TopBarProps) {
  const ok = health ? health.ok === true : true;
  const effectiveTotal = quotaTotal ?? user?.quota ?? null;
  const pct =
    effectiveTotal !== null && effectiveTotal > 0
      ? Math.max(0, Math.min(100, (100 * (quotaLeft ?? 0)) / effectiveTotal))
      : 0;
  const warnBadge =
    provider === "stub"
      ? "演示模式"
      : !ok
        ? "连接异常"
        : null;

  const [pinned, setPinned] = useState(false);
  const [wechatDock, setWechatDock] = useState(false);
  const [wechatSupported, setWechatSupported] = useState(false);
  const [updateInfo, setUpdateInfo] = useState<DesktopUpdate | null>(null);
  const desktopBridge = (
    window as {
      banjuDesktop?: {
        isDesktop?: boolean;
        getAlwaysOnTop?: () => Promise<boolean>;
        toggleAlwaysOnTop?: () => Promise<boolean>;
        onAlwaysOnTopChange?: (cb: (val: boolean) => void) => () => void;
        getWeChatDockState?: () => Promise<{ enabled: boolean; supported: boolean }>;
        toggleWeChatDock?: () => Promise<{ enabled: boolean; supported: boolean }>;
        onWeChatDockChange?: (cb: (val: boolean) => void) => () => void;
        checkUpdate?: () => Promise<DesktopUpdate | undefined>;
        downloadUpdate?: () => Promise<WindowsUpdate | undefined>;
        installUpdate?: () => Promise<WindowsUpdate | undefined>;
        onUpdateStatus?: (cb: (status: WindowsUpdate) => void) => () => void;
        openExternal?: (url: string) => Promise<void>;
      };
    }
  ).banjuDesktop;
  const isDesktop = Boolean(desktopBridge?.isDesktop);
  const windowsUpdate = updateInfo && "status" in updateInfo ? updateInfo : null;
  const updateBusy = windowsUpdate?.status === "downloading" || windowsUpdate?.status === "installing";
  const updateLabel = windowsUpdate
    ? {
        idle: "",
        checking: "",
        available: "下载更新",
        downloading: `下载 ${windowsUpdate.percent}%`,
        ready: "重启更新",
        installing: "正在重启",
        error: windowsUpdate.retry === "check" ? "重试检查" : "重试更新",
      }[windowsUpdate.status]
    : updateInfo && "hasUpdate" in updateInfo && updateInfo.hasUpdate ? `更新 v${updateInfo.latest}` : "";
  const updateTitle = windowsUpdate?.status === "error"
    ? "更新未完成，点击重试"
    : updateInfo ? `半句桌面版 v${updateInfo.latest}` : "";

  function actOnUpdate() {
    if (!desktopBridge || !updateInfo || updateBusy) return;
    if ("url" in updateInfo) {
      void desktopBridge.openExternal?.(updateInfo.url);
      return;
    }
    const retry = updateInfo.status === "ready" ? "install" : updateInfo.retry ?? "download";
    const task = retry === "install" ? desktopBridge.installUpdate?.()
      : retry === "check" ? desktopBridge.checkUpdate?.()
        : desktopBridge.downloadUpdate?.();
    void task?.then((status) => {
      if (status) setUpdateInfo(status);
    }).catch(() => setUpdateInfo({ ...updateInfo, status: "error", retry }));
  }

  useEffect(() => {
    if (!isDesktop || !desktopBridge) return;
    let unsub = () => {};
    let unsubDock = () => {};
    let alive = true;
    void desktopBridge.getAlwaysOnTop?.().then((v) => setPinned(Boolean(v))).catch(() => {});
    if (desktopBridge.onAlwaysOnTopChange) {
      unsub = desktopBridge.onAlwaysOnTopChange((v) => setPinned(Boolean(v)));
    }
    void desktopBridge.getWeChatDockState?.().then((st) => {
      if (!alive || !st) return;
      setWechatSupported(Boolean(st.supported));
      setWechatDock(Boolean(st.enabled));
    }).catch(() => {});
    if (desktopBridge.onWeChatDockChange) {
      unsubDock = desktopBridge.onWeChatDockChange((v) => setWechatDock(Boolean(v)));
    }
    const unsubUpdate = desktopBridge.onUpdateStatus?.((status) => {
      if (alive) setUpdateInfo(status);
    });
    void desktopBridge.checkUpdate?.().then((info) => {
      if (alive && info) setUpdateInfo(info);
    }).catch(() => {});
    return () => {
      alive = false;
      unsub();
      unsubDock();
      unsubUpdate?.();
    };
  }, [isDesktop, desktopBridge]);

  useEffect(() => {
    if (typeof document === "undefined") return;
    document.body.classList.toggle("is-wechat-docked", wechatDock);
    return () => {
      document.body.classList.remove("is-wechat-docked");
    };
  }, [wechatDock]);

  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const menuButtonRef = useRef<HTMLButtonElement | null>(null);

  const [sysDark, setSysDark] = useState(() =>
    typeof window !== "undefined" ? window.matchMedia("(prefers-color-scheme: dark)").matches : true,
  );
  useEffect(() => {
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const sync = () => setSysDark(mq.matches);
    mq.addEventListener("change", sync);
    return () => mq.removeEventListener("change", sync);
  }, []);
  const isDark = theme === "dark" || (theme === "system" && sysDark);
  const toggleTheme = () => onThemeChange(isDark ? "light" : "dark");

  useEffect(() => {
    if (!menuOpen) return;
    const onDown = (e: PointerEvent) => {
      if (!menuRef.current?.contains(e.target as Node)) setMenuOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setMenuOpen(false);
      menuButtonRef.current?.focus();
    };
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [menuOpen]);

  return (
    <header className={"topbar" + (busy ? " is-busy" : "")}>
      <div className="topbar-left">
        <button
          className="icon-btn drawer-btn"
          type="button"
          onClick={onOpenSidebar}
          aria-label="打开对话列表"
        >
          <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
            <path d="M4 7h16M4 12h16M4 17h16" />
          </svg>
        </button>

        <button
          type="button"
          className="topbar-title-btn"
          onClick={onOpenProfile}
          title="查看或修改她的关系档案"
        >
          <h1>{conv || "默认"}</h1>
          <svg className="topbar-title-caret" width="11" height="11" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="m3 4.5 3 3 3-3" />
          </svg>
        </button>

        {warnBadge ? (
          <button type="button" className="topbar-status-warn" onClick={onOpenSettings}>
            {warnBadge}
          </button>
        ) : null}
      </div>

      {centerSlot ? <div className="topbar-center">{centerSlot}</div> : null}

      <div className="metrics">
        {isDesktop && wechatSupported && onReadWeChat ? (
          <button
            type="button"
            className={"chip ghost desktop-wechat-btn" + (wechatBusy ? " on" : "")}
            disabled={wechatBusy || busy}
            title="截取当前 PC 微信聊天区并自动识别（自动过滤群聊/公众号/服务号/企业号，快捷键 Ctrl+Shift+S）"
            onClick={onReadWeChat}
          >
            {wechatBusy ? "读取中…" : "读微信"}
          </button>
        ) : null}

        {isDesktop && wechatSupported ? (
          <button
            type="button"
            className={"chip ghost desktop-dock-btn" + (wechatDock ? " on" : "")}
            aria-pressed={wechatDock}
            title={wechatDock ? "已吸附 PC 微信右侧 · 点击取消" : "开启贴边伴侣：自动吸附在 PC 微信右侧（零注入、0 封号风险）"}
            onClick={() => {
              void desktopBridge?.toggleWeChatDock?.().then((st) => {
                if (st) setWechatDock(Boolean(st.enabled));
              }).catch(() => {});
            }}
          >
            {wechatDock ? "已贴微信" : "贴边微信"}
          </button>
        ) : null}

        {isDesktop && updateLabel ? (
          <button
            type="button"
            className="chip ghost desktop-update-btn"
            disabled={updateBusy}
            aria-busy={updateBusy}
            title={updateTitle}
            onClick={actOnUpdate}
          >
            {updateLabel}
          </button>
        ) : null}

        {isDesktop ? (
          <button
            className={"icon-btn desktop-pin-btn" + (pinned ? " on" : "")}
            type="button"
            aria-pressed={pinned}
            aria-label={pinned ? "取消窗口置顶" : "窗口置顶（Ctrl/⌘+Shift+B 快速唤出，Shift+V 剪贴板速回）"}
            title={
              pinned
                ? "已置顶 · 点击取消（未置顶时点复制自动切回微信）"
                : "窗口置顶（未置顶时点复制自动切回微信 · Shift+V 剪贴板速回）"
            }
            onClick={() => {
              void desktopBridge?.toggleAlwaysOnTop?.().then((v) => setPinned(Boolean(v))).catch(() => {});
            }}
          >
            <svg width="15" height="15" viewBox="0 0 24 24" fill={pinned ? "currentColor" : "none"} stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M12 17v5" />
              <path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z" />
            </svg>
          </button>
        ) : null}

        <button
          className="icon-btn theme-toggle-btn"
          type="button"
          onClick={toggleTheme}
          aria-label={isDark ? "切换为浅色模式" : "切换为深色模式"}
          title={isDark ? "当前深色 · 点击切换浅色" : "当前浅色 · 点击切换深色"}
        >
          {isDark ? (
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <circle cx="12" cy="12" r="4" />
              <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41" />
            </svg>
          ) : (
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />
            </svg>
          )}
        </button>

        <div className="topbar-cluster primary-cluster wide-only">
          {effectiveTotal !== null && effectiveTotal > 0 ? (
            <span className="quota" title="今天还能用几次">
              <span className="quota-bar">
                <i style={{ width: `${pct}%` }} />
              </span>
              <span className="quota-text">
                <CountUp value={quotaLeft ?? 0} />/{effectiveTotal}
              </span>
            </span>
          ) : null}

          <button
            className="chip ghost"
            type="button"
            onClick={onOpenCoach}
            title="读懂这一局：阶段、窗口、投资比、节奏与下一步"
          >
            局势
          </button>

          <button
            className={"chip ghost" + (memorySaved ? " on" : "")}
            type="button"
            onClick={onOpenProfile}
            title="她的档案与系统记住的事"
          >
            档案{factCount > 0 ? <span className="chip-count">{factCount}</span> : null}
          </button>
        </div>

        {/* 窄屏才出现的「更多」菜单 */}
        <div className="more-wrap" ref={menuRef}>
          <button
            ref={menuButtonRef}
            className="icon-btn more-btn"
            type="button"
            aria-label="更多"
            aria-expanded={menuOpen}
            aria-controls="topbar-more-menu"
            onClick={() => setMenuOpen((v) => !v)}
          >
            <svg width="17" height="17" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
              <circle cx="5" cy="12" r="1.6" />
              <circle cx="12" cy="12" r="1.6" />
              <circle cx="19" cy="12" r="1.6" />
            </svg>
          </button>
          {menuOpen ? (
            <div id="topbar-more-menu" className="more-menu" role="menu" aria-label="更多操作">
              <button
                type="button"
                role="menuitem"
                onClick={() => { setMenuOpen(false); onOpenCoach(); }}
              >
                <span>局势教练</span>
                <svg className="menu-arrow" width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="m4.5 2.5 3.5 3.5-3.5 3.5" />
                </svg>
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => { setMenuOpen(false); onOpenProfile(); }}
              >
                <span>她的档案</span>
                <svg className="menu-arrow" width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="m4.5 2.5 3.5 3.5-3.5 3.5" />
                </svg>
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => { setMenuOpen(false); onOpenMemory(); }}
              >
                <span>记住的事{factCount > 0 ? `（${factCount}）` : ""}</span>
                <svg className="menu-arrow" width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="m4.5 2.5 3.5 3.5-3.5 3.5" />
                </svg>
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => { setMenuOpen(false); onThemeChange(THEME_NEXT[theme]); }}
              >
                <span>外观：{THEME_LABEL[theme]}</span>
                <span className="menu-sub">切换</span>
              </button>
              {isDesktop ? (
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setMenuOpen(false);
                    void desktopBridge?.toggleAlwaysOnTop?.().then((v) => setPinned(Boolean(v))).catch(() => {});
                  }}
                >
                  <span>窗口置顶</span>
                  <span className="menu-sub">{pinned ? "已开" : "关闭"}</span>
                </button>
              ) : null}
              <button
                type="button"
                role="menuitem"
                onClick={() => { setMenuOpen(false); onAuthClick(); }}
              >
                <span>{accountEmail ? `账号：${accountEmail}` : user ? `账号：${user.name}` : "登录"}</span>
                {effectiveTotal !== null && effectiveTotal > 0 ? (
                  <span className="menu-sub">余 {quotaLeft ?? 0}/{effectiveTotal}</span>
                ) : (
                  <svg className="menu-arrow" width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="m4.5 2.5 3.5 3.5-3.5 3.5" />
                  </svg>
                )}
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => { setMenuOpen(false); onOpenSettings(); }}
              >
                <span>设置</span>
                <svg className="menu-arrow" width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="m4.5 2.5 3.5 3.5-3.5 3.5" />
                </svg>
              </button>
              {onOpenSupport ? (
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => { setMenuOpen(false); onOpenSupport(); }}
                >
                  <span>反馈与客服</span>
                  <svg className="menu-arrow" width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="m4.5 2.5 3.5 3.5-3.5 3.5" />
                  </svg>
                </button>
              ) : null}
              <a
                role="menuitem"
                href="#/welcome"
                target="_blank"
                rel="noopener"
                onClick={() => setMenuOpen(false)}
              >
                <span>产品介绍</span>
                <svg className="menu-arrow" width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M3.5 8.5 8.5 3.5M4.5 3.5h4v4" />
                </svg>
              </a>
            </div>
          ) : null}
        </div>
      </div>
      {busy ? (
        <div className="topprog" aria-hidden="true">
          <i />
        </div>
      ) : null}
    </header>
  );
}
