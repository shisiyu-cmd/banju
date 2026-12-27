/**
 * 半句 4.0 · 长程态势遥测与远期压缩引擎（0ms 纯规则，零额外 API 延迟）
 *
 * 从最长 120 句的对话历史中自动提取：
 *   1. 双边投入比（全量 vs 近 16 句）：她/我发句数、平均字数、提问数、连发态势；
 *   2. 冷热斜率与异常拐点：热聊突冷、连续单字敷衍、我方过度投资、冷战回暖、深夜升温；
 *   3. 未闭合伏笔清单（Open Loops）：前 120 句提过的约会/地点/宠物/情绪/事件线索；
 *   4. 远期压缩摘要（第 61–120 句，或写手第 41–120 句）：高密度保留关键转折，不丢前因。
 */

export interface ConversationTelemetry {
  totalLines: number;
  herCount: number;
  meCount: number;
  herAvgLen: number;
  meAvgLen: number;
  recentHerAvgLen: number;
  recentMeAvgLen: number;
  herQuestions: number;
  meQuestions: number;
  /** 近期我方连续发言数（不含她刚发来这句） */
  meTailStreak: number;
  /** 近期她连续单字/超短敷衍句数 */
  herDryStreak: number;
  /** 投资失衡/博弈高低位初判 */
  investmentLabel:
    | "她高投入主动"
    | "双边均衡"
    | "我方略主动"
    | "我方过度投资（需降压）"
    | "我方发言未记录（单边视角）";
  /** 长程冷热走势初判 */
  thermalSlope: "持续升温" | "热聊突冷" | "冷战回暖" | "高位拉扯" | "偏平淡" | "连续降温";
  /** 时间维度量化信号（回复速度 / 轮回趋势 / 断联重启 / 谁先破冰） */
  temporal: {
    hasTimestamps: boolean;
    /** 她对最近一条我方消息的回复间隔（分钟），无时间戳时为 null */
    herLastGapMin: number | null;
    /** 她的回复速度标签（秒回 / 快回 / 正常 / 偏慢 / 轮回 / 断联重启） */
    herLastGapLabel: string | null;
    /** 她近期回复速度中位数（分钟） */
    herMedianGapMin: number | null;
    /** 回复速度趋势（越回越快 / 回复平稳 / 明显变慢(轮回化)） */
    replySpeedTrend: "越回越快" | "回复平稳" | "明显变慢(轮回化)" | null;
    /** 当前对话时段（深夜 / 晚间 / 白天 / 清晨） */
    timeOfDay: "深夜" | "晚间" | "白天" | "清晨" | null;
    /** 经历 >=4 小时冷场后，最近由谁主动重新开场 */
    herInitiatedSessions: number;
    meInitiatedSessions: number;
    /** 最近一次跨天断联时长（天），无则 0 */
    silenceDays: number;
  };
  /** 异常拐点标记（供决策树、RAG 与 L2 判断大脑直接消费） */
  flags: {
    suddenCool: boolean;
    overInvesting: boolean;
    dryStreak: boolean;
    warmingUp: boolean;
    hasOpenInvite: boolean;
    hasConflictHistory: boolean;
    hasIntimacyHistory: boolean;
    hasVulnerableHistory: boolean;
    unilateralHerOnly: boolean;
    slowingDown: boolean;
    silenceRestart: boolean;
    lateNightWindow: boolean;
  };
}

export interface ConversationDigest {
  telemetry: ConversationTelemetry;
  /** 精炼态势一行雷达（直接喂给 L2 判断大脑、写手和教练） */
  radarLine: string;
  /** 未闭合伏笔/承诺/个人线索清单（最多 6 条，供精准回调） */
  openLoops: string[];
  /** 远期前情压缩摘要（保留超出近期原文窗之外的关键转折句） */
  farSummary: string;
  /** 近期完整原文（默认取最后 recentLimit 句） */
  recentLines: string[];
}

