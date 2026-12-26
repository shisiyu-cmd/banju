/**
 * 半句桌面端 · 通用 Agent 旗舰桥接引擎（Official / Sanctioned 4 通道适配器）
 *
 * 通道 1（cli）       : 本机 Agent CLI（agy / claude / codex / gemini / custom）无感直连
 * 通道 2（openai）    : 火山方舟豆包官方 Ark API / DeepSeek 满血 / Gemini API / OpenRouter 等 OpenAI 兼容旗舰接口
 * 通道 3（ollama）    : 本机 Ollama / LM Studio（支持挂载你微调的 Qwen3.5-9B v2 GGUF，0 云端费用）
 * 通道 4（clipboard） : 消费级豆包桌面端 / Gemini 桌面端零风控剪贴板桥（一键复制作战包 + 一键回填三轨）
 */
const { execFile, spawn } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");

const DEFAULT_TIMEOUT_MS = 55_000;

const CLI_DEFS = {
  agy: {
    label: "Antigravity CLI (agy)",
    bins: process.platform === "win32" ? ["agy.cmd", "agy.exe", "agy"] : ["agy"],
    buildArgs: (model) => (model ? ["-m", model, "-p", "-"] : ["-p", "-"]),
    stdinPrompt: true,
  },
  claude: {
    label: "Claude Code CLI (claude)",
    bins: process.platform === "win32" ? ["claude.cmd", "claude.exe", "claude"] : ["claude"],
    buildArgs: (model) => (model ? ["-p", "--model", model] : ["-p"]),
    stdinPrompt: true,
  },
  codex: {
    label: "Codex CLI (codex)",
    bins: process.platform === "win32" ? ["codex.cmd", "codex.exe", "codex"] : ["codex"],
    buildArgs: (model) => (model ? ["exec", "-m", model, "-"] : ["exec", "-"]),
    stdinPrompt: true,
  },
  gemini: {
    label: "Gemini CLI (gemini)",
    bins: process.platform === "win32" ? ["gemini.cmd", "gemini.exe", "gemini"] : ["gemini"],
    buildArgs: (model) => (model ? ["-m", model] : []),
    stdinPrompt: true,
  },
};

function stripThinkTags(raw) {
  return String(raw || "")
    .replace(/<think>[\s\S]*?<\/think>/gi, "")
    .replace(/<thought>[\s\S]*?<\/thought>/gi, "")
    .trim();
}

function whichSync(binName) {
  return new Promise((resolve) => {
    const cmd = process.platform === "win32" ? "where.exe" : "which";
    execFile(cmd, [binName], { timeout: 2500, windowsHide: true }, (err, stdout) => {
      if (err || !stdout) return resolve(null);
      const first = String(stdout)
        .split(/\r?\n/)
        .map((s) => s.trim())
        .find((s) => s && fs.existsSync(s));
      resolve(first || null);
    });
  });
}

async function resolveCliBinary(provider, customBin) {
  if (provider === "custom") {
    const bin = String(customBin || "").trim();
    if (!bin) return null;
    if (path.isAbsolute(bin) && fs.existsSync(bin)) return bin;
    return await whichSync(bin);
  }
  const def = CLI_DEFS[provider];
  if (!def) return null;
  for (const b of def.bins) {
    const found = await whichSync(b);
    if (found) return found;
  }
  return null;
}

