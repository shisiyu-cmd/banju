// 潜台词：表面是收尾，实际在要东西。
// 对应 `server/fusion_subtext.py`。
//
// 设计底线：宁可漏，不可错。把真收尾当挽留，会让人缠着不放。

export const PROTEST = /^(你忙|你忙吧|那你忙|那你去忙|行吧|那行|你玩吧|你睡吧|你先忙|那你先忙|打扰了|哦哦|好的吧)[。.!！~～\s]*$/;
export const FAKE_OK = /^(没事|我没事|没关系|没关系的|不重要|算了|那算了|随便你|随你|你看着办)[。.!！~～\s]*$/;
export const INDIFF = /^(随便|都行|都可以|无所谓|看你|你定|听你的)[。.!！~～\s]*$/;
export const BAIT = /^(在吗|在不在|忙吗|在干嘛|在干什么|干嘛呢|好无聊|好闲|好困|睡不着|有人吗|说句话)[。.!！~～\s]*$/;
// 软拒绝：把见面推到不确定的未来（不是收尾，是不想见又不想说死）。
// 只匹配「整句就是这句托辞」，所以「改天请你吃饭」这种许诺不会被误判。
export const SOFT_NO = /^(改天|下次|再说|以后|有空|等有空)(?:再)?[吧说呀啊哦嘛]?[。.!！~～\s]*$|^(最近|这阵子|这段时间)(有点|挺|很|比较)?(忙|没空|抽不开身)|^等我?忙完|^看情况/;

export const SOFT_END = /[吧呢嘛啊呀]$/;
export const BUSY_SELF = /(在忙|加班|开会|赶方案|忙完|忙一天|有点忙|工作上)/;

export const KIND_LABEL: Record<string, string> = {
  protest: "嘴上放你走，其实在等你留",
  fake_ok: "嘴上说没事，其实有事",
  indiff: "嘴上说随便，其实在看你有没有主意",
  bait: "她在找由头开始聊",
  soft_no: "嘴上说改天，其实这次不想见",
};

export const DIRECTIVES: Record<string, string> = {
  protest:
    "她嘴上让你去忙，实际是在等你留一句。别解释工作多忙，也别真的消失。" +
    "给一个具体的时间承诺（我这边还有二十分钟，忙完就找你），" +
    "然后真的回来。不要问「你是不是生气了」。",
  fake_ok:
    "她说没事，是有事。不要追问「你怎么了」——那等于承认你没听懂。" +
    "直接把那件事点出来（你刚才说的那句），给一句站她这边的话，别解释、别讲道理。",
  indiff:
    "她说随便，其实有偏好，而且在看你有没有主意。" +
    "别反问她「你想吃什么」，笃定替她定一个具体地方，说清你为什么选它；她有忌口再换。",
  bait:
    "她在找一个由头开始聊，不是真有事。别只回「在忙」把天聊死，" +
    "回一句有画面的、能接下去的话（在做什么 + 一个她能接的点）。",
  soft_no:
    "她说改天/最近忙，是把见面推到不确定的未来 —— 不是否定你这个人，是否定这一次。" +
    "别追具体哪天也别因推辞破防，笃定换一个低成本选项：顺路、时间短、她能随时撤；只提一次，提完就停。",
};