const DRY_LINE_RE = /^(嗯+|哦+|噢+|啊+|好+|行+|吧+|哈哈|呵呵|额+|ok|OK|好的|行吧|好吧|随便|都行|没事|还好|还行|一般|知道|知道了|收到|拜拜|晚安)[。！!？?~～….\s]*$/i;
const INVITE_STRONG_RE = /(一起去|一起吃|一起看|一起逛|一起玩|一起呆|一起待|一块吃|一块去|带你去|请你吃|请我吃|请我喝|请你喝|欠你一顿|来我家|去你家|见面|见一面|碰头|约饭|约个|约会|有空吗|出来玩|出来喝|出来吃|去吃.{0,4}[吗么呀？?]|去逛.{0,4}[吗么呀？?]|明[天晚早].{0,5}(?:见|吃|逛|约|去|老地方)|周[末六日].{0,5}(?:见|吃|逛|约|出去))/;
const INVITE_ACTIVITY_RE = /(吃饭|火锅|日料|烧烤|咖啡|清吧|酒吧|看电影|看展|逛街|散步|奶茶|喝一杯)/;
const INVITE_JOINT_RE = /(一起|一块|约|请你|请我|带你|咱俩|咱们|有空|顺路|陪你|碰头|几点|去不|走起|改天|下次|明[天晚早]|今晚|周末)/;
const INVITE_SOLO_NOISE_RE = /(自热火锅|火锅味|不想去食堂|点外卖|外卖|买了|囤货|吃过|刚吃完)/;
function isInviteLoop(body: string): boolean {
  if (INVITE_STRONG_RE.test(body)) return true;
  return INVITE_ACTIVITY_RE.test(body) && INVITE_JOINT_RE.test(body) && !INVITE_SOLO_NOISE_RE.test(body);
}
const PERSONAL_LOOP_RE = /(猫|狗|宠物|加班|晋升|面试|考试|考公|方案|老板|领导|闺蜜|朋友|旅行|出差|搬家|感冒|发烧|胃疼|失眠|大姨妈|痛经|健身|跑步|减肥|焦虑|分手|前任|相亲|催婚|生日|演唱会)/;
const CONFLICT_RE = /(生气|吵架|冷战|不理|委屈|误会|烦死|别联系|拉黑|删了|分手|失望|敷衍|吃醋|谁呀|那个女生|忙你的吧)/;
const INTIMACY_RE = /(想你|喜欢你|抱抱|牵手|亲|过夜|留宿|来我家|去你家|去酒店|开房|暧昧|心动|想见你|陪我|语音)/;
const VULNERABLE_RE = /(难受|崩溃|想哭|大哭|焦虑|想吐|压力大|委屈|疼|发烧|胃疼|失眠|孤单|没用|好累|撑不住|被骂|落选)/;
const PIVOT_RE = /(周末|约|见面|来我家|去你家|男朋友|对象|分手|生气|冷战|难受|焦虑|崩溃|喜欢|想你|吃醋|闺蜜|日料|火锅|电影|拉黑|别联系|不合适|加班|晋升|医院|生病)/;

function parseSpeaker(raw: string): { side: "她" | "我" | "注"; body: string } {
  const s = String(raw || "").trim();
  if (/^她[：:]/.test(s)) return { side: "她", body: s.replace(/^她[：:]\s*/, "").trim() };
  if (/^(?:我|me|自己)[：:]/i.test(s)) return { side: "我", body: s.replace(/^(?:我|me|自己)[：:]\s*/i, "").trim() };
  return { side: "注", body: s };
}

function cleanLen(s: string): number {
  return [...s.replace(/@\s*\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}/g, "").replace(/\s+/g, "")].length;
}

const TS_RE = /@\s*(\d{4})-(\d{2})-(\d{2})\s+(\d{2}):(\d{2})\s*$/;

function parseTimestampMs(raw: string): number | null {
  const m = String(raw || "").match(TS_RE);
  if (!m) return null;
  const [, y, mo, d, h, mi] = m;
  const ms = Date.UTC(+y, +mo - 1, +d, +h, +mi);
  return Number.isFinite(ms) ? ms : null;
}

