// 她没按预期方向走：降温 / 没接 / 换话题。
//
// 对应 server/fusion_refusal.py 的 _drift 与 text_lines 的「没拒」分支。
// 这里只做「偏离」这一层；被拒的 ASDF 归因（ASD/误区/阶段/节奏/真拒）在
// Python 侧算完随 analysis.skill.refusal 下发，TS 预览不重算。

export interface DriftHit {
  kind: string;
  evidence: string;
  fix: string;
}

const grams = (text: string, n = 3): Set<string> => {
  const clean = String(text).replace(/[\s，。,.!！?？~～、：:；;"'“”‘’()（）[\]【】…—-]+/g, "");
  const out = new Set<string>();
  for (let i = 0; i + n <= clean.length; i += 1) out.add(clean.slice(i, i + n));
  return out;
};

const ASK = /[?？]|吗|呢|几点|什么|怎么|哪个|多少|多久/;
const ACK = ["我也", "也是", "我这边", "我们那边", "一样", "确实", "对啊", "是啊", "真的", "哈哈", "笑死", "懂了"];

function lastMine(ctx: string[]): string {
  for (let i = ctx.length - 1; i >= 0; i -= 1) {
    const line = String(ctx[i] ?? "");
    if (line.startsWith("我")) return line.replace(/^我[：:]\s*/, "");
  }
  return "";
}

export function driftOf(
  ctx: string[],
  reply: string,
  trend?: string | null,
): DriftHit | null {
  const r = String(reply ?? "");
  if (!r) return null;
  const t = String(trend ?? "").toLowerCase();
  if (t === "down" || t === "降温" || t === "降") {
    return {
      kind: "降温",
      evidence: "温度走势在往下",
      fix: "别再加热，也别追问；把话缩到一句，留她一个能接的口子",
    };
  }
  const mine = lastMine(ctx);
  if (r.length <= 3 && mine.length >= 6) {
    return {
      kind: "没接",
      evidence: `你那条她只回了「${r}」`,
      fix: "别补第二条。换个具体的事再开口，或者等她主动",
    };
  }
  if (mine.length >= 8) {
    if (ASK.test(mine)) return null;
    if (ACK.some((w) => r.includes(w))) return null;
    const g1 = grams(mine);
    const g2 = grams(r);
    if (g1.size && g2.size) {
      let hit = 0;
      g1.forEach((g) => {
        if (g2.has(g)) hit += 1;
      });
      if (hit / g1.size < 0.15) {
        return {
          kind: "换话题",
          evidence: "她没接你那句，自己开了个新话题",
          fix: "顺着她新开的话题走，别把上一条硬拉回来",
        };
      }
    }
  }
  return null;
}

export function driftLines(
  ctx: string[],
  reply: string,
  trend?: string | null,
): string[] {
  const d = driftOf(ctx, reply, trend);
  if (!d) return [];
  return [`偏离：${d.kind} · ${d.evidence}`, `调整：${d.fix}`];
}
