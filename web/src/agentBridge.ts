/**
 * 桌面端通用 Agent 旗舰桥接前端配置与剪贴板桥状态管理（配置仅存本机 localStorage，绝不上传云端）。
 */

export type DesktopAgentMode =
  | "cloud"
  | "doubao_ark"
  | "openai_compat"
  | "cli"
  | "ollama"
  | "clipboard";

export type CliProviderId = "agy" | "claude" | "codex" | "gemini" | "custom";

export interface DesktopAgentConfig {
  enabled: boolean;
  mode: DesktopAgentMode;
  cliProvider: CliProviderId;
  cliCustomBin: string;
  cliCustomArgs: string;
  baseUrl: string;
  apiKey: string;
  model: string;
  /** 本地/外部 Agent 超时或异常时，是否自动退回半句云端 Prompt OS v6.0 */
  fallbackToCloud: boolean;
}

export interface DetectedAgentsInfo {
  ok: boolean;
  clis: { id: string; label: string; available: boolean; path: string }[];
  ollama: { running: boolean; baseUrl: string; models: string[] };
  lmStudio: { running: boolean; baseUrl: string; models: string[] };
  desktopApps: { id: string; name: string; installed: boolean }[];
}

export interface CompiledTurnPacket {
  version: string;
  battleground: string;
  battleground_name: string;
  system: string;
  few_shot: { role: "user" | "assistant"; content: string }[];
  user: string;
  merged_prompt: string;
}

export interface PendingClipboardTurn {
  id: string;
  battlegroundName: string;
  herText: string;
  promptLen: number;
  createdAt: number;
  resolveRaw: (raw: string) => void;
  cancel: () => void;
}

const STORAGE_KEY = "banju_desktop_agent_cfg_v1";

export const DEFAULT_DESKTOP_AGENT_CONFIG: DesktopAgentConfig = {
  enabled: false,
  mode: "doubao_ark",
  cliProvider: "agy",
  cliCustomBin: "",
  cliCustomArgs: "",
  baseUrl: "https://ark.cn-beijing.volces.com/api/v3",
  apiKey: "",
  model: "",
  fallbackToCloud: true,
};

export const AGENT_MODE_PRESETS: {
  mode: DesktopAgentMode;
  label: string;
  hint: string;
  defaultBaseUrl?: string;
}[] = [
  {
    mode: "doubao_ark",
    label: "豆包旗舰 (火山方舟 Ark)",
    hint: "填火山方舟 API Key 与 Doubao Pro 接入点 ID，半句大脑编译 v6.0 作战包后秒出流式三轨。",
    defaultBaseUrl: "https://ark.cn-beijing.volces.com/api/v3",
  },
  {
    mode: "cli",
    label: "本机 Agent CLI (agy / claude / codex / gemini)",
    hint: "直接调用你电脑上登录好的 Antigravity (agy)、Claude Code、Codex 或 Gemini CLI 旗舰额度。",
  },
  {
    mode: "ollama",
    label: "本机 Ollama / LM Studio",
    hint: "0 费用纯本地运行（可直接挂载你微调好的 Qwen3.5-9B v2 GGUF 专属 Mikey 模型）。",
    defaultBaseUrl: "http://127.0.0.1:11434/v1",
  },
  {
    mode: "openai_compat",
    label: "OpenAI 兼容旗舰 (DeepSeek / Gemini / OpenRouter)",
    hint: "兼容 DeepSeek 满血版、Gemini API、OpenRouter、硅基流动等任意 OpenAI 接口。",
    defaultBaseUrl: "https://api.deepseek.com/v1",
  },
  {
    mode: "clipboard",
    label: "豆包 / Gemini 桌面端（零风控剪贴板桥）",
    hint: "不劫持窗口、永不封号：自动复制 v6.0 作战包 → 你贴给豆包/Gemini 发完复制回复 → 一键回填三轨。",
  },
];