function extractHour(raw: string, fallbackNowMs?: number): number | null {
  const m = String(raw || "").match(TS_RE);
  if (m) return +m[4];
  if (typeof fallbackNowMs === "number" && Number.isFinite(fallbackNowMs)) {
    // 默认按东八区（UTC+8）换算微信用户本地时段，避免 Workers UTC 时间把晚上 23 点算成下午 15 点
    const cn = new Date(fallbackNowMs + 8 * 3600_000);
    return cn.getUTCHours();
  }
  return null;
}

function classifyGap(min: number): string {
  if (min <= 2) return `秒回(${Math.max(1, Math.round(min))}分钟内)`;
  if (min <= 15) return `快回(${Math.round(min)}分钟)`;
  if (min <= 60) return `正常(${Math.round(min)}分钟)`;
  if (min <= 240) return `偏慢(${(min / 60).toFixed(1)}小时)`;
  if (min < 1440) return `轮回(${Math.round(min / 60)}小时)`;
  return `断联重启(${Math.max(1, Math.round(min / 1440))}天)`;
}

function medianOf(nums: number[]): number | null {
  if (!nums.length) return null;
  const sorted = [...nums].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : Math.round((sorted[mid - 1] + sorted[mid]) / 2);
}

function stripTs(s: string): string {
  return s.replace(/\s*@\s*\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}\s*$/, "").trim();
}

