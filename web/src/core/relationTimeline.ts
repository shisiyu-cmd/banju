/**
 * 半句 4.2 · 自动关系时间线 & 温度张力走势引擎（纯本地计算，零云端落盘）
 *
 * 把每轮 14 维全息研判（temp / attract / tension / power / trend / intent / stage / milestone）
 * 串联成一条可回看、可复盘、可交给教练做全局战略诊断的关系演进档案。
 */
import type { Memory } from "../storage";
import type { Turn } from "../types";

export const STAGE_LADDER = ["初识", "网聊", "暧昧", "约会", "关系"] as const;

export interface HeatPoint {
  ts: number;
  timeText: string;
  score: number;
  temp: string;
  intent: string;
  power: string;
  trend: string;
  stage: string;
  her: string;
}

export interface TimelineMilestone {
  id: string;
  ts: number;
  timeText: string;
  title: string;
  badge: string;
  tone: "warm" | "cool" | "neutral" | "alert";
  her: string;
  subtext: string;
  stage: string;
}

export interface StageStep {
  name: string;
  state: "done" | "active" | "upcoming";
}

export interface RelationTimeline {
  totalTurns: number;
  analyzedTurns: number;
  heatPoints: HeatPoint[];
  avgHeat: number;
  latestHeat: number | null;
  heatDelta: number | null;
  trendLabel: string;
  trendTone: "warm" | "cool" | "neutral";
  latestPower: string;
  currentStage: string;
  inFriction: boolean;
  stageSteps: StageStep[];
  milestones: TimelineMilestone[];
}

const HIGH_SIGNAL_INTENTS: Record<string, { label: string; tone: TimelineMilestone["tone"] }> = {
  主动抛窗: { label: "主动释放窗口", tone: "warm" },
  假性矜持: { label: "私密/面子矜持", tone: "warm" },
  深夜升温: { label: "深夜情绪升温", tone: "warm" },
  关系定性: { label: "关系定性时刻", tone: "warm" },
  冷战递台阶: { label: "冷战递台阶破冰", tone: "warm" },
  吃醋查岗: { label: "吃醋查岗试探", tone: "warm" },
  语义反话: { label: "语义反话拉扯", tone: "warm" },
  真难受脆弱: { label: "暴露脆弱求安慰", tone: "neutral" },
  抬价试探: { label: "抬价框架测试", tone: "neutral" },
  有对象亮牌: { label: "有对象亮牌测框架", tone: "neutral" },
  冷淡敷衍: { label: "明显冷淡敷衍", tone: "cool" },
  情绪抗议: { label: "爆发情绪抗议", tone: "alert" },
  明确拒联: { label: "触发硬边界止损", tone: "alert" },
};

function fmtTime(ts?: number): string {
  if (!ts) return "";
  const ms = ts > 1e12 ? ts : ts * 1000;
  const d = new Date(ms);
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  if (sameDay) return hm;
  return `${d.getMonth() + 1}/${d.getDate()} ${hm}`;
}

function normalizeStage(raw?: string | null): string {
  const s = String(raw || "").trim();
  if (!s) return "";
  if (s.includes("摩擦") || s.includes("冷战") || s.includes("冲突")) return "摩擦";
  if (s.includes("关系") || s.includes("情侣") || s.includes("在一起")) return "关系";
  if (s.includes("约会") || s.includes("见面")) return "约会";
  if (s.includes("暧昧") || s.includes("拉扯")) return "暧昧";
  if (s.includes("网聊") || s.includes("聊")) return "网聊";
  if (s.includes("初识") || s.includes("刚加")) return "初识";
  return "";
}

export function turnHeatScore(t: Turn): number {
  const a = t.analysis;
  if (!a) return 50;
  if (a.stop_contact) return 10;
  let score = a.temp === "热" ? 80 : a.temp === "凉" ? 26 : 55;
  if (a.tension === "高张力") score += 12;
  else if (a.tension === "有波动") score += 6;
  else if (a.tension === "偏平淡") score -= 5;
  else if (a.tension === "真降温") score -= 14;
  if (a.attract === "高") score += 6;
  else if (a.attract === "低") score -= 8;
  if (a.fast_track) score += 8;
  const intent = t.insight?.intent || a.intent || "";
  if (intent === "主动抛窗" || intent === "深夜升温" || intent === "关系定性") score += 6;
  else if (intent === "冷淡敷衍") score -= 8;
  return Math.max(8, Math.min(98, Math.round(score)));
}