async function probeJson(url, timeoutMs = 1500) {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

function detectDesktopApps() {
  const apps = [];
  if (process.platform === "win32") {
    const localApp = process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
    const candidates = [
      { id: "gemini_app", name: "Gemini 桌面端", exe: path.join(localApp, "Google", "Gemini", "Gemini.exe") },
      { id: "doubao_app", name: "豆包桌面端", exe: path.join(localApp, "Doubao", "Application", "Doubao.exe") },
    ];
    for (const c of candidates) {
      if (fs.existsSync(c.exe)) apps.push({ id: c.id, name: c.name, installed: true });
    }
  }
  return apps;
}

/** 一键探测本机可用 Agent CLI、Ollama、LM Studio 与桌面伴侣应用 */
async function detectAgents() {
  const [agyBin, claudeBin, codexBin, geminiBin, ollamaTags, lmsModels] = await Promise.all([
    resolveCliBinary("agy"),
    resolveCliBinary("claude"),
    resolveCliBinary("codex"),
    resolveCliBinary("gemini"),
    probeJson("http://127.0.0.1:11434/api/tags", 1500),
    probeJson("http://127.0.0.1:1234/v1/models", 1200),
  ]);

  const clis = [
    { id: "agy", label: CLI_DEFS.agy.label, available: Boolean(agyBin), path: agyBin || "" },
    { id: "claude", label: CLI_DEFS.claude.label, available: Boolean(claudeBin), path: claudeBin || "" },
    { id: "codex", label: CLI_DEFS.codex.label, available: Boolean(codexBin), path: codexBin || "" },
    { id: "gemini", label: CLI_DEFS.gemini.label, available: Boolean(geminiBin), path: geminiBin || "" },
  ];

  const ollamaModels = Array.isArray(ollamaTags?.models)
    ? ollamaTags.models.map((m) => String(m.name || m.model || "")).filter(Boolean)
    : [];
  const lmStudioModels = Array.isArray(lmsModels?.data)
    ? lmsModels.data.map((m) => String(m.id || "")).filter(Boolean)
    : [];

  return {
    ok: true,
    clis,
    ollama: { running: Boolean(ollamaTags), baseUrl: "http://127.0.0.1:11434/v1", models: ollamaModels },
    lmStudio: { running: Boolean(lmsModels), baseUrl: "http://127.0.0.1:1234/v1", models: lmStudioModels },
    desktopApps: detectDesktopApps(),
  };
}

function isLoopbackUrl(urlStr) {
  try {
    const u = new URL(urlStr);
    const h = u.hostname.toLowerCase();
    return h === "127.0.0.1" || h === "localhost" || h === "::1" || h === "[::1]";
  } catch {
    return false;
  }
}

function normalizeChatCompletionsUrl(baseUrl) {
  const clean = String(baseUrl || "").trim().replace(/\/+$/, "");
  if (!clean) return "";
  if (/\/chat\/completions$/i.test(clean)) return clean;
  if (/\/v1$|\/v3$|\/openai$/i.test(clean)) return `${clean}/chat/completions`;
  return `${clean}/v1/chat/completions`;
}

/** 通道 2 & 3：OpenAI 兼容旗舰接口（火山方舟豆包 Ark / DeepSeek / OpenRouter / Gemini）与本机 Ollama/LM Studio */
async function callOpenAICompat(config, packet, { loopbackOnly = false } = {}) {
  const rawBase = String(config.baseUrl || (loopbackOnly ? "http://127.0.0.1:11434/v1" : "")).trim();
  if (!rawBase) throw new Error("请先填写模型接口地址（Base URL）");
  if (!/^https?:\/\//i.test(rawBase)) throw new Error("接口地址必须以 http:// 或 https:// 开头");
  if (loopbackOnly && !isLoopbackUrl(rawBase)) {
    throw new Error("本机 Ollama / LM Studio 模式仅允许连接 127.0.0.1 或 localhost");
  }
  const url = normalizeChatCompletionsUrl(rawBase);
  const model = String(config.model || "").trim();
  if (!model) throw new Error("请先填写模型名称 / 火山方舟接入点 ID（Model / Endpoint ID）");

  const headers = { "Content-Type": "application/json" };
  const apiKey = String(config.apiKey || "").trim();
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

  const messages = [
    { role: "system", content: String(packet.system || "") },
    ...(Array.isArray(packet.few_shot) ? packet.few_shot : []),
    { role: "user", content: String(packet.user || packet.merged_prompt || "") },
  ];

  const payload = {
    model,
    temperature: typeof config.temperature === "number" ? config.temperature : 0.78,
    max_tokens: 720,
    messages,
  };

  const t0 = Date.now();
  const res = await fetch(url, {
    method: "POST",
    headers,
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(Number(config.timeoutMs) || DEFAULT_TIMEOUT_MS),
  });
  const bodyText = await res.text();
  if (!res.ok) {
    let errMsg = `HTTP ${res.status}`;
    try {
      const j = JSON.parse(bodyText);
      errMsg = j.error?.message || j.message || errMsg;
    } catch {
      /* keep status */
    }
    throw new Error(`旗舰接口调用失败：${errMsg}`);
  }
  let parsed;
  try {
    parsed = JSON.parse(bodyText);
  } catch {
    throw new Error("旗舰接口返回了非 JSON 响应");
  }
  const content = stripThinkTags(parsed?.choices?.[0]?.message?.content ?? "");
  if (!content) throw new Error("旗舰接口返回了空内容");
  return {
    ok: true,
    raw: content,
    model: String(parsed?.model || model),
    latencyMs: Date.now() - t0,
  };
}

/** 通道 1：本机 Agent CLI（agy / claude / codex / gemini / custom），通过 stdin 传完整 v6.0 作战包 */
async function callLocalCli(config, packet) {
  const provider = String(config.cliProvider || "agy").trim();
  const binPath = await resolveCliBinary(provider, config.cliCustomBin);
  if (!binPath) {
    throw new Error(`未在本机检测到 ${provider} CLI，请先安装或切换到豆包 Ark / Ollama / 剪贴板桥接`);
  }
  const def = CLI_DEFS[provider];
  const model = String(config.model || "").trim();
  let args = def ? def.buildArgs(model) : [];
  if (provider === "custom" && typeof config.cliCustomArgs === "string" && config.cliCustomArgs.trim()) {
    args = config.cliCustomArgs.trim().split(/\s+/);
  }

  const promptText = String(packet.merged_prompt || `${packet.system || ""}\n\n${packet.user || ""}`);
  const timeoutMs = Number(config.timeoutMs) || DEFAULT_TIMEOUT_MS;
  const t0 = Date.now();

  return await new Promise((resolve, reject) => {
    const isWinCmd = process.platform === "win32" && /\.(cmd|bat)$/i.test(binPath);
    const child = isWinCmd
      ? spawn("cmd.exe", ["/d", "/s", "/c", binPath, ...args], { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] })
      : spawn(binPath, args, { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });

    let stdout = "";
    let stderr = "";
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try {
        child.kill("SIGTERM");
      } catch {
        /* ignore */
      }
      reject(new Error(`本机 ${provider} CLI 响应超时（>${Math.round(timeoutMs / 1000)}s）`));
    }, timeoutMs);

    child.stdout.on("data", (buf) => {
      stdout += buf.toString("utf8");
    });
    child.stderr.on("data", (buf) => {
      stderr += buf.toString("utf8");
    });
    child.on("error", (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new Error(`启动 ${provider} CLI 失败：${err.message}`));
    });
    child.on("close", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const out = stripThinkTags(stdout);
      if (code !== 0 && !out) {
        return reject(new Error(`${provider} CLI 退出码 ${code}：${stderr.trim().slice(0, 160) || "无错误信息"}`));
      }
      if (!out) return reject(new Error(`${provider} CLI 未输出有效文本`));
      resolve({
        ok: true,
        raw: out,
        model: `${provider}${model ? ":" + model : ""}`,
        latencyMs: Date.now() - t0,
      });
    });

    try {
      child.stdin.write(promptText, "utf8");
      child.stdin.end();
    } catch {
      /* ignore stdin closed */
    }
  });
}

