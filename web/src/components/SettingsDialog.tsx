import { useCallback, useEffect, useRef, useState } from "react";
import { lockScroll } from "./Sheet";
import {
  MBTI_LIST,
  ZODIAC_LIST,
  fetchMe,
  loadMe,
  pushMe,
  saveMe,
  type MeProfile,
  type MeTextKey,
  GOAL_OPTIONS as GOAL_OPTIONS_SRC,
} from "../core/me";
import type { Api } from "../api";
import type { Provider, ProvidersResponse } from "../types";
import { exportFeedback, feedbackStats } from "../feedback";
import { HOSTED_MODEL, hostedServer, isHostedRelay } from "../providercfg";
import { loadPrivacy, savePrivacy } from "../report";
// 静态导入：App / remote / localmode 早就静态引了 diagnostics，
// 这里再用 import() 拆不出独立 chunk，只会让 Vite 报一条恒定告警。
import { exportDiagnostics } from "../diagnostics";
import type { Theme } from "../storage";
import {
  AGENT_MODE_PRESETS,
  getDesktopBridgeApi,
  hasDesktopAgentBridge,
  loadDesktopAgentConfig,
  saveDesktopAgentConfig,
  type CliProviderId,
  type DesktopAgentConfig,
  type DetectedAgentsInfo,
} from "../agentBridge";

declare const __MRW_VERSION__: string | undefined;
const BUILD_VERSION = String(typeof __MRW_VERSION__ === "string" ? __MRW_VERSION__ : "").trim();

export interface LocalCfg {
  enabled: boolean;
  baseUrl: string;
  apiKey: string;
  model: string;
  temperature?: number;
  /** 可选：模型转发地址（自己的 Worker） */
  relayUrl?: string;
  /** 可选：转发服务邀请码 */
  relayToken?: string;
}

export interface SettingsDialogProps {
  api: Api;
  open: boolean;
  onClose: () => void;
  onChanged: () => void;
  /** 本地模式配置（判断在浏览器跑，模型直连） */
  localCfg?: LocalCfg;
  onLocalChange?: (cfg: LocalCfg) => void;
  /** 打开会员 / 充值面板 */
  onUpgrade?: () => void;
  /** 本站后端是否已经配好模型（配好就不用手填 Key） */
  serverReady?: boolean;
  /** 后端在线、能把判断算掉（引擎 Worker 没有 providers 字段，但它在算） */
  serverJudge?: boolean;
  /** 后端正在用的模型名，显示给用户看 */
  serverModel?: string;
  /** 浏览器里是否还有完整的离线内核：只有本地 / 自托管构建是 true。
   *  发布版是 false —— 判断和话术都在 Worker 上，界面不给「断网兜底」开关，
   *  也不列模型端点、不收 Key，避免用户以为勾上就能离线用。 */
  offlineCapable?: boolean;
  /** 档案改了就通知外面：App 里的 me 是另一份 state，不同步的话
   *  用户刚选的「目标/加没加微信」要刷新页面才会进提示词。 */
  onMeChange?: (me: MeProfile) => void;
  /** 外观主题（从顶栏收纳进设置「外观与引擎」Tab） */
  theme?: Theme;
  onThemeChange?: (t: Theme) => void;
}

interface Draft {
  id?: string;
  name: string;
  base_url: string;
  model: string;
  api_key: string;
}

const EMPTY: Draft = { name: "", base_url: "", model: "", api_key: "" };

/** 「我是谁」里的文本框。MBTI / 星座走下拉，单独放在后面。 */
const ME_INPUTS: { key: MeTextKey; label: string; ph: string }[] = [
  { key: "city", label: "城市", ph: "只写城市名，如 昆明" },
  { key: "school", label: "学校", ph: "可不填" },
  { key: "age", label: "年龄", ph: "如 20" },
  { key: "job", label: "正在做什么", ph: "如 大三学生" },
  { key: "sleep", label: "作息", ph: "如 通常一点睡" },
  { key: "hobbies", label: "爱好", ph: "如 摄影、做饭" },
  { key: "style", label: "说话风格", ph: "如 短句、少感叹号" },
  { key: "avoid", label: "不想提的话题", ph: "如 前任、工资" },
  { key: "cityNote", label: "其他补充", ph: "如 我在外地读书（可不填）" },
];


const MBTI_OPTIONS = [{ value: "", label: "MBTI（可不填）" }, ...MBTI_LIST.map((v) => ({ value: v, label: v }))];
const ZODIAC_OPTIONS = [{ value: "", label: "星座（可不填）" }, ...ZODIAC_LIST.map((v) => ({ value: v, label: `${v}座` }))];
/** 「我现在想…」：不填就不加任何目标类规则，免得人人都在被推着要微信。 */
const GOAL_OPTIONS = GOAL_OPTIONS_SRC.map((g) => ({ value: g.v, label: g.v ? g.label : "目标（可不填）" }));
const WECHAT_OPTIONS = [
  { value: "", label: "加微信了吗" },
  { value: "no", label: "还没加微信" },
  { value: "yes", label: "已经加了" },
];
const MET_OPTIONS = [
  { value: "", label: "见过面吗" },
  { value: "no", label: "还没见过" },
  { value: "yes", label: "见过面了" },
];

/**
 * 设置弹层里的下拉。
 *
 * 这里**不能**用 Radix 的 Select：设置是原生 `<dialog>`，它进的是浏览器 top layer，
 * dialog 之外的一切都被标成 inert。Radix 把菜单挂在 body 的 Portal 上 —— 既在
 * dialog 下面看不见，又拿不到焦点，点一下等于没反应（之前那个「幽灵下拉」也是同一
 * 根因的另一面）。
 *
 * 也不用原生 `<select>`：它的弹出层是系统画的，颜色/圆角/字号全跟不了主题。
 * 这里把列表**就地展开在字段下面**（不 Portal、不做绝对定位），跟着弹层一起滚，
 * 既不会被 top layer 压住，也不会被 `.dialog-form` 的 overflow 裁掉。
 */
