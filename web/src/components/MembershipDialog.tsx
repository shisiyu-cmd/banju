import { useEffect, useState } from "react";
import { Sheet } from "./Sheet";
import { type Account, loadAccount } from "../account";
import { type Plan, type PayInfo, checkOrder, createOrder, fetchPlans, redeemCode } from "../billing";
import { localVecStats } from "../core/localvec";

interface Props {
  open: boolean;
  onClose: () => void;
  account: Account | null;
  /** 开通成功 / 兑换成功后刷新账号信息 */
  onChanged: () => void;
  notify: (msg: string) => void;
  /** 没登录时引导去登录 */
  onNeedLogin: () => void;
}

function fmtDay(sec: number): string {
  if (!sec) return "长期";
  const d = new Date(sec * 1000);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

const PLAN_LABEL: Record<string, string> = {
  trial: "7天试用版",
  free: "免费版",
  month: "月卡会员",
  quarter: "季卡会员",
  year: "年卡会员",
};

export function MembershipDialog({ open, onClose, account, onChanged, notify, onNeedLogin }: Props) {

  const [plans, setPlans] = useState<Plan[]>([]);
  const [freeQuota, setFreeQuota] = useState(5);
  const [pay, setPay] = useState<PayInfo>({ qr: "", text: "" });
  const [selected, setSelected] = useState<string>("month");
  const [order, setOrder] = useState<{ no: string; amount: number; plan: string } | null>(null);
  const [paid, setPaid] = useState(false);
  const [busy, setBusy] = useState(false);
  const [code, setCode] = useState("");
  const [msg, setMsg] = useState("");
  const [vecCount, setVecCount] = useState(0);
  const [adoptCount, setAdoptCount] = useState(0);

  useEffect(() => {
    if (!open) return;
    setOrder(null);
    setPaid(false);
    setMsg("");
    setCode("");
    try {
      setAdoptCount(Number(localStorage.getItem("mrw_adopt_count_v1") || "0") || 0);
    } catch {
      setAdoptCount(0);
    }
    setVecCount(localVecStats().total || 0);
  }, [open]);

  const pasteRedeem = async () => {
    try {
      const desktopRead = (window as { banjuDesktop?: { readClipboard?: () => Promise<string> } })
        .banjuDesktop?.readClipboard;
      const raw = desktopRead
        ? await desktopRead()
        : await navigator.clipboard.readText();
      const cleaned = String(raw || "").trim().toUpperCase().slice(0, 48);
      if (cleaned) {
        setCode(cleaned);
        setMsg("");
      } else {
        setMsg("剪贴板里暂时没有兑换码");
      }
    } catch {
      setMsg("浏览器未授予剪贴板权限，直接按 Ctrl+V 粘贴即可");
    }
  };

  useEffect(() => {
    if (!open) return;
    let alive = true;
    fetchPlans()
      .then((r) => {
        if (!alive) return;
        setPlans(r.plans || []);
        setFreeQuota(r.free?.quota_daily || 5);
        setPay(r.pay || { qr: "", text: "" });
      })
      .catch(() => {
        if (alive) setMsg("套餐没加载出来，检查一下网络");
      });
    return () => {
      alive = false;
    };
  }, [open]);

  const cur = plans.find((p) => p.id === selected) || plans[0];

  const startOrder = async () => {
    if (!account) {
      onNeedLogin();
      onClose();
      return;
    }
    if (!cur) return;
    setBusy(true);
    setMsg("");
    try {
      const r = await createOrder(cur.id);
      setOrder({ no: r.order_no, amount: r.amount, plan: r.plan_name });
      setPay(r.pay || pay);
      setPaid(false);
    } catch (e) {
      setMsg(e instanceof Error ? e.message : "下单失败");
    } finally {
      setBusy(false);
    }
  };

  const refreshPaid = async () => {
    if (!order) return;
    setBusy(true);
    try {
      const r = await checkOrder(order.no);
      if (r.status === "paid") {
        setPaid(true);
        notify("开通成功，可以用了");
        onChanged();
      } else {
        setMsg("还没收到这笔款。付款后稍等一两分钟再点一次。");
      }
    } catch (e) {
      setMsg(e instanceof Error ? e.message : "查询失败");
    } finally {
      setBusy(false);
    }
  };

  const doRedeem = async () => {
    if (!account) {
      onNeedLogin();
      onClose();
      return;
    }
    const c = code.trim();
    if (!c) {
      setMsg("先填兑换码");
      return;
    }
    setBusy(true);
    setMsg("");
    try {
      const r = await redeemCode(c);
      setCode("");
      setMsg(`兑换成功：${PLAN_LABEL[r.plan] || r.plan}，每天 ${r.quota_daily} 次，有效期到 ${fmtDay(r.expires_at)}`);
      notify("兑换成功");
      onChanged();
    } catch (e) {
      setMsg(e instanceof Error ? e.message : "兑换失败");
    } finally {
      setBusy(false);
    }
  };

  const a = account || loadAccount();

  return (
    <Sheet open={open} onClose={onClose} label="会员">
      <div className="sheet member-sheet">
        <button type="button" className="sheet-close" aria-label="关闭" title="关闭" onClick={onClose}>
          ✕
        </button>

        <div className="sheet-head">
          <h2>解锁更多额度</h2>
          <p>
            {a ? `${PLAN_LABEL[a.plan] || a.plan} · 每天 ${a.quota} 次` : `免费版 · 每天 ${freeQuota} 次`}
          </p>
        </div>

        {vecCount > 0 || adoptCount > 0 ? (
          <div className="member-progress" aria-label="本机沟通沉淀">
            <span>
              已沉淀本机记忆 <b>{vecCount}</b> 条
            </span>
            <span>
              已采纳回复 <b>{adoptCount}</b> 句
            </span>
          </div>
        ) : null}

        <div className="plan-grid">
          {plans.map((p) => (
            <button
              key={p.id}
              type="button"
              className={"plan-card" + (p.id === selected ? " on" : "")}
              onClick={() => setSelected(p.id)}
            >
              {p.badge ? <span className="plan-badge">{p.badge}</span> : null}
              <b>{p.name}</b>
              <span className="plan-price">
                <i>¥</i>
                {p.price}
              </span>
              <span className="plan-note">
                {p.days} 天 · 每天 {p.quota} 次
              </span>
            </button>
          ))}
        </div>

        {!order ? (
          <button type="button" className="sheet-btn primary" disabled={busy || !cur} onClick={startOrder}>
            {busy ? "处理中…" : cur ? `开通${cur.name} · ¥${cur.price}` : "开通会员"}
          </button>
        ) : (
          <div className="order-box">
            <div className="order-line">
              <span>订单号</span>
              <code>{order.no}</code>
            </div>
            <div className="order-line">
              <span>金额</span>
              <b>¥{order.amount}</b>
            </div>
            {paid ? (
              <p className="hint">已开通，感谢支持。回聊天页就能用了。</p>
            ) : (
              <>
                {pay.qr ? <img className="pay-qr" src={pay.qr} alt="收款码" /> : null}
                <p className="hint">{pay.text || "付款后，把订单号发给客服，收到就开通。"}</p>
                <button type="button" className="sheet-btn" disabled={busy} onClick={refreshPaid}>
                  {busy ? "查询中…" : "我已付款，刷新状态"}
                </button>
              </>
            )}
          </div>
        )}

        <div className="redeem-row">
          <input
            type="text"
            value={code}
            placeholder="有兑换码？粘贴到这里 5 秒解锁"
            autoComplete="off"
            spellCheck={false}
            onChange={(e) => setCode(e.target.value.toUpperCase())}
            onKeyDown={(e) => {
              if (e.key === "Enter") void doRedeem();
            }}
          />
          <button type="button" className="sheet-btn redeem-paste-btn" disabled={busy} onClick={() => void pasteRedeem()}>
            粘贴
          </button>
          <button type="button" className="sheet-btn primary" disabled={busy} onClick={doRedeem}>
            兑换
          </button>
        </div>

        {msg ? <p className="hint warn">{msg}</p> : null}

        <div className="member-guide">
          <strong>如何获取兑换码？</strong>
          <p>
            支持直接下单或通过官方微信 / 小红书 / 闲鱼获取高框架社交沟通教练兑换码，粘贴后 5 秒立即生效；所有本机记忆与聊天记录均保存在你自己的设备里。
          </p>
        </div>

        <p className="hint member-foot">免费版每天 {freeQuota} 次；会员到期后自动回到免费版，本机记忆和历史记录不会丢。</p>
      </div>
    </Sheet>
  );
}
