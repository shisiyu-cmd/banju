// 后端接口封装。token 闭包在工厂里，组件不必每次传。

import type {
  AnalyzeResponse,
  WritingVerdict,
  WritingTask,
  TurnResponse,
  Conversation,
  Health,
  FactItem,
  FactsResponse,
  HistoryResponse,
  Me,
  OcrResult,
  ParseResult,
  ModelOption,
  ProviderInput,
  ProvidersResponse,
  ScriptMeta,
  TurnTone,
  UserMemItem,
  EmbedItem,
} from "./types";

import { apiBase } from "./core/remote";
import { deviceId } from "./providercfg";
import {
  describeAgentBadge,
  getDesktopBridgeApi,
  hasDesktopAgentBridge,
  loadDesktopAgentConfig,
  waitForClipboardBridgeReply,
  type CompiledTurnPacket,
} from "./agentBridge";

export class ApiError extends Error {
  readonly status: number;
  readonly payload: Record<string, unknown>;

  constructor(message: string, status: number, payload: Record<string, unknown>) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.payload = payload;
  }
}

export interface AnalyzeArgs {
  text: string;
  context: string[];
  conv: string;
  /** 关系档案：**只存在浏览器本地**，每轮随请求上去，服务端不落库。 */
  memory?: {
    profile: string;
    stage: string;
    taboo: string;
    name?: string;
    age?: string;
    mbti?: string;
    zodiac?: string;
    likes?: string;
    met?: string;
  };
  /** 她以前说过的事（存在浏览器，随请求带上） */
  facts?: FactItem[];
  /** 我是谁（城市/学校/目标/加没加微信）：服务端据此拼系统提示词 */
  me?: Record<string, unknown> | null;
  /** 她的资料卡（名字/城市/阶段）：同上 */
  rel?: Record<string, unknown> | null;
  /** 输入里带着「我想回：…」时，把这句话一起交上去改 */
  draft?: string;
  verdict?: WritingVerdict;
  purpose?: WritingTask;
  cooldown_since?: number;
  /** 「换个说法」时上一批话术：让服务端别再给同样的 */
  avoid?: string[];
  /** 一键调档：default / playful / steady / direct / aggressive */
  tone?: TurnTone;
  /** 推进模式：normal / direct */
  mode?: "normal" | "direct";
  /** 浏览器本机检索召回的用户记忆与话术风格（仅随本次请求带上，服务端不落库） */
  user_mem?: UserMemItem[];
  /** 一张判断卡一个 round：服务端据此让 relay 幂等扣额度 */
  round?: string;
  /** 账号码：服务端写话术时用它向 relay 扣额度 */
  token?: string;
}

export interface CallOptions {
  /** 401 时回调，让 UI 清掉登录态。 */
  onUnauthorized?: () => void;
}

function requestContext(context: AnalyzeArgs["context"]): string[] {
  return (context ?? []).slice(-120).map((line) => [...line].slice(0, 500).join(""));
}

export interface StreamHandlers {
  /** 判断 / 回不回 已经算好，可以先渲染 */
  onMeta?: (meta: StreamMeta) => void;
  /** 模型开始生成（provider 名） */
  onStart?: (provider: string) => void;
  /** 句子增量 */
  onDelta?: (text: string) => void;
  /** 完整结果，和 /api/analyze 同构 */
  onDone?: (data: AnalyzeResponse) => void;
  onQuota?: (q: { limit: number; used: number; left: number }) => void;
  onError?: (message: string) => void;
}

export interface StreamMeta {
  blocks: { name: string; body: string }[];
  analysis: Partial<AnalyzeResponse["analysis"]>;
  routing: { scenes: string[]; scene_names: string[] };
}

/** 把 SSE 的字节流拆成 (event, data) 对。 */
async function* readSSE(body: ReadableStream<Uint8Array>) {
  const reader = body.getReader();
  const decoder = new TextDecoder("utf-8");
  let buf = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    let idx = buf.indexOf("\n\n");
    while (idx >= 0) {
      const chunk = buf.slice(0, idx);
      buf = buf.slice(idx + 2);
      let event = "message";
      const dataLines: string[] = [];
      for (const line of chunk.split("\n")) {
        if (line.startsWith("event:")) event = line.slice(6).trim();
        else if (line.startsWith("data:")) dataLines.push(line.slice(5).trim());
      }
      if (dataLines.length) {
        try {
          yield { event, data: JSON.parse(dataLines.join("\n")) as unknown };
        } catch {
          /* 半截 JSON 丢掉，下一轮补上 */
        }
      }
      idx = buf.indexOf("\n\n");
    }
  }
}

