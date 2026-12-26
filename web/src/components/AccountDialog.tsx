import { useEffect, useRef, useState } from "react";
import { Sheet } from "./Sheet";
import { type Account, checkInvite, forgot, getConfig, login, register, requestCode, resetPassword, refresh, saveAccount, logout, verifyCode } from "../account";

interface Props {
  open: boolean;
  onClose: () => void;
  account: Account | null;
  onLoggedIn: (a: Account, isNewSignup?: boolean) => void;
  onLoggedOut: () => void;
  /** 从邮件点回来的重置令牌 */
  resetToken?: string | null;
  /** 重置成功后清掉 URL 上的参数 */
  onResetDone?: () => void;
  /** 注册后弹一句提示（比如「去邮箱点验证链接」） */
  notify: (msg: string) => void;
  /** 打开会员 / 充值面板 */
  onUpgrade: () => void;
}

type Mode = "login" | "reg" | "forgot";

const PLAN_NAME: Record<string, string> = {
  free: "免费版",
  month: "月卡会员",
  quarter: "季卡会员",
  year: "年卡会员",
  trial: "试用版",
};

/** 到期日，只到天；0 表示不限 */
function fmtDay(ts: number): string {
  const d = new Date(ts * 1000);
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${d.getFullYear()}-${mm}-${dd}`;
}

/**
 * 账号面板（Apple 风格）。
 *
 * 设计取向参考 iOS / macOS 的系统登录表单：
 *   · 一张窄卡片，留白大，信息层级只有「标题 → 字段 → 主按钮 → 次要链接」
 *   · 分段控件切登录/注册，忘记密码是密码下方的一行文字链接（不占第三个 tab）
 *   · 输入框是填充式圆角块（无边框），聚焦时用 2px 高亮环
 *   · 主按钮整行宽、48 高、圆角 12，按下轻微回弹
 *   · 不用边框和分割线区分区域，靠间距
 */
export function AccountDialog({
  open,
  onClose,
  account,
  onLoggedIn,
  onLoggedOut,
  notify,
  resetToken,
  onResetDone,
  onUpgrade,
}: Props) {
  const [mode, setMode] = useState<Mode>("login");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ text: string; ok: boolean } | null>(null);
  // Turnstile：后端配了 site key 才出现，没配就什么都不做
  const [siteKey, setSiteKey] = useState("");
  const [tsFailed, setTsFailed] = useState(false);
  // 注册分三步：1 填邮箱 → 2 填验证码 → 3 设密码
  const [regStep, setRegStep] = useState<1 | 2 | 3>(1);
  // 两条注册路：邮箱验证码（默认）或 邀请码（一步到位，不用人机验证、不用等邮件）
  const [regWay, setRegWay] = useState<"code" | "invite">("code");
  const [invite, setInvite] = useState("");
  const [inviteTip, setInviteTip] = useState<{ text: string; ok: boolean } | null>(null);
  const [code, setCode] = useState("");
  const [ticket, setTicket] = useState("");
  const [cool, setCool] = useState(0);
  const [tsToken, setTsToken] = useState("");
  const tsBox = useRef<HTMLDivElement | null>(null);
  const tsWidget = useRef<string | null>(null);

  useEffect(() => {
    // 每次打开都回到登录页，别把上次的表单状态带进来
    if (!open) return;
    setMsg(null);
    setMode("login");
  }, [open]);

  // 打开面板就问一次服务端：后台改过套餐 / 次数 / 天数，这里立刻看到，
  // 不再显示登录那一刻的旧快照。
  useEffect(() => {
    if (!open || !account || resetToken) return;
    let alive = true;
    refresh(account)
      .then((fresh) => {
        if (!alive) return;
        saveAccount(fresh);
        onLoggedIn(fresh);
      })
      .catch(() => {
        /* 读不到就继续显示本地快照 */
      });
    return () => {
      alive = false;
    };
    // 只跟账号码走，避免 onLoggedIn 换掉 account 对象后无限刷新
  }, [open, account?.code, resetToken]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setMsg(null);
    try {
      if (resetToken) {
        await resetPassword(resetToken, password);
        setMsg({ text: "密码已更新，请用新密码登录", ok: true });
        onResetDone?.();
        setMode("login");
        setPassword("");
        return;
      }
      if (mode === "login") {
        const a = await login(email.trim(), password);
        saveAccount(a);
        onLoggedIn(a);
        notify(`已登录 ${a.email}`);
        onClose();
      } else if (mode === "reg" && regWay === "invite") {
        // 邀请码这条：一步建号，不用等邮件，也不用过人机验证
        const acc = await register(email.trim(), password, undefined, invite.trim());
        saveAccount(acc);
        onLoggedIn(acc, true);
        notify(`注册成功，已登录 ${acc.email}`);
        onClose();
      } else if (mode === "reg") {
        if (regStep === 1) {
          await requestCode(email.trim(), tsToken || undefined);
          setRegStep(2);
          setCool(60);
          // 提示交给表单里的 .sheet-hint 显示，避免同一句话出现两次
          setMsg(null);
        } else if (regStep === 2) {
          const r = await verifyCode(email.trim(), code.trim());
          setTicket(r.ticket);
          setRegStep(3);
          setMsg({ text: "邮箱验证通过，现在设置密码", ok: true });
        } else {
          const acc = await register(email.trim(), password, ticket);
          saveAccount(acc);
          onLoggedIn(acc, true);
          notify(`注册成功，已登录 ${acc.email}`);
          onClose();
        }
      } else {
        await forgot(email.trim());
        setMsg({ text: "如果这个邮箱注册过，重置链接已经发出", ok: true });
      }
    } catch (err) {
      setMsg({ text: err instanceof Error ? err.message : "操作失败", ok: false });
    } finally {
      setBusy(false);
    }
  };

  const probeInvite = async () => {
    const v = invite.trim();
    if (v.length < 8) {
      setInviteTip(null);
      return;
    }
    try {
      const d = await checkInvite(v);
      const bits: string[] = [];
      if (d.quota_daily) bits.push(`每天 ${d.quota_daily} 次`);
      if (d.days) bits.push(`${d.days} 天`);
      setInviteTip({ text: "邀请码可用" + (bits.length ? ` · ${bits.join(" · ")}` : ""), ok: true });
    } catch (err) {
      setInviteTip({ text: err instanceof Error ? err.message : "这码用不了", ok: false });
    }
  };

  const title = resetToken
    ? "设置新密码"
    : mode === "reg"
      ? "创建账号"
      : mode === "forgot"
        ? "找回密码"
        : "登录半句";

  const subtitle = resetToken
    ? "改好之后，所有设备都需要重新登录。"
    : mode === "reg"
      ? regWay === "invite"
        ? "有邀请码就不用等人机验证和邮件，填完直接进；额度按邀请码给的算。"
        : "注册即试用 7 天，每天 15 次；额度跟账号走，换设备不用重新配置。"
      : mode === "forgot"
        ? "输入注册邮箱，我们发一条重置链接。"
        : "登录后额度跟账号走；不登录也能用，按设备限次。";

  // 重发验证码的 60 秒倒计时
  useEffect(() => {
    if (cool <= 0) return;
    const id = window.setTimeout(() => setCool((c) => c - 1), 1000);
    return () => window.clearTimeout(id);
  }, [cool]);

  // 注册页才需要人机验证：拿配置 → 加载脚本 → 显式渲染
  useEffect(() => {
    if (mode !== "reg" || regWay !== "code" || !open) return;
    let cancelled = false;
    getConfig().then((cfg) => {
      if (!cancelled && cfg.turnstile_site_key) setSiteKey(cfg.turnstile_site_key);
    });
    return () => {
      cancelled = true;
    };
  }, [mode, open]);

  useEffect(() => {
    if (!siteKey || mode !== "reg" || !open) return;
    const w = window as unknown as {
      turnstile?: {
        render: (el: HTMLElement, o: Record<string, unknown>) => string;
        remove: (id: string) => void;
        reset: (id: string) => void;
      };
    };

    const draw = () => {
      if (!tsBox.current || !w.turnstile || tsWidget.current) return;
      tsWidget.current = w.turnstile.render(tsBox.current, {
        sitekey: siteKey,
        theme: "dark",
        size: "flexible",
        callback: (token: string) => setTsToken(token),
        "expired-callback": () => setTsToken(""),
        "error-callback": () => setTsToken(""),
      });
    };

    if (!w.turnstile) {
      const s = document.createElement("script");
      s.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
      s.async = true;
      s.onload = draw;
      // 有些网络加载不出 Turnstile：超时就放弃，别把注册卡死
      s.onerror = () => setTsFailed(true);
      document.head.appendChild(s);
      window.setTimeout(() => {
        if (!(window as unknown as { turnstile?: unknown }).turnstile) setTsFailed(true);
      }, 6000);
    } else {
      draw();
    }

    return () => {
      if (tsWidget.current && w.turnstile) {
        try {
          w.turnstile.remove(tsWidget.current);
        } catch {
          /* 已经没了就算了 */
        }
      }
      tsWidget.current = null;
      setTsToken("");
    };
  }, [siteKey, mode, open, regWay]);

  return (
    <Sheet open={open} onClose={onClose} label="账号">
      <div className="sheet">
        {account && !resetToken ? (
          <>
            <div className="sheet-head">
              <h2>{account.email}</h2>
              <p>
                {PLAN_NAME[account.plan] || account.plan} · 每天 {account.quota} 次
                {account.expires_at ? ` · ${fmtDay(account.expires_at)} 到期` : ""}
              </p>
              {typeof account.used_today === "number" ? (
                <p className="hint">今天已用 {account.used_today} 次，还剩 {Math.max(0, account.quota - account.used_today)} 次</p>
              ) : null}
            </div>
            <div className="sheet-actions">
              <button
                type="button"
                className="sheet-btn primary"
                onClick={() => {
                  onClose();
                  onUpgrade();
                }}
              >
                {account.plan === "free" ? "升级会员" : "续费 / 换套餐"}
              </button>
              <button
                type="button"
                className="sheet-btn"
                onClick={() => {
                  void logout(account);
                  saveAccount(null);
                  onLoggedOut();
                  notify("已退出");
                  onClose();
                }}
              >
                退出登录
              </button>
              <button type="button" className="sheet-btn" onClick={onClose}>
                完成
              </button>
            </div>
          </>
        ) : (
          <>
            <div className="sheet-head">
              <h2>{title}</h2>
              <p>{subtitle}</p>
            </div>

            {!resetToken && mode !== "forgot" ? (
              <div className="sheet-seg" role="tablist">
                <span className={"sheet-seg-thumb" + (mode === "reg" ? " right" : "")} />
                <button
                  type="button"
                  role="tab"
                  aria-selected={mode === "login"}
                  className={mode === "login" ? "on" : ""}
                  onClick={() => {
                    setMode("login");
                    setMsg(null);
                  }}
                >
                  登录
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={mode === "reg"}
                  className={mode === "reg" ? "on" : ""}
                  onClick={() => {
                    setMode("reg");
                    setRegStep(1);
                    setCode("");
                    setTicket("");
                    setMsg(null);
                  }}
                >
                  注册
                </button>
              </div>
            ) : null}

            {mode === "reg" && !resetToken ? (
              <div className="sheet-seg tight" role="tablist" aria-label="注册方式">
                <span className={"sheet-seg-thumb" + (regWay === "invite" ? " right" : "")} />
                <button
                  type="button"
                  role="tab"
                  aria-selected={regWay === "code"}
                  className={regWay === "code" ? "on" : ""}
                  onClick={() => {
                    setRegWay("code");
                    setRegStep(1);
                    setInviteTip(null);
                    setMsg(null);
                  }}
                >
                  邮箱验证码
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={regWay === "invite"}
                  className={regWay === "invite" ? "on" : ""}
                  onClick={() => {
                    setRegWay("invite");
                    setInviteTip(null);
                    setMsg(null);
                  }}
                >
                  邀请码
                </button>
              </div>
            ) : null}

            <form onSubmit={submit} className="sheet-form">
              {mode === "reg" ? (
                <>
                  {regWay === "invite" ? (
                    <>
                      <label className="sheet-field">
                        <span className="sheet-label">邮箱</span>
                        <input
                          type="email"
                          value={email}
                          onChange={(e) => setEmail(e.target.value)}
                          placeholder="you@example.com"
                          autoCapitalize="off"
                          autoCorrect="off"
                          spellCheck={false}
                          autoComplete="email"
                          required
                        />
                      </label>
                      <label className="sheet-field">
                        <span className="sheet-label">邀请码</span>
                        <input
                          className="sheet-code"
                          value={invite}
                          onChange={(e) => {
                            setInvite(e.target.value.toUpperCase());
                            setInviteTip(null);
                          }}
                          onBlur={() => {
                            void probeInvite();
                          }}
                          placeholder="BJY-XXXX-XXXX"
                          autoCapitalize="characters"
                          autoCorrect="off"
                          spellCheck={false}
                          required
                        />
                      </label>
                      {inviteTip ? (
                        <p className={"sheet-hint" + (inviteTip.ok ? " ok" : "")}>{inviteTip.text}</p>
                      ) : null}
                      <label className="sheet-field">
                        <span className="sheet-label">设置密码</span>
                        <input
                          type="password"
                          value={password}
                          onChange={(e) => setPassword(e.target.value)}
                          placeholder="至少 8 位"
                          autoComplete="new-password"
                          minLength={8}
                          required
                        />
                      </label>
                    </>
                  ) : null}

                  {regWay === "code" && regStep === 1 ? (
                    <label className="sheet-field">
                      <span className="sheet-label">邮箱</span>
                      <input
                        type="email"
                        value={email}
                        onChange={(e) => setEmail(e.target.value)}
                        placeholder="you@example.com"
                        autoCapitalize="off"
                        autoCorrect="off"
                        spellCheck={false}
                        autoComplete="email"
                        required
                      />
                    </label>
                  ) : null}

                  {regWay === "code" && regStep === 2 ? (
                    <>
                      <p className="sheet-hint">
                        验证码已发到 <b>{email}</b>，10 分钟内有效
                      </p>
                      <label className="sheet-field">
                        <span className="sheet-label">验证码</span>
                        <input
                          className="sheet-code"
                          inputMode="numeric"
                          maxLength={6}
                          value={code}
                          onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))}
                          placeholder="000000"
                          autoComplete="one-time-code"
                          required
                        />
                      </label>
                      <button
                        type="button"
                        className="sheet-link center"
                        disabled={cool > 0 || busy}
                        onClick={async () => {
                          try {
                            await requestCode(email.trim(), tsToken || undefined);
                            setCool(60);
                            setMsg({ text: "验证码已重新发送", ok: true });
                          } catch (err) {
                            setMsg({
                              text: err instanceof Error ? err.message : "发送失败",
                              ok: false,
                            });
                          }
                        }}
                      >
                        {cool > 0 ? `${cool} 秒后可重发` : "没收到？重新发送"}
                      </button>
                    </>
                  ) : null}

                  {regWay === "code" && regStep === 3 ? (
                    <label className="sheet-field">
                      <span className="sheet-label">设置密码</span>
                      <input
                        type="password"
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        placeholder="至少 8 位"
                        autoComplete="new-password"
                        minLength={8}
                        required
                      />
                    </label>
                  ) : null}

                  {regWay === "code" && regStep === 1 && siteKey && tsFailed ? (
                    <p className="sheet-hint">人机验证组件加载失败，已跳过（仍受频率限制保护）</p>
                  ) : null}

                  {regWay === "code" && regStep === 1 && siteKey && !tsFailed ? (
                    <div className="sheet-ts" ref={tsBox} />
                  ) : null}
                </>
              ) : (
                <>
                  <label className="sheet-field">
                    <span className="sheet-label">{mode === "forgot" ? "注册邮箱" : "邮箱"}</span>
                    <input
                      type="email"
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      placeholder="you@example.com"
                      autoCapitalize="off"
                      autoCorrect="off"
                      spellCheck={false}
                      autoComplete={mode === "forgot" ? "email" : "username"}
                      required
                      disabled={!!resetToken}
                    />
                  </label>

                  <label className="sheet-field">
                    <span className="sheet-label">密码</span>
                    <input
                      type="password"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder={resetToken ? "至少 8 位" : "登录密码"}
                      autoComplete={resetToken ? "new-password" : "current-password"}
                      required
                    />
                  </label>

                  {mode === "login" && !resetToken ? (
                    <button
                      type="button"
                      className="sheet-link"
                      onClick={() => {
                        setMode("forgot");
                        setMsg(null);
                      }}
                    >
                      忘记密码？
                    </button>
                  ) : null}
                </>
              )}

              {msg ? <p className={"sheet-msg" + (msg.ok ? " ok" : "")}>{msg.text}</p> : null}

              <button type="submit" className="sheet-btn primary block" disabled={busy}>
                {busy
                  ? "请稍候…"
                  : resetToken
                    ? "保存新密码"
                    : mode === "login"
                      ? "登录"
                      : mode === "forgot"
                        ? "发送重置链接"
                        : regWay === "invite"
                          ? "创建账号"
                          : regStep === 1
                            ? "发送验证码"
                            : regStep === 2
                              ? "验证"
                              : "创建账号"}
              </button>

              {mode === "forgot" || (mode === "reg" && regWay === "code" && regStep > 1) ? (
                <button
                  type="button"
                  className="sheet-link center"
                  onClick={() => {
                    if (mode === "forgot") {
                      setMode("login");
                    } else {
                      setRegStep((s) => (s === 3 ? 2 : 1));
                    }
                    setMsg(null);
                  }}
                >
                  {mode === "forgot" ? "返回登录" : "上一步"}
                </button>
              ) : null}
            </form>
          </>
        )}

        <button type="button" className="sheet-close" aria-label="关闭" onClick={onClose}>
          ✕
        </button>
      </div>
    </Sheet>
  );
}