export function buildConversationDigest(
  ctx: string[] | undefined | null,
  currentHerText = "",
  opts?: { recentLimit?: number; maxOpenLoops?: number; nowMs?: number },
): ConversationDigest {
  const recentLimit = Math.max(8, Math.min(80, opts?.recentLimit ?? 60));
  const maxLoops = Math.max(3, Math.min(8, opts?.maxOpenLoops ?? 6));
  const cleanCtx = (ctx ?? []).map((x) => String(x || "").trim()).filter(Boolean).slice(-120);
  const parsed = cleanCtx.map((line) => ({ raw: line, ts: parseTimestampMs(line), ...parseSpeaker(line) }));

  const herLines = parsed.filter((p) => p.side === "她" && p.body);
  const meLines = parsed.filter((p) => p.side === "我" && p.body);

  const avg = (arr: { body: string }[]) =>
    arr.length ? Math.round((arr.reduce((sum, x) => sum + cleanLen(x.body), 0) / arr.length) * 10) / 10 : 0;

  const herAvgLen = avg(herLines);
  const meAvgLen = avg(meLines);
  const recentWindow = parsed.slice(-16);
  const recentHer = recentWindow.filter((p) => p.side === "她" && p.body);
  const recentMe = recentWindow.filter((p) => p.side === "我" && p.body);
  const recentHerAvgLen = avg(recentHer);
  const recentMeAvgLen = avg(recentMe);

  const earlierHer = parsed.slice(0, Math.max(0, parsed.length - 8)).filter((p) => p.side === "她" && p.body);
  const earlierHerAvgLen = avg(earlierHer);

  const isQ = (s: string) => /[？?]|(吗|呢|呀|吧)\s*$/.test(s) && cleanLen(s) >= 4;
  const herQuestions = herLines.filter((x) => isQ(x.body)).length;
  const meQuestions = meLines.filter((x) => isQ(x.body)).length;

  let meTailStreak = 0;
  for (let i = parsed.length - 1; i >= 0; i--) {
    if (parsed[i].side === "我") meTailStreak++;
    else if (parsed[i].side === "她") break;
  }

  let herDryStreak = 0;
  const curClean = stripTs(String(currentHerText || "").trim());
  if (curClean && DRY_LINE_RE.test(curClean)) herDryStreak++;
  for (let i = herLines.length - 1; i >= 0; i--) {
    if (DRY_LINE_RE.test(stripTs(herLines[i].body))) herDryStreak++;
    else break;
  }

  const herScore = herLines.length * Math.max(4, herAvgLen) + herQuestions * 6;
  const meScore = meLines.length * Math.max(4, meAvgLen) + meQuestions * 4;
  const unilateralHerOnly = meLines.length === 0 && herLines.length >= 2;
  const ratio = meScore > 0 ? herScore / meScore : null;

  const overInvesting =
    meTailStreak >= 3 ||
    (meLines.length >= 4 && ratio !== null && ratio < 0.55) ||
    (recentMe.length >= 3 && recentHer.length > 0 && recentMeAvgLen > Math.max(18, recentHerAvgLen * 2.2));

  let investmentLabel: ConversationTelemetry["investmentLabel"] = "双边均衡";
  if (unilateralHerOnly) investmentLabel = "我方发言未记录（单边视角）";
  else if (overInvesting) investmentLabel = "我方过度投资（需降压）";
  else if (herLines.length >= 3 && ratio !== null && ratio >= 1.35) investmentLabel = "她高投入主动";
  else if (meLines.length >= 3 && ratio !== null && ratio <= 0.8) investmentLabel = "我方略主动";

  const recentHer4 = herLines.slice(-4);
  const recentHer4Avg = avg(recentHer4);
  const suddenCool =
    (earlierHer.length >= 3 && earlierHerAvgLen >= 10 && (recentHer4Avg <= 4.5 || (curClean && DRY_LINE_RE.test(curClean) && herDryStreak >= 2))) ||
    (herDryStreak >= 2 && earlierHerAvgLen >= 9);

  const warmingUp =
    earlierHer.length >= 3 &&
    earlierHerAvgLen <= 6 &&
    recentHer4Avg >= 11;

  const allText = `${cleanCtx.join(" ")} ${curClean}`;
  const hasOpenInvite = parsed.some((p) => p.side !== "注" && p.body && isInviteLoop(stripTs(p.body)));
  const hasConflictHistory = CONFLICT_RE.test(cleanCtx.join(" "));
  const hasIntimacyHistory = INTIMACY_RE.test(allText);
  const hasVulnerableHistory = VULNERABLE_RE.test(allText);

  let thermalSlope: ConversationTelemetry["thermalSlope"] = "偏平淡";
  if (suddenCool) thermalSlope = "热聊突冷";
  else if (herDryStreak >= 3) thermalSlope = "连续降温";
  else if (warmingUp && hasConflictHistory) thermalSlope = "冷战回暖";
  else if (warmingUp || (recentHerAvgLen >= 12 && hasIntimacyHistory)) thermalSlope = "持续升温";
  else if (hasIntimacyHistory || (recentHerAvgLen >= 10 && herQuestions >= 2)) thermalSlope = "高位拉扯";

  // 提取前 120 句未闭合伏笔与个人细节（优先挑较早但有高信息密度的句子，避免只重复最后 2 句）
  const openLoops: string[] = [];
  const seenLoop = new Set<string>();
  const addLoop = (tag: string, line: string) => {
    const clean = stripTs(line).slice(0, 48);
    if (!clean || seenLoop.has(clean)) return;
    seenLoop.add(clean);
    openLoops.push(`${tag}：${clean}`);
  };

  // 从近到远扫描（优先最近 80 句里的约定与个人线索）
  for (let i = parsed.length - 1; i >= 0 && openLoops.length < maxLoops; i--) {
    const p = parsed[i];
    if (p.side === "注" || !p.body) continue;
    const body = stripTs(p.body);
    if (cleanLen(body) < 4) continue;
    if (isInviteLoop(body)) {
      addLoop("约定/邀约", `${p.side}：${body}`);
    } else if (p.side === "她" && PERSONAL_LOOP_RE.test(body)) {
      addLoop("她提过", body);
    } else if (p.side === "她" && CONFLICT_RE.test(body)) {
      addLoop("情绪点", body);
    }
  }

  // 远期摘要：超出 recentLimit 之外的更早对话（如第 61–120 句），抽取关键转折句
  const recentLines = cleanCtx.slice(-recentLimit);
  const farLines = cleanCtx.length > recentLimit ? cleanCtx.slice(0, cleanCtx.length - recentLimit) : [];
  let farSummary = "";
  if (farLines.length) {
    const pivots: string[] = [];
    for (const raw of farLines) {
      const p = parseSpeaker(raw);
      if (p.side === "注" || !p.body) continue;
      const body = stripTs(p.body);
      if (PIVOT_RE.test(body) || cleanLen(body) >= 16) {
        pivots.push(`${p.side}「${body.slice(0, 32)}」`);
      }
      if (pivots.length >= 8) break;
    }
    const fallbackSample = pivots.length
      ? pivots
      : farLines.slice(0, 4).map((x) => stripTs(x).slice(0, 34));
    farSummary = `更早 ${farLines.length} 句前情脉络：${fallbackSample.join(" → ")}`.slice(0, 280);
  }

  // ---- 时间维度量化雷达：回复间隔、轮回趋势、冷场后谁先破冰、深夜窗口 ----
  const curTsExplicit = parseTimestampMs(currentHerText);
  const lastTimed = [...parsed].reverse().find((p) => p.ts !== null);
  const nowUtcApprox =
    curTsExplicit ??
    (typeof opts?.nowMs === "number" && lastTimed?.ts !== null
      ? opts.nowMs + 8 * 3600_000
      : null);
  const timedRows = parsed.filter((p) => p.ts !== null && p.side !== "注") as {
    raw: string;
    ts: number;
    side: "她" | "我";
    body: string;
  }[];
  const hasTimestamps = timedRows.length >= 2 || (timedRows.length >= 1 && nowUtcApprox !== null);

  // 计算她每次对我方消息的回复间隔（分钟）
  const herGaps: number[] = [];
  let herInitiatedSessions = 0;
  let meInitiatedSessions = 0;
  for (let i = 1; i < timedRows.length; i++) {
    const prev = timedRows[i - 1];
    const curr = timedRows[i];
    const gapMin = (curr.ts - prev.ts) / 60_000;
    if (gapMin < 0 || gapMin > 60 * 24 * 60) continue;
    if (gapMin >= 240) {
      if (curr.side === "她") herInitiatedSessions++;
      else meInitiatedSessions++;
    }
    if (prev.side === "我" && curr.side === "她") {
      herGaps.push(gapMin);
    }
  }
  let herLastGapMin: number | null = null;
  if (timedRows.length && nowUtcApprox !== null) {
    const lastRow = timedRows[timedRows.length - 1];
    const gapToNow = (nowUtcApprox - lastRow.ts) / 60_000;
    if (gapToNow >= 0 && gapToNow <= 60 * 24 * 60) {
      if (gapToNow >= 240) herInitiatedSessions++;
      if (lastRow.side === "我") {
        herLastGapMin = Math.round(gapToNow);
        herGaps.push(gapToNow);
      } else if (gapToNow >= 240) {
        // 她上一条之后跨 >=4 小时又主动冒泡
        herLastGapMin = Math.round(gapToNow);
      }
    }
  }
  if (herLastGapMin === null && herGaps.length) {
    herLastGapMin = Math.round(herGaps[herGaps.length - 1]);
  }
  const herLastGapLabel = herLastGapMin !== null ? classifyGap(herLastGapMin) : null;
  const herMedianGapMin = medianOf(herGaps.map((g) => Math.round(g)));
  let replySpeedTrend: ConversationTelemetry["temporal"]["replySpeedTrend"] = null;
  if (herGaps.length >= 4) {
    const half = Math.floor(herGaps.length / 2);
    const earlyMed = medianOf(herGaps.slice(0, half)) ?? 0;
    const lateMed = medianOf(herGaps.slice(half)) ?? 0;
    if (lateMed >= Math.max(45, earlyMed * 2.2)) replySpeedTrend = "明显变慢(轮回化)";
    else if (earlyMed >= 30 && lateMed <= earlyMed * 0.5) replySpeedTrend = "越回越快";
    else replySpeedTrend = "回复平稳";
  }
  const hourNow = extractHour(currentHerText, curTsExplicit ? undefined : opts?.nowMs);
  const timeOfDay: ConversationTelemetry["temporal"]["timeOfDay"] =
    hourNow === null
      ? null
      : hourNow >= 23 || hourNow <= 3
        ? "深夜"
        : hourNow >= 18
          ? "晚间"
          : hourNow >= 9
            ? "白天"
            : "清晨";
  const silenceDays = herLastGapMin !== null && herLastGapMin >= 1440 ? Math.max(1, Math.round(herLastGapMin / 1440)) : 0;
  const slowingDown = replySpeedTrend === "明显变慢(轮回化)" || (herLastGapMin !== null && herLastGapMin >= 360);
  const silenceRestart = silenceDays >= 2;
  const lateNightWindow = timeOfDay === "深夜";

  const telemetry: ConversationTelemetry = {
    totalLines: cleanCtx.length,
    herCount: herLines.length,
    meCount: meLines.length,
    herAvgLen,
    meAvgLen,
    recentHerAvgLen,
    recentMeAvgLen,
    herQuestions,
    meQuestions,
    meTailStreak,
    herDryStreak,
    investmentLabel,
    thermalSlope,
    temporal: {
      hasTimestamps,
      herLastGapMin,
      herLastGapLabel,
      herMedianGapMin,
      replySpeedTrend,
      timeOfDay,
      herInitiatedSessions,
      meInitiatedSessions,
      silenceDays,
    },
    flags: {
      suddenCool,
      overInvesting,
      dryStreak: herDryStreak >= 2,
      warmingUp,
      hasOpenInvite,
      hasConflictHistory,
      hasIntimacyHistory,
      hasVulnerableHistory,
      unilateralHerOnly,
      slowingDown,
      silenceRestart,
      lateNightWindow,
    },
  };

  const radarBits: string[] = [];
  if (cleanCtx.length >= 2) {
    radarBits.push(
      unilateralHerOnly
        ? `已读${cleanCtx.length}句（仅含她方${herLines.length}句均${herAvgLen}字，我方发言未记录，投入比未知勿误判她倒追）`
        : `已读${cleanCtx.length}句（她${herLines.length}句均${herAvgLen}字 / 我${meLines.length}句均${meAvgLen}字）`,
    );
    radarBits.push(`投入:${investmentLabel}`);
    radarBits.push(`走势:${thermalSlope}`);
    if (meTailStreak >= 2) radarBits.push(`我连发${meTailStreak}句`);
    if (herDryStreak >= 2) radarBits.push(`她连敷衍${herDryStreak}句`);
    if (suddenCool) radarBits.push("⚠热聊突冷拐点");
    if (hasConflictHistory) radarBits.push("前文有摩擦/吃醋");
    if (hasOpenInvite) radarBits.push("前文有未闭合约定");
  }
  // 即使上下文很短，有明确时间戳/深夜窗口/回复间隔也照样报告给 L2！
  if (herLastGapLabel) radarBits.push(`本句回速:${herLastGapLabel}`);
  if (replySpeedTrend) radarBits.push(`回速斜率:${replySpeedTrend}`);
  if (herInitiatedSessions + meInitiatedSessions >= 2) {
    radarBits.push(`冷场重启:她主动${herInitiatedSessions}次/我主动${meInitiatedSessions}次`);
  }
  if (silenceRestart) radarBits.push(`⚠断联${silenceDays}天后重联`);
  if (lateNightWindow) radarBits.push("时段:深夜窗口");

  return {
    telemetry,
    radarLine: radarBits.join("｜"),
    openLoops: openLoops.reverse(),
    farSummary,
    recentLines,
  };
}