function MePick({
  value,
  options,
  onChange,
  label,
  placeholder,
}: {
  value: string;
  options: { value: string; label: string }[];
  onChange: (v: string) => void;
  label: string;
  placeholder: string;
}) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const box = useRef<HTMLDivElement>(null);

  // 点到别处就收起来（只认这个字段自己的范围）
  useEffect(() => {
    if (!open) return;
    function onDown(e: PointerEvent) {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false);
    }
    document.addEventListener("pointerdown", onDown);
    return () => document.removeEventListener("pointerdown", onDown);
  }, [open]);

  const cur = options.findIndex((o) => o.value === value);
  const shown = cur > 0 ? options[cur].label : "";

  function openList() {
    setActive(cur >= 0 ? cur : 0);
    setOpen(true);
  }

  function onKey(e: React.KeyboardEvent<HTMLButtonElement>) {
    if (open) {
      if (e.key === "Escape") {
        // 只收列表，别把整个设置弹层关了
        e.preventDefault();
        e.stopPropagation();
        setOpen(false);
        return;
      }
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setActive((i) => Math.min(options.length - 1, i + 1));
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        setActive((i) => Math.max(0, i - 1));
        return;
      }
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        onChange(options[active].value);
        setOpen(false);
        return;
      }
      if (e.key === "Tab") setOpen(false);
      return;
    }
    if (e.key === "Enter" || e.key === " " || e.key === "ArrowDown") {
      e.preventDefault();
      openList();
    }
  }

  return (
    <div className="me-pick" ref={box}>
      <span className="me-label">{label}</span>
      <button
        type="button"
        className={"me-select" + (open ? " open" : "")}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={label}
        onClick={() => (open ? setOpen(false) : openList())}
        onKeyDown={onKey}
      >
        <span className={shown ? "val" : "ph"}>{shown || placeholder}</span>
        <svg className="me-caret" width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
          <path d="M2.6 4.6 6 8l3.4-3.4" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>

      {open && (
        <div className="me-list" role="listbox" aria-label={label}>
          {options.map((o, i) => (
            <div
              key={o.value || "none"}
              role="option"
              aria-selected={o.value === value}
              className={"me-opt" + (i === active ? " active" : "") + (o.value === value ? " sel" : "")}
              onMouseEnter={() => setActive(i)}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                onChange(o.value);
                setOpen(false);
              }}
            >
              <span>{o.label}</span>
              {o.value === value && (
                <svg className="me-tick" width="13" height="13" viewBox="0 0 13 13" aria-hidden="true">
                  <path d="M2.5 6.8 5.2 9.4 10.6 3.8" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function download(name: string, text: string) {
  const blob = new Blob([text], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const PRESETS: { label: string; base_url: string; model: string; hint: string }[] = [
  { label: "DeepSeek", base_url: "https://api.deepseek.com", model: "deepseek-chat", hint: "官方" },
  { label: "OpenRouter", base_url: "https://openrouter.ai/api/v1", model: "deepseek/deepseek-chat", hint: "聚合" },
  { label: "OpenCode Go", base_url: "https://opencode.ai/zen/go/v1", model: "deepseek-chat", hint: "订阅" },
  { label: "本地 vLLM", base_url: "http://127.0.0.1:8000/v1", model: "", hint: "自建" },
  { label: "LM Studio", base_url: "http://127.0.0.1:1234/v1", model: "", hint: "自建" },
];

export function SettingsDialog({
  api, open, onClose, onChanged, localCfg, onLocalChange, onUpgrade, onMeChange,
  serverReady = false, serverJudge = false, serverModel = "", offlineCapable = true,
  theme = "system", onThemeChange,
}: SettingsDialogProps) {
  const [tab, setTab] = useState<"me" | "engine">("me");
  const desktopBridgeAvailable = hasDesktopAgentBridge();
  const [agentCfg, setAgentCfg] = useState<DesktopAgentConfig>(() => loadDesktopAgentConfig());
  const [detectedAgents, setDetectedAgents] = useState<DetectedAgentsInfo | null>(null);
  const [agentBusy, setAgentBusy] = useState(false);
  const [agentStatus, setAgentStatus] = useState<string>("");
  const patchAgent = (patch: Partial<DesktopAgentConfig>) => {
    setAgentCfg((prev) => {
      const next = { ...prev, ...patch };
      saveDesktopAgentConfig(next);
      return next;
    });
  };
  const runDetectAgents = async () => {
    const bridge = getDesktopBridgeApi();
    if (!bridge?.detectAgents) return;
    setAgentBusy(true);
    setAgentStatus("正在探测本机 Agent CLI、Ollama 与桌面端…");
    try {
      const info = await bridge.detectAgents();
      setDetectedAgents(info);
      const cliHits = info.clis.filter((c) => c.available).map((c) => c.id);
      const bits: string[] = [];
      if (cliHits.length) bits.push(`CLI: ${cliHits.join("/")}`);
      if (info.ollama.running) bits.push(`Ollama (${info.ollama.models.length} 模型)`);
      if (info.lmStudio.running) bits.push(`LM Studio (${info.lmStudio.models.length} 模型)`);
      if (info.desktopApps.length) bits.push(`桌面端: ${info.desktopApps.map((a) => a.name).join(" / ")}`);
      setAgentStatus(bits.length ? `已检测到：${bits.join(" · ")}` : "未检测到运行中的本地 CLI/Ollama，可直接使用豆包 Ark API 或零风控剪贴板桥。");
      if (agentCfg.mode === "ollama" && !agentCfg.model && info.ollama.models[0]) {
        patchAgent({ model: info.ollama.models[0], baseUrl: info.ollama.baseUrl });
      }
    } catch (err) {
      setAgentStatus(err instanceof Error ? err.message : "探测失败");
    } finally {
      setAgentBusy(false);
    }
  };
  const runTestAgent = async () => {
    const bridge = getDesktopBridgeApi();
    if (!bridge?.testAgent) return;
    setAgentBusy(true);
    setAgentStatus("正在测试连通性…");
    try {
      const res = await bridge.testAgent(agentCfg);
      if (res.ok) {
        setAgentStatus(`连通成功（${res.latencyMs ?? 0}ms）${res.sample ? `：${res.sample}` : ""}`);
      } else {
        setAgentStatus(`测试失败：${res.error || "未知错误"}`);
      }
    } catch (err) {
      setAgentStatus(err instanceof Error ? err.message : "测试失败");
    } finally {
      setAgentBusy(false);
    }
  };
  const [local, setLocal] = useState<LocalCfg>(
    localCfg ?? { enabled: false, baseUrl: "", apiKey: "", model: "deepseek-chat" },
  );
  useEffect(() => {
    if (localCfg) setLocal(localCfg);
  }, [localCfg]);

  // 本地模式（浏览器自己算判断 + 自己调厂商）只在有内核的构建里存在。
  // 发布版没有内核，localOn 恒为 false，下面所有「本地模式」UI 都跟着消失。
  const localOn = offlineCapable && local.enabled;

  // 用我们服务端的 API（走我们的转发、没填自己的 Key）时，模型锁死一个：
  // 界面上不给选择，请求里也只带 HOSTED_MODEL，服务端还会再把 body.model 改写一遍。
  const hosted = (localOn || !offlineCapable) && hostedServer(local);

  // 还有一种最容易误会的状态：转发地址是我们的，但浏览器里还留着自己填的 Key。
  // 这时候走的是用户自己的厂商（BYOK），模型当然能选 —— 但用户以为「我在用站里的模型」。
  // 与其让他猜，不如把模式写在脸上，再给一个一键切回来的按钮。
  const ownKey = !!(local.apiKey || "").trim();
  const ourRelay = isHostedRelay(local.relayUrl);
  const byokOnOurRelay = localOn && ourRelay && ownKey;
  const modeText = hosted
    ? `站里的模型 · ${HOSTED_MODEL}`
    : byokOnOurRelay
      ? "你自己的 Key · 模型你自己选"
      : localOn
        ? "还没配好：地址和 Key 都空着"
        : "本站服务器";

  // 每次打开设置，刷新一次转发额度
  useEffect(() => {
    if (open) refreshQuota();
    if (open) void feedbackStats().then(setFb);
  }, [open]);

  function patchLocal(p: Partial<LocalCfg>) {
    const next = { ...local, ...p };
    setLocal(next);
    onLocalChange?.(next);
  }

  // ---- 从端点拉模型列表 ----
  //
  // 为什么要试两个地址：用户填的可能是 https://api.deepseek.com（OpenAI 官方
  // 那种要补 /v1），也可能已经填到 https://x/v1。两个都试一遍，命中即用。
  const [modelList, setModelList] = useState<string[] | null>(null);
  const [modelLoading, setModelLoading] = useState(false);
  const [modelErr, setModelErr] = useState("");
  // 转发服务的当日用量（只在配了转发地址时显示）
  const [quota, setQuota] = useState<{ used: number; limit: number } | null>(null);
  const [fb, setFb] = useState<{ total: number; up: number; down: number } | null>(null);
  // 允许把原话当匿名样本发给服务端（默认关；关着只报判断结论，不报原文）
  const [samples, setSamples] = useState(() => loadPrivacy().samples);

  /** 打开设置时把转发服务的当日用量读出来：先显示缓存，再问一次服务端 */
  const refreshQuota = () => {
    try {
      const raw = localStorage.getItem("mrw_quota");
      if (raw) {
        const q = JSON.parse(raw) as { used: number; limit: number };
        setQuota({ used: q.used, limit: q.limit });
      }
    } catch {
      /* 读不到就不显示 */
    }

    // 缓存是上次生成时按响应头写下的旧值（后台改了次数它不会自己变），
    // 所以有账号码就再问一次服务端，把真实额度盖上去。
    const token = (localCfg?.relayToken || "").trim();
    if (!token) return;
    const base = (localCfg?.relayUrl || "").replace(/\/api\/relay\/?$/, "");
    if (!base) return;
    void fetch(`${base}/api/me`, { headers: { "x-banju-token": token } })
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { quota_daily?: number; used?: number } | null) => {
        if (!d || !Number.isFinite(Number(d.quota_daily))) return;
        const next = { used: Number(d.used) || 0, limit: Number(d.quota_daily) || 0 };
        setQuota(next);
        try {
          localStorage.setItem("mrw_quota", JSON.stringify({ ...next, at: Date.now() }));
        } catch {
          /* 存不下就只影响下次打开时的初值 */
        }
      })
      .catch(() => {
        /* 拉不到就继续显示缓存 */
      });
  };
  const [pickerOpen, setPickerOpen] = useState(false);
  const [modelQuery, setModelQuery] = useState("");
  const [manualModel, setManualModel] = useState(false);

  const pullModels = useCallback(async () => {
    const base = (local.baseUrl || "").trim().replace(/\/+$/, "");
    const key = (local.apiKey || "").trim();
    if (!base) {
      setModelErr("先填地址，例如 https://api.deepseek.com");
      return;
    }
    setModelLoading(true);
    setModelErr("");
    setModelList(null);

    const urls = [/\/v1$/.test(base) ? `${base}/models` : `${base}/v1/models`,
                  `${base}/models`];
    let lastErr = "";
    for (const url of urls) {
      try {
        const res = await fetch(url, {
          headers: key ? { Authorization: `Bearer ${key}` } : {},
        });
        if (!res.ok) {
          lastErr = res.status === 401 ? "Key 不对（401）" : `HTTP ${res.status}`;
          continue;
        }
        const json = (await res.json()) as {
          data?: { id?: string }[];
          models?: { id?: string; name?: string }[];
        };
        const ids = (json.data ?? json.models ?? [])
          .map((m) => (m as { id?: string; name?: string }).id ??
                      (m as { name?: string }).name ??
                      "")
          .filter((s): s is string => Boolean(s));
        if (ids.length) {
          setModelList(ids);
          setPickerOpen(true);
          setModelLoading(false);
          return;
        }
        lastErr = "端点没返回模型名";
      } catch {
        // 跨域 / 断网都走这里：浏览器只会给一句 Failed to fetch
        lastErr = "拿不到列表（可能是端点不允许跨域，或者网络不通）";
      }
    }
    setModelErr(lastErr || "拿不到模型列表");
    setModelLoading(false);
  }, [local.baseUrl, local.apiKey]);

  // 地址或 Key 变了，旧的列表就不可信了
  useEffect(() => {
    setModelList(null);
    setModelErr("");
    setPickerOpen(false);
  }, [local.baseUrl, local.apiKey]);
  const ref = { current: null as HTMLDialogElement | null };
  const [data, setData] = useState<ProvidersResponse | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [vision, setVision] = useState(false);
  const [models, setModels] = useState<string[]>([]);
  const [listing, setListing] = useState(false);
  /** 模型列表是否展开（不用 Radix：原生 dialog 在 top-layer，Portal 会被压在下面） */
  const [listOpen, setListOpen] = useState(false);
  const [manual, setManual] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const pushTimer = useRef<number | null>(null);
  const pushSoon = (next: MeProfile) => {
    if (pushTimer.current) window.clearTimeout(pushTimer.current);
    pushTimer.current = window.setTimeout(() => {
      void pushMe(next);
    }, 400);
  };
  const [me, setMe] = useState<MeProfile>(() => loadMe());
  useEffect(() => {
    if (open) setMe(loadMe());
  }, [open]);
  /** 改一项：本地先存、再防抖推给 bot 服务（bot 不在就只留本地）。 */
  const setMeField = (k: MeTextKey) => (v: string) => {
    const next = { ...me, [k]: v };
    setMe(next);
    saveMe(next);
    pushSoon(next);
    onMeChange?.(next);
  };
  /** 目标 / 加没加微信 / 见没见过：枚举字段，存空串等于没填。 */
  const setMeEnum = (k: "goal" | "wechat" | "met") => (v: string) => {
    const next: MeProfile = { ...me, [k]: v } as MeProfile;
    if (!v) delete (next as Record<string, unknown>)[k];
    setMe(next);
    saveMe(next);
    pushSoon(next);
    onMeChange?.(next);
  };
  useEffect(() => {
    void fetchMe().then((m) => {
      if (m) {
        setMe(m);
        onMeChange?.(m);
      }
    });
  }, []);

  const [tested, setTested] = useState<Record<string, string>>({});
  /** 拉列表要用最新的 draft，但不要在每次敲字时重建回调 */
  const draftRef = useRef<Draft | null>(null);
  useEffect(() => {
    draftRef.current = draft;
  }, [draft]);

  const load = useCallback(async () => {
    if (!offlineCapable && serverJudge && !serverReady) {
      // 线上 Cloudflare Worker 引擎不提供 Python 时代的 /api/providers 列表，跳过避免无意义 404
      return;
    }
    try {
      setData(await api.providers());
    } catch (e) {
      setMsg(e instanceof Error ? e.message : String(e));
    }
  }, [api, offlineCapable, serverJudge, serverReady]);

  useEffect(() => {
    const el = document.getElementById("settings-dialog") as HTMLDialogElement | null;
    if (!el) return;
    if (open && !el.open) {
      el.showModal();
      void load();
    }
    if (!open && el.open) el.close();
    // 原生 dialog 不锁背景滚动：iOS 上手指照样能推着页面跑
    return lockScroll(open);
  }, [open, load]);

  function edit(p: Provider) {
    setDraft({ id: p.id, name: p.name, base_url: p.base_url, model: p.model, api_key: "" });
    setVision(p.vision);
    setModels([]);
    setListOpen(false);
    setManual(false);
    setModelQuery("");
    setMsg(null);
  }

  /**
   * 从端点拉模型列表。
   * silent=true 是自动拉：不弹提示、失败也不留红字（用户还在填 Key）。
   */
  const fetchModels = useCallback(async (silent = false) => {
    const d = draftRef.current;
    if (!d) return;
    const base = (d.base_url || "").trim().replace(/\/+$/, "");
    if (!base) {
      if (!silent) setMsg("先填接口地址，例如 https://api.example.com/v1");
      return;
    }
    // 新建时必须有 Key；编辑已有供应商时后端会用存着的那个
    if (!d.api_key && !d.id) {
      if (!silent) setMsg("先填 Key，才能拉它的模型列表");
      return;
    }
    setListing(true);
    if (!silent) setMsg(null);
    try {
      const r = await api.providerModels({
        id: d.id,
        base_url: base,
        api_key: d.api_key || undefined,
      });
      const ids = r.models.map((m) => m.id);
      setModels(ids);
      setDraft((prev) =>
        prev && r.count === 1 ? { ...prev, model: ids[0] } : prev,
      );
      if (!silent) {
        setMsg(r.count ? `拉到 ${r.count} 个模型，选一个` : "端点没返回模型，手动填也行");
      }
    } catch (e) {
      setModels([]);
      if (!silent) setMsg(e instanceof Error ? e.message : "拉取失败");
    } finally {
      setListing(false);
    }
  }, [api]);

  // 地址/Key 一变就自动拉，不用点按钮。450ms 防抖，避免边敲边打端点。
  useEffect(() => {
    if (!draft) {
      setModels([]);
      return;
    }
    if (!(draft.base_url || "").trim()) {
      setModels([]);
      return;
    }
    if (!draft.api_key && !draft.id) return;
    const t = window.setTimeout(() => void fetchModels(true), 450);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draft?.base_url, draft?.api_key, draft?.id, fetchModels]);

  async function save() {
    if (!draft) return;
    setBusy(true);
    setMsg(null);
    try {
      const res = await api.saveProvider({
        id: draft.id,
        name: draft.name || draft.model || "自定义",
        base_url: draft.base_url,
        model: draft.model,
        api_key: draft.api_key || undefined,
        vision,
      });
      setData(res);
      setDraft(null);
      setMsg("已保存");
      onChanged();
      // 存完顺手问一句：端点认不认这个模型名、回包里自报的是不是它
      if (res.id) void test(res.id);
    } catch (e) {
      setMsg(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function use(id: string) {
    setBusy(true);
    try {
      setData(await api.useProvider(id));
      setMsg("已切换，正在确认它真的在答…");
      onChanged();
    } catch (e) {
      setMsg(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
    // 切完立刻实测一次：端点回包自报的 model 才是「真的路由到它」的证据
    void test(id);
  }

  async function test(id: string) {
    setBusy(true);
    setTested((t) => ({ ...t, [id]: "正在问它一句话…" }));
    try {
      const r = await api.testProvider(id);
      if (!r.ok) {
        setTested((t) => ({ ...t, [id]: `失败：${r.error || "未知"}` }));
        return;
      }
      const want = r.requested || "所选模型";
      const got = r.served || "";
      const route =
        got && r.requested && got !== r.requested
          ? `⚠ 请求的是 ${want}，实际返回 ${got}`
          : `路由确认：${got || want}`;
      const sample = (r.sample || "").replace(/\s+/g, " ").slice(0, 14);
      setTested((t) => ({
        ...t,
        [id]: `${route} · ${r.ms}ms${sample ? ` · 回「${sample}」` : ""}`,
      }));
    } catch (e) {
      setTested((t) => ({ ...t, [id]: e instanceof Error ? e.message : "失败" }));
    } finally {
      setBusy(false);
    }
  }

  async function remove(id: string) {
    setBusy(true);
    try {
      setData(await api.deleteProvider(id));
      setMsg("已删除");
      onChanged();
    } catch (e) {
      setMsg(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <dialog
      id="settings-dialog"
      className="dialog wide"
      aria-label="设置"
      ref={(el) => {
        ref.current = el;
      }}
      onClose={onClose}
    >
      <div className="dialog-form">
        {/* 右上角 ×：和账号弹层同一套按钮，点它直接收起 */}
        <button
          type="button"
          className="sheet-close"
          aria-label="关闭"
          title="关闭"
          onClick={onClose}
        >
          ✕
        </button>
        <div className="settings-head">
          <h2>设置</h2>
        </div>

        <div className="settings-tabs" role="tablist" aria-label="设置分类">
          <button
            type="button"
            role="tab"
            aria-selected={tab === "me"}
            className={"settings-tab" + (tab === "me" ? " on" : "")}
            onClick={() => setTab("me")}
          >
            我的资料
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "engine"}
            className={"settings-tab" + (tab === "engine" ? " on" : "")}
            onClick={() => setTab("engine")}
          >
            外观与引擎
          </button>
        </div>

        {tab === "me" ? (
        <div className="field me-field">
          <span className="label">
            我是谁（生成时按这个说，别编）
            <span className="hint-inline">只填你愿意让她知道的</span>
          </span>
          <div className="me-grid">
            {ME_INPUTS.map((f) => (
              <label className="me-input" key={f.key}>
                <span className="me-label">{f.label}</span>
                <input
                  value={me[f.key] ?? ""}
                  placeholder={f.ph}
                  aria-label={f.label}
                  onChange={(e) => setMeField(f.key)(e.target.value)}
                />
              </label>
            ))}
            <MePick
              value={(me.mbti ?? "").toUpperCase()}
              options={MBTI_OPTIONS}
              onChange={setMeField("mbti")}
              label="MBTI"
              placeholder="MBTI（可不填）"
            />
            <MePick
              value={me.zodiac ?? ""}
              options={ZODIAC_OPTIONS}
              onChange={setMeField("zodiac")}
              label="星座"
              placeholder="星座（可不填）"
            />
            {/* 目标 + 关系进度：这几项决定「该不该推见面 / 要不要微信」的规则出不出，
                不填就一条都不出现（以前是把某个人的目标写死在提示词里）。 */}
            <MePick
              value={me.goal ?? ""}
              options={GOAL_OPTIONS}
              onChange={(v) => setMeEnum("goal")(v)}
              label="目标"
              placeholder="目标（可不填）"
            />
            <MePick
              value={me.wechat ?? ""}
              options={WECHAT_OPTIONS}
              onChange={(v) => setMeEnum("wechat")(v)}
              label="加微信了吗"
              placeholder="加微信了吗"
            />
            <MePick
              value={me.met ?? ""}
              options={MET_OPTIONS}
              onChange={(v) => setMeEnum("met")(v)}
              label="见过面吗"
              placeholder="见过面吗"
            />
          </div>
        </div>
        ) : (
        <>
        {onThemeChange ? (
          <div className="field-row" style={{ marginBottom: 12 }}>
            <label>外观主题</label>
            <div className="theme-seg" role="radiogroup" aria-label="外观主题">
              {([
                { v: "light" as const, label: "浅色" },
                { v: "dark" as const, label: "深色" },
                { v: "system" as const, label: "跟随系统" },
              ]).map((opt) => (
                <button
                  key={opt.v}
                  type="button"
                  role="radio"
                  aria-checked={theme === opt.v}
                  className={theme === opt.v ? "on" : undefined}
                  onClick={() => onThemeChange(opt.v)}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>
        ) : null}

        <div className={"mode-card" + (hosted ? " on" : byokOnOurRelay ? " byok" : "")}>
          <span className="mode-label">当前引擎</span>
          <b>{desktopBridgeAvailable && agentCfg.enabled ? `桌面端通用 Agent 桥接 · ${AGENT_MODE_PRESETS.find((x) => x.mode === agentCfg.mode)?.label ?? agentCfg.mode}` : modeText}</b>
          {byokOnOurRelay ? (
            <button
              type="button"
              className="btn sm"
              onClick={() => {
                patchLocal({ apiKey: "", baseUrl: "", model: "" });
                setModelList(null);
                setModelErr("");
              }}
            >
              改用站里的模型
            </button>
          ) : null}
        </div>

        {desktopBridgeAvailable ? (
          <div className={"server-card" + (agentCfg.enabled ? " ready" : "")} style={{ flexDirection: "column", alignItems: "stretch", gap: 10 }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
              <div className="server-main">
                <b>桌面端 · 通用 Agent 旗舰桥接（Prompt OS v6.0）</b>
                <span>
                  半句云端负责 60 句记忆、L2 研判、3,091 RAG 与 Neon v6.0 编译包，执笔交给豆包旗舰 / Antigravity / Claude / Codex / 本机 Ollama。
                </span>
              </div>
              <label className="row-check" style={{ margin: 0, flexShrink: 0 }}>
                <input
                  type="checkbox"
                  checked={agentCfg.enabled}
                  onChange={(e) => patchAgent({ enabled: e.target.checked })}
                />
                <span>{agentCfg.enabled ? "已接管" : "启用"}</span>
              </label>
            </div>

            {agentCfg.enabled ? (
              <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                <div className="provider-presets">
                  {AGENT_MODE_PRESETS.map((p) => (
                    <button
                      key={p.mode}
                      type="button"
                      className={"preset-chip" + (agentCfg.mode === p.mode ? " on" : "")}
                      onClick={() =>
                        patchAgent({
                          mode: p.mode,
                          ...(p.defaultBaseUrl ? { baseUrl: p.defaultBaseUrl } : {}),
                        })
                      }
                    >
                      {p.label}
                    </button>
                  ))}
                </div>
                <p className="hint" style={{ margin: 0 }}>
                  {AGENT_MODE_PRESETS.find((p) => p.mode === agentCfg.mode)?.hint}
                </p>

                {agentCfg.mode === "cli" ? (
                  <>
                    <div className="provider-presets">
                      {(["agy", "claude", "codex", "gemini", "custom"] as CliProviderId[]).map((cid) => {
                        const hit = detectedAgents?.clis.find((c) => c.id === cid);
                        return (
                          <button
                            key={cid}
                            type="button"
                            className={"preset-chip" + (agentCfg.cliProvider === cid ? " on" : "")}
                            onClick={() => patchAgent({ cliProvider: cid })}
                          >
                            {cid.toUpperCase()}{hit ? (hit.available ? " ✓" : " (未装)") : ""}
                          </button>
                        );
                      })}
                    </div>
                    {agentCfg.cliProvider === "custom" ? (
                      <>
                        <div className="field-row">
                          <label>命令</label>
                          <input
                            value={agentCfg.cliCustomBin}
                            placeholder="例如 C:\path\to\agent.exe"
                            onChange={(e) => patchAgent({ cliCustomBin: e.target.value })}
                          />
                        </div>
                        <div className="field-row">
                          <label>参数</label>
                          <input
                            value={agentCfg.cliCustomArgs}
                            placeholder="例如 -p -"
                            onChange={(e) => patchAgent({ cliCustomArgs: e.target.value })}
                          />
                        </div>
                      </>
                    ) : (
                      <div className="field-row">
                        <label>模型（可选）</label>
                        <input
                          value={agentCfg.model}
                          placeholder="留空用 CLI 默认旗舰模型"
                          onChange={(e) => patchAgent({ model: e.target.value.trim() })}
                        />
                      </div>
                    )}
                  </>
                ) : null}

                {agentCfg.mode === "doubao_ark" || agentCfg.mode === "openai_compat" || agentCfg.mode === "ollama" ? (
                  <>
                    {agentCfg.mode === "openai_compat" ? (
                      <div className="provider-presets">
                        {[
                          { name: "DeepSeek 满血", url: "https://api.deepseek.com/v1", model: "deepseek-chat" },
                          { name: "Gemini OpenAI", url: "https://generativelanguage.googleapis.com/v1beta/openai", model: "gemini-2.5-pro" },
                          { name: "OpenRouter", url: "https://openrouter.ai/api/v1", model: "anthropic/claude-sonnet-4" },
                        ].map((x) => (
                          <button
                            key={x.name}
                            type="button"
                            className={"preset-chip" + (agentCfg.baseUrl === x.url ? " on" : "")}
                            onClick={() => patchAgent({ baseUrl: x.url, model: x.model })}
                          >
                            {x.name}
                          </button>
                        ))}
                      </div>
                    ) : null}
                    {agentCfg.mode === "ollama" && detectedAgents?.ollama.models.length ? (
                      <div className="provider-presets">
                        {detectedAgents.ollama.models.slice(0, 6).map((m) => (
                          <button
                            key={m}
                            type="button"
                            className={"preset-chip" + (agentCfg.model === m ? " on" : "")}
                            onClick={() => patchAgent({ model: m, baseUrl: detectedAgents.ollama.baseUrl })}
                          >
                            {m}
                          </button>
                        ))}
                      </div>
                    ) : null}
                    <div className="field-row">
                      <label>地址</label>
                      <input
                        value={agentCfg.baseUrl}
                        placeholder={agentCfg.mode === "doubao_ark" ? "https://ark.cn-beijing.volces.com/api/v3" : "http://127.0.0.1:11434/v1"}
                        onChange={(e) => patchAgent({ baseUrl: e.target.value.trim() })}
                      />
                    </div>
                    <div className="field-row">
                      <label>{agentCfg.mode === "doubao_ark" ? "接入点 / 模型" : "模型"}</label>
                      <input
                        value={agentCfg.model}
                        placeholder={agentCfg.mode === "doubao_ark" ? "doubao-seed-1-6-250615 或 ep-xxxx" : agentCfg.mode === "ollama" ? "banju-mikey 或 qwen3.5:9b" : "deepseek-chat"}
                        onChange={(e) => patchAgent({ model: e.target.value.trim() })}
                      />
                    </div>
                    {agentCfg.mode !== "ollama" ? (
                      <div className="field-row">
                        <label>API Key</label>
                        <input
                          type="password"
                          value={agentCfg.apiKey}
                          placeholder="仅存本机桌面端，不上传服务器"
                          onChange={(e) => patchAgent({ apiKey: e.target.value.trim() })}
                        />
                      </div>
                    ) : null}
                  </>
                ) : null}

                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 8 }}>
                  <label className="row-check" style={{ margin: 0 }}>
                    <input
                      type="checkbox"
                      checked={agentCfg.fallbackToCloud}
                      onChange={(e) => patchAgent({ fallbackToCloud: e.target.checked })}
                    />
                    <span>异常时自动退回半句云端 v6.0 兜底</span>
                  </label>
                  <div style={{ display: "flex", gap: 6 }}>
                    <button type="button" className="btn sm" disabled={agentBusy} onClick={() => void runDetectAgents()}>
                      一键检测本机
                    </button>
                    <button type="button" className="btn primary sm" disabled={agentBusy} onClick={() => void runTestAgent()}>
                      测试连通
                    </button>
                  </div>
                </div>
                {agentStatus ? <p className="hint" style={{ margin: 0 }}>{agentStatus}</p> : null}
              </div>
            ) : null}
          </div>
        ) : null}

        <div className={"server-card" + (serverReady ? " ready" : "")}>
          {serverReady ? (
            <>
              <div className="server-main">
                <b>本站已经配好模型</b>
                <span>
                  走服务器上的 {serverModel || "默认模型"}，你什么都不用填，也不要把 Key 存到浏览器里。
                </span>
              </div>
              {localOn ? (
                <button
                  type="button"
                  className="btn primary sm"
                  onClick={() => patchLocal({ enabled: false })}
                >
                  直接用本站模型
                </button>
              ) : (
                <span className="server-on">正在使用</span>
              )}
            </>
          ) : serverJudge ? (
            <div className="server-main">
              <b>本站后端在线</b>
              <span>
                判断、知识库检索都在服务器上算（引擎 Worker），话术按账号额度生成。
                {offlineCapable
                  ? "下面这些地址、Key、模型都不用填。"
                  : "这台设备不用存任何地址或 Key。"}
              </span>
              <span className="server-on">正在使用</span>
            </div>
          ) : offlineCapable ? (
            <div className="server-main">
              <b>这台是纯静态网页，没有本站后端</b>
              <span>
                要么打开下面的本地模式、用站里的模型或填自己的 Key（只存这台设备）；
                要么把服务端跑起来，让所有人都免填。
              </span>
              {/* 手机上的真实踩坑：把「本地模式」勾掉 → 判断去请求 /api/analyze，
                  静态托管只回 405，界面报「这个地址没有接口」。 */}
              {localOn ? null : (
                <button
                  type="button"
                  className="btn primary sm"
                  onClick={() => patchLocal({ enabled: true })}
                >
                  打开本地模式（推荐）
                </button>
              )}
            </div>
          ) : (
            <div className="server-main">
              <b>连不上本站服务器</b>
              <span>
                这个版本没有浏览器端内核：判断和写话术都要服务器算，连不上这一轮就用不了。
                刷新页面试试，或者等一会儿再发。
              </span>
            </div>
          )}
        </div>

        {/* 发布版没有离线内核：这个开关勾了也只会多一次往返，
            还会让话术绕开 /api/turn（按次扣额、慢三倍），所以直接不渲染。 */}
        {offlineCapable ? (
        <div className={"local-mode" + (localOn ? "" : " collapsed")}>
          <label className="row-check">
            <input
              type="checkbox"
              checked={local.enabled}
              onChange={(e) => patchLocal({ enabled: e.target.checked })}
            />
            <span>断网兜底（服务端不在时用浏览器判断）</span>
          </label>
          {local.enabled ? null : (
            <p className="hint local-note">
              不勾：判断只走服务端，断网或服务端故障时这一轮就用不了。
              勾上：优先问服务端，问不到才退回浏览器内核，判断照样出得来。
            </p>
          )}
          {hosted ? (
            <p className="hint hosted-note">
              用的就是我们服务端的模型：<strong>{HOSTED_MODEL}</strong>
              ，地址和 Key 都不用填，模型也不能换。想用自己的 Key 请在上面「Key」里填。
            </p>
          ) : (
            <>
              <div className="provider-presets">
                {[
                  { name: "DeepSeek", url: "https://api.deepseek.com" },
                  { name: "OpenCode Go", url: "https://opencode.ai/zen/go/v1" },
                  { name: "OpenRouter", url: "https://openrouter.ai/api/v1" },
                  { name: "LM Studio", url: "http://127.0.0.1:1234/v1" },
                ].map((p) => (
                  <button
                    key={p.name}
                    type="button"
                    className={"preset-chip" + (local.baseUrl === p.url ? " on" : "")}
                    onClick={() => patchLocal({ baseUrl: p.url })}
                  >
                    {p.name}
                  </button>
                ))}
              </div>
              <div className="field-row">
                <label>地址</label>
                <input
                  value={local.baseUrl}
                  placeholder="https://api.deepseek.com"
                  onChange={(e) => patchLocal({ baseUrl: e.target.value })}
                />
              </div>
              <div className="field-row">
                <label>Key</label>
                <input
                  type="password"
                  value={local.apiKey}
                  placeholder="sk-..."
                  onChange={(e) => patchLocal({ apiKey: e.target.value })}
                />
              </div>
            </>
          )}
          <div className="field-row">
            <label>转发</label>
            <input
              value={local.relayUrl ?? ""}
              placeholder="可选：https://banju-relay.xxx.workers.dev/api/relay"
              onChange={(e) => patchLocal({ relayUrl: e.target.value.trim() })}
              autoCapitalize="off"
              autoCorrect="off"
              spellCheck={false}
            />
          </div>

          {local.relayUrl ? (
            <>
              <div className="field-row">
                <label>账号码</label>
                <input
                  type="password"
                  value={local.relayToken ?? ""}
                  placeholder="选填：服务商给你的账号码（bj_ 开头）"
                  onChange={(e) => patchLocal({ relayToken: e.target.value.trim() })}
                />
              </div>
              <p className="hint">
                {fb && fb.total > 0 ? (
                  <>
                    判断反馈已记 {fb.total} 条（准 {fb.up} / 不准 {fb.down}）
                    {" · "}
                    <button
                      type="button"
                      className="linkish"
                      onClick={() => {
                        void exportFeedback().then((rows) => {
                          download(`banju-feedback-${Date.now()}.json`, JSON.stringify(rows, null, 2));
                        });
                      }}
                    >
                      导出
                    </button>
                    <br />
                  </>
                ) : null}
                {quota ? (
                  <>
                    今天已用 {quota.used} / {quota.limit} 次
                    {onUpgrade ? (
                      <>
                        {" · "}
                        <button
                          type="button"
                          className="linkish"
                          onClick={() => {
                            onClose();
                            onUpgrade();
                          }}
                        >
                          升级额度
                        </button>
                      </>
                    ) : null}
                  </>
                ) : (
                  "走转发时，模型请求由转发服务代发（跨域被拦的厂商靠它）"
                )}
              </p>

            </>
          ) : null}

          {hosted ? (
            <div className="field-row">
              <label>模型</label>
              <span className="hint hosted-model">
                <strong>{HOSTED_MODEL}</strong>（服务端固定，不能换）
              </span>
            </div>
          ) : (
            <>
          <div className="field-row">
            <label>模型</label>
            <button
              type="button"
              className={"pick-btn" + (local.model ? "" : " empty")}
              onClick={() => {
                if (modelList?.length) setPickerOpen((v) => !v);
                else void pullModels();
              }}
            >
              {local.model || "点这里选模型"}
              <span className="pick-hint">
                {modelList?.length ? "换一个" : "拉取列表"}
              </span>
            </button>
          </div>

          {modelErr ? (
            <p className="hint warn">
              {modelErr}。可以
              <button
                type="button"
                className="linkish"
                onClick={() => { setManualModel(true); setModelErr(""); }}
              >
                直接手填模型名
              </button>
              。
            </p>
          ) : null}

          {pickerOpen && modelList?.length ? (
            <div className="model-picker-wrap">
              {modelList.length > 8 ? (
                <input
                  className="model-search"
                  value={modelQuery}
                  onChange={(e) => setModelQuery(e.target.value)}
                  placeholder={`搜索 ${modelList.length} 个模型`}
                  autoCapitalize="off"
                  autoCorrect="off"
                  spellCheck={false}
                />
              ) : null}
            <div className="model-picker" role="listbox" aria-label="可选模型">
              {modelList
                .filter((m) => !modelQuery || m.toLowerCase().includes(modelQuery.toLowerCase()))
                .map((m) => (
                <button
                  key={m}
                  type="button"
                  role="option"
                  aria-selected={m === local.model}
                  className={"model-opt" + (m === local.model ? " on" : "")}
                  onClick={() => {
                    patchLocal({ model: m });
                    setPickerOpen(false);
                    // 列表收起后布局会上移，把「保存并关闭」滚回视野，
                    // 否则用户接着点会点到下面的模型预设
                    requestAnimationFrame(() => {
                      document.querySelector('.local-actions')
                        ?.scrollIntoView({ block: 'nearest' });
                    });
                  }}
                >
                  <span className="model-opt-name">{m}</span>
                  {m === local.model ? <span className="tick">✓</span> : null}
                </button>
              ))}
            </div>
            </div>
          ) : null}

          {manualModel || (!modelList && modelErr === "" && !modelLoading) ? null : null}
          {manualModel ? (
            <div className="field-row">
              <label>手填</label>
              <input
                value={local.model}
                placeholder="deepseek-chat"
                onChange={(e) => patchLocal({ model: e.target.value })}
              />
            </div>
          ) : null}
          <p className="hint">
            Key 只存在这台设备的 IndexedDB 里，不会上传；换设备要重新填。
          </p>
            </>
          )}
          {modelLoading ? <p className="hint">正在拉取模型…</p> : null}
          <div className="field-row">
            <label>诊断</label>
            <button
              type="button"
              className="mini"
              onClick={async () => {
                const text = await exportDiagnostics();
                await navigator.clipboard?.writeText(text).catch(() => undefined);
                window.prompt("诊断信息（已尝试复制到剪贴板）", text);
              }}
            >
              导出错误信息
            </button>
          </div>
        </div>
        ) : null}

        {/* 发布版的模型由服务端定：不列端点、不收 Key、也不给选 */}
        {offlineCapable ? (
        <>
        <div className={"settings-head" + (localOn ? " hide-when-local" : "")}>
          <h2>模型</h2>
          <p className="hint">
            判断走规则，不花模型；只有「怎么回」用模型。任何 OpenAI 兼容的端点都能加。
          </p>
        </div>

            <div className={"models" + (local.enabled ? " hide-when-local" : "")}>
              {(data?.items ?? []).map((p) => (
                <div className={"model-row" + (p.id === data?.active ? " on" : "")} key={p.id}>
                  <div className="model-main">
                    <div className="model-title">
                      <strong>{p.name}</strong>
                      {p.id === data?.active ? <span className="pill on">当前</span> : null}
                      {p.ready ? null : <span className="pill warn">缺 key</span>}
                      {p.vision ? <span className="pill">能看图</span> : null}
                    </div>
                    <div className="model-meta">
                      {p.model || "未填模型"} · {p.base_url || "未填地址"}
                    </div>
                    {tested[p.id] ? <div className="model-test">{tested[p.id]}</div> : null}
                  </div>
                  <div className="model-actions">
                    <button className="mini-btn" type="button" disabled={busy} onClick={() => void test(p.id)}>
                      测试
                    </button>
                    <button
                      className="mini-btn"
                      type="button"
                      disabled={busy}
                      onClick={() => void use(p.id)}
                    >
                      使用
                    </button>
                    <button className="mini-btn" type="button" onClick={() => edit(p)}>
                      编辑
                    </button>
                    {p.builtin ? null : (
                      <button
                        className="mini-btn danger"
                        type="button"
                        disabled={busy}
                        onClick={() => void remove(p.id)}
                      >
                        删除
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>

            {draft ? (
              <div className="model-form">
                <div className="field">
                  <span className="label">名字（随便起，用来区分）</span>
                  <input
                    value={draft.name}
                    placeholder="OpenCode 订阅"
                    onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                  />
                </div>
                <div className="field">
                  <span className="label">接口地址（OpenAI 兼容的 base_url）</span>
                  <input
                    value={draft.base_url}
                    placeholder="https://api.example.com/v1"
                    onChange={(e) => setDraft({ ...draft, base_url: e.target.value })}
                  />
                </div>
                <div className="field">
                  <span className="label">
                    模型
                    <button
                      className="link-btn"
                      type="button"
                      disabled={listing}
                      onClick={() => void fetchModels()}
                    >
                      {listing ? "拉取中…" : models.length ? "刷新列表" : "从端点拉取"}
                    </button>
                  </span>

                  {models.length > 0 ? (
                    <div className="model-picker-wrap">
                      <button
                        type="button"
                        className={"pick-btn" + (draft.model ? "" : " empty")}
                        onClick={() => setListOpen((v) => !v)}
                      >
                        {draft.model || `选一个（共 ${models.length} 个）`}
                        <span className="pick-hint">
                          {listOpen ? "收起" : `共 ${models.length} 个`}
                        </span>
                      </button>

                      {listOpen ? (
                        <>
                          <input
                            className="model-search"
                            value={modelQuery}
                            onChange={(e) => setModelQuery(e.target.value)}
                            placeholder={`搜索 ${models.length} 个模型`}
                            autoCapitalize="off"
                            autoCorrect="off"
                            spellCheck={false}
                          />
                          <div className="model-picker" role="listbox" aria-label="可选模型">
                            {models
                              .filter((m) => !modelQuery || m.toLowerCase().includes(modelQuery.toLowerCase()))
                              .map((m) => (
                                <button
                                  key={m}
                                  type="button"
                                  role="option"
                                  aria-selected={m === draft.model}
                                  className={"model-opt" + (m === draft.model ? " on" : "")}
                                  onClick={() => {
                                    setDraft({ ...draft, model: m });
                                    setListOpen(false);
                                    setModelQuery("");
                                  }}
                                >
                                  <span className="model-opt-name">{m}</span>
                                  {m === draft.model ? <span className="tick">✓</span> : null}
                                </button>
                              ))}
                          </div>
                        </>
                      ) : null}

                      {manual ? (
                        <input
                          value={draft.model}
                          placeholder="手动填模型名"
                          onChange={(e) => setDraft({ ...draft, model: e.target.value })}
                        />
                      ) : (
                        <button
                          type="button"
                          className="link-btn"
                          onClick={() => setManual(true)}
                        >
                          列表里没有？手动填
                        </button>
                      )}
                    </div>
                  ) : (
                    <input
                      value={draft.model}
                      placeholder={listing ? "正在拉取模型列表…" : "deepseek-chat"}
                      onChange={(e) => setDraft({ ...draft, model: e.target.value })}
                    />
                  )}
                  <p className="hint">
                    {models.length > 0
                      ? `已从端点拉到 ${models.length} 个模型，直接选；保存后会实测一次，确认真的走到它。`
                      : "填好地址和 Key 会自动拉列表，不用背模型名。"}
                  </p>
                </div>
                <div className="field">
                  <span className="label">
                    API Key{draft.id ? "（留空 = 不改）" : ""}
                  </span>
                  <input
                    type="password"
                    value={draft.api_key}
                    placeholder="sk-..."
                    onChange={(e) => setDraft({ ...draft, api_key: e.target.value })}
                  />
                </div>
                <label className="toggle check">
                  <input
                    type="checkbox"
                    checked={vision}
                    onChange={(e) => setVision(e.target.checked)}
                  />
                  这个模型能看图（用来识别聊天截图）
                </label>

            <div className="dialog-actions">
              <button className="btn ghost" type="button" onClick={() => setDraft(null)}>
                取消
              </button>
              <button className="btn primary" type="button" disabled={busy} onClick={() => void save()}>
                保存
              </button>
            </div>
          </div>
        ) : (
          <>
            <div className={"presets" + (local.enabled ? " hide-when-local" : "")}>
              {PRESETS.map((t) => (
                <button
                  key={t.label}
                  className="preset"
                  type="button"
                  onClick={() => {
                    setDraft({ name: t.label, base_url: t.base_url, model: t.model, api_key: "" });
                    setVision(/gpt-4|claude|gemini|vl|vision/i.test(t.model));
                  }}
                >
                  <strong>{t.label}</strong>
                  <span>{t.hint}</span>
                </button>
              ))}
              <button
                className="preset add"
                type="button"
                onClick={() => { setDraft({ ...EMPTY }); setVision(false); }}
              >
                <strong>＋ 自定义</strong>
                <span>任意兼容端点</span>
              </button>
            </div>
          </>
        )}

        {msg && !localOn ? <p className="hint">{msg}</p> : null}
        </>
        ) : null}

        {/* 反馈样本开关：不依赖「自带 Key / 服务端」哪条路，永远显示 */}
        <div className="settings-head">
          <h2>改进</h2>
          <p className="hint">
            「准 / 不准 / 复制 / 换个说法」会记一条到服务端，用来算准率和挑候选。
          </p>
        </div>
        <label className="row-check">
          <input
            type="checkbox"
            checked={samples}
            onChange={(e) => {
              const v = e.target.checked;
              setSamples(v);
              savePrivacy({ samples: v });
            }}
          />
          <span>允许用我的匿名样本改进判断（会把她的原话一起发到服务端）</span>
        </label>
        <p className="hint">
          不勾：只上报判断结论、候选话术、你点了哪条，服务端看不到你说过什么。
          勾上：原话和上下文一起存，用来调阈值和训练候选打分。
        </p>
        </>
        )}

        <div className="dialog-actions sticky">
          {localOn ? (
            <button
              className="btn pill primary"
              type="button"
              onClick={() => {
                onLocalChange?.(local);
                ref.current?.close();
                onClose();
              }}
            >
              保存并关闭
            </button>
          ) : null}
          <button className="btn pill" type="button" onClick={onClose}>
            关闭
          </button>
        </div>
        {/* 构建号：用户说「还是老样子」时，让他先看这一行。
            和服务端 /api/health 的 version 对不上，就是浏览器还拿着旧包。 */}
        <p className="hint build-stamp">构建 {BUILD_VERSION}</p>
      </div>
    </dialog>
  );
}