function createApi(getToken: () => string, opts: CallOptions = {}) {
  const embedCache = new Map<string, EmbedItem>();
  const embedPending = new Map<string, Promise<EmbedItem | null>>();

  /** 后端地址：构建期注入的 banju-api / 设置里填的 / 同源（返回空串）。 */
  function urlOf(path: string): string {
    const base = apiBase();
    return base ? base + path : path;
  }

  async function request<T>(
    path: string,
    init: {
      method?: "GET" | "POST" | "DELETE";
      body?: unknown;
      headers?: Record<string, string>;
    } = {},
  ): Promise<T> {
    const headers: Record<string, string> = { ...(init.headers ?? {}) };
    const token = getToken();
    if (token) headers["X-Token"] = token;
    if (init.body !== undefined) headers["Content-Type"] = "application/json";

    let res: Response;
    try {
      res = await fetch(urlOf(path), {
        method: init.method ?? (init.body !== undefined ? "POST" : "GET"),
        headers,
        body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
      });
    } catch {
      // fetch 只在网络层失败时 reject（断网、DNS、被墙、服务挂了）。
      // 别把 「Failed to fetch」原样丢给用户：告诉他现在发生什么、等会儿再点。
      throw new ApiError("现在连不上服务：检查一下网络，联网后再判断。", 0, {});
    }

    return parseResponse<T>(res);
  }

  async function parseResponse<T>(res: Response): Promise<T> {
    if (res.status === 401) opts.onUnauthorized?.();
    let data: Record<string, unknown> = {};
    let parsed = true;
    try {
      data = (await res.json()) as Record<string, unknown>;
    } catch {
      parsed = false;
    }

    // 服务返回了非 JSON —— 最典型的情况是静态托管把 /api/xxx 也回成 index.html（HTTP 200）。
    // 这里必须抛错：之前塞一个 {error} 进去当成正常结果，调用方拿 d.items
    // 就是 undefined，紧接着 .map 直接炸，整个界面白屏。
    if (!parsed) {
      const base = apiBase();
      throw new ApiError(
        base
          ? `${base} 没有返回接口数据（HTTP ${res.status}）。检查一下设置里的后端地址，或者关掉服务端模式用浏览器本地判断。`
          : `这个地址没有接口（HTTP ${res.status}）。本站是静态托管，判断要在浏览器里跑，请在设置里打开「本地模式」。`,
        res.status,
        {},
      );
    }

    if (!res.ok || data.ok === false) {
      const message =
        typeof data.error === "string" ? data.error : `HTTP ${res.status}`;
      throw new ApiError(message, res.status, data);
    }
    return data as T;
  }

  /** 一次性写话术：流式不可用时的退路，也是老客户端的路径。 */
  const turnOnce = (args: AnalyzeArgs) => {
    const { token, ...body } = args;
    const headers: Record<string, string> = {};
    if (token) headers["x-banju-token"] = token;
    if (args.round) headers["x-banju-round"] = args.round;
    return request<TurnResponse>("/api/turn", { method: "POST", body: { ...body, context: requestContext(body.context) }, headers });
  };

  /** 桌面端通用 Agent 桥接 · 阶段 1：只从云端拉取编译好的 Prompt OS v6.0 作战包（不调云端 LLM、不扣额度） */
  const compileTurn = (args: AnalyzeArgs) => {
    const { token, ...body } = args;
    const headers: Record<string, string> = {};
    if (token) headers["x-banju-token"] = token;
    if (args.round) headers["x-banju-round"] = args.round;
    return request<{ ok: boolean; compiled_prompt: CompiledTurnPacket }>("/api/turn", {
      method: "POST",
      body: { ...body, context: requestContext(body.context), compile_only: true },
      headers,
    });
  };

  /** 桌面端通用 Agent 桥接 · 阶段 2：把外部旗舰 Agent / 豆包返回的原文交回服务端过官方防雷门禁与三轨排序 */
  const finalizeTurn = (args: AnalyzeArgs, rawText: string) => {
    const { token, ...body } = args;
    const headers: Record<string, string> = {};
    if (token) headers["x-banju-token"] = token;
    if (args.round) headers["x-banju-round"] = args.round;
    return request<TurnResponse>("/api/turn", {
      method: "POST",
      body: { ...body, context: requestContext(body.context), finalize_raw: rawText },
      headers,
    });
  };

  /** 桌面端通用 Agent 旗舰桥接统一执行器（支持 CLI / 豆包 Ark / OpenAI 兼容 / Ollama / 零风控剪贴板桥） */
  const tryDesktopAgentTurn = async (
    args: AnalyzeArgs,
    onScript?: (index: number, text: string, meta?: ScriptMeta) => void,
  ): Promise<TurnResponse | null> => {
    if (!hasDesktopAgentBridge()) return null;
    const cfg = loadDesktopAgentConfig();
    if (!cfg.enabled || cfg.mode === "cloud") return null;
    const bridge = getDesktopBridgeApi();
    if (!bridge?.agentGenerate) return null;

    const badge = describeAgentBadge(cfg);
    try {
      const compiled = await compileTurn(args);
      const packet = compiled?.compiled_prompt;
      if (!packet?.user) throw new Error("未拿到云端 Prompt OS v6.0 编译包");

      const genRes = await bridge.agentGenerate(cfg, packet);
      if (!genRes?.ok) {
        throw new Error(genRes?.error || `${badge} 调用失败`);
      }

      let rawReply = String(genRes.raw || "");
      if (genRes.awaitingClipboard) {
        rawReply = await waitForClipboardBridgeReply({
          battlegroundName: packet.battleground_name || packet.battleground,
          herText: args.text,
          promptLen: packet.merged_prompt.length,
        });
      }

      const fin = await finalizeTurn(args, rawReply);
      const scripts = fin.scripts ?? [];
      const meta = fin.meta ?? [];
      if (onScript) {
        scripts.forEach((s, idx) => onScript(idx, s, meta[idx]));
      }
      return {
        ...fin,
        methods: [badge],
      };
    } catch (err) {
      if (cfg.mode === "clipboard" || !cfg.fallbackToCloud) {
        throw new ApiError(
          err instanceof Error ? err.message : `${badge} 生成失败`,
          502,
          {},
        );
      }
      // 外部 Agent 暂时异常且开启了自动兜底：平滑退回半句云端 Prompt OS v6.0，不卡死临场聊天
      console.warn("desktop_agent_fallback_to_cloud", err);
      return null;
    }
  };

  return {
    health: () => request<Health>("/api/health"),

    /** 反馈：这条话术被采纳（copied）还是被换掉（retried） */
    feedback: (body: { kind: "copied" | "retried"; ids: string[] }) =>
      request<{ ok: boolean }>("/api/feedback", { method: "POST", body }),
    me: () => request<Me>("/api/me"),

    /** 长期记忆：这段关系里她被记住的事。 */
    facts: (conv: string, includeExpired = false) =>
      request<FactsResponse>(
        "/api/facts?conv=" + encodeURIComponent(conv) +
          (includeExpired ? "&include_expired=1" : ""),
      ),
    /** 长按拖动后的会话顺序 */
    reorderConvs: (order: string[]) =>
      request<{ ok: boolean; items: Conversation[] }>(
        "/api/conversations/reorder",
        { method: "POST", body: { order } },
      ),
    /** 抽取事实（服务端只抽不存，结果存在浏览器） */
    extractFacts: (texts: string[]) =>
      request<{ ok: boolean; facts: FactItem[] }>("/api/facts/extract", {
        method: "POST",
        body: { texts },
      }),
    /** 无状态向量编码（方案 A：服务端仅做 bge-m3 量化返回，不落任何文本） */
    embed: async (texts: string[], timeoutMs = 1500): Promise<(EmbedItem | null)[]> => {
      const clean = texts.map((t) => [...t.trim()].slice(0, 300).join("")).filter(Boolean).slice(0, 12);
      if (!clean.length) return [];
      const url = urlOf("/api/embed");
      const keyOf = (text: string) => url + "\0" + text;
      const missing = [...new Set(clean)].filter((text) => {
        const key = keyOf(text);
        return !embedCache.has(key) && !embedPending.has(key);
      });
      if (missing.length) {
        const batch = fetch(url, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ texts: missing }),
          signal: AbortSignal.timeout(Math.max(2500, timeoutMs)),
        }).then(async (res) => {
          if (!res.ok) return [];
          const data = (await res.json()) as { ok?: boolean; items?: (EmbedItem | null)[] };
          return data.ok && Array.isArray(data.items) ? data.items : [];
        }).catch(() => []);
        missing.forEach((text, i) => {
          const key = keyOf(text);
          const pending = batch.then((items) => {
            const item = items[i];
            if (!item || !Number.isFinite(item.scale) || typeof item.b64 !== "string") return null;
            embedCache.set(key, item);
            if (embedCache.size > 100) {
              const oldest = embedCache.keys().next().value;
              if (oldest !== undefined) embedCache.delete(oldest);
            }
            return item;
          }).finally(() => embedPending.delete(key));
          embedPending.set(key, pending);
        });
      }
      const values = clean.map((text) => {
        const key = keyOf(text);
        const hit = embedCache.get(key);
        if (!hit) return embedPending.get(key) ?? null;
        embedCache.delete(key);
        embedCache.set(key, hit);
        return hit;
      });
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        return await Promise.race([
          Promise.all(values),
          new Promise<(EmbedItem | null)[]>((resolve) => {
            timer = setTimeout(() => resolve(clean.map((text) => embedCache.get(keyOf(text)) ?? null)), timeoutMs);
          }),
        ]);
      } finally {
        clearTimeout(timer);
      }
    },
    clearFacts: (conv: string) =>
      request<{ ok: boolean }>("/api/facts?conv=" + encodeURIComponent(conv), {
        method: "DELETE",
      }),
    analyze: (args: AnalyzeArgs) => {
      // 账号码 / round 只走请求头：服务端写话术时原样交给 relay 扣额度。
      const { token, ...body } = args;
      const headers: Record<string, string> = { "x-device": deviceId() };
      if (token) headers["x-banju-token"] = token;
      if (args.round) headers["x-banju-round"] = args.round;
      return request<AnalyzeResponse>("/api/analyze", { method: "POST", body: { ...body, context: requestContext(body.context) }, headers });
    },

    /**
     * 两段式 SSE 流式判断（半句 4.1 体感提速 3 倍）：
     *   - event: draft（<150ms）：先吐 L1 规则判断 + 8 项长程态势 + 伏笔，界面秒出判断卡；
     *   - event: done（2-4s）：再吐 14 维 L2 全息研判并顺手缓存四库 RAG，原地无缝升级同一张卡片。
     * 若服务端返回普通 JSON（命中缓存或老版本后端），自动直接解析返回。
     */
    analyzeProgressive: async (
      args: AnalyzeArgs,
      onDraft?: (draft: AnalyzeResponse) => void,
    ): Promise<AnalyzeResponse> => {
      const { token, ...body } = args;
      const headers: Record<string, string> = {
        "Content-Type": "application/json",
        Accept: "text/event-stream, application/json",
        "x-device": deviceId(),
      };
      const authToken = getToken();
      if (authToken) headers["X-Token"] = authToken;
      if (token) headers["x-banju-token"] = token;
      if (args.round) headers["x-banju-round"] = args.round;

      let res: Response;
      try {
        res = await fetch(urlOf("/api/analyze"), {
          method: "POST",
          headers,
          body: JSON.stringify({ ...body, context: requestContext(body.context), stream: true }),
        });
      } catch {
        throw new ApiError("现在连不上服务：检查一下网络，联网后再判断。", 0, {});
      }
      if (!res.ok || !res.body || !res.headers.get("content-type")?.includes("text/event-stream")) {
        return parseResponse<AnalyzeResponse>(res);
      }

      let finalData: AnalyzeResponse | null = null;
      let streamErr = "";
      for await (const { event, data } of readSSE(res.body)) {
        const d = data as Record<string, unknown>;
        if (event === "draft" && d && typeof d === "object") {
          onDraft?.(d as unknown as AnalyzeResponse);
        } else if (event === "done" && d && typeof d === "object") {
          finalData = d as unknown as AnalyzeResponse;
        } else if (event === "error" && d && typeof d === "object") {
          streamErr = typeof d.error === "string" ? d.error : "分析暂时失败，请稍后重试";
        }
      }
      if (streamErr) throw new ApiError(streamErr, 500, { error: streamErr });
      if (!finalData) throw new ApiError("判断响应中断，请重试", 502, {});
      return finalData;
    },

    /**
     * 只写话术，不重新判断。
     *
     * 判断是纯规则、几百毫秒；写话术要等模型十几秒。合成一个请求会把判断
     * 一起拖住，卡片就要空白十几秒 —— 所以拆成第二次调用。
     */
    turn: async (args: AnalyzeArgs) => {
      const bridged = await tryDesktopAgentTurn(args);
      if (bridged) return bridged;
      return turnOnce(args);
    },
    compileTurn,
    finalizeTurn,

    /**
     * 流式写话术：模型吐一条就回调一条，首句不用等整段（3.44.12）。
     *
     * 服务端发的是 SSE（event: script / event: done）。这里用 fetch 读流，
     * 不用 EventSource —— 它只能 GET，带不了请求体。
     * 服务端不支持流式时自动退回一次性 turn()，调用方拿到的形状一样。
     */
    turnStream: async (
      args: AnalyzeArgs,
      onScript: (index: number, text: string, meta?: ScriptMeta) => void,
    ): Promise<TurnResponse> => {
      const bridged = await tryDesktopAgentTurn(args, onScript);
      if (bridged) return bridged;

      const { token, ...body } = args;
      const headers: Record<string, string> = { "Content-Type": "application/json" };
      if (token) headers["x-banju-token"] = token;
      if (args.round) headers["x-banju-round"] = args.round;

      let res: Response;
      try {
        res = await fetch(urlOf("/api/turn"), {
          method: "POST",
          headers,
          body: JSON.stringify({ ...body, context: requestContext(body.context), stream: true }),
        });
      } catch {
        throw new ApiError("连接中断，请检查网络后手动重试", 0, {});
      }
      // 只有服务端明确拒绝流式格式才重发。网络超时不代表上游没有执行。
      if ([406, 415, 501].includes(res.status)) return turnOnce(args);
      if (!res.ok || !res.body || res.headers.get("content-type")?.includes("application/json")) {
        return parseResponse<TurnResponse>(res);
      }

      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = "";
      const received = new Map<number, { text: string; meta?: ScriptMeta }>();
      const keepPartial = (extra: TurnResponse = {}): TurnResponse => {
        const partial = [...received].sort(([a], [b]) => a - b).map(([, row]) => row);
        return {
          ...extra, scripts: partial.map(row => row.text), meta: partial.map(row => row.meta ?? {}),
          gen_error: extra.gen_error || "连接中断，已保留收到的回复",
        };
      };
      try {
        for (;;) {
          const { done: end, value } = await reader.read();
          buf += end ? dec.decode() + "\n\n" : dec.decode(value, { stream: true });
          const parts = buf.split(/\r?\n\r?\n/);
          buf = parts.pop() ?? "";
          for (const part of parts) {
            let event = "message";
            let data = "";
            for (const line of part.split("\n")) {
              if (line.startsWith("event:")) event = line.slice(6).trim();
              else if (line.startsWith("data:")) data += line.slice(5).trim();
            }
            if (!data) continue;
            let obj: Record<string, unknown> | null = null;
            try {
              obj = JSON.parse(data) as Record<string, unknown>;
            } catch {
              continue;
            }
            if (!obj || typeof obj !== "object") continue;
            if (event === "script" && typeof obj.text === "string" && obj.text.trim()) {
              const meta: ScriptMeta | undefined =
                typeof obj.angle === "string" || typeof obj.move === "string"
                  ? {
                      ...(typeof obj.angle === "string" ? { angle: obj.angle } : {}),
                      ...(typeof obj.move === "string" ? { move: obj.move } : {}),
                    }
                  : undefined;
              const idx = Number(obj.i) || 0;
              if (received.has(idx)) continue;
              received.set(idx, { text: obj.text, meta });
              onScript(idx, obj.text, meta);
            } else if (event === "done") {
              if (received.size && !(Array.isArray(obj.scripts) && obj.scripts.length)) {
                return keepPartial(obj);
              }
              return obj as unknown as TurnResponse;
            }
          }
          if (end) break;
        }
      } catch (err) {
        if (err instanceof ApiError) throw err;
        /* 读到一半断了：把已经收到的交回去 */
      } finally {
        void reader.cancel().catch(() => {});
      }
      if (!received.size) throw new ApiError("生成中断，请手动重试", 502, {});
      return keepPartial();
    },

    /**
     * 流式分析。用 fetch + ReadableStream 而不是 EventSource：
     * EventSource 只能发 GET，带不了请求体。
     *
     * 出错时抛 ApiError（和非流式接口同样的形状），调用方可以退回到 analyze()。
     */
    analyzeStream: async (args: AnalyzeArgs, on: StreamHandlers = {}) => {
      // 引擎 Worker（banju-api）只实现了 /api/analyze，没有 SSE。配了基址就直接
      // 走一次性请求，省掉那个必然 404 的往返（用户看到的延迟里它占 200ms 上下）。
      if (apiBase()) throw new Error("引擎 Worker 不支持流式，改用一次性请求");
      const headers: Record<string, string> = { "Content-Type": "application/json" };
      const token = getToken();
      if (token) headers["X-Token"] = token;
      const res = await fetch(urlOf("/api/analyze/stream"), {
        method: "POST",
        headers,
        body: JSON.stringify(args),
      });
      if (res.status === 401) opts.onUnauthorized?.();
      if (!res.ok || !res.body) {
        let payload: Record<string, unknown> = {};
        try {
          payload = (await res.json()) as Record<string, unknown>;
        } catch {
          payload = { error: `HTTP ${res.status}` };
        }
        throw new ApiError(
          typeof payload.error === "string" ? payload.error : `HTTP ${res.status}`,
          res.status,
          payload,
        );
      }
      let done: AnalyzeResponse | null = null;
      for await (const { event, data } of readSSE(res.body)) {
        const d = data as Record<string, unknown>;
        if (event === "meta") on.onMeta?.(d as unknown as StreamMeta);
        else if (event === "start") on.onStart?.(String(d.text ?? ""));
        else if (event === "delta") on.onDelta?.(String(d.text ?? ""));
        else if (event === "done") {
          done = d as unknown as AnalyzeResponse;
          on.onDone?.(done);
        } else if (event === "quota") {
          on.onQuota?.(d as unknown as { limit: number; used: number; left: number });
        } else if (event === "error") {
          on.onError?.(String(d.error ?? "生成失败"));
        }
      }
      if (!done) throw new ApiError("流式响应不完整", 500, {});
      return done;
    },

    renameConv: (from: string, to: string) =>
      request<{ ok: boolean; items: Conversation[] }>("/api/conversations/rename", {
        method: "POST",
        body: { from, to },
      }),
    deleteConv: (conv: string) =>
      request<{ ok: boolean; items: Conversation[] }>(
        "/api/conversations?conv=" + encodeURIComponent(conv),
        { method: "DELETE", body: {} },
      ),

    providers: () => request<ProvidersResponse>("/api/providers"),
    saveProvider: (p: ProviderInput) =>
      request<ProvidersResponse & { id: string }>("/api/providers", {
        method: "POST",
        body: p,
      }),
    useProvider: (id: string) =>
      request<ProvidersResponse>("/api/providers/active", { method: "POST", body: { id } }),
    providerModels: (args: { id?: string; base_url?: string; api_key?: string }) =>
      request<{ ok: boolean; models: ModelOption[]; count: number }>(
        "/api/providers/models",
        { method: "POST", body: args },
      ),
    testProvider: (id: string) =>
      request<{
        ok: boolean;
        ms?: number;
        sample?: string;
        error?: string;
        /** 我们请求的模型名 */
        requested?: string;
        /** 端点回包里自报的 model，用来确认没被中转站换掉 */
        served?: string;
        route_ok?: boolean;
      }>("/api/providers/test", {
        method: "POST",
        body: { id },
      }),
    deleteProvider: (id: string) =>
      request<ProvidersResponse>("/api/providers?id=" + encodeURIComponent(id), {
        method: "DELETE",
        body: {},
      }),

    ocr: (image: string) =>
      request<OcrResult>("/api/ocr", { method: "POST", body: { image } }),

    parse: (text: string, source = "auto") =>
      request<ParseResult>("/api/parse", { method: "POST", body: { text, source } }),

    conversations: () =>
      request<{ ok: boolean; items: Conversation[] }>("/api/conversations"),
    history: (conv: string) =>
      request<HistoryResponse>("/api/history?conv=" + encodeURIComponent(conv)),
    login: (name: string, password: string) =>
      request<{ ok: boolean; token: string; user: Me["user"] }>("/api/login", {
        method: "POST",
        body: { name, password },
      }),
    logout: () => request<{ ok: boolean }>("/api/logout", { method: "POST", body: {} }),
  };
}

export type Api = ReturnType<typeof createApi>;
export { createApi };