export function buildRelationTimeline(turns: readonly Turn[], memory?: Memory | null): RelationTimeline {
  const list = [...(turns ?? [])].sort((a, b) => (a.ts ?? 0) - (b.ts ?? 0));
  const analyzed = list.filter((t) => !t.historical && Boolean(t.analysis));

  const heatPoints: HeatPoint[] = [];
  const milestones: TimelineMilestone[] = [];
  let prevStage = "";
  let prevScore: number | null = null;
  let maxLadderIdx = -1;
  let latestStage = normalizeStage(memory?.stage);
  let latestPower = "";

  const ladderIdx = (st: string) => STAGE_LADDER.indexOf(st as (typeof STAGE_LADDER)[number]);
  if (latestStage && ladderIdx(latestStage) >= 0) {
    maxLadderIdx = ladderIdx(latestStage);
  }

  for (let i = 0; i < analyzed.length; i++) {
    const t = analyzed[i];
    const a = t.analysis!;
    const ins = t.insight ?? t.generation?.insight ?? null;
    const ts = t.ts ?? 0;
    const timeText = fmtTime(ts);
    const score = turnHeatScore(t);
    const intent = String(ins?.intent || a.intent || "").trim();
    const power = String(ins?.power || a.power || "").trim();
    const trend = String(ins?.trend || a.trend || "").trim();
    const stageRaw = typeof a.stage === "string" ? a.stage : a.stage?.stage;
    const stage = normalizeStage(stageRaw);
    const her = String(t.her || "").trim().slice(0, 46);
    const subtext = String(ins?.subtext || a.reply?.reason || "").trim().slice(0, 56);

    if (power) latestPower = power;
    if (stage) {
      latestStage = stage;
      const idx = ladderIdx(stage);
      if (idx > maxLadderIdx) maxLadderIdx = idx;
    }

    heatPoints.push({
      ts,
      timeText,
      score,
      temp: String(a.temp || "温"),
      intent,
      power,
      trend,
      stage,
      her,
    });

    const explicitMilestone = String(ins?.milestone || "").trim();
    const stageChanged = Boolean(stage && prevStage && stage !== prevStage);
    const intentMeta = intent ? HIGH_SIGNAL_INTENTS[intent] : undefined;
    const bigShift = prevScore !== null ? score - prevScore : 0;

    if (explicitMilestone) {
      const tone: TimelineMilestone["tone"] = a.stop_contact
        ? "alert"
        : intentMeta?.tone ?? (score >= 74 ? "warm" : score <= 34 ? "cool" : "neutral");
      milestones.push({
        id: `ms-${i}-${ts}`,
        ts,
        timeText,
        title: explicitMilestone,
        badge: intent || stage || "关键节点",
        tone,
        her,
        subtext,
        stage,
      });
    } else if (stageChanged) {
      milestones.push({
        id: `st-${i}-${ts}`,
        ts,
        timeText,
        title: `关系阶段推进：${prevStage} → ${stage}`,
        badge: stage === "摩擦" ? "阶段波动" : "阶段跃迁",
        tone: stage === "摩擦" ? "alert" : "warm",
        her,
        subtext,
        stage,
      });
    } else if (a.stop_contact || a.fast_track || intentMeta) {
      const title = a.stop_contact
        ? "触发硬边界止损"
        : a.fast_track
          ? "高意愿直约快通道窗口"
          : intentMeta!.label;
      const tone: TimelineMilestone["tone"] = a.stop_contact
        ? "alert"
        : a.fast_track
          ? "warm"
          : intentMeta!.tone;
      milestones.push({
        id: `in-${i}-${ts}`,
        ts,
        timeText,
        title,
        badge: intent || (a.fast_track ? "窗口已开" : "局势拐点"),
        tone,
        her,
        subtext,
        stage,
      });
    } else if (Math.abs(bigShift) >= 26) {
      milestones.push({
        id: `sh-${i}-${ts}`,
        ts,
        timeText,
        title: bigShift > 0 ? `情绪明显升温（+${bigShift}）` : `互动突然转冷（${bigShift}）`,
        badge: bigShift > 0 ? "升温拐点" : "降温预警",
        tone: bigShift > 0 ? "warm" : "cool",
        her,
        subtext,
        stage,
      });
    }

    if (stage) prevStage = stage;
    prevScore = score;
  }

  const recentHeat = heatPoints.slice(-24);
  const avgHeat = recentHeat.length
    ? Math.round(recentHeat.reduce((s, p) => s + p.score, 0) / recentHeat.length)
    : 0;
  const latestHeat = recentHeat.length ? recentHeat[recentHeat.length - 1].score : null;

  let heatDelta: number | null = null;
  let trendLabel = "样本积累中";
  let trendTone: RelationTimeline["trendTone"] = "neutral";
  if (recentHeat.length >= 4) {
    const tail = recentHeat.slice(-3);
    const prev = recentHeat.slice(-6, -3);
    const tailAvg = tail.reduce((s, p) => s + p.score, 0) / tail.length;
    const prevAvg = prev.reduce((s, p) => s + p.score, 0) / prev.length;
    heatDelta = Math.round(tailAvg - prevAvg);
    if (heatDelta >= 10) {
      trendLabel = `持续升温 (+${heatDelta})`;
      trendTone = "warm";
    } else if (heatDelta <= -10) {
      trendLabel = `明显转冷 (${heatDelta})`;
      trendTone = "cool";
    } else if (tailAvg >= 72) {
      trendLabel = "高位拉扯";
      trendTone = "warm";
    } else if (tailAvg <= 36) {
      trendLabel = "偏冷低迷";
      trendTone = "cool";
    } else {
      trendLabel = "节奏平稳";
      trendTone = "neutral";
    }
  } else if (recentHeat.length >= 1) {
    const lastTrend = recentHeat[recentHeat.length - 1].trend;
    if (lastTrend) {
      trendLabel = lastTrend;
      trendTone =
        lastTrend === "持续升温" || lastTrend === "触底反弹" || lastTrend === "高位拉扯"
          ? "warm"
          : lastTrend === "突然转冷"
            ? "cool"
            : "neutral";
    } else if (latestHeat !== null) {
      trendLabel = latestHeat >= 72 ? "开局偏热" : latestHeat <= 36 ? "开局偏冷" : "正常试探";
      trendTone = latestHeat >= 72 ? "warm" : latestHeat <= 36 ? "cool" : "neutral";
    }
  }

  const inFriction = latestStage === "摩擦";
  const effectiveIdx =
    latestStage && ladderIdx(latestStage) >= 0
      ? ladderIdx(latestStage)
      : maxLadderIdx >= 0
        ? maxLadderIdx
        : analyzed.length
          ? 1
          : 0;
  const stageSteps: StageStep[] = STAGE_LADDER.map((name, idx) => ({
    name,
    state: idx < effectiveIdx ? "done" : idx === effectiveIdx ? "active" : "upcoming",
  }));

  return {
    totalTurns: list.length,
    analyzedTurns: analyzed.length,
    heatPoints: recentHeat,
    avgHeat,
    latestHeat,
    heatDelta,
    trendLabel,
    trendTone,
    latestPower,
    currentStage: latestStage || (analyzed.length ? "网聊" : "初识"),
    inFriction,
    stageSteps,
    milestones: milestones.reverse().slice(0, 24),
  };
}

/** 生成一段给「问教练」做全局关系复盘的浓缩时间线摘要 */
export function buildTimelineReviewPrompt(
  conv: string,
  tl: RelationTimeline,
  memory?: Memory | null,
): string {
  const parts: string[] = [
    `帮我全局复盘一下和「${memory?.name || conv || "她"}」的这段关系走势：`,
    `目前阶段：${tl.currentStage}，近 ${tl.analyzedTurns} 轮平均热度 ${tl.avgHeat}/100，走势：${tl.trendLabel}${tl.latestPower ? `，博弈位置：${tl.latestPower}` : ""}。`,
  ];
  if (tl.milestones.length) {
    const top = tl.milestones
      .slice(0, 6)
      .reverse()
      .map((m) => `${m.timeText || "近期"}「${m.title}」（她：${m.her.slice(0, 24)}）`);
    parts.push(`关键节点轨迹：${top.join(" → ")}。`);
  }
  parts.push("请告诉我现在整体处于什么局面、我之前哪里做对了或丢分了、接下来 2-3 步怎么推进最稳？");
  return parts.join("");
}
