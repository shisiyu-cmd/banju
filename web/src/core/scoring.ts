// 评分：间隔分档、温度先验、吸引先验。对应 `server/runtime/scoring.py`。

import type { Features } from "./detectors";
import { attractionVotes, extract, type Sig } from "./signals";

export interface Interval {
  hours: number | null;
  desc: string;
}

export function computeInterval(lastTs: number | string | null | undefined, now?: number): Interval {
  if (!lastTs) return { hours: null, desc: "未提供时间" };
  if (typeof lastTs === "number") {
    const nowTs = now ?? Date.now() / 1000;
    const h = (nowTs - lastTs) / 3600;
    const d = new Date(lastTs * 1000);
    const pad = (n: number) => String(n).padStart(2, "0");
    const label =
      `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ` +
      `${pad(d.getHours())}:${pad(d.getMinutes())}`;
    return { hours: h, desc: `距 ${label} 已 ${h.toFixed(1)} 小时` };
  }
  return { hours: null, desc: `时间格式无法解析：${lastTs}` };
}

export function intervalTier(h: number | null): [string | null, string] {
  if (h === null) return [null, "未知"];
  if (h < 6) return ["正常", "什么都不说"];
  if (h <= 24) return ["偏慢", "判断里点一句「隔了 N 小时」"];
  if (h <= 72) return ["冷", "主动提醒「已经隔了一天多」，说明现在发的风险"];
  return ["凉了", "主动提醒「挂了 N 天」，先判断还值不值得接"];
}

export function tempPrior(_msg: string, mtype: string, f: Features): [string, string[]] {
  let score = 0;
  const why: string[] = [];

  if (mtype === "N") return ["—", ["系统消息，不判温度"]];
  if (mtype === "E") {
    score -= 1;
    why.push("单字/敷衍");
  } else if (mtype === "A" || mtype === "D") {
    score += 2;
    why.push(`${mtype}型（愿意投入情绪）`);
    if (mtype === "D") why.push("敢表达不满=不是没兴趣");
  } else if (mtype === "Q") {
    score += 1;
    why.push("提问（主动索取互动）");
  } else if (mtype === "B" || mtype === "C") {
    score += 1;
    why.push(`${mtype}型（主动投入）`);
  }

  if (f.has_protest.length) {
    score += 2;
    why.push("抗议词：" + f.has_protest.slice(0, 2).join("、"));
  }
  if (f.has_emoji) {
    score += 1;
    why.push("有表情包");
  }
  if (f.has_emotion.length) {
    score += 1;
    why.push("情绪词：" + f.has_emotion.slice(0, 2).join("、"));
  }
  if (f.core_len >= 12) {
    score += 1;
    why.push("字数多");
  } else if (f.core_len >= 8 && mtype !== "E") {
    score += 1;
    why.push("字数不算少");
  }

  const lv = score >= 2 ? "高" : score >= 1 ? "中" : "低";
  return [lv, why];
}

export type Evidence = "none" | "low" | "medium" | "high";

export function attractPrior(
  msg: string,
  mtype: string,
  _f: Features,
  hist?: import("./signals").HistItem[] | null,
  sig?: Sig,
): [string, string[], Evidence] {
  if (mtype === "N") return ["—", ["系统消息，不判吸引"], "none"];

  const s = sig ?? extract(hist, msg);
  const [fam, why] = attractionVotes(s, mtype);
  const score = Object.values(fam).reduce((a, b) => a + b, 0);
  const pos = Object.entries(fam).filter(([, v]) => v > 0);
  const neg = Object.entries(fam).filter(([, v]) => v < 0);

  if (!Object.keys(fam).length) {
    why.push("上下文里没有可用的投入信号 → 判不出吸引");
    return ["未知", why, "low"];
  }
  // 「低」不能只靠总分：她关了话题、但这条本身接得不错时，
  // quality 会把负分拉回来，看起来像「未知」。关话题本身就是信号。
  if (
    "negative" in fam &&
    !("quality" in fam || "disclose" in fam || "plan" in fam || "comply" in fam)
  )
    return ["低", why, "medium"];
  if (score <= -4) return ["低", why, neg.length >= 2 ? "medium" : "low"];
  // 单独一条「明天几点见」是行程确认，不是投入证据；计划要叠上别的族才够「高」
  if ("plan" in fam && !neg.length && (s.plan_strong || score >= 7))
    return ["高", why, "high"];
  // 高要「两个证据族 + 7 分」（权重都是 2 的倍数）：
  // invest(4)+quality(3)=7 才算明显投入；replied(2)+quality(3)=5 停在「中」。
  if (pos.length >= 2 && score >= 7) return ["高", why, "high"];
  if (score >= 4) return ["中", why, "medium"];
  // 她回了话、只是短/慢，cold 把 replied 抵成 0 —— 这仍是「有来有往」，
  // 不能因为一句「嗯」就退回「未知」。
  if ("replied" in fam) return ["中", why, "medium"];
  if (("cold" in fam || "maybe" in fam) && !pos.length) return ["低", why, "low"];
  return ["未知", why, "low"];
}
