// 把状态和白名单提示拼成 user message。
// 对应 `server/fusion_model.py::build_prompt`。
//
// 这里出现的每个字，要么来自投影后的白名单，要么是运行时算出来的，
// 要么是用户自己填的关系档案 —— 绝不能有课程原文。

import { askable, herRefusedMeet, scriptCap } from "./prompts";

// 她这句是不是在问我：命中就在提示词里加一句「先正面回答」。
const ASK_RE = /[？?]|咋了|怎么了|哪的|在哪|几点了|干嘛呢|什么情况|是不是|真的吗|有空吗|有时间吗/;

export interface PromptSelected {
  state?: string | null;
  move?: { do?: string; skeletons?: string[]; avoid?: string } | null;
  mentor?: { when?: string; do?: string; skeletons?: string[]; avoid?: string }[] | null;
  facts?: { text?: string; valid_from?: number }[] | null;
  goal?: string[] | null;
  hints?: string[] | null;
  avoid?: string[] | null;
  tension?: string | null;
  k_evidence?: { count?: number; note?: string; example?: string } | null;
}

export interface PromptAnalysis {
  text: string;
}

/** 多久以前说的：今天 / 昨天 / N天前。 */
function ageLabel(validFrom: number | undefined, nowSec: number): string {
  const days = Math.trunc((nowSec - (validFrom ?? nowSec)) / 86400);
  if (days <= 0) return "今天";
  if (days === 1) return "昨天";
  return `${days}天前`;
}

export function buildPrompt(
  analysis: PromptAnalysis,
  selected: PromptSelected,
  context?: string[] | null,
  memory?: string | null,
  nowSec?: number,
  me?: string | null,
  allowAsk: boolean = askable((selected?.mentor ?? []) as { stage?: string | null; skeletons?: string[] }[]),
  her?: string | null,
  example?: string | null,
): string {
  const now = nowSec ?? Date.now() / 1000;
  const lines: string[] = [];

  if (me) {
    lines.push("我的真实情况（回复里要遵守，别编）：");
    lines.push(me);
    lines.push("");
  }

  if (her) {
    lines.push("她这边的情况（只用来判断和挑话题，别直接说出来）：");
    lines.push(her);
    lines.push("");
  }

  if (memory) {
    lines.push("关系档案（用户自己写的，优先于下面的推测）：");
    lines.push(...memory.split(/\r?\n/));
    lines.push("");
  }

  const memFacts = selected.facts ?? [];
  if (memFacts.length) {
    lines.push("她以前说过（越靠前越久）：");
    const sorted = [...memFacts].sort((a, b) => (a.valid_from ?? 0) - (b.valid_from ?? 0));
    for (const f of sorted) {
      lines.push(`- ${f.text}（${ageLabel(f.valid_from, now)}）`);
    }
    lines.push("");
  }

  let lastMe = "";
  lines.push("对话（下面是更早的，只有最后一条是她刚发的）：");
  for (const raw of (context ?? []).slice(-12)) {
    const c = String(raw).trim();
    if (!c) continue;
    let role = "她";
    let said = c;
    const head = c.slice(0, 4);
    if (head.includes("：")) {
      const idx = c.indexOf("：");
      role = c.slice(0, idx);
      said = c.slice(idx + 1);
    }
    const who = ["我", "me", "自己"].includes(role.trim()) ? "我" : "她";
    const body = said.trim() || c;
    if (who === "我") lastMe = body;
    lines.push(`${who}：${body}`);
  }
  // 最后一条必须明确标出来：上下文里每一行也都是「她：」，
  // 不标清楚模型会去接上一条。
  lines.push("她（刚刚发来的这条）：" + (analysis.text ?? ""));
  // 她自己那条的字数决定回多长：她说一句「哦」，回 35 字就砸了
  const n = [...((analysis.text ?? "").trim())].length;
  const cap = scriptCap(n, allowAsk);
  if (lastMe) lines.push("你上一句：" + lastMe);
  lines.push(`她这条 ${n} 个字；你回的长度控制在 ${cap} 字以内。`);
  // 她在问句的时候，模型容易顺着自己的话讲（实测「咋了」被回成
  // 「我九点后才开饭」）——单独点一句，逼它先答她问的那件事。
  if (ASK_RE.test(analysis.text ?? "")) {
    lines.push("她这句是在问你：先用最短一句正面回答，再补一句；别答非所问。");
  }
  // 她说过「我不敢 / 先不见」。这时候任何约会动作都是减分，连安慰都别硬塞。
  if (herRefusedMeet(context, analysis.text ?? "")) {
    lines.push(
      "她已经说过不敢/不想见面：这一轮只接她的话，不许提见面、不许定时间地点、别说「我先到 / 我提前到 / 到时候找你 / 等你」；也别安慰式地说「没事的」，就当这件事没发生过，聊点轻的。",
    );
  }

  if (selected.state) {
    lines.push("");
    lines.push("状态：" + selected.state);
  }

  const move = selected.move ?? {};
  if (move.do) {
    lines.push("");
    lines.push("这一轮怎么接：" + move.do);
  }
  const sk = move.skeletons ?? [];
  if (sk.length) {
    lines.push("照这个结构写，把 <…> 换成她这件事里的具体内容：" + sk.slice(0, 2).join(" ／ "));
  }
  if (move.avoid) lines.push("这条别做：" + move.avoid);
  if (selected.tension) lines.push("张力（这一轮的分寸）：" + selected.tension);

  const mentor = selected.mentor ?? [];
  if (mentor.length) {
    lines.push("同类处境下导师的做法：");
    for (const m of mentor.slice(0, 2)) {
      lines.push(`- ${m.when} → ${m.do}`);
      const s = m.skeletons ?? [];
      if (s.length) lines.push(`  句式：${s.slice(0, 2).join(" ／ ")}`);
      const no = (m.avoid ?? "").trim();
      if (no) lines.push(`  别做：${no}`);
    }
  }

  if (selected.goal?.length) lines.push("这一轮的目标：" + selected.goal.join("；"));
  (selected.hints ?? []).forEach((h, i) => lines.push(`${i + 1}. ${h}`));
  if (selected.avoid?.length) lines.push("不要：" + selected.avoid.join("；"));

  const ev = selected.k_evidence ?? {};
  if (ev.count) lines.push("方法论命中：" + ev.note);
  if (ev.example) lines.push("一条原则（截 35 字）：" + ev.example);
  if (example) lines.push("参考说法（同类场景里一句能直接发的话，学落点，别照抄）：" + example);

  const ask = allowAsk
    ? "最多一个问号（只在给两个选项时用，比如「想让我改天，还是现在过去」）"
    : "不用问号";
  lines.push(
    `硬性要求：不超过 ${cap} 字、${ask}、不用句号、不评价她、不道歉、不重复她刚说的词。`,
  );
  // 提示词越靠后越管用。上面的「抓时间/地点」结构在她说了不敢见之后会反向
  // 推着模型去安排见面（实测写出「我坐靠门那桌」「你看着来」），这里压最后一条。
  if (herRefusedMeet(context, analysis.text ?? "")) {
    lines.push(
      "她刚说了不敢见：这一条不要按上面「抓地点/时间」的结构写；不许出现食堂、门口、桌、等你、几点、明晚、明天、我先到、提前、约、吃饭、外卖、尝 这些字；只回一句跟见面无关的轻松话，接住她这句话的情绪就行。",
    );
  }
  return lines.join("\n");
}
