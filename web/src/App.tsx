import { readCoachReply, coachStore } from "./coachStream";
import {
  getDesktopBridgeApi,
  subscribePendingClipboardTurn,
  type PendingClipboardTurn,
} from "./agentBridge";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ApiError, createApi } from "./api";
import { apiBase } from "./core/remote";
import { haptic, switchView } from "./ui";
import {
  EMPTY_MEMORY,
  copyText,
  deleteMemory,
  hasMemory,
  loadLocalConvs,
  loadMemory,
  loadTheme,
  loadToken,
  markSentStyleAngle,
  recordStyleReaction,
  renameMemory,
  saveLocalConvs,
  saveMemory,
  saveTheme,
  saveToken,
} from "./storage";
import type { AnalyzeResponse, Conversation, Health, PersonaView, RelationState, ScriptMeta, StageView, Turn, TurnResponse, TurnTone, User, UserMemItem, UserMemKind, WritingTask } from "./types";
import { relBlock } from "./core/relation";
import { classifyWeChatChat, wechatContact } from "./core/wechatFilter";
import { parseTurns } from "./core/chatlog";
import type { ocrLocal as OcrLocalFn } from "./core/ocrLocal";
import {
  deleteConvLocalVecs,
  hydrateLocalVec,
  localVecStats,
  makeVecId,
  renameConvLocalVecs,
  searchLocalVec,
  upsertLocalVecs,
  type LocalVecEntry,
} from "./core/localvec";
// 远程构建里它是 false：本地没有规则，话术只能由服务端写
import { RULES_LOCAL } from "./core/prompts";
import { Composer } from "./components/Composer";
import { LoginDialog } from "./components/LoginDialog";
import { AccountDialog } from "./components/AccountDialog";
import { MembershipDialog } from "./components/MembershipDialog";
import { ContactImportDialog, type ContactImportCommit } from "./components/ContactImportDialog";
import { type Account, authBase, loadAccount, refresh, saveAccount } from "./account";
import { ModelBanner } from "./components/ModelBanner";
import { SettingsDialog } from "./components/SettingsDialog";
import * as local from "./localstore";
import { installHandlers as installDiag, record as recordErr } from "./diagnostics";
import {
  HOSTED_MODEL,
  loadCfg,
  saveCfg, type LocalCfg as StoredProvider,
  hostedServer,
} from "./providercfg";
import { OFFLINE_CAPABLE } from "./buildflags";
import { InspectorDrawer, type InspectorTab } from "./components/InspectorDrawer";
import { ProcessTrace, type Phase } from "./components/ProcessTrace";
import { DynamicIsland } from "./components/DynamicIsland";
import { DrillView } from "./components/DrillView";
import { Sidebar } from "./components/Sidebar";
import { TopBar } from "./components/TopBar";
import { TurnCard } from "./components/TurnCard";
import { groupTurns } from "./grouping";
import { RelationStrip } from "./components/RelationStrip";
import { loadPrefs, savePrefs, type ModePrefs } from "./core/mode";
import { hasMe, loadMe, loadNowDoing, saveNowDoing, type MeProfile } from "./core/me";
import { MeOnboardingDialog } from "./components/MeOnboardingDialog";
import { SupportDialog } from "./components/SupportDialog";
import { chatContext, dropChat, importChat as rememberChat, loadChat, recordReceived, recordSent, renameChat, screenshotContext, screenshotTime, stripChatTs, type ChatMsg } from "./core/chatlog";
import { applyL2ProfilePatch, detectFacts, dropSeen, loadSeen, markSeen, mergeFacts, renameSeen } from "./core/autoprofile";
import { mergeDistillIntoMemory, requestDistillProfile, shouldAutoDistill } from "./core/studioClient";
import { dropFeedback, renameFeedback } from "./feedback";
import type { VisionMomentsResult } from "./vision";

const EXAMPLES = [
  { label: "疲惫时刻", text: "她说她有点累了想早点回去" },
  { label: "简短回应", text: "她回了个「嗯」就没下文了" },
  { label: "周末安排", text: "她说周末要和闺蜜出去玩" },
];

const NEW_CONV_BASE = "新对话";
const DAY_MS = 86_400_000;

const COACH_REFERENCE_LABELS = {
  decision: "套决策树", k: "条原则", pb: "条实战打法", pair: "组真实对答", case: "组实战案例",
} as const;

type CoachExchange = { question: string; answer: string };
type CoachAnswer = {
  used?: number;
  limit?: number;
  answer?: string;
  advice?: string;
  scripts?: { angle: string; text: string }[];
  next_step?: string;
  avoid?: string;
  refs?: { id: string }[];
  reference_summary?: { counts?: Partial<Record<keyof typeof COACH_REFERENCE_LABELS, number>>; tags?: string[] };
  error?: string;
};
type CoachCard = CoachAnswer & {
  question: string;
  contextCount: number;
  hasArchive: boolean;
  history: CoachExchange[];
  progress?: string;
  status?: string;
  her?: string;
  busy: boolean;
};

function nextName(taken: string[]): string {
  const used = new Set(taken);
  for (let i = 1; i < 999; i++) {
    const name = `${NEW_CONV_BASE} ${i}`;
    if (!used.has(name)) return name;
  }
  return `${NEW_CONV_BASE} ${Date.now()}`;
}

/**
 * 第一句话决定会话名。
 *
 * 主流聊天应用都这么做：空着的时候发一句，列表里立刻出现一条
 * 带内容的会话，而不是一个「新对话 1」。
 */