export function hasDesktopAgentBridge(): boolean {
  if (typeof window === "undefined") return false;
  const d = (window as unknown as { banjuDesktop?: Record<string, unknown> }).banjuDesktop;
  return Boolean(d && d.isDesktop && typeof d.agentGenerate === "function");
}

export function getDesktopBridgeApi() {
  if (typeof window === "undefined") return null;
  const d = (window as unknown as {
    banjuDesktop?: {
      isDesktop?: boolean;
      detectAgents?: () => Promise<DetectedAgentsInfo>;
      agentGenerate?: (
        cfg: DesktopAgentConfig,
        packet: CompiledTurnPacket,
      ) => Promise<{
        ok: boolean;
        raw?: string;
        model?: string;
        latencyMs?: number;
        awaitingClipboard?: boolean;
        battleground_name?: string;
        error?: string;
      }>;
      testAgent?: (
        cfg: DesktopAgentConfig,
      ) => Promise<{ ok: boolean; latencyMs?: number; model?: string; sample?: string; error?: string }>;
      readClipboard?: () => Promise<string>;
      writeClipboard?: (text: string) => Promise<boolean>;
    };
  }).banjuDesktop;
  return d?.isDesktop ? d : null;
}

export function loadDesktopAgentConfig(): DesktopAgentConfig {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULT_DESKTOP_AGENT_CONFIG };
    const p = JSON.parse(raw) as Partial<DesktopAgentConfig>;
    return {
      ...DEFAULT_DESKTOP_AGENT_CONFIG,
      ...p,
      enabled: Boolean(p.enabled),
      fallbackToCloud: p.fallbackToCloud !== false,
    };
  } catch {
    return { ...DEFAULT_DESKTOP_AGENT_CONFIG };
  }
}

export function saveDesktopAgentConfig(cfg: DesktopAgentConfig): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(cfg));
  } catch {
    /* ignore storage quota */
  }
}

export function describeAgentBadge(cfg: DesktopAgentConfig): string {
  if (!cfg.enabled || cfg.mode === "cloud") return "半句云端 v6.0";
  if (cfg.mode === "doubao_ark") return `豆包旗舰 · ${cfg.model || "Ark"}`;
  if (cfg.mode === "cli") return `${cfg.cliProvider.toUpperCase()} Agent`;
  if (cfg.mode === "ollama") return `Ollama · ${cfg.model || "本地模型"}`;
  if (cfg.mode === "openai_compat") return `旗舰 API · ${cfg.model || "自定义"}`;
  if (cfg.mode === "clipboard") return "桌面端剪贴板桥";
  return "Agent桥接";
}

// 消费级豆包/Gemini 桌面端剪贴板桥等待队列（单活，给 App.tsx 渲染悬浮一键回填条）
type Listener = (pending: PendingClipboardTurn | null) => void;
let currentPending: PendingClipboardTurn | null = null;
const listeners = new Set<Listener>();

function emitPending() {
  for (const fn of listeners) {
    try {
      fn(currentPending);
    } catch {
      /* ignore */
    }
  }
}

export function subscribePendingClipboardTurn(fn: Listener): () => void {
  listeners.add(fn);
  fn(currentPending);
  return () => listeners.delete(fn);
}

export function waitForClipboardBridgeReply(meta: {
  battlegroundName: string;
  herText: string;
  promptLen: number;
}): Promise<string> {
  if (currentPending) currentPending.cancel();
  return new Promise<string>((resolve, reject) => {
    const entry: PendingClipboardTurn = {
      id: String(Date.now()),
      battlegroundName: meta.battlegroundName,
      herText: meta.herText,
      promptLen: meta.promptLen,
      createdAt: Date.now(),
      resolveRaw: (raw) => {
        if (currentPending?.id === entry.id) {
          currentPending = null;
          emitPending();
        }
        resolve(raw);
      },
      cancel: () => {
        if (currentPending?.id === entry.id) {
          currentPending = null;
          emitPending();
        }
        reject(new Error("已取消剪贴板回填"));
      },
    };
    currentPending = entry;
    emitPending();
  });
}