export const MOVES: Record<string, { do: string; skeletons: string[]; avoid: string }> = {
  protest: {
    do: "只写一句：承认你手头有事 + 一个具体时间点 + 会回来。不解释工作细节。",
    skeletons: ["我这边<多久>就好，忙完找你 ／ 我在<做什么>，<时间>找你"],
    avoid: "别问「你是不是生气了」；别只回「好」；别消失",
  },
  fake_ok: {
    do: "只写一句：把那件具体的事点出来 + 一句站她这边的话。不解释、不讲道理。",
    skeletons: ["<那件事>是我不对 ／ 你说的<具体点>，我记着了"],
    avoid: "别追问「你怎么了」；别说「我没那个意思」；别讲道理",
  },
  indiff: {
    do: "直接替你定，给一个具体选项并说明为什么选它。不给开放式问题。",
    skeletons: ["那就<具体选项>，我<理由> ／ <时间>去<地点>，我订"],
    avoid: "别问她「你想吃什么/你想去哪」；别给三个以上选项",
  },
  bait: {
    do: "回一句有画面的（你在做什么）+ 一个她能接的点。不反问「你呢」。",
    skeletons: ["我在<具体画面>，你<她能接的点>"],
    avoid: "别只回「在忙」；别问「找我有事吗」；别马上转话题",
  },
  soft_no: {
    do: "不追具体哪天。换一个不占她时间的低压选项（顺路/很短/她能随时撤），只提一次。",
    skeletons: ["那<低压选项>，你方便再说 ／ 我<时间>路过<地点>，顺你一下"],
    avoid: "别问「那什么时候有空」；别追问理由；别把同一次邀约提第三遍",
  },
};

export interface SubtextHit {
  kind: string;
  surface: string;
  evidence: string[];
  score: number;
  directive: string;
  label: string;
}

function recent(history: string[] | null | undefined, n = 4): string[] {
  return (history ?? []).map((h) => String(h).trim()).slice(-n);
}

function lastMine(history: string[] | null | undefined): string {
  for (const line of [...recent(history, 6)].reverse()) {
    if (line.startsWith("我：") || line.startsWith("我:")) return line.slice(2).trim();
  }
  return "";
}

function lastHer(history: string[] | null | undefined): string {
  const hers: string[] = [];
  for (let line of recent(history, 6)) {
    if (line.startsWith("我：") || line.startsWith("我:")) continue;
    if (line.startsWith("她：") || line.startsWith("她:")) line = line.slice(2).trim();
    if (line) hers.push(line);
  }
  return hers.length ? hers[hers.length - 1] : "";
}

export function detect(
  text: string,
  history?: string[] | null,
  analysis?: { temp?: string | null } | null,
): SubtextHit | null {
  const s = (text ?? "").trim();
  if (!s) return null;

  let kind: string | null = null;
  for (const [pat, k] of [
    [PROTEST, "protest"],
    [FAKE_OK, "fake_ok"],
    [INDIFF, "indiff"],
    [BAIT, "bait"],
    [SOFT_NO, "soft_no"],
  ] as [RegExp, string][]) {
    if (pat.test(s)) {
      kind = k;
      break;
    }
  }
  if (!kind) return null;
  // 「改天请你吃饭」是她许诺，不是拒绝
  if (kind === "soft_no" && /我请|请你|带你|给你/.test(s)) return null;

  const evidence = [`字面：${s.slice(0, 12)}`];
  let score = 1;
  let contextual = 0;

  if (SOFT_END.test(s) && kind !== "bait") {
    score += 1;
    evidence.push("软化词结尾");
  }
  if (kind === "bait" || kind === "indiff" || kind === "soft_no") score += 1;

  const mine = lastMine(history);
  if (mine && BUSY_SELF.test(mine)) {
    score += 1;
    contextual += 1;
    evidence.push("你说过在忙");
  }

  const herPrev = lastHer(history);
  if (herPrev && herPrev.length > 8 && (kind === "protest" || kind === "fake_ok")) {
    score += 1;
    contextual += 1;
    evidence.push("上一句还在说事");
  }

  const temp = analysis?.temp ?? null;
  if (temp === "热") {
    score += 1;
    contextual += 1;
    evidence.push("当前温度热");
  }

  if (/^(睡了|睡了晚安|我睡了|晚安)$/.test(s) && s !== "你睡吧") return null;

  if ((kind === "protest" || kind === "fake_ok") && contextual === 0) return null;
  if (score < 2) return null;

  return {
    kind,
    surface: s.slice(0, 16),
    evidence,
    score,
    directive: DIRECTIVES[kind],
    label: KIND_LABEL[kind],
  };
}

export function summary(hit: SubtextHit | null): string {
  if (!hit) return "";
  return `潜台词（${hit.label}）：${hit.evidence.join("；")}`;
}