function autoConvName(text: string, taken: string[]): string {
  const clean = (text || "")
    .replace(/\s+/g, "")
    .replace(/[。．.，,、！!？?~～:：;；"'“”「」『』]/g, "")
    .slice(0, 12)
    .trim();
  const base = clean || NEW_CONV_BASE;
  const used = new Set(taken);
  if (!used.has(base)) return base;
  for (let i = 2; i < 999; i++) {
    const name = `${base} ${i}`;
    if (!used.has(name)) return name;
  }
  return `${base} ${Date.now()}`;
}

/** 把 /api/analyze 的结果压成一条 Turn。 */
/** 浏览器在线状态：offline 事件不是总会来（有的网络是假在线），
    所以判断前 App 还会再看一眼接口错误，这里只负责界面提示与按钮禁用。 */
function useOnline(): boolean {
  const [online, setOnline] = useState(() => (typeof navigator === "undefined" ? true : navigator.onLine));
  useEffect(() => {
    const up = () => setOnline(true);
    const down = () => setOnline(false);
    window.addEventListener("online", up);
    window.addEventListener("offline", down);
    return () => {
      window.removeEventListener("online", up);
      window.removeEventListener("offline", down);
    };
  }, []);
  return online;
}

function verdictOf(turn: Pick<Turn, "analysis" | "verdict" | "insight">, semantic = false) {
  if (turn.verdict) return turn.verdict;
  const analysis = turn.analysis;
  if (!semantic && analysis?.stage?.calibrated_by !== "l2") return;
  if (typeof analysis?.reply?.should !== "boolean") return;
  return {
    ...analysis.reply,
    should: analysis.reply.should,
    temp: analysis.temp ?? undefined,
    attract: analysis.attract ?? undefined,
    stage: analysis.stage?.stage,
    tension: analysis.tension ?? undefined,
    fast_track: analysis.fast_track ?? undefined,
    subtext: turn.insight?.subtext,
    move: turn.insight?.move,
    if_warm: turn.insight?.if_warm,
    if_cold: turn.insight?.if_cold,
  };
}

function toTurn(her: string, data: AnalyzeResponse): Turn {
  return {
    her,
    ts: Date.now() / 1000,
    blocks: data.blocks,
    arbiter: data.arbiter,
    verdict: verdictOf(data, data.arbiter === "l2_semantic"),
    analysis: {
      type: data.analysis?.type,
      temp: data.analysis?.temp,
      attract: data.analysis?.attract,
      stop_contact: data.analysis?.stop_contact,
      tension: data.analysis?.tension,
      fast_track: data.analysis?.fast_track,
      reply: data.analysis?.reply,
      gate: data.analysis?.gate,
      mentor_ids: data.analysis?.mentor_ids,
      persona: data.analysis?.persona,
      stage: data.analysis?.stage,
    },
    // 3.44.7 起话术由服务端写：/api/analyze 直接把三条带回来，
    // 客户端不再自己拼提示词、不再自己过闸门。
    generation: data.scripts?.length
      ? {
          provider: data.provider || data.generation?.provider || "服务端",
          scripts: data.scripts,
          methods: data.methods ?? ["服务端"],
          error: null,
        }
      : data.generation
        ? {
            provider: data.generation.provider,
            scripts: data.generation.scripts,
            error: data.generation.error,
          }
        : data.gen_error
          ? { provider: "服务端", scripts: [], error: data.gen_error, rejected: null }
          : undefined,
    // 洞察单独存一份：判断回来就落地，不依赖后面话术生成成功与否
    insight: (data.insight as Turn["insight"]) ?? null,
    elapsed_ms: data.elapsed_ms,
  };
}

export default function App() {
  const [token, setToken] = useState(loadToken);
  const [user, setUser] = useState<User | null>(null);
  const [health, setHealth] = useState<Health | null>(null);
  const [turns, setTurns] = useState<Turn[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // 过程动画的阶段：只有真的在跑才有值
  const [phase, setPhase] = useState<Phase | null>(null);
  const [startedAt, setStartedAt] = useState(0);
  // 阶段是先"读"、再"挑"、最后"写"。服务端的流式事件常常直接给"写"，
  // 中间那一格会被吃掉，所以这里不问服务端：只要还没走过"挑"，就先亮出来，
  // 停够 420ms 再切换。节奏由前端保证，慢网快网都一样。
  const PICK_HOLD = 420;
  const END_HOLD = 700;
  const phaseMark = useRef<{ p: Phase | null; t: number }>({ p: null, t: 0 });
  const writeTimer = useRef(0);
  const endTimer = useRef(0);
  const markPhase = useCallback((p: Phase | null) => {
    const clear = () => {
      if (writeTimer.current) window.clearTimeout(writeTimer.current);
      writeTimer.current = 0;
    };
    const goWriting = () => {
      clear();
      phaseMark.current = { p: "writing", t: Date.now() };
      setPhase("writing");
    };
    if (p === null) {
      clear();
      phaseMark.current = { p: null, t: 0 };
      setPhase(null);
      return;
    }
    // 新的一轮开始了：把上一轮还没落地的收尾清掉
    // （只在「读」这一步清，否则刚排好的收尾会被重复的 writing 回调取消，
    // 过程条会一直挂在屏幕上不消失）
    if (p === "reading" && endTimer.current) {
      window.clearTimeout(endTimer.current);
      endTimer.current = 0;
    }
    if (p === "writing") {
      const { p: prev, t } = phaseMark.current;
      if (prev === "writing") return;
      if (prev === "picking") {
        const rest = PICK_HOLD - (Date.now() - t);
        if (rest > 0) {
          clear();
          writeTimer.current = window.setTimeout(goWriting, rest);
          return;
        }
        goWriting();
        return;
      }
      // 还没走过"挑"：先把这一格亮出来，再进"写"
      clear();
      phaseMark.current = { p: "picking", t: Date.now() };
      setPhase("picking");
      writeTimer.current = window.setTimeout(goWriting, PICK_HOLD);
      return;
    }
    if (p === "picking") {
      const { p: prev } = phaseMark.current;
      if (prev === "picking" || prev === "writing") return;
    }
    clear();
    phaseMark.current = { p, t: Date.now() };
    setPhase(p);
  }, []);
  // 一轮结束：不要立刻把过程条抹掉，先让它停在「摆上来」再看 0.7s，
  // 否则话术一落地动画就消失，等于没播。
  const endPhase = useCallback(() => {
    if (endTimer.current) window.clearTimeout(endTimer.current);
    endTimer.current = window.setTimeout(() => {
      endTimer.current = 0;
      markPhase(null);
    }, END_HOLD);
  }, [markPhase]);
  // 兜底：不管走流式还是普通请求，只要这一轮的话术已经落地，就说明进到「写」
  // 这一步了。有些路径（服务端直接返回三条、不逐条推）不会触发 onDelta，
  // 光靠回调会漏掉这一格。
  useEffect(() => {
    if (phase !== "reading" && phase !== "picking") return;
    const last = turns[turns.length - 1];
    if (last?.generation?.scripts?.length) markPhase("writing");
  }, [turns, phase, markPhase]);
  const [conv, setConv] = useState(
    () => new URLSearchParams(window.location.search).get("conv") || "默认",
  );
  const [clueHint, setClueHint] = useState("");
  const [loginOpen, setLoginOpen] = useState(false);
  // 云端账号：登录后额度按账号算，账号码自动填进转发配置
  const [account, setAccount] = useState<Account | null>(() => loadAccount());
  const [accountOpen, setAccountOpen] = useState(false);
  const [memberOpen, setMemberOpen] = useState(false);
  const [contactImportOpen, setContactImportOpen] = useState(false);
  const [resetToken, setResetToken] = useState<string | null>(null);
  const [loginError, setLoginError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [theme, setTheme] = useState(loadTheme);
  const [settingsOpen, setSettingsOpen] = useState(false);
  // IndexedDB 是异步的：先把数据装进内存，否则首屏读到的都是空
  const [hydrated, setHydrated] = useState(false);
  // 右侧统一检查器抽屉（合并原教练、她的关系档案、长期记忆三个视图）
  const [inspectorTab, setInspectorTab] = useState<InspectorTab | null>(null);
  const [drillOpen, setDrillOpen] = useState(false);
  const [factCount, setFactCount] = useState(0);
  const [memTick, setMemTick] = useState(0);
  const [toneBusyTs, setToneBusyTs] = useState<number | null>(null);
  const [genBusyTs, setGenBusyTs] = useState<number | null>(null);
  // 模型配置。发布版（服务端引擎）里浏览器没有离线内核，所以哪怕旧版本在
  // localStorage 里留了 enabled:true，也一律按「用服务端」处理 —— 否则设置页
  // 会留着一个勾了也不起作用的「断网兜底」开关。
  const [localCfg, setLocalCfg] = useState<StoredProvider>(() => {
    const c = loadCfg();
    return OFFLINE_CAPABLE ? c : { ...c, enabled: false };
  });
  const relayToken = account?.code || localCfg.relayToken || undefined;
  const toastTimer = useRef<number | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const followLatest = useRef(true);
  // 断网判断只信浏览器事件：网页版断网还能打开（Service Worker 缓存了壳子），
  // 但判断和写话术都在服务端，所以要把「现在能做什么」说在明面上。
  const online = useOnline();
  // 长列表里往回翻之后，得有个「回到底部」的入口 —— 主流聊天应用都有
  const [showJump, setShowJump] = useState(false);
  useEffect(() => {
    followLatest.current = true;
    setShowJump(false);
  }, [conv]);
  const loadSeq = useRef(0);

  const [convs, setConvs] = useState<Conversation[]>([]);
  const [collapsed, setCollapsed] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [memoryNames, setMemoryNames] = useState<Set<string>>(new Set());

  // 流式过程中的那条：先出判断，再逐字长出来
  const [streaming, setStreaming] = useState<{
    her: string;
    verdict: string;
    reply: string;
  } | null>(null);

  const [memory, setMemory] = useState(EMPTY_MEMORY);
  const [seed, setSeed] = useState<{ text: string; nonce: number } | null>(null);
  const [relation, setRelation] = useState<RelationState | null>(null);
  // 她的性格短标签：从上下文判，判不出是「暂定」
  const [persona, setPersona] = useState<PersonaView | null>(null);
  const [stage, setStage] = useState<StageView | null>(null);
  const [modePrefs, setModePrefsState] = useState<ModePrefs>(() => loadPrefs());
  // 设置里改档案要立刻生效：留着 setMe，SettingsDialog 通过 onMeChange 回写。
  const [me, setMe] = useState<MeProfile>(() => loadMe());
  const [meOnboardingOpen, setMeOnboardingOpen] = useState(false);
  const [supportOpen, setSupportOpen] = useState(false);
  const autoUnlockTurnRef = useRef<{ conv: string; her: string; ts?: number } | null>(null);
  const [nowDoing, setNowDoing] = useState<string>(() => loadNowDoing());
  const handleNowDoingChange = useCallback((v: string) => {
    const cleanVal = v.slice(0, 18);
    setNowDoing(cleanVal);
    saveNowDoing(cleanVal);
  }, []);
  const meWithNow = useMemo<MeProfile>(
    () => (nowDoing.trim() ? { ...me, nowDoing: nowDoing.trim() } : me),
    [me, nowDoing],
  );
  const setModePrefs = (next: ModePrefs) => {
    setModePrefsState(next);
    savePrefs(next);
  };
  const [lastArgs, setLastArgs] = useState<{ conv: string; text: string; context: string[]; draft?: string; replay?: Turn; round: string } | null>(null);
  // 问教练：A（输入框判/问切换）+ B（卡片追问）共用的状态
  const [askBusy, setAskBusy] = useState(false);
  const [aggressiveMode, setAggressiveMode] = useState<boolean>(() => {
    try {
      return localStorage.getItem("mrw_aggressive_v1") === "1";
    } catch {
      return false;
    }
  });
  const toggleAggressiveMode = useCallback(() => {
    setAggressiveMode((prev) => {
      const next = !prev;
      try {
        localStorage.setItem("mrw_aggressive_v1", next ? "1" : "0");
      } catch {
        /* ignore */
      }
      return next;
    });
  }, []);
  const [pendingSent, setPendingSent] = useState<{ conv: string; text: string; her?: string; ids?: string[] } | null>(null);
  const [chatRevision, setChatRevision] = useState(0);
  const [clock, setClock] = useState(Date.now);
  const [writingTask, setWritingTask] = useState<{
    conv: string; kind: WritingTask; draft?: string; result?: TurnResponse; busy: boolean; error?: string;
  } | null>(null);

  useEffect(() => {
    const update = () => setClock(Date.now());
    const timer = window.setInterval(update, 30_000);
    window.addEventListener("focus", update);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", update);
    };
  }, []);
  const [askRefs, setAskRefs] = useState<string | null>(null);
  const [pendingClipboardAgent, setPendingClipboardAgent] = useState<PendingClipboardTurn | null>(null);
  useEffect(() => subscribePendingClipboardTurn(setPendingClipboardAgent), []);
  const coachHistory = useRef(new Map<string, CoachExchange[]>());
  const activeAsk = useRef<{ conv: string } | null>(null);
  const [coachCards, setCoachCards] = useState(() => new Map<string, CoachCard>());
  const savedCoach = useMemo(() => coachStore<CoachCard>(account?.email), [account?.email]);
  useLayoutEffect(() => {
    if (activeAsk.current) activeAsk.current.conv = "";
    const cards = savedCoach.load();
    coachHistory.current.clear();
    for (const [name, card] of cards) {
      const latest = { question: card.question, answer: card.answer! };
      coachHistory.current.set(name, [...card.history, latest].slice(-6));
    }
    setCoachCards(cards);
    setAskRefs(null);
  }, [savedCoach]);
  const coach = coachCards.get(conv);
  const coachAdvice = coach?.advice || (coach?.scripts?.length || coach?.next_step || coach?.avoid ? "" : coach?.answer);
  const coachCounts = coach?.reference_summary?.counts;
  const coachReferences = coachCounts
    ? (Object.keys(COACH_REFERENCE_LABELS) as (keyof typeof COACH_REFERENCE_LABELS)[])
        .flatMap((key) => coachCounts[key] ? [String(coachCounts[key]) + " " + COACH_REFERENCE_LABELS[key]] : [])
    : coach?.refs?.length ? [String(coach.refs.length) + " 条参考"] : [];
  const dismissCoach = (name: string, reset = false) => {
    savedCoach.save(name);
    if (reset) {
      coachHistory.current.delete(name);
      setAskRefs(null);
      showToast("已清空教练追问");
    }
    setCoachCards((cards) => {
      const next = new Map(cards);
      next.delete(name);
      return next;
    });
  };

  const api = useMemo(
    () =>
      createApi(() => token, {
        onUnauthorized: () => {
          setUser(null);
          setToken("");
          saveToken("");
        },
      }),
    [token],
  );

  const showToast = useCallback((message: string) => {
    setToast(message);
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 2200);
  }, []);


  // 主题：html[data-theme] 由 CSS 变量接管
  // 「跟随系统」也解析成明确的 light/dark：CSS 里就不用再为 system 写一遍媒体查询，
  // 顺带把 color-scheme 一起设上（原生控件、滚动条、输入框光标才会跟着变）。
  useEffect(() => {
    const root = document.documentElement;
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const apply = () => {
      const resolved = theme === "system" ? (mq.matches ? "dark" : "light") : theme;
      root.setAttribute("data-theme", resolved);
      root.style.colorScheme = resolved;
      const meta = document.querySelector('meta[name="theme-color"]');
      if (meta) meta.setAttribute("content", resolved === "dark" ? "#000000" : "#f5f5f7");
    };
    apply();
    saveTheme(theme);
    if (theme !== "system") return;
    mq.addEventListener("change", apply);
    return () => mq.removeEventListener("change", apply);
  }, [theme]);

  useEffect(() => {
    installDiag();               // 全局错误捕获：崩了至少留痕
    void (async () => {
      try {
        await local.hydrate();
        void hydrateLocalVec();
      } catch (e) {
        void recordErr("storage", e, "hydrate");
      }
      setHydrated(true);
    })();
  }, []);

  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const h = await api.health();
        if (alive) setHealth(h);
      } catch {
        /* 状态徽标不是关键路径 */
      }
      if (RULES_LOCAL) {
        try {
          const me = await api.me();
          if (alive) setUser(me.user);
        } catch {
          /* 未登录时保持空 */
        }
      }
    })();
    return () => {
      alive = false;
    };
  }, [api]);

  // 第一次访问：如果这台机器上有配好模型的后端，就别让用户再填 Key。
  // 只探一次（mrw_mode_probed），之后尊重用户在设置里的选择。
  useEffect(() => {
    if (!health) return;
    try {
      if (localStorage.getItem("mrw_mode_probed")) return;
      localStorage.setItem("mrw_mode_probed", "1");
    } catch {
      return;
    }
    const real = (health.providers ?? []).some((p) => p && p !== "stub");
    if (!real) return;
    const cur = loadCfg();
    if (!cur.enabled) return;
    const next = { ...cur, enabled: false };
    setLocalCfg(next);
    saveCfg(next);
  }, [health]);

  const refreshConvs = useCallback(
    async (keepLocal = loadLocalConvs()) => {
      let server: Conversation[] = [];
      if (RULES_LOCAL && !localCfg.enabled) {
        // 仅本地后端（Python/自部署）有 /api/conversations；线上 Cloudflare Worker 不存会话，直接读本地即可
        try {
          const d = await api.conversations();
          server = d?.items ?? [];
        } catch {
          server = [];
        }
      }
      const names = new Set(server.map((c) => c.name));
      const uniqueLocal = Array.from(new Set(keepLocal.filter((n) => typeof n === "string" && n.trim())));
      const pending: Conversation[] = uniqueLocal
        .filter((n) => !names.has(n))
        .map((n) => ({ id: -1, name: n, created: 0, seen: 0 }));
      const merged = [...pending, ...server];
      setConvs(merged);
      setMemoryNames(new Set(merged.filter((c) => hasMemory(c.name)).map((c) => c.name)));
      return merged;
    },
    [api, localCfg.enabled],
  );

  useEffect(() => {
    // 必须等本地数据装进内存：会话名现在和聊天记录一起存在 IndexedDB 里，
    // 早跑一步就会读到空列表，界面显示「还没有对话」。
    if (!hydrated) return;
    let alive = true;
    void (async () => {
      const merged = await refreshConvs();
      if (!alive) return;
      const params = new URLSearchParams(window.location.search);
      const want = params.get("conv");
      if (want && merged.some((c) => c.name === want)) setConv(want);
      else if (merged.length) setConv(merged[0].name);
    })();
    return () => {
      alive = false;
    };
  }, [api, refreshConvs, hydrated]);

  /**
   * 切会话：把这一段的回合从服务端读回来。
   *
   * 之前只清了状态没读回结果，所以「切回来记录消失」——这条 effect 就是那个修复。
   */
  const loadTurns = useCallback(
    async (name: string) => {
      // 切会话时会连发几个请求（默认 → 目标）。慢的那个后到，
      // 会把新的内容盖回旧的 —— 表现就是「切回来记录又没了」。
      // 用序号保证只有最后一次的结果生效。
      const seq = ++loadSeq.current;
      setError(null);
      setStreaming(null);
      // 服务端不存对话：记录从浏览器本地读
      const rows = local.loadTurns(name);
      if (seq !== loadSeq.current) return;
      setTurns(rows);
      setRelation(null);
      // 切回来时把上次算出的画像接上，别让状态条空着
      const lastPersona = [...rows].reverse()
        .map((r) => r.analysis?.persona)
        .find((p) => p) ?? null;
      setPersona(lastPersona);
      const lastStage = [...rows].reverse()
        .map((r) => r.analysis?.stage)
        .find((x) => Boolean(x)) ?? null;
      setStage(lastStage as StageView | null);
      setClueHint("");
    },
    [],
  );

  // 从邮件点回来时带 ?reset=xxx：直接进「设置新密码」
  useEffect(() => {
    const p = new URLSearchParams(window.location.search);
    const token = p.get("reset");
    if (!token) return;
    setResetToken(token);
    setAccountOpen(true);
    p.delete("reset");
    const url = new URL(window.location.href);
    url.search = p.toString();
    window.history.replaceState(null, "", url.toString());
  }, []);

  // 从邮件点回来时带 ?verified=1：提示一下并直接弹出登录窗
  useEffect(() => {
    const p = new URLSearchParams(window.location.search);
    if (p.get("verified") !== "1") return;
    showToast("邮箱已验证，登录后额度跟着账号走");
    setAccountOpen(true);
    p.delete("verified");
    const url = new URL(window.location.href);
    url.search = p.toString();
    window.history.replaceState(null, "", url.toString());
  }, [showToast]);

  useEffect(() => {
    if (!hydrated) return;          // 数据还在从 IndexedDB 装进内存
    setAskRefs(null);
    setMemory(loadMemory(conv));
    void loadTurns(conv);
    const url = new URL(window.location.href);
    if (conv && conv !== "默认") url.searchParams.set("conv", conv);
    else url.searchParams.delete("conv");
    window.history.replaceState(null, "", url.toString());
  }, [conv, loadTurns, hydrated]);

  // 用户正在翻旧记录时，流式更新不抢滚动位置。
  useEffect(() => {
    const el = scrollRef.current;
    if (el && followLatest.current) el.scrollTo({ top: el.scrollHeight, behavior: "instant" });
  }, [conv, turns, streaming, coach, writingTask]);

  /* ------------------------------------------------------------ 会话操作 */

  /**
   * 发消息前先确认「当前会话」在列表里存在。
   *
   * 之前的问题：一条会话都没有时，发一句只写进了内存里的「默认」，
   * 侧栏仍然显示「还没有对话」——用户会觉得「我发了，怎么没建会话」。
   * 现在：没有会话就用她这句话建一个，并切过去。
   */
  const ensureConvForSend = useCallback(
    (firstText: string, contact?: string): string => {
      const current = convRef.current;
      const exists = convs.some((c) => c.name === current);
      if (!contact && exists) return current;

      const name =
        contact || (current && current !== "默认"
          ? current
          : autoConvName(firstText, convs.map((c) => c.name)));

      const list = loadLocalConvs();
      if (!list.includes(name)) saveLocalConvs([...list, name]);

      setConvs((prev) =>
        prev.some((c) => c.name === name)
          ? prev
          : [{ id: -1, name, created: 0, seen: 0 }, ...prev],
      );
      setConv(name);
      convRef.current = name;
      return name;
    },
    [convs],
  );

  const createConv = useCallback(() => {
    const existingLocal = loadLocalConvs();
    const name = nextName([...convs.map((c) => c.name), ...existingLocal]);
    saveLocalConvs([name, ...existingLocal]);
    setConvs((prev) => (prev.some((c) => c.name === name) ? prev : [{ id: -1, name, created: 0, seen: 0 }, ...prev]));
    setConv(name);
    setDrawerOpen(false);
    showToast(`已新建「${name}」`);
  }, [convs, showToast]);

  // 长按拖动后的顺序：先本地生效，再落盘。
  // 不落盘会在刷新后回到 seen 排序，用户会以为「白拖了」。
  const reorderConv = useCallback(
    async (order: string[]) => {
      setConvs((prev) =>
        order
          .map((n) => prev.find((c) => c.name === n))
          .filter((c): c is (typeof prev)[number] => Boolean(c))
          .concat(prev.filter((c) => !order.includes(c.name))),
      );
      try {
        const d = await api.reorderConvs(order);
        if (d?.items) setConvs(d?.items ?? []);
        showToast("顺序已保存");
      } catch (e) {
        showToast(e instanceof Error ? e.message : "顺序保存失败");
      }
    },
    [api, showToast],
  );

  const renameConv = useCallback(
    async (from: string, to: string) => {
      try {
        const exists = convs.some((c) => c.name === from && c.id > 0);
        if (exists) {
          const d = await api.renameConv(from, to);
          setConvs(d?.items ?? []);
        } else {
          saveLocalConvs(loadLocalConvs().map((n) => (n === from ? to : n)));
          setConvs((prev) => prev.map((c) => (c.name === from ? { ...c, name: to } : c)));
        }
        // 所有按会话名分区的东西都要搬：turns/facts（localstore）、档案（storage）、
        // 导入的聊天记录（chatlog）、已识别事实（autoprofile）、判断反馈（feedback）。
        // 少了任何一个，数据都会在新名字下「消失」或在旧名字下残留。
        local.renameConvStore(from, to);
        renameConvLocalVecs(from, to);
        renameMemory(from, to);
        renameChat(from, to);
        savedCoach.save(from, undefined, to);
        const previousCoach = coachHistory.current.get(from);
        if (previousCoach) {
          coachHistory.current.set(to, previousCoach);
          coachHistory.current.delete(from);
        }
        if (activeAsk.current?.conv === from) activeAsk.current.conv = to;
        setCoachCards((cards) => {
          const card = cards.get(from);
          if (!card) return cards;
          const next = new Map(cards);
          next.delete(from);
          return next.set(to, card);
        });
        setPendingSent((pending) => pending?.conv === from ? { ...pending, conv: to } : pending);
        renameSeen(from, to);
        void renameFeedback(from, to);
        if (conv === from) setConv(to);
        setMemoryNames((prev) => {
          const next = new Set(prev);
          if (next.delete(from)) next.add(to);
          return next;
        });
        showToast("已重命名");
      } catch (e) {
        showToast(e instanceof Error ? e.message : "重命名失败");
      }
    },
    [savedCoach, api, convs, conv, showToast],
  );

  const deleteConv = useCallback(
    async (name: string) => {
      try {
        const exists = convs.some((c) => c.name === name && c.id > 0);
        if (exists) {
          const d = await api.deleteConv(name);
          setConvs(d?.items ?? []);
        } else {
          saveLocalConvs(loadLocalConvs().filter((n) => n !== name));
          setConvs((prev) => prev.filter((c) => c.name !== name));
        }
        // 删干净：turns/facts、档案、聊天记录、已识别事实、反馈全清。
        // 只从列表里去掉的话，换个人来这个会话名，原文全都还在。
        local.dropConv(name);
        deleteConvLocalVecs(name);
        deleteMemory(name);
        dropChat(name);
        savedCoach.save(name);
        coachHistory.current.delete(name);
        if (activeAsk.current?.conv === name) activeAsk.current.conv = "";
        setCoachCards((cards) => {
          const next = new Map(cards);
          next.delete(name);
          return next;
        });
        setPendingSent((pending) => pending?.conv === name ? null : pending);
        dropSeen(name);
        void dropFeedback(name);
        setMemoryNames((prev) => {
          const next = new Set(prev);
          next.delete(name);
          return next;
        });
        if (conv === name) {
          const left = convs.filter((c) => c.name !== name);
          setConv(left.length ? left[0].name : "默认");
        }
        showToast(`已删除「${name}」`);
      } catch (e) {
        showToast(e instanceof Error ? e.message : "删除失败");
      }
    },
    [savedCoach, api, convs, conv, showToast],
  );

  /* ------------------------------------------------------------ 分析 */

  // 请求发出后用户可能切走。结果回来时要判断当前还在不在原会话，
  // 否则新会话的记录里会凭空多出一条别人的对话。
  const convRef = useRef(conv);
  useEffect(() => {
    convRef.current = conv;
  }, [conv]);

  /** 写本地：同一句重跑就替换最后一条，不堆重复。 */
  const appendOrReplace = useCallback((name: string, turn: Turn, replay?: Turn) => {
    const cur = local.loadTurns(name);
    const next = replay
      ? cur.map(item => item.ts === replay.ts && item.her === replay.her ? turn : item)
      : [...cur, turn];
    local.saveTurns(name, next);
    local.rememberName(name);
    return next;
  }, []);

  /**
   * 后台抽事实。
   *
   * 本地模式（App / 离线）走客户端规则，**不发任何请求**；
   * 服务器模式才用服务端接口（那边规则 + 模型，抽得更全）。
   */
  const recallUserMem = useCallback(
    async (convName: string, herText: string): Promise<UserMemItem[]> => {
      const facts = local.loadFacts(convName).slice(-6).reverse().map(({ text }) => ({
        kind: "fact" as const, text,
      }));
      const stats = localVecStats(convName);
      if (stats.convCount === 0 && stats.styleCount === 0) return facts;
      const res = await api.embed([herText], 1400);
      const q = res[0];
      const hits = q ? searchLocalVec(q, convName, herText) : [];
      return [...hits.slice(0, 6), ...facts, ...hits.slice(6)]
        .filter((hit, i, all) => all.findIndex((h) => h.text === hit.text) === i)
        .slice(0, 12);
    },
    [api],
  );

  const rememberVecs = useCallback(
    async (reqs: { kind: UserMemKind; conv: string; text: string; her?: string }[]) => {
      const clean = reqs.filter((r) => r.text.trim().length > 0).slice(0, 12);
      if (!clean.length) return;
      const inputs = clean.map((r) =>
        r.kind === "liked_reply" && r.her ? `${r.her.trim()}\n${r.text.trim()}` : r.text.trim(),
      );
      const vecs = await api.embed(inputs, 2500);
      const nowTs = Date.now();
      const batch: LocalVecEntry[] = [];
      for (let i = 0; i < clean.length; i++) {
        const v = vecs[i];
        if (!v) continue;
        const r = clean[i];
        batch.push({
          id: makeVecId(r.kind, r.conv, r.text),
          conv: r.conv,
          kind: r.kind,
          text: r.text.trim(),
          ...(r.her ? { her: r.her.trim() } : {}),
          ts: nowTs,
          scale: v.scale,
          b64: v.b64,
        });
      }
      if (batch.length) upsertLocalVecs(batch);
    },
    [api],
  );

  const refineFacts = useCallback(async (name: string, text: string) => {
    try {
      const { extractFacts } = await import("./core/facts");
      const texts = chatContext(name, 24).filter((line) => line.startsWith("她：")).map((line) => line.slice(2)).slice(-8);
      const facts = extractFacts(texts.length ? texts : [text]);
      if (facts.length) {
        local.mergeFacts(name, facts.map(({ kind, text }) => ({ id: 0, kind, text })));
        setMemTick((tick) => tick + 1);
      }
      if (RULES_LOCAL && !localCfg.enabled) {
        const remote = await api.extractFacts(texts);
        if (remote?.facts?.length) {
          local.mergeFacts(name, remote.facts);
          setMemTick((tick) => tick + 1);
        }
      }
    } catch {
      /* 抽不出来不影响这一轮 */
    }
  }, [api, localCfg.enabled]);

  // 关系档案的自动补全：只收「她自己说出来的事实」，猜不出来就不写
  const absorbProfile = useCallback(
    (name: string, text: string) => {
      const facts = detectFacts(text);
      if (!facts.length) return;
      const { mem: next, added } = mergeFacts(loadMemory(name), facts, loadSeen(name));
      if (!added.length) return;
      saveMemory(name, next);
      markSeen(name, added.flatMap((f) => [f.value, `${f.field}:${f.value}`]));
      setMemoryNames((prev) => new Set(prev).add(name));
      if (convRef.current === name) setMemory(next);
      showToast(`已补进关系档案：${added.map((f) => f.value).join("、")}`);
    },
    [showToast],
  );

  /** 把 L2 14 维研判顺路提炼的档案增量（喜好/雷区/MBTI/星座/生活事实）与阶段跃迁自动回写到本地档案与长期记忆 */
  const applyL2WriteBack = useCallback(
    (name: string, data: AnalyzeResponse, historyTurns: readonly Turn[]) => {
      const patch = data.insight?.profile_patch ?? null;
      const stRaw = data.analysis?.stage;
      const nextStage = typeof stRaw === "string" ? stRaw : stRaw?.stage ?? null;
      if (!patch && !nextStage) return;
      const recentStages = historyTurns
        .slice(-4)
        .map((t) => {
          const s = t.analysis?.stage;
          return typeof s === "string" ? s : s?.stage ?? "";
        })
        .filter(Boolean);
      const wb = applyL2ProfilePatch({
        mem: loadMemory(name),
        patch,
        stage: nextStage,
        recentStages,
        seen: loadSeen(name),
      });
      if (wb.factEntries.length) {
        local.mergeFacts(name, wb.factEntries);
        setMemTick((v) => v + 1);
        void rememberVecs(
          wb.factEntries.map((f) => ({ kind: "fact" as const, conv: name, text: f.text })),
        );
      }
      if (!wb.addedLabels.length) return;
      saveMemory(name, wb.mem);
      markSeen(name, wb.seenKeys);
      setMemoryNames((prev) => new Set(prev).add(name));
      if (convRef.current === name) setMemory(wb.mem);
      showToast(`自动更新档案：${wb.addedLabels.slice(0, 3).join(" · ")}`);
    },
    [rememberVecs, showToast],
  );

  const [distillBusy, setDistillBusy] = useState(false);
  const distillInFlightRef = useRef<Set<string>>(new Set());

  /** #5 自动人物画像增量蒸馏（手动一键触发，或每新增 15 条/导入长记录后静默执行） */
  const distillProfileForConv = useCallback(
    async (name: string, silent = false) => {
      const target = name || convRef.current;
      if (!target) return;
      if (distillInFlightRef.current.has(target)) return;
      const curMem = loadMemory(target);
      const chatLines = chatContext(target, 140);
      const convTurns = local.loadTurns(target);
      const messages = chatLines.length
        ? chatLines
        : convTurns.slice(-80).map((t) => `她：${t.her}`);
      const totalCount = Math.max(loadChat(target).length, convTurns.length);

      if (silent) {
        if (!account?.code || !shouldAutoDistill(curMem, totalCount)) return;
      } else if (messages.length < 3) {
        showToast("记录还太少（至少 3 句聊天才能蒸馏动态画像）");
        return;
      }

      distillInFlightRef.current.add(target);
      if (!silent) setDistillBusy(true);
      try {
        const curFacts = local.loadFacts(target);
        const distilled = await requestDistillProfile({
          messages,
          memory: curMem,
          facts: curFacts,
          token: account?.code,
        });
        const { mem: nextMem, addedFacts } = mergeDistillIntoMemory(curMem, distilled, totalCount);
        const expiredCount = distilled.stale_facts.length
          ? local.expireFacts(target, distilled.stale_facts)
          : 0;
        saveMemory(target, nextMem);
        setMemoryNames((prev) => new Set(prev).add(target));
        if (convRef.current === target) setMemory(nextMem);
        if (addedFacts.length) {
          local.mergeFacts(target, addedFacts);
          void rememberVecs(
            addedFacts.map((f) => ({ kind: "fact" as const, conv: target, text: f.text })),
          );
        }
        if (addedFacts.length || expiredCount > 0) setMemTick((v) => v + 1);
        if (silent) {
          showToast(
            `已静默更新「${nextMem.name || target}」动态画像` +
              (expiredCount ? `（清理 ${expiredCount} 条过期记忆）` : ""),
          );
        } else {
          showToast(
            `动态画像蒸馏完成` +
              (expiredCount ? ` · 自动淘汰 ${expiredCount} 条过期记忆` : ""),
          );
        }
      } catch (e) {
        if (!silent) showToast(e instanceof Error ? e.message : "画像蒸馏失败");
      } finally {
        distillInFlightRef.current.delete(target);
        if (!silent) setDistillBusy(false);
      }
    },
    [account?.code, rememberVecs, showToast],
  );

  /** 从当前联系人的历史聊天与已研判回合一键重扫补全关系档案 */
  const rescanProfileFromHistory = useCallback(
    async (name: string) => {
      const target = name || convRef.current;
      if (!target) return;
      const herLines = chatContext(target, 120)
        .filter((l) => l.startsWith("她："))
        .map((l) => l.slice(2));
      const convTurns = local.loadTurns(target);
      for (const t of convTurns) {
        if (t.her) herLines.push(t.her);
      }
      let curMem = loadMemory(target);
      const seen = new Set(loadSeen(target));
      const allAdded: string[] = [];
      const newSeen: string[] = [];
      const allFacts: { id: number; kind: string; text: string }[] = [];

      for (const line of herLines) {
        const fs = detectFacts(line);
        if (!fs.length) continue;
        const merged = mergeFacts(curMem, fs, [...seen]);
        if (merged.added.length) {
          curMem = merged.mem;
          for (const a of merged.added) {
            allAdded.push(a.value);
            seen.add(a.value);
            seen.add(`${a.field}:${a.value}`);
            newSeen.push(a.value, `${a.field}:${a.value}`);
          }
        }
      }
      const stagesSeen: string[] = [];
      for (const t of convTurns) {
        const stRaw = t.analysis?.stage;
        const st = typeof stRaw === "string" ? stRaw : stRaw?.stage ?? "";
        const patch = t.insight?.profile_patch ?? t.generation?.insight?.profile_patch ?? null;
        if (patch || st) {
          const wb = applyL2ProfilePatch({
            mem: curMem,
            patch,
            stage: st || null,
            recentStages: stagesSeen.slice(-3),
            seen: [...seen],
          });
          curMem = wb.mem;
          wb.addedLabels.forEach((l) => allAdded.push(l));
          wb.seenKeys.forEach((k) => { seen.add(k); newSeen.push(k); });
          wb.factEntries.forEach((f) => allFacts.push(f));
        }
        if (st) stagesSeen.push(st);
      }
      try {
        const { extractFacts } = await import("./core/facts");
        const ruleFacts = extractFacts(herLines.slice(-24));
        ruleFacts.forEach(({ kind, text }) => allFacts.push({ id: 0, kind, text }));
      } catch {
        /* 忽略 */
      }
      if (allFacts.length) {
        local.mergeFacts(target, allFacts);
        setMemTick((v) => v + 1);
      }
      if (allAdded.length) {
        saveMemory(target, curMem);
        markSeen(target, newSeen);
        setMemoryNames((prev) => new Set(prev).add(target));
        if (convRef.current === target) setMemory(curMem);
        showToast(`重扫完成：已补全 ${[...new Set(allAdded)].slice(0, 4).join(" · ")}`);
      } else if (allFacts.length) {
        showToast(`重扫完成：已刷新 ${allFacts.length} 条长期记忆锚点`);
      } else {
        showToast("历史对话里暂未发现新的可自动建档事实");
      }
    },
    [showToast],
  );

  // 服务端模式（不勾本地模式）以前只算判断、不写话术，卡片上只剩「历史记录…
  // 没有生成过话术」。判断回来之后在这里补一次生成：提示词、转发、硬闸都和
  // 本地模式共用同一份逻辑（localmode.generateTurn），两种模式看到的卡片一致。
  const fillScripts = useCallback(
    async (
      turn: Turn,
      text: string,
      ctx: string[],
      data: AnalyzeResponse,
      convName: string,
      draft?: string,
      // 「换个说法」带上上一批：服务端据此换角度，同时绕过缓存
      avoid?: string[],
    ) => {
      if (turn.generation?.scripts?.length) return;
      if (!data.analysis?.reply?.should) return;
      // 服务端已经试过写话术并且给出人话（没登录 / 额度用完 / 超时）：
      // 别再用空规则去凑一遍，直接把它的话显示出来。
      if (data.gen_error && !data.prompt?.system) {
        turn.generation = {
          provider: "服务端",
          scripts: [],
          error: data.gen_error,
          rejected: null,
        };
        return;
      }
      // 远程构建里本地规则是空的：话术只能由服务端写（/api/turn）。
      // 单独一次请求，判断早就在卡片上了，不会为了等话术空十几秒。
      if (!RULES_LOCAL) {
        const round =
          turn.round ||
          (typeof crypto !== "undefined" && "randomUUID" in crypto
            ? crypto.randomUUID()
            : String(Date.now()) + Math.random().toString(16).slice(2));
        turn.round = round;
        const streamMeta: ScriptMeta[] = [];
        // 流式：模型吐一条就先摆上一条，不用等整段（3.44.12）。
        // 先把这一轮塞进时间线，后面每来一条就替换同一个 turn（按 ts 认）。
        const paint = (scripts: string[], error: string | null, scriptMeta?: ScriptMeta[]) => {
          if (scripts.length) markPhase("writing");
          turn.generation = {
            provider: "服务端",
            scripts,
            ...(scriptMeta?.length ? { scriptMeta } : {}),
            error,
            rejected: null,
            methods: ["服务端"],
            insight: (data.insight ?? null) as never,
          };
          if (convRef.current !== convName) return;
          setTurns((prev) => {
            const last = prev[prev.length - 1];
            if (last && last.ts === turn.ts) return [...prev.slice(0, -1), { ...turn }];
            return [...prev, { ...turn }];
          });
        };
        try {
          const userMem = await recallUserMem(convName, text);
          const res = await api.turnStream(
            {
              text,
              context: ctx,
              conv: convName,
              memory: loadMemory(convName),
              me: meWithNow as unknown as Record<string, unknown> | null,
              verdict: turn.verdict,
              ...(userMem.length ? { user_mem: userMem } : {}),
              draft,
              avoid: avoid && avoid.length ? avoid : undefined,
              ...(aggressiveMode ? { tone: "aggressive" as TurnTone, mode: "direct" as const } : {}),
              round,
              token: relayToken,
            },
            (i, one, meta) => {
              const cur = turn.generation?.scripts ?? [];
              if (cur.includes(one)) return;
              if (meta) streamMeta[i] = meta;
              paint([...cur, one], null, [...streamMeta]);
            },
          );
          const streamed = turn.generation?.scripts ?? [];
          const scripts = res.scripts?.length ? res.scripts : streamed;
          const finalMeta = res.meta?.length ? res.meta : streamMeta;
          paint(
            scripts,
            res.gen_error || (scripts.length ? null : "没写出来，再试一次"),
            finalMeta,
          );
          const q = res.gen_quota;
          if (q) {
            setUser((prev) => (prev ? { ...prev, quota: q.limit, used_today: q.used } : prev));
            setAccount((prev) => {
              if (!prev) return prev;
              const nextAcc = { ...prev, quota: q.limit, used_today: q.used };
              saveAccount(nextAcc);
              return nextAcc;
            });
          }
        } catch (e) {
          paint([], e instanceof Error ? e.message : "写话术失败");
        }
        return;
      }

      try {
        const { generateTurn } = await import("./localmode");
        const card = relBlock(loadMemory(convName));
        const gen = await generateTurn(
          text,
          ctx,
          { analysis: data.analysis, routed: data.routing, selected: data.selected },
          localCfg,
          {
            prefs: modePrefs, me, conv: convName, rel: card, draft,
            // 服务端随响应下发的系统提示词（远程构建里本地规则是空的）
            systems: data.prompt ?? null,
            // 她其实在说什么 / 这一步该干什么：也在服务端算，随响应下发
            insight: (data.insight ?? null) as never,
          },
        );
        // 补生成时如果 toTurn 没拿到洞察（老服务端 / 非分析路径），这里再兜一次
        if (!turn.insight && gen.insight) turn.insight = gen.insight;
        turn.generation = {
          provider: gen.provider,
          scripts: gen.scripts,
          error: gen.error,
          rejected: gen.rejected || null,
          // 洞察（她其实在说/这一步/千万别这么回/该问的一句）也一起搬到卡片上，
          // 否则服务端模式下只有话术、L2/L5/L6 全丢。
          insight: gen.insight ?? null,
        };
      } catch (e) {
        turn.generation = {
          provider: localCfg.model,
          scripts: [],
          error: e instanceof Error ? e.message : "写话术失败",
          rejected: null,
        };
      }
    },
    [aggressiveMode, api, localCfg, modePrefs, me, meWithNow, recallUserMem, relayToken],
  );

  /**
   * 问教练：问题 + 最近聊天 + 这轮判断（追问时）→ relay /api/ask。
   * 走账号额度，不进会话时间线；额度头回来顺便刷新设置页的余量显示。
   */
  const runAsk = useCallback(
    async (question: string) => {
      if (activeAsk.current) return;
      followLatest.current = true;
      const name = convRef.current;
      const ctx = chatContext(name, 60, { withTime: true });
      const memory = loadMemory(name);
      const facts = local.loadFacts(name).slice(-16).map((f) => f.text);
      const history = coachHistory.current.get(name) ?? [];
      const last = [...local.loadTurns(name)].reverse().find((t) => t.her && t.blocks?.length);
      const her = [...ctx].reverse().find((line) => line.startsWith("她："))?.replace(/^她：/, "").replace(/\s*@\s*\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}\s*$/, "") ?? last?.her;
      const pending: CoachCard = {
        question, history, her, contextCount: ctx.length,
        hasArchive: Object.values(memory).some(Boolean) || facts.length > 0,
        busy: true,
      };
      const job = { conv: name };
      activeAsk.current = job;
      const finish = (reply: CoachAnswer) => {
        const target = job.conv;
        if (!target) return;
        setCoachCards((cards) => new Map(cards).set(target, { ...pending, ...reply, busy: false }));
      };
      setAskBusy(true);
      setCoachCards((cards) => new Map(cards).set(name, pending));
      setError(null);
      try {
        const acct = loadAccount();
        // 没点「追问」也把当前这轮的判断带上：同一个输入框，教练得知道现在是什么局面
        const autoRefs = (() => {
          if (askRefs && name === conv) return askRefs;
          if (!last) return "";
          const blk = (n: string) => last.blocks?.find((b) => b.name === n)?.body ?? "";
          const ins = last.insight;
          const parts = [
            blk("回不回"),
            ins?.intent ? `意图:${ins.intent}` : "",
            ins?.power ? `高位:${ins.power}` : "",
            ins?.trend ? `走势:${ins.trend}` : "",
            blk("情绪"),
            blk("阶段"),
            ins?.subtext ? `潜台词:${ins.subtext}` : "",
            ins?.move ? `动作:${ins.move}` : "",
          ].filter(Boolean);
          return `她这句：${last.her}${parts.length ? `（全息判断：${parts.join(" / ")}）` : ""}`;
        })();
        const res = await fetch(authBase() + "/api/ask", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            ...(acct?.code ? { "x-banju-token": acct.code } : {}),
          },
          body: JSON.stringify({
            stream: true, question, context: ctx, refs: autoRefs,
            memory,
            persona: last?.analysis?.persona,
            facts,
            history,
          }),
        });
        const data = await readCoachReply<CoachAnswer>(res, (text, status) => {
          const target = job.conv;
          if (!target) return;
          const patch = status ? { status: text } : { progress: text };
          setCoachCards(cards => new Map(cards).set(target, { ...pending, ...patch }));
        });
        if (!res.ok) throw new Error(data?.error || ("问答失败（" + res.status + "）"));
        const usedH = res.headers.get("x-banju-used") ?? data?.used?.toString();
        const limitH = res.headers.get("x-banju-limit") ?? data?.limit?.toString();
        if (acct?.code && acct.code === loadAccount()?.code && usedH && limitH &&
          Number.isFinite(Number(usedH)) && Number.isFinite(Number(limitH))) {
          const quota = { used_today: Number(usedH), quota: Number(limitH) };
          setUser(prev => prev ? { ...prev, ...quota } : prev);
          setAccount(prev => {
            if (prev?.code !== acct.code) return prev;
            const next = { ...prev, ...quota };
            saveAccount(next);
            return next;
          });
          try {
            localStorage.setItem(
              "mrw_quota",
              JSON.stringify({ used: Number(usedH), limit: Number(limitH), at: Date.now() }),
            );
          } catch {
            /* 存不下就算了 */
          }
        }
        const answer = String(data?.answer ?? "").trim();
        if (!answer) throw new Error("教练没有返回回答，可以再问一次");
        if (job.conv) {
          coachHistory.current.set(job.conv, [...history, { question, answer }].slice(-6));
          const { advice, scripts, next_step, avoid, reference_summary } = data;
          savedCoach.save(job.conv, {
            ...pending, advice, scripts, next_step, avoid, reference_summary, answer, busy: false,
          });
        }
        finish({ ...data, answer });
      } catch (e) {
        finish({ error: e instanceof Error ? e.message : "问答失败" });
      } finally {
        activeAsk.current = null;
        setAskBusy(false);
      }
    },
    [askRefs, conv, savedCoach],
  );

  const cooldown = useMemo(() => {
    const log = loadChat(conv);
    const last = log.at(-1);
    const her = [...log].reverse().find((m) => m.side === "她");
    const verdict = turns.at(-1);
    if (!last || !her || verdict?.analysis?.stop_contact || /别再联系|别再找我|不要联系|不要再发|拉黑你/.test(her.text)) return null;
    const advised = /冷[却静]|隔[一两二三四五\d]|先停|暂停|过几天/.test(
      [verdict?.insight?.move, verdict?.analysis?.reply?.reason].join(" "),
    );
    const since = last.side === "我" ? last.sentAt : advised ? (last.sentAt ?? last.at) : undefined;
    if (!since) return null;
    const age = clock - since;
    return age >= 0 && age <= 5 * DAY_MS ? { since, ready: age >= 2 * DAY_MS, her: her.text } : null;
  }, [conv, turns, chatRevision, clock]);

  const runWritingTask = useCallback(async (kind: WritingTask, draft?: string) => {
    if (writingTask?.busy || busy || !online) return;
    if (!account?.code) {
      setAccountOpen(true);
      return;
    }
    const name = convRef.current;
    const since = cooldown?.since;
    if (kind === "restart" && (!cooldown?.ready || !since || Date.now() - since > 5 * DAY_MS)) return;
    followLatest.current = true;
    setWritingTask({ conv: name, kind, draft, busy: true });
    try {
      const last = local.loadTurns(name).at(-1);
      const context = chatContext(name, 120);
      const text = kind === "restart" ? cooldown!.her
        : loadChat(name).reverse().find((m) => m.side === "她")?.text || last?.her || "暂无对方消息";
      const result = await api.turn({
        text, context, conv: name, purpose: kind, draft,
        cooldown_since: kind === "restart" ? since : undefined,
        verdict: last?.her === text && kind === "draft" ? last.verdict : undefined,
        me: meWithNow as unknown as Record<string, unknown>,
        memory: loadMemory(name),
        user_mem: local.loadFacts(name).slice(-12).map(({ text }) => ({ kind: "fact", text })),
        token: account.code,
        round: globalThis.crypto?.randomUUID?.() ?? String(Date.now()),
      });
      setWritingTask({ conv: name, kind, draft, busy: false, result, error: result.gen_error });
      const quota = result.gen_quota;
      if (quota) {
        setAccount((prev) => {
          if (!prev || prev.code !== account.code) return prev;
          const next = { ...prev, quota: quota.limit, used_today: quota.used };
          saveAccount(next);
          return next;
        });
      }
    } catch (e) {
      setWritingTask({ conv: name, kind, draft, busy: false, error: e instanceof Error ? e.message : "暂时生成失败" });
    }
  }, [account, api, busy, cooldown, meWithNow, online, writingTask?.busy]);

  const run = useCallback(
    /**
     * draft：输入里带着「我想回：…」时，把他自己写的那句一起交下去改
     * avoid：点「换个说法」时把上一批交上去，让服务端别再给同样的
     * forceGenerate：显式要求立刻出话术（草稿润色 / 换个说法等）；默认先只出判断，话术按需点按钮再生成
     */
    async (
      text: string,
      context: string[],
      draft?: string,
      avoid?: string[],
      forceGenerate = false,
      replay?: Turn,
      retryRound?: string,
    ) => {
      if (busy) return;
      // 支持单行「我：xxx」零耗时补录我方真实发出的消息，不误当她的话也不花额度
      const myOwnLine = !replay && !retryRound && !draft && !context.length
        ? text.trim().match(/^我[：:]\s*([^\n]{1,300})$/)
        : null;
      if (myOwnLine) {
        const myBody = myOwnLine[1].trim();
        if (myBody) {
          const targetConv = ensureConvForSend("新对话");
          recordSent(targetConv, myBody);
          setClock(Date.now());
          setChatRevision((revision) => revision + 1);
          showToast("已补录你发的话，下轮判断会自动带上双边语境");
          return;
        }
      }
      // 还没有会话就自动建一个（名字取她这句话的开头）
      const convName = ensureConvForSend(text);
      // 她这句话也写进会话时间线：以后每一轮判断都从这条线取上下文，
      // 不只靠 turns（turns 里只有「她说了什么」，没有我发过什么）
      if (!replay && !retryRound) {
        if (context.length) rememberChat(convName, parseTurns(context));
        recordReceived(convName, text);
      }
      setClock(Date.now());
      setChatRevision((revision) => revision + 1);
      setBusy(true);
      setError(null);
      markPhase("reading");
      setStartedAt(Date.now() / 1000);
      setStreaming({ her: text, verdict: "", reply: "" });
      // 上下文与事实都从本地取：服务端不存对话内容（半句 5.0 携带真实时间戳，供时间维度雷达计算回复间隔与断联天数）
      const tail = chatContext(convName, 120, { withTime: true });
      const history = stripChatTs(tail.at(-1) || "") === `她：${text}` ? tail.slice(0, -1) : tail;
      const base = tail.length ? history : local.recentContext(convName);
      const baseStripped = new Set(base.map(stripChatTs));
      const ctx = replay ? [...(replay.ctx ?? []), ...context].slice(-120) :
        [...base, ...[...context, ...screenshotContext(loadChat(convName).slice(-16))]
        .filter((line, i, all) => !baseStripped.has(stripChatTs(line)) && all.indexOf(line) === i)].slice(-120);
      const facts = local.loadFacts(convName).slice(-16);
      // me / rel 一起上去：系统提示词在服务端按这两个拼（客户端不带规则原文）
      // round：一张卡一个，服务端交给 relay 做幂等扣额；token：账号码，写话术时用
      const round = retryRound ?? replay?.round ?? (
        typeof crypto !== "undefined" && "randomUUID" in crypto
          ? crypto.randomUUID()
          : String(Date.now()) + Math.random().toString(16).slice(2));
      setLastArgs({ conv: convName, text, context, draft, replay, round });
      const args = {
        text, context: ctx, conv: convName, memory: loadMemory(convName), facts,
        me: meWithNow as unknown as Record<string, unknown> | null,
        rel: loadMemory(convName) as unknown as Record<string, unknown>,
        draft,
        avoid: avoid && avoid.length ? avoid : undefined,
        round,
        token: relayToken,
      };

      // ---- 本地模式：判断在浏览器里跑，只把「写那句话」发出去 ----
      if (localCfg.enabled) {
        try {
          // 内核（知识库 + 做法手册）单独分包：只有真的用本地模式才下载
          const { analyzeLocal } = await import("./localmode");
          // 资料卡跟着请求走：本地模式下模型也得知道「她是谁」，
          // 否则同一个会话，服务端回得贴心、离线回得像陌生人。
          const card = relBlock(loadMemory(convName));
          const res = await analyzeLocal(
            text, ctx, localCfg, facts, modePrefs, me, convName, card,
            memory as unknown as Record<string, unknown>, draft, relayToken,
          );
          if (convRef.current !== convName) return;
          const turn: Turn = {
            her: text,
            ts: replay?.ts ?? Date.now() / 1000,
            ctx, round,
            blocks: res.blocks,
            analysis: res.analysis as Turn["analysis"],
            // 本地模式同理：洞察挂在 Turn 上，话术为空/失败也留得住
            insight: (res.generation?.insight ?? null) as Turn["insight"],
            generation: {
              provider: res.provider,
              scripts: res.generation?.scripts ?? [],
              error: res.generation?.error ?? null,
              rejected: res.generation?.rejected || null,
              // 她其实在说什么：本地模式下由服务端随判断一起下发（本地判定表已不在包里）
              insight: (res.generation?.insight ?? null) as never,
            },
            elapsed_ms: res.elapsed_ms,
          };
          const next = appendOrReplace(convName, turn, replay);
          setTurns(next);
          if (replay) return;
          // 本地模式没有服务端的 memory，但画像在浏览器里就能算
          const an = res.analysis as { memory?: RelationState; persona?: PersonaView; stage?: StageView };
          setRelation(an.memory ?? null);
          setPersona(an.persona ?? null);
      setStage(an.stage ?? null);
          absorbProfile(convName, text);
          void refineFacts(convName, text);
          if (text.trim().length >= 6) {
            void rememberVecs([{ kind: "her_said", conv: convName, text: text.trim() }]);
          }
        } catch (e) {
          setError(e instanceof Error ? e.message : "本地判断失败");
        } finally {
          setBusy(false);
          setStreaming(null);
          endPhase();
        }
        return;
      }

      const shouldAutoGenerate =
        Boolean(forceGenerate) || Boolean(draft && draft.trim()) || Boolean(avoid && avoid.length);

      const draftTs = replay?.ts ?? Date.now() / 1000;
      let draftShown = false;

      const finalizeAnalyze = async (data: AnalyzeResponse) => {
        if (convRef.current !== convName) return;   // 已切走，这一条不写进当前会话
        // 判断这一半回来了：如果只需要判断（默认），直接落地，不强行塞话术也不扣额度；
        // 只有带草稿改写、点「换个说法」或显式触发时才立即写 3 句参考回复。
        setRelation((data.analysis?.memory as RelationState | undefined) ?? null);
        setPersona((data.analysis?.persona as PersonaView | undefined) ?? null);
        setStage((data.analysis?.stage as StageView | undefined) ?? null);
        const turn = toTurn(text, data);
        turn.ctx = ctx;
        turn.round = round;
        turn.ts = draftTs;
        turn.refining = false;
        if (shouldAutoGenerate) {
          markPhase("picking");
          await fillScripts(turn, text, ctx, data, convName, draft, avoid);
        } else {
          markPhase(null);
          if (turn.analysis?.reply?.should !== false && !turn.generation?.scripts?.length) {
            turn.generation = {
              provider: "on_demand",
              scripts: [],
              error: null,
              rejected: null,
              insight: (data.insight ?? null) as never,
            };
          }
        }
        const replaceTarget = replay ?? (draftShown ? ({ ts: draftTs } as Turn) : undefined);
        const next = appendOrReplace(convName, turn, replaceTarget);
        if (convRef.current === convName) setTurns(next);
        if (replay) return;
        absorbProfile(convName, text);
        applyL2WriteBack(convName, data, next);
        const learnedMem = recordStyleReaction(convName, {
          herLen: [...text.trim()].length,
          temp: data.analysis?.temp,
          attract: data.analysis?.attract,
          trend: data.insight?.trend ?? data.analysis?.trend,
          intent: data.insight?.intent ?? data.analysis?.intent,
        });
        if (learnedMem && convRef.current === convName) {
          setMemory(learnedMem);
        }
        void refineFacts(convName, text);
        void distillProfileForConv(convName, true);
        if (text.trim().length >= 6) {
          void rememberVecs([{ kind: "her_said", conv: convName, text: text.trim() }]);
        }
        const q = data.quota;
        if (q) {
          setUser((prev) => (prev ? { ...prev, quota: q.limit, used_today: q.used } : prev));
          setAccount((prev) => {
            if (!prev) return prev;
            const nextAcc = { ...prev, quota: q.limit, used_today: q.used };
            saveAccount(nextAcc);
            return nextAcc;
          });
        }
        void refreshConvs(RULES_LOCAL ? loadLocalConvs().filter((n) => n !== convName) : loadLocalConvs());
      };

      try {
        const analyzeMem = await recallUserMem(convName, text);
        const analyzeArgs = analyzeMem.length ? { ...args, user_mem: analyzeMem } : args;
        const data = apiBase()
          ? await api.analyzeProgressive(analyzeArgs, (draftData) => {
              if (convRef.current !== convName) return;
              draftShown = true;
              setRelation((draftData.analysis?.memory as RelationState | undefined) ?? null);
              setPersona((draftData.analysis?.persona as PersonaView | undefined) ?? null);
              setStage((draftData.analysis?.stage as StageView | undefined) ?? null);
              const draftTurn = toTurn(text, draftData);
              draftTurn.ctx = ctx;
              draftTurn.round = round;
              draftTurn.ts = draftTs;
              draftTurn.refining = Boolean(draftData.pending_l2);
              if (draftTurn.analysis?.reply?.should !== false && !draftTurn.generation?.scripts?.length) {
                draftTurn.generation = {
                  provider: "on_demand",
                  scripts: [],
                  error: null,
                  rejected: null,
                  insight: (draftData.insight ?? null) as never,
                };
              }
              setTurns((prev) => {
                const idx = prev.findIndex((t) => t.ts === draftTs);
                if (idx >= 0) {
                  const copy = [...prev];
                  copy[idx] = draftTurn;
                  return copy;
                }
                return [...prev, draftTurn];
              });
              markPhase(null);
            })
          : await api.analyzeStream(analyzeArgs, {
          onMeta: (m) => {
            const verdict = m.blocks.find((b) => b.name === "回不回")?.body ?? "";
            markPhase("picking");
            setStreaming((s) => (s ? { ...s, verdict } : s));
          },
          onDelta: (d) => {
            markPhase("writing");
            setStreaming((s) => (s ? { ...s, reply: s.reply + d } : s));
          },
          onQuota: (q) => {
            setUser((prev) => (prev ? { ...prev, quota: q.limit, used_today: q.used } : prev));
            setAccount((prev) => {
              if (!prev) return prev;
              const nextAcc = { ...prev, quota: q.limit, used_today: q.used };
              saveAccount(nextAcc);
              return nextAcc;
            });
          },
          onError: (msg) => { if (convRef.current === convName) setError(msg); },
        }).catch((e: unknown) => {
          if (e instanceof ApiError && [404, 405, 501].includes(e.status)) return api.analyze(args);
          throw e;
        });
        await finalizeAnalyze(data);
      } catch (e) {
        if (convRef.current === convName) {
          if (draftShown) {
            setTurns((prev) => prev.map((t) => (t.ts === draftTs ? { ...t, refining: false } : t)));
          }
          haptic([12, 40, 12]);
          setError(e instanceof Error ? e.message : "请求失败");
        }
      } finally {
        setBusy(false);
        setStreaming(null);
        if (shouldAutoGenerate) endPhase();
        else markPhase(null);
      }
    },
    // localCfg 必须在依赖里：改了模型不重渲染的话，run 里拿的还是旧配置，
    // 表现就是「刚选完模型，却提示还没配置模型」
    [api, busy, memory, refreshConvs, localCfg, ensureConvForSend, fillScripts, refineFacts, rememberVecs, recallUserMem, relayToken, absorbProfile, applyL2WriteBack, distillProfileForConv, modePrefs, me, meWithNow, appendOrReplace, showToast],
  );

  /** 按需为某张判断卡生成 3 句参考回复：看完判断自己回不扣额度，点这里才调模型写话术。 */
  const generateForTurn = useCallback(
    async (targetTurn: Turn) => {
      if (busy || genBusyTs !== null || toneBusyTs !== null) return;
      if (RULES_LOCAL) {
        void run(targetTurn.her, [], undefined, undefined, true, targetTurn);
        return;
      }
      if (!account?.code) {
        autoUnlockTurnRef.current = { conv, her: targetTurn.her, ts: targetTurn.ts };
        setAccountOpen(true);
        return;
      }
      const round =
        targetTurn.round ||
        (typeof crypto !== "undefined" && "randomUUID" in crypto
          ? crypto.randomUUID()
          : String(Date.now()) + Math.random().toString(16).slice(2));
      const convName = conv;
      const tail = chatContext(convName, 120, { withTime: true });
      const baseCtx = tail.length
        ? tail.filter((l) => stripChatTs(l) !== `她：${targetTurn.her}`).slice(-120)
        : local.recentContext(convName);
      const ctx = targetTurn.ctx ?? baseCtx;
      setGenBusyTs(targetTurn.ts ?? -1);
      const streamMeta: ScriptMeta[] = [];
      const streamScriptsAcc: string[] = [];
      const updateTurn = (scripts: string[], meta: ScriptMeta[], err: string | null) => {
          const next = local.loadTurns(convName).map((item) =>
            item.ts === targetTurn.ts && item.her === targetTurn.her
              ? {
                  ...item,
                  round,
                  generation: {
                    ...(item.generation ?? {}),
                    provider: "服务端",
                    scripts,
                    ...(meta.length ? { scriptMeta: meta } : {}),
                    error: err,
                    rejected: null,
                    methods: ["服务端"],
                  },
                }
              : item,
          );
          local.saveTurns(convName, next);
          if (convRef.current === convName) setTurns(next);
      };
      try {
        const userMem = await recallUserMem(convName, targetTurn.her);
        const res = await api.turnStream(
          {
            text: targetTurn.her,
            verdict: verdictOf(targetTurn),
            context: ctx,
            conv: convName,
            memory,
            me: meWithNow as unknown as Record<string, unknown> | null,
            rel: memory as unknown as Record<string, unknown> | null,
            ...(userMem.length ? { user_mem: userMem } : {}),
            ...(aggressiveMode ? { tone: "aggressive" as TurnTone, mode: "direct" as const } : {}),
            round,
            token: relayToken,
          },
          (i, one, meta) => {
            if (streamScriptsAcc.includes(one)) return;
            streamScriptsAcc.push(one);
            if (meta) streamMeta[i] = meta;
            updateTurn([...streamScriptsAcc], [...streamMeta], null);
          },
        );
        const scripts = res.scripts?.length ? res.scripts : streamScriptsAcc;
        const finalMeta = res.meta?.length ? res.meta : streamMeta;
        updateTurn(scripts, finalMeta, res.gen_error || (scripts.length ? null : "没写出来，再试一次"));
        const q = res.gen_quota;
        if (q) {
          setUser((prev) => (prev ? { ...prev, quota: q.limit, used_today: q.used } : prev));
          setAccount((prev) => {
            if (!prev) return prev;
            const nextAcc = { ...prev, quota: q.limit, used_today: q.used };
            saveAccount(nextAcc);
            return nextAcc;
          });
        }
      } catch (e) {
        updateTurn([], [], e instanceof Error ? e.message : "写话术失败");
      } finally {
        setGenBusyTs(null);
      }
    },
    [account, aggressiveMode, api, busy, conv, genBusyTs, toneBusyTs, relayToken, meWithNow, memory, recallUserMem, run],
  );

  const shiftTone = useCallback(
    async (targetTurn: Turn, tone: TurnTone) => {
      if (RULES_LOCAL || busy || toneBusyTs !== null || genBusyTs !== null) return;
      const round =
        targetTurn.round ||
        (typeof crypto !== "undefined" && "randomUUID" in crypto
          ? crypto.randomUUID()
          : String(Date.now()) + Math.random().toString(16).slice(2));
      const convName = conv;
      const tail = chatContext(convName, 120, { withTime: true });
      const baseCtx = tail.length
        ? tail.filter((l) => stripChatTs(l) !== `她：${targetTurn.her}`).slice(-120)
        : local.recentContext(convName);
      const ctx = targetTurn.ctx ?? baseCtx;
      setToneBusyTs(targetTurn.ts ?? -1);
      const streamMeta: ScriptMeta[] = [];
      const streamScriptsAcc: string[] = [];
      const updateTurn = (scripts: string[], meta: ScriptMeta[], err: string | null) => {
          const next = local.loadTurns(convName).map((item) =>
            item.ts === targetTurn.ts && item.her === targetTurn.her
              ? {
                  ...item,
                  round,
                  generation: {
                    ...(item.generation ?? {}),
                    provider: "服务端",
                    scripts,
                    scriptMeta: meta,
                    tone,
                    error: err,
                    methods: ["服务端"],
                  },
                }
              : item,
          );
          local.saveTurns(convName, next);
          if (convRef.current === convName) setTurns(next);
      };
      try {
        const userMem = await recallUserMem(convName, targetTurn.her);
        const res = await api.turnStream(
          {
            text: targetTurn.her,
            verdict: verdictOf(targetTurn),
            context: ctx,
            conv: convName,
            memory,
            me: meWithNow as unknown as Record<string, unknown> | null,
            rel: memory as unknown as Record<string, unknown> | null,
            ...(userMem.length ? { user_mem: userMem } : {}),
            tone,
            ...(tone === "aggressive" || tone === "direct" ? { mode: "direct" as const } : {}),
            avoid: targetTurn.generation?.scripts,
            round,
            token: relayToken,
          },
          (i, one, meta) => {
            if (streamScriptsAcc.includes(one)) return;
            streamScriptsAcc.push(one);
            if (meta) streamMeta[i] = meta;
            updateTurn([...streamScriptsAcc], [...streamMeta], null);
          },
        );
        const scripts = res.scripts?.length ? res.scripts : streamScriptsAcc;
        const finalMeta = res.meta?.length ? res.meta : streamMeta;
        updateTurn(scripts, finalMeta, res.gen_error || (scripts.length ? null : "换档失败，再试一次"));
        const q = res.gen_quota;
        if (q) {
          setUser((prev) => (prev ? { ...prev, quota: q.limit, used_today: q.used } : prev));
          setAccount((prev) => {
            if (!prev) return prev;
            const nextAcc = { ...prev, quota: q.limit, used_today: q.used };
            saveAccount(nextAcc);
            return nextAcc;
          });
        }
      } catch (e) {
        updateTurn(
          targetTurn.generation?.scripts ?? [],
          targetTurn.generation?.scriptMeta ?? [],
          e instanceof Error ? e.message : "换档失败",
        );
      } finally {
        setToneBusyTs(null);
      }
    },
    [api, busy, conv, relayToken, meWithNow, memory, toneBusyTs, genBusyTs, recallUserMem],
  );

  /**
   * 截图里认出整段对话：先把没见过的消息存进这条会话的时间线，再判断最后一句。
   *
   * 去重放在这里而不是识别里：同一张截图常被贴第二次，重复的旧消息不该
   * 反复进上下文，否则判断会被几天前的对话带偏。
   */
  const importChat = useCallback(
    (msgs: ChatMsg[], meta?: { contact_name: string; note: string; visual_summary?: string; mood_signal?: string }) => {
      const capturedAt = Date.now();
      const rows = msgs.filter((m) => m.text.trim()).map((m) => ({
        ...m,
        sentAt: m.time ? screenshotTime(m.time, capturedAt) : m.sentAt,
      }));
      if (!rows.length) return;
      const last = rows[rows.length - 1];
      const nick = wechatContact(meta?.contact_name ?? "");
      if (meta?.contact_name && !nick && !window.confirm(`无法核对截图昵称，确认记入「${convRef.current}」？`)) return;
      const contact = nick ? convs.find((c) => wechatContact(c.name) === nick)?.name ?? nick : undefined;
      const convName = ensureConvForSend(last.text, contact);
      const visualCueParts = [
        meta?.mood_signal ? `情绪基调=${meta.mood_signal}` : "",
        meta?.visual_summary || meta?.note || "",
      ].filter(Boolean);
      if (visualCueParts.length) Object.assign(last, { note: visualCueParts.join("；") });
      const got = rememberChat(convName, rows);
      if (got.failed) return showToast("聊天记录保存失败，请检查本地存储空间");
      setChatRevision((revision) => revision + 1);
      if (contact && !loadMemory(convName).name) {
        const profile = { ...loadMemory(convName), name: contact };
        saveMemory(convName, profile);
        setMemory(profile);
        setMemoryNames((prev) => new Set(prev).add(convName));
      }
      for (const row of got.fresh) if (row.side === "她") absorbProfile(convName, row.text);
      const her = got.fresh.filter(row => row.side === "她");
      if (her.length && last.side === "我") void refineFacts(convName, her.map(m => m.text).join("\n"));
      showToast(
        `识别 ${rows.length} 条：新增 ${got.added}，重复 ${got.skipped}` +
          (meta?.mood_signal ? ` · ${meta.mood_signal}` : ""),
      );
      if (got.added && last.side === "她") {
        // 把截图里的非文字视觉/表情包情绪观察直传给 14 维 L2 判断大脑与写手
        const extraCtx = visualCueParts.length ? [`[画面观察：${visualCueParts.join("；")}]`] : [];
        void run(last.text, extraCtx);
      }
    },
    [absorbProfile, convs, ensureConvForSend, refineFacts, run, showToast],
  );

  const saveMoments = useCallback((data: VisionMomentsResult, source: string) => {
    const nick = data.contact_name?.normalize("NFKC").trim().replace(/\s+/g, " ").slice(0, 32);
    const name = nick && nick !== "默认" && !Object.hasOwn(Object.prototype, nick)
      ? convs.find((c) => c.name.normalize("NFKC").trim() === nick)?.name ?? ensureConvForSend(nick, nick)
      : convs.find((c) => c.name === source)?.name;
    if (!name) return;
    const details = data.details.map((detail) => ({ id: 0, kind: "anchor", text: `朋友圈观察：${detail}` }));
    if (details.length) {
      local.mergeFacts(name, details);
      setMemTick((tick) => tick + 1);
    }
    if (data.interests?.length) {
      const prev = loadMemory(name);
      const likes = [...new Set([...(prev.likes ?? "").split(/[、，,\n]/).map((s) => s.trim()).filter(Boolean), ...data.interests])];
      const next = { ...prev, likes: likes.join("、").slice(0, 200) };
      saveMemory(name, next);
      if (convRef.current === name) setMemory(next);
      setMemoryNames((items) => new Set(items).add(name));
    }
    if (details.length || data.interests?.length) showToast(`已存入「${name}」的生活锚点`);
  }, [convs, ensureConvForSend, showToast]);

  /**
   * 登录成功：把账号码接进转发配置。
   *
   * 这样客户不用再手抄一串 bj_xxx——登录即完成额度绑定。
   */
  const onLoggedIn = useCallback(
    (a: Account, isNewSignup = false) => {
      setAccount(a);
      const next = {
        ...localCfg,
        // 登录只负责把账号码接进转发配置；发布版没有离线内核，不顺手打开本地模式
        enabled: OFFLINE_CAPABLE,
        relayUrl: authBase() + "/api/relay",
        relayToken: a.code,
      };
      setLocalCfg(next);
      saveCfg(next);
      // 若当前对话最后一条正卡在「登录后生成」，记录下来待新 token 生效后自动补生成
      const lastTurn = turns[turns.length - 1];
      if (
        !autoUnlockTurnRef.current &&
        a.code &&
        lastTurn &&
        (!lastTurn.generation?.scripts || lastTurn.generation.scripts.length === 0) &&
        /登录|账号码/.test(lastTurn.generation?.error || "")
      ) {
        autoUnlockTurnRef.current = { conv: convRef.current, her: lastTurn.her, ts: lastTurn.ts };
      }
      // 新用户注册完成后，若尚未填写「我的档案」，弹出轻量引导卡（支持一键跳过）
      if (isNewSignup && !hasMe(loadMe())) {
        setMeOnboardingOpen(true);
      }
    },
    [localCfg, turns],
  );

  // 登录拿到新账号码后，自动为刚点过「生成参考回复」或卡在登录墙的判断卡生成话术
  useEffect(() => {
    const pending = autoUnlockTurnRef.current;
    if (!pending || !localCfg.relayToken || busy || genBusyTs !== null) return;
    autoUnlockTurnRef.current = null;
    if (pending.conv !== convRef.current) return;
    const match = turns.find(t => t.her === pending.her && t.ts === pending.ts);
    if (match) void generateForTurn(match);
  }, [localCfg.relayToken, busy, genBusyTs, turns, generateForTurn, run]);

  /** 会员开通 / 兑换成功后，刷新本地账号里的套餐和额度 */
  const onMemberChanged = useCallback(async () => {
    const a = loadAccount();
    if (!a) return;
    try {
      const fresh = await refresh(a);
      setAccount(fresh);
      saveAccount(fresh);
    } catch {
      /* 刷新失败不影响当前会话 */
    }
  }, []);

  // 打开页面就问一次服务端：后台加过次数 / 天数 / 换过套餐，
  // 用户刷新页面就能看到，不用等他自己点一次充值才更新。
  useEffect(() => {
    const a = loadAccount();
    if (!a) return;
    let alive = true;
    refresh(a)
      .then((fresh) => {
        if (!alive) return;
        setAccount(fresh);
        saveAccount(fresh);
      })
      .catch(() => {
        /* 离线或接口暂时不可用，先按本机快照显示 */
      });
    return () => {
      alive = false;
    };
  }, []);

  const [wechatBusy, setWechatBusy] = useState(false);
  const [wechatFiltered, setWechatFiltered] = useState<{ label: string; reason: string } | null>(null);

  const onCopy = useCallback(
    async (text: string, ids?: string[], her?: string, angle?: string, markSentNow = false) => {
      const name = convRef.current;
      const ok = await copyText(text);
      if (ok && name === convRef.current) {
        if (angle) {
          markSentStyleAngle(name, angle, her ? [...her.trim()].length : 0);
        }
        if (markSentNow) {
          const targetConv = ensureConvForSend("新对话");
          recordSent(targetConv, text);
          setPendingSent(null);
          setClock(Date.now());
          setChatRevision((revision) => revision + 1);
          if (ids?.length) void api.feedback({ kind: "copied", ids }).catch(() => {});
          if (text.trim().length >= 4) {
            void rememberVecs([{ kind: "liked_reply", conv: targetConv, text: text.trim(), ...(her ? { her: her.trim() } : {}) }]);
          }
        } else {
          setPendingSent({ conv: name, text, her, ids });
        }
      }
      haptic(ok ? 6 : [10, 40, 10]);
      // 桌面端：贴边模式下复制后把焦点交还微信（窗口保留在右侧）；非置顶非贴边时自动收起窗口回微信
      const desktop = (
        window as {
          banjuDesktop?: {
            isDesktop?: boolean;
            getAlwaysOnTop?: () => Promise<boolean>;
            getWeChatDockState?: () => Promise<{ enabled: boolean; supported: boolean }>;
            focusWeChat?: () => Promise<{ ok?: boolean }>;
            hideWindow?: () => Promise<boolean>;
          };
        }
      ).banjuDesktop;
      let backToWeChat = false;
      if (ok && desktop?.isDesktop) {
        const dockSt = await desktop.getWeChatDockState?.().catch(() => null);
        if (dockSt?.enabled && desktop.focusWeChat) {
          backToWeChat = true;
          window.setTimeout(() => {
            void desktop.focusWeChat?.().catch(() => {});
          }, 160);
        } else if (desktop.hideWindow) {
          const pinned = await desktop.getAlwaysOnTop?.().catch(() => false);
          if (!pinned) {
            backToWeChat = true;
            window.setTimeout(() => {
              void desktop.hideWindow?.().catch(() => {});
            }, 240);
          }
        }
      }
      showToast(
        ok
          ? markSentNow
            ? "已复制改写版并记为我发"
            : backToWeChat
              ? "已复制并切回微信，直接粘贴发送"
              : "已复制"
          : "复制被浏览器拦了，已帮你选中，按 Ctrl+C 复制",
      );
      return ok;
    },
    [api, ensureConvForSend, rememberVecs, showToast],
  );

  const markSent = useCallback(() => {
    if (!pendingSent || pendingSent.conv !== convRef.current) return;
    const name = ensureConvForSend("新对话");
    if (!recordSent(name, pendingSent.text)) {
      showToast("聊天记录保存失败");
      return;
    }
    // 复制只算浏览偏好，确认发送并成功写入后才计作采纳。
    const { text, ids, her } = pendingSent;
    try {
      const prev = Number(localStorage.getItem("mrw_adopt_count_v1") || "0") || 0;
      localStorage.setItem("mrw_adopt_count_v1", String(prev + 1));
    } catch { /* 聊天记录已经保存 */ }
    if (ids?.length) void api.feedback({ kind: "copied", ids }).catch(() => {});
    if (text.trim().length >= 4) {
      void rememberVecs([{ kind: "liked_reply", conv: name, text: text.trim(), ...(her ? { her: her.trim() } : {}) }]);
    }
    setPendingSent(null);
    setClock(Date.now());
    setChatRevision((revision) => revision + 1);
    showToast("已记入聊天记录");
  }, [api, ensureConvForSend, pendingSent, rememberVecs, showToast]);

  // PC 微信无侵入直读（零注入、0 封号）：截右侧聊天区 → 双层过滤群聊/公众号/服务号/企业号 → 本地 OCR → 直接出 3 句
  const readWeChat = useCallback(
    async (bypassFilter = false) => {
      if (wechatBusy || busy) return;
      const desktop = (
        window as {
          banjuDesktop?: {
            captureWeChat?: (opts?: { bypassFilter?: boolean }) => Promise<{
              ok: boolean;
              filtered?: boolean;
              label?: string;
              reason?: string;
              title?: string;
              bodyDataUrl?: string;
              headerDataUrl?: string;
              error?: string;
            }>;
          };
        }
      ).banjuDesktop;
      if (!desktop?.captureWeChat) return;
      const source = convRef.current;
      setWechatBusy(true);
      setWechatFiltered(null);
      try {
        const cap = await desktop.captureWeChat({ bypassFilter });
        if (cap.filtered) {
          setWechatFiltered({
            label: cap.label || "非私聊",
            reason: cap.reason || "已自动过滤非一对一私聊窗口",
          });
          showToast(`已跳过：${cap.label || "非私聊"}`);
          return;
        }
        if (!cap.ok || !cap.bodyDataUrl) {
          showToast(cap.error || "未能读取微信窗口");
          return;
        }
        showToast("正在本地识别微信聊天内容…");
        const mod = (await import("./core/ocrLocal")) as { ocrLocal: typeof OcrLocalFn };
        let title = String(cap.title || "").trim();
        const nativeName = wechatContact(title);
        if (!nativeName && cap.headerDataUrl) {
          try {
            const hOcr = await mod.ocrLocal(cap.headerDataUrl);
            title = (hOcr.lines || []).join("\n").trim();
          } catch {
            /* 标题条 OCR 失败不影响正文第二层过滤 */
          }
        }
        const got = await mod.ocrLocal(cap.bodyDataUrl);
        if (!got.lines || got.lines.length === 0) {
          showToast("当前微信聊天区未识别出文字，请确认聊天窗口未遮挡");
          return;
        }
        if (!bypassFilter) {
          const check = classifyWeChatChat(title, got.lines);
          if (check.blocked) {
            setWechatFiltered({
              label: check.label || "非私聊",
              reason: check.reason || "已自动过滤非一对一私聊内容",
            });
            showToast(`已跳过：${check.label || "非私聊"}`);
            return;
          }
        }
        if (source !== convRef.current) return showToast("会话已切换，请重新读取微信");
        const msgs = got.msgs?.length ? got.msgs : parseTurns(got.turns ?? []);
        if (!msgs.length) return showToast("没分清是谁发的，请粘贴对方原话");
        const contact = wechatContact(title);
        const target = contact ?? source;
        if (!target || target === "默认") return showToast("未识别到昵称，请先选择对应会话");
        if ((!nativeName || bypassFilter || target !== source) &&
          !window.confirm(`请核对联系人。将这 ${msgs.length} 条消息记入「${target}」？`)) return;
        importChat(msgs, { contact_name: target, note: "" });
      } catch (e) {
        showToast(e instanceof Error ? e.message : "读取微信失败");
      } finally {
        setWechatBusy(false);
      }
    },
    [busy, importChat, showToast, wechatBusy],
  );

  useEffect(() => {
    const desktop = (
      window as {
        banjuDesktop?: {
          onTriggerWeChatCapture?: (cb: () => void) => () => void;
        };
      }
    ).banjuDesktop;
    if (!desktop?.onTriggerWeChatCapture) return;
    return desktop.onTriggerWeChatCapture(() => {
      void readWeChat(false);
    });
  }, [readWeChat]);

  // 桌面端全局快捷键 Ctrl/⌘+Shift+V：一键读取微信剪贴板并直接生成回复
  useEffect(() => {
    const desktop = (
      window as {
        banjuDesktop?: {
          onQuickPaste?: (cb: (text: string) => void) => () => void;
        };
      }
    ).banjuDesktop;
    if (!desktop?.onQuickPaste) return;
    return desktop.onQuickPaste((clip) => {
      const clean = String(clip || "").trim();
      if (!clean) return;
      showToast("已读取剪贴板，正在生成回复…");
      void run(clean, []);
    });
  }, [run, showToast]);

  const onMemoryChange = useCallback(
    (next: typeof memory) => {
      setMemory(next);
      saveMemory(conv, next);
      setMemoryNames((prev) => {
        const set = new Set(prev);
        if (next.profile.trim() || next.stage.trim() || next.taboo.trim()) set.add(conv);
        else set.delete(conv);
        return set;
      });
    },
    [conv],
  );

  const doLogin = useCallback(
    async (name: string, password: string) => {
      try {
        const d = await api.login(name, password);
        setToken(d.token);
        saveToken(d.token);
        setUser(d.user);
        setLoginOpen(false);
        setLoginError(null);
        showToast(`已登录 ${d.user.name}`);
        void refreshConvs();
      } catch (e) {
        setLoginError(e instanceof Error ? e.message : String(e));
      }
    },
    [api, showToast, refreshConvs],
  );

  // 记忆条数：只用于在顶栏提示「记住了几条」，切会话要重新拉
  useEffect(() => {
    if (!hydrated) return;
    if (!RULES_LOCAL || localCfg.enabled) {
      // 线上 Worker 与本地模式都不存服务端事实，直接读本机即可，不触发无意义 404
      setFactCount(local.loadFacts(conv).filter((f) => !f.valid_to).length);
      return;
    }
    let alive = true;
    api
      .facts(conv)
      .then((r) => {
        if (alive) setFactCount((r.items ?? []).filter((f) => !f.valid_to).length);
      })
      .catch(() => {
        if (alive) setFactCount(local.loadFacts(conv).filter((f) => !f.valid_to).length);
      });
    return () => {
      alive = false;
    };
  }, [api, conv, user, inspectorTab, memTick, hydrated, localCfg.enabled]);

  /**
   * 返回键（浏览器/安卓 WebView 都走这条）：有浮层就先关浮层，没有才退出。
   *
   * 不接这一步的话，系统返回会直接把页面退掉 —— 用户只是想关设置，
   * 结果整个应用没了，这是移动端最常被投诉的交互问题之一。
   */
  useEffect(() => {
    const anyOpen = settingsOpen || inspectorTab !== null || drawerOpen || loginOpen;
    if (!anyOpen) return;
    window.history.pushState({ banjuOverlay: true }, "");
    const onPop = () => {
      if (settingsOpen) {
        (document.getElementById("settings-dialog") as HTMLDialogElement | null)?.close();
        setSettingsOpen(false);
      } else if (inspectorTab !== null) setInspectorTab(null);
      else if (drawerOpen) setDrawerOpen(false);
      else if (loginOpen) setLoginOpen(false);
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, [settingsOpen, inspectorTab, drawerOpen, loginOpen]);

  // 落地页试玩带入工作台：把访客刚试过的那句话预填进输入框，零断层衔接
  useEffect(() => {
    try {
      const carried = sessionStorage.getItem("mrw_landing_try");
      if (carried && carried.trim()) {
        sessionStorage.removeItem("mrw_landing_try");
        setSeed({ text: carried.trim(), nonce: Date.now() });
      }
    } catch {
      /* ignore */
    }
  }, []);

  // 快捷复制：Alt+1 / Alt+2 / Alt+3 秒复制最新一轮第 1/2/3 条话术
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
      const idx = e.key === "1" ? 0 : e.key === "2" ? 1 : e.key === "3" ? 2 : -1;
      if (idx < 0) return;
      const latest = [...turns].reverse().find((t) => t.generation?.scripts?.length);
      const text = latest?.generation?.scripts?.[idx];
      if (!text || !latest) return;
      e.preventDefault();
      onCopy(text, latest.analysis?.mentor_ids, latest.her);
      showToast(`已复制第 ${idx + 1} 条`);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [turns, onCopy, showToast]);

  // 按所选聊天对象批量导入本地脱敏记录 + 自动建档 + 本机向量索引（支持单选 / 多选）
  const handleContactImportCommit = useCallback(
    (rawPayload: ContactImportCommit | ContactImportCommit[]) => {
      const list = (Array.isArray(rawPayload) ? rawPayload : [rawPayload]).filter(
        (p) => p && p.contactName.trim(),
      );
      if (!list.length) return;

      let curList = loadLocalConvs();
      let totalAdded = 0;
      let totalFacts = 0;
      let totalRedacted = 0;
      let firstName = "";
      let firstMem = memory;

      const addedConvs: Conversation[] = [];
      const addedMemNames: string[] = [];

      for (const payload of list) {
        const targetName = payload.contactName.trim();
        if (!targetName) continue;
        if (!firstName) firstName = targetName;

        if (!curList.includes(targetName)) {
          curList = [targetName, ...curList];
        }
        if (!convs.some((c) => c.name === targetName) && !addedConvs.some((c) => c.name === targetName)) {
          const nowSec = Math.floor(Date.now() / 1000);
          addedConvs.push({ id: Date.now() + addedConvs.length, name: targetName, created: nowSec, seen: nowSec });
        }

        const nextMem = { ...EMPTY_MEMORY, ...loadMemory(targetName), ...payload.profile };
        saveMemory(targetName, nextMem);
        addedMemNames.push(targetName);
        if (targetName === firstName) firstMem = nextMem;

        const chatRes = rememberChat(targetName, payload.msgs);
        totalAdded += chatRes.added;
        totalRedacted += payload.redactedTotal;

        if (payload.facts.length) {
          totalFacts += payload.facts.length;
          const baseId = Date.now() + totalFacts;
          local.mergeFacts(
            targetName,
            payload.facts.map((txt, idx) => ({ id: baseId + idx, text: txt, kind: "preference" })),
          );
          void rememberVecs(
            payload.facts.slice(-8).map((txt) => ({ kind: "fact" as const, conv: targetName, text: txt })),
          );
        } else {
          const recentHer = payload.msgs.filter((m) => m.side === "她").slice(-6);
          if (recentHer.length) {
            void rememberVecs(
              recentHer.map((m) => ({ kind: "her_said" as const, conv: targetName, text: m.text })),
            );
          }
        }
      }

      saveLocalConvs(curList);
      if (addedConvs.length) {
        setConvs((prev) => [...addedConvs, ...prev]);
      }
      if (addedMemNames.length) {
        setMemoryNames((prev) => {
          const next = new Set(prev);
          for (const n of addedMemNames) next.add(n);
          return next;
        });
      }

      if (firstName) {
        setConv(firstName);
        setMemory(firstMem);
      }
      setMemTick((v) => v + 1);
      setDrawerOpen(false);
      showToast(
        list.length === 1
          ? `已为「${firstName}」导入 ${totalAdded} 条脱敏记录，自动建档并记住 ${totalFacts} 条要点` +
            (totalRedacted > 0 ? `（脱敏 ${totalRedacted} 处）` : "")
          : `已导入 ${list.length} 位对象（共 ${totalAdded} 条脱敏记录，提取 ${totalFacts} 条记忆）`,
      );
      if (firstName && totalAdded >= 15) {
        void distillProfileForConv(firstName, true);
      }
    },
    [convs, distillProfileForConv, memory, rememberVecs, showToast],
  );

  // 引擎 Worker 的 health 不带 providers（只有 version/engine/quota 这些开关），
  // 直接写 `health?.providers[0]` 会在「有 health、没 providers」时抛
  // TypeError: Cannot read properties of undefined (reading '0')，整个页面白屏。
  // 引擎 Worker 不报 providers：以前「—」会被顶栏标成「本地」，可发布版根本没有
  // 浏览器内核（判断和写话术都在服务器上）。后端在线就直说「服务端」，别误导。
  const provider = health?.providers?.[0] ?? (health?.ok ? "服务端" : "—");
  // 后端只要有一条真模型（不是 stub），用户就不用填任何东西
  const serverReady = (health?.providers ?? []).some((p) => p && p !== "stub");
  // 后端在不在做判断：引擎 Worker（banju-api）只回 ok/engine/corpus/generate，
  // 没有 providers 字段。只看 providers 的话，线上永远被当成「纯静态网页」，
  // 设置页还劝人去开本地模式——文案和事实正好相反。
  const serverJudge = Boolean(health?.ok);
  const quotaTotal = user ? user.quota : account ? account.quota : null;
  const quotaUsed = user ? user.used_today : account ? (account.used_today ?? 0) : null;
  const quotaLeft =
    quotaTotal !== null && quotaUsed !== null ? Math.max(0, quotaTotal - quotaUsed) : null;

  // IndexedDB 是异步的：装完再渲染骨架，避免纯白文字闪屏
  if (!hydrated) {
    return (
      <div className="boot-skeleton" aria-busy="true" aria-label="正在加载工作台">
        <div className="boot-rail" />
        <div className="boot-main">
          <div className="boot-topbar" />
          <div className="boot-center">
            <div className="boot-card" />
          </div>
          <div className="boot-topbar" />
        </div>
      </div>
    );
  }

  const showWelcome = turns.length === 0 && !streaming && !coach;
  const askStatus = coach?.busy
    ? (coach.progress ? "正在回答…" : coach.status || "检索策略中…")
    : undefined;
  return (
    <div className={`app${collapsed ? " rail" : ""}`}>
      <Sidebar
        convs={convs}
        active={conv}
        memoryNames={memoryNames}
        onSelect={(name) => {
          haptic(6);
          switchView(() => {
            setConv(name);
            setDrawerOpen(false);
          });
        }}
        onCreate={createConv}
        onRename={renameConv}
        onDelete={deleteConv}
        onReorder={(order) => void reorderConv(order)}
        onExport={() => {
          void local.downloadBundle().then((n) => {
            showToast(n ? `已导出 ${n} 个会话` : "没有可导出的记录");
          });
        }}
        onImportFile={async (f: File) => {
          try {
            const r = local.importBundle(await f.text());
            showToast(`导入完成：新增 ${r.added} 轮，跳过重复 ${r.skipped} 轮`);
            void refreshConvs();
            void loadTurns(conv);
            setMemTick((x) => x + 1);
          } catch (e) {
            showToast(e instanceof Error ? e.message : "导入失败");
          }
        }}
        onImportContact={() => {
          setDrawerOpen(false);
          setContactImportOpen(true);
        }}
        accountEmail={account?.email ?? null}
        quotaLeft={quotaLeft}
        quotaTotal={quotaTotal}
        onAuthClick={() => setAccountOpen(true)}
        onOpenSettings={() => setSettingsOpen(true)}
        onOpenSupport={() => setSupportOpen(true)}
        collapsed={collapsed}
        onToggle={() => setCollapsed((v) => !v)}
        open={drawerOpen}
        onCloseOverlay={() => setDrawerOpen(false)}
      />

      <main className="workspace">
        <TopBar
          health={health}
          user={user}
          provider={provider}
          quotaLeft={quotaLeft}
          quotaTotal={quotaTotal}
          conv={conv}
          memorySaved={memoryNames.has(conv)}
          onOpenSettings={() => setSettingsOpen(true)}
          onOpenSupport={() => setSupportOpen(true)}
          onOpenMemory={() => setInspectorTab("memory")}
          onOpenProfile={() => setInspectorTab("profile")}
          onOpenCoach={() => setInspectorTab("coach")}
          onReadWeChat={() => void readWeChat(false)}
          wechatBusy={wechatBusy}
          factCount={factCount}
          busy={busy}
          theme={theme}
          onThemeChange={setTheme}
          onOpenSidebar={() => setDrawerOpen(true)}
          onAuthClick={() => setAccountOpen(true)}
          accountEmail={account?.email ?? null}
          centerSlot={
            <DynamicIsland
              phase={phase}
              count={
                streaming
                  ? streaming.reply
                    ? 1
                    : 0
                  : (turns[turns.length - 1]?.generation?.scripts?.length ?? 0)
              }
              started={startedAt}
              busy={busy}
              askStatus={askStatus}
              toast={toast}
              healthOk={health?.ok === true}
              online={online}
            />
          }
        />

        <div
          className="transcript"
          ref={scrollRef}
          onScroll={(e) => {
            const el = e.currentTarget;
            const gap = el.scrollHeight - el.scrollTop - el.clientHeight;
            followLatest.current = gap <= 64;
            setShowJump(!followLatest.current);
          }}
        >
          <div className={"transcript-inner" + (showWelcome ? " is-empty" : "")}>
            <ModelBanner health={health} />
            <RelationStrip state={relation} persona={persona} stage={stage} />
            {cooldown ? (
              <section className="workflow-note" aria-label="会话冷却">
                <div>
                  <strong>{cooldown.ready ? "冷却期已满" : "冷却中"}</strong>
                  <p>{cooldown.ready ? "可以从一个新话题轻松开场。" :
                    `${new Date(cooldown.since + 2 * DAY_MS).toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })} 起可生成开场`}</p>
                </div>
                <button type="button" className="workflow-button" disabled={!cooldown.ready || !online || busy || writingTask?.busy}
                  onClick={() => void runWritingTask("restart")}>换话题重启</button>
              </section>
            ) : null}

            {showWelcome ? (
              <div className="empty">
                <span className="empty-mark" aria-hidden="true">半</span>
                <h2 className="empty-title">从一句聊天开始</h2>
                <p className="hint empty-hint">
                  贴一句原话、整段聊天或一张截图。半句先判断，再帮你想怎么回。
                </p>
                <p className="examples-label">试一个场景</p>
                <div className="examples" aria-label="示例场景">
                  {EXAMPLES.map((ex) => (
                    <button
                      key={ex.text}
                      className="example"
                      type="button"
                      onClick={() => setSeed({ text: ex.text, nonce: Date.now() })}
                    >
                      <span className="example-label">{ex.label}</span>
                      <span className="example-text">{ex.text}</span>
                      <span className="example-arrow" aria-hidden="true">
                        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round">
                          <path d="M3.5 8h9M8.5 4l4 4-4 4" />
                        </svg>
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            ) : null}

            {groupTurns(turns).map((group) => (
              <section className="day-group" key={group.key}>
                <div className="day-sep">
                  <span>{group.label}</span>
                </div>
                {group.items.map(({ turn: t, index: i, tight, showTime }) => (
                  <TurnCard
                    key={t.id ?? `${i}-${t.ts ?? ""}-${t.her}`}
                    turn={t}
                    conv={conv}
                    tight={tight}
                    showTime={showTime}
                    onCopy={onCopy}
                    onNeedLogin={() => setAccountOpen(true)}
                    isLoggedIn={Boolean(account?.code)}
                    onOpenMember={() => setMemberOpen(true)}
                    onClarify={(answer) => {
                      // 区分「上文语境补充」（如刚约好/刚说晚安/一直敷衍）和「她的长期档案事实」
                      const isCtxHint = /刚约好|她挺开心|刚说晚安|去忙了|一直很敷衍|刚聊日常/.test(answer);
                      if (conv && !isCtxHint) absorbProfile(conv, answer);
                      void run(t.her, isCtxHint ? [`上文语境：${answer}`] : [], undefined, undefined, false, t);
                    }}
                    onRetry={(her) => {
                      if (t.analysis?.mentor_ids?.length) {
                        void api
                          .feedback({ kind: "retried", ids: t.analysis.mentor_ids })
                          .catch(() => {});
                      }
                      if (RULES_LOCAL) void run(her, [], undefined, t.generation?.scripts ?? [], true, t);
                      else void shiftTone(t, t.generation?.tone ?? "default");
                    }}
                    onGenerateScripts={() => void generateForTurn(t)}
                    genBusy={genBusyTs !== null && genBusyTs === (t.ts ?? -1)}
                    onTone={
                      !RULES_LOCAL && t.generation?.scripts?.length
                        ? (tone) => void shiftTone(t, tone)
                        : undefined
                    }
                    toneBusy={toneBusyTs !== null && toneBusyTs === (t.ts ?? -1)}
                    onAsk={() => {
                      const blk = (name: string) =>
                        t.blocks?.find((b) => b.name === name)?.body ?? "";
                      const parts = [blk("回不回"), blk("情绪"), blk("阶段"), blk("吸引")].filter(
                        Boolean,
                      );
                      setAskRefs(
                        `她这句：${t.her}${parts.length ? `（判断：${parts.join(" / ")}）` : ""}`,
                      );
                    }}
                  />
                ))}
              </section>
            ))}

            {writingTask?.conv === conv ? (
              <section className="turn workflow-result" aria-label={writingTask.kind === "draft" ? "发前体检" : "换话题重启"} aria-busy={writingTask.busy} aria-live="polite">
                <div className="coach-head">
                  <strong>{writingTask.kind === "draft" ? "发前体检" : "换话题重启"}</strong>
                  {!writingTask.busy ? <button type="button" className="workflow-button" onClick={() => setWritingTask(null)}>关闭</button> : null}
                </div>
                {writingTask.draft ? <p className="workflow-draft">{writingTask.draft}</p> : null}
                {writingTask.busy ? <p className="hint">{writingTask.kind === "draft" ? "正在检查草稿…" : "正在写开场…"}</p> : null}
                {writingTask.result?.meta?.[0]?.subtext ? <p>{writingTask.result.meta[0].subtext}</p> : null}
                {writingTask.result?.scripts?.map((script, i) => (
                  <div className="say" key={script}>
                    <span className="say-body">
                      <span className="say-badge">{writingTask.result?.meta?.[i]?.angle ?? `版本 ${i + 1}`}</span>
                      <span className="txt">{script}</span>
                    </span>
                    <button type="button" className="copy workflow-button" onClick={() => void onCopy(script)}>复制</button>
                  </div>
                ))}
                {writingTask.error ? (
                  <div className="workflow-note">
                    <p role="status">{writingTask.error}</p>
                    {writingTask.kind === "draft" || cooldown?.ready ? (
                      <button type="button" className="workflow-button" disabled={!online || busy} onClick={() => void runWritingTask(writingTask.kind, writingTask.draft)}>重试</button>
                    ) : null}
                  </div>
                ) : null}
              </section>
            ) : null}

            {coach ? (
              <section className="turn coach-turn" aria-label="问教练" aria-busy={coach.busy}>
                <div className="coach-head">
                  <span className="coach-label">教练</span>
                  <span className="coach-q">{coach.question}</span>
                  {!coach.busy ? (
                    <button className="link-btn" type="button" onClick={() => dismissCoach(conv)}>
                      收起
                    </button>
                  ) : null}
                </div>
                <div className="coach-context">
                  <span>参考{coach.contextCount ? "最近 " + coach.contextCount + " 句" : "当前提问"}{coach.hasArchive ? " · 关系档案" : ""}{coach.history.length ? " · 最近 " + coach.history.length + " 轮追问" : ""}</span>
                  {!coach.busy && (coach.answer || coach.history.length) ? (
                    <button className="link-btn" type="button" onClick={() => dismissCoach(conv, true)}>清空追问</button>
                  ) : null}
                </div>
                {coach.history.length ? (
                  <ol className="coach-history" aria-label="最近追问，从新到旧" tabIndex={0}>
                    {[...coach.history].reverse().map(({ question, answer }, i) => (
                      <li key={i}>
                        <p className="coach-history-q">{question}</p>
                        <p className="coach-history-a">{answer}</p>
                      </li>
                    ))}
                  </ol>
                ) : null}
                {coach.busy ? (
                  coach.progress ? <p className="coach-a">{coach.progress}</p> :
                    <p className="hint">{askStatus}</p>
                ) : coach.error ? (
                  <p className="hint" role="status">{coach.error}</p>
                ) : (
                  <>
                    {coachAdvice ? <p className="coach-a">{coachAdvice}</p> : null}
                    {coach.scripts?.length ? (
                      <div className="coach-say-list" aria-label="可直接发的回复">
                        {coach.scripts.map(({ angle, text }) => (
                          <div className="say" key={text}>
                            <span className="say-body"><span className="say-badge">{angle}</span><span className="txt">{text}</span></span>
                            <button className="copy workflow-button" type="button" aria-label={"复制" + angle} onClick={() => void onCopy(text, undefined, coach.her)}>复制</button>
                          </div>
                        ))}
                      </div>
                    ) : null}
                    {coach.next_step ? <p className="coach-a"><strong>下一步</strong> {coach.next_step}</p> : null}
                    {coach.avoid ? <p className="coach-a"><strong>避坑</strong> {coach.avoid}</p> : null}
                    {coachReferences.length ? (
                      <div className="coach-references" aria-label="参考摘要">
                        <span className="coach-reference-counts">{coachReferences.map((count, index) => (
                          <span className="coach-reference-count" key={count}>{index ? " · " : ""}{count}</span>
                        ))}</span>
                        {coach.reference_summary?.tags?.slice(0, 2).map((tag) => <span className="coach-reference-tag" key={tag} title={tag}>{tag}</span>)}
                      </div>
                    ) : null}
                  </>
                )}
              </section>
            ) : null}

            {phase && (busy || phase === "writing") ? (
              <ProcessTrace
                phase={phase}
                count={
                  // 流式的时候话术还没进 turns，只有 streaming.reply 这一条在长；
                  // 所以先按「来了一条」算，落地之后再按真实条数。
                  streaming
                    ? streaming.reply
                      ? 1
                      : 0
                    : (turns[turns.length - 1]?.generation?.scripts?.length ?? 0)
                }
                started={startedAt}
              />
            ) : null}

            {streaming ? (
              <TurnCard
                streaming
                turn={{
                  her: streaming.her,
                  ts: Date.now() / 1000,
                  blocks: streaming.verdict
                    ? [{ name: "回不回", body: streaming.verdict }]
                    : [],
                  analysis: { reply: { should: true } },
                  generation: { scripts: streaming.reply ? [streaming.reply] : [] },
                }}
                onCopy={onCopy}
                onNeedLogin={() => setAccountOpen(true)}
              />
            ) : null}

            {error ? (
              <div className="turn">
                <div className="error-card">
                  {error}
                  {lastArgs?.conv === conv ? (
                    <button
                      className="link-btn"
                      type="button"
                      onClick={() => void run(lastArgs.text, lastArgs.context, lastArgs.draft, undefined, false, lastArgs.replay, lastArgs.round)}
                    >
                      重试
                    </button>
                  ) : null}
                </div>
              </div>
            ) : null}

          </div>
        </div>

  



      {/* 断网：壳子和历史在本地，判断和话术在服务端。先讲清楚能做什么，
          别让人贴完一段话、点了判断才发现发不出去。 */}
      {!online ? (
        <div className="offline-banner" role="status">
          <span className="offline-dot" aria-hidden="true" />
          <span><b>现在没有网络</b>：历史对话和关系档案还能翻；判断和写话术要等联网。</span>
        </div>
      ) : null}

      {/* 手机上最容易卡住的地方：能判断、但生成话术要用我们的模型 → 必须登录。
          这里提前说清楚，别等他点完判断才发现。 */}
      {localCfg.enabled && hostedServer(localCfg) && !(localCfg.relayToken || "").trim() && !account ? (
        <div className="login-banner">
          <span className="login-banner-copy">
            <span className="login-copy-full">登录后就能生成话术（注册即试用 7 天 · 每天 15 次）</span>
            <span className="login-copy-compact">登录后生成话术<br />注册试用 7 天 · 每天 15 次</span>
          </span>
          <button className="link-btn" type="button" onClick={() => setAccountOpen(true)}>
            登录 / 注册
          </button>
        </div>
      ) : null}

      {pendingClipboardAgent ? (
        <div className="wechat-filter-banner" role="status">
          <div className="wechat-filter-banner-text">
            <span className="wechat-filter-pill">v6.0 作战包已复制 · {pendingClipboardAgent.battlegroundName}</span>
            <span>粘贴发给豆包 / Gemini 桌面端，复制回复后点右侧一键回填三轨</span>
          </div>
          <div className="wechat-filter-actions">
            <button
              type="button"
              className="btn primary sm"
              onClick={async () => {
                const bridge = getDesktopBridgeApi();
                const clip = bridge?.readClipboard
                  ? await bridge.readClipboard()
                  : await navigator.clipboard.readText().catch(() => "");
                if (!clip || !clip.trim()) {
                  showToast("剪贴板里还没有回复文本，先在豆包 / Gemini 点复制");
                  return;
                }
                pendingClipboardAgent.resolveRaw(clip);
              }}
            >
              读取剪贴板回填三轨
            </button>
            <button
              type="button"
              className="link-btn"
              onClick={() => pendingClipboardAgent.cancel()}
            >
              取消
            </button>
          </div>
        </div>
      ) : null}

      {wechatFiltered ? (
        <div className="wechat-filter-banner" role="status">
          <div className="wechat-filter-banner-text">
            <span className="wechat-filter-pill">已自动过滤 · {wechatFiltered.label}</span>
            <span>{wechatFiltered.reason}（未消耗额度）</span>
          </div>
          <div className="wechat-filter-actions">
            <button
              type="button"
              className="link-btn"
              onClick={() => void readWeChat(true)}
            >
              仍要识别
            </button>
            <button
              type="button"
              className="link-btn"
              aria-label="关闭提示"
              onClick={() => setWechatFiltered(null)}
            >
              ✕
            </button>
          </div>
        </div>
      ) : null}

      <Composer
          api={api}
          busy={busy || Boolean(writingTask?.busy)}
          offline={!online}
          conv={conv}
          memorySaved={memoryNames.has(conv)}
          modePrefs={modePrefs}
          onModePrefs={setModePrefs}
          hint={clueHint}
          onSend={(text, context, draft) => {
            followLatest.current = true;
            void run(text, context, draft);
          }}
          onImportChat={importChat}
          onMoments={saveMoments}
          onDraftReview={(draft) => void runWritingTask("draft", draft)}
          pendingAction={pendingSent?.conv === conv ? (
            <div className="workflow-note sent-confirm">
              <span className="sent-preview" title={pendingSent.text}>{pendingSent.text}</span>
              <button type="button" className="workflow-button" onClick={markSent}>我已发这句</button>
              <button type="button" className="workflow-button" onClick={() => setPendingSent(null)}>关闭</button>
            </div>
          ) : null}
          seed={seed}
          showJump={showJump && Boolean(turns.length || coach || writingTask)}
        onJumpBottom={() => {
          const el = scrollRef.current;
          if (!el) return;
          followLatest.current = true;
          el.scrollTo({ top: el.scrollHeight, behavior: "instant" });
          setShowJump(false);
        }}
        onClear={() => {
            setError(null);
          }}
        onAsk={(q) => void runAsk(q)}
        askBusy={askBusy}
        askChip={askRefs}
        onClearAskChip={() => setAskRefs(null)}
        nowDoing={nowDoing}
        onNowDoingChange={handleNowDoingChange}
        aggressiveMode={aggressiveMode}
        onToggleAggressive={toggleAggressiveMode}
        onOpenProfile={() => setInspectorTab("profile")}
        />
      </main>

      <InspectorDrawer
        open={inspectorTab !== null}
        tab={inspectorTab ?? "coach"}
        onTabChange={(t) => setInspectorTab(t)}
        onClose={() => setInspectorTab(null)}
        her={turns.length ? turns[turns.length - 1].her : ""}
        ctx={turns.slice(0, -1).map((t) => t.her).filter(Boolean)}
        turns={turns.map((t) => ({ her: t.her }))}
        fullTurns={turns}
        onDrill={() => {
          setInspectorTab(null);
          setDrillOpen(true);
        }}
        onReviewTimeline={(prompt) => {
          setInspectorTab(null);
          void runAsk(prompt);
        }}
        onRescanProfile={() => void rescanProfileFromHistory(conv)}
        onDistillProfile={() => void distillProfileForConv(conv, false)}
        distillBusy={distillBusy}
        memory={memory}
        onMemoryChange={onMemoryChange}
        api={api}
        localFacts={localCfg.enabled ? () => local.loadFacts(conv) : undefined}
        fallbackFacts={() => local.loadFacts(conv)}
        onClearLocalFacts={() => {
          local.clearFacts(conv);
          deleteConvLocalVecs(conv);
        }}
        conv={conv}
        factCount={factCount}
        onToast={showToast}
        onChanged={() => setMemTick((v) => v + 1)}
        onOpenContactImport={() => {
          setInspectorTab(null);
          setContactImportOpen(true);
        }}
      />

      <ContactImportDialog
        open={contactImportOpen}
        onClose={() => setContactImportOpen(false)}
        defaultContact={conv}
        existingProfile={memory}
        onCommit={handleContactImportCommit}
      />

      <DrillView open={drillOpen} onClose={() => setDrillOpen(false)} onToast={showToast} />

      <SettingsDialog
        theme={theme}
        onThemeChange={setTheme}
        localCfg={localCfg}
        offlineCapable={OFFLINE_CAPABLE}
        onLocalChange={(cfg) => {
          // 发布版永远按服务端跑：把 enabled 钉死，别让旧配置又把它打开
          const next: StoredProvider = OFFLINE_CAPABLE
            ? (cfg as StoredProvider)
            : { ...(cfg as StoredProvider), enabled: false };
          setLocalCfg(next);
          saveCfg(next);
        }}
        api={api}
        open={settingsOpen}
        onClose={() => {
          setSettingsOpen(false);
          try { localStorage.setItem("mrw_setup_done", "1"); } catch { /* 忽略 */ }
        }}
        onChanged={() => {
          void api.health().then(setHealth).catch(() => undefined);
        }}
        onUpgrade={() => setMemberOpen(true)}
        serverReady={serverReady}
        serverJudge={serverJudge}
        serverModel={
          (health as { active_model?: string } | null)?.active_model ??
          (localCfg.enabled || !OFFLINE_CAPABLE ? HOSTED_MODEL : "")
        }
                onMeChange={(m) => setMe(m)}
        />

      <AccountDialog
        open={accountOpen}
        account={account}
        onClose={() => setAccountOpen(false)}
        onLoggedIn={onLoggedIn}
        onLoggedOut={() => {
          setAccount(null);
          saveAccount(null);
          autoUnlockTurnRef.current = null;
          const next = { ...localCfg, relayToken: "" };
          setLocalCfg(next);
          saveCfg(next);
          try {
            localStorage.removeItem("mrw_quota");
          } catch {
            /* ignore */
          }
        }}
        resetToken={resetToken}
        onResetDone={() => setResetToken(null)}
        notify={showToast}
        onUpgrade={() => setMemberOpen(true)}
      />

      <MeOnboardingDialog
        open={meOnboardingOpen}
        onClose={() => setMeOnboardingOpen(false)}
        onSaved={(nextMe) => {
          setMe(nextMe);
          showToast(hasMe(nextMe) ? "已保存你的档案，半句会按你的真实情况写回复" : "已跳过，随时可在设置里补充");
        }}
      />

      <SupportDialog
        open={supportOpen}
        onClose={() => setSupportOpen(false)}
        defaultContact={account?.email ?? ""}
        notify={showToast}
      />

      <MembershipDialog
        open={memberOpen}
        account={account}
        onClose={() => setMemberOpen(false)}
        onChanged={() => void onMemberChanged()}
        notify={showToast}
        onNeedLogin={() => setAccountOpen(true)}
      />

      <LoginDialog
        open={loginOpen}
        error={loginError}
        onClose={() => setLoginOpen(false)}
        onSubmit={doLogin}
      />
    </div>
  );
}