/** 主入口：根据配置分发到 4 条官方/合规通道 */
async function generateViaAgent(config, packet, clipboardWriter) {
  const cfg = config && typeof config === "object" ? config : {};
  const mode = String(cfg.mode || "cloud");
  if (mode === "openai" || mode === "doubao_ark" || mode === "openai_compat") {
    return await callOpenAICompat(cfg, packet, { loopbackOnly: false });
  }
  if (mode === "ollama") {
    return await callOpenAICompat(cfg, packet, { loopbackOnly: true });
  }
  if (mode === "cli") {
    return await callLocalCli(cfg, packet);
  }
  if (mode === "clipboard") {
    const merged = String(packet.merged_prompt || "");
    if (typeof clipboardWriter === "function") clipboardWriter(merged);
    return {
      ok: true,
      awaitingClipboard: true,
      battleground_name: String(packet.battleground_name || ""),
      promptLength: merged.length,
    };
  }
  throw new Error(`不支持的 Agent 桥接模式：${mode}`);
}

/** 设置页「测试连通」探针 */
async function testAgentConnection(config) {
  const cfg = config && typeof config === "object" ? config : {};
  const mode = String(cfg.mode || "cloud");
  if (mode === "clipboard") {
    return { ok: true, latencyMs: 0, sample: "剪贴板零风控模式就绪（一键复制 v6.0 作战包发给豆包/Gemini 后点回填即可）" };
  }
  const tinyPacket = {
    system: "你是微信聊天助手，严格只输出一行：A| 连通正常",
    few_shot: [],
    user: "请只回复：A| 连通正常",
    merged_prompt: "请只回复一行文字：A| 连通正常",
  };
  const res = await generateViaAgent({ ...cfg, timeoutMs: 18_000 }, tinyPacket);
  return {
    ok: true,
    latencyMs: res.latencyMs || 0,
    model: res.model || "",
    sample: String(res.raw || "").slice(0, 80),
  };
}

module.exports = {
  detectAgents,
  generateViaAgent,
  testAgentConnection,
  normalizeChatCompletionsUrl,
  isLoopbackUrl,
  stripThinkTags,
};
