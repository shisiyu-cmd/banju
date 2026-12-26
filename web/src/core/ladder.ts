/**
 * 阶段阶梯：现在第几档、下一档差什么、这一档能说什么。
 *
 * 对应 Python 的 `server/fusion_ladder.py`，逐字一致（对拍会校验）。
 */

export const STAGES = ["初识", "网聊", "暧昧", "约会", "关系"] as const;

type Need = [string, string];

export const NEEDS: Record<string, Need[]> = {
  初识: [["聊得起来", "她回过话，或你手上有上文"]],
  网聊: [
    ["聊得起来", "她回够 3 条，或有自我暴露/连问"],
    ["温度到「温」以上", "她现在不是凉的"],
  ],
  暧昧: [
    ["微信已经加上", "换到微信才好往下推"],
    ["她给过口子", "她问你在哪、说无聊、主动提见面"],
  ],
  约会: [
    ["见过面", "见过一次，才算进关系"],
    ["她主动靠近", "有亲昵或明确的下一步"],
  ],
};

export const SPEECH: Record<string, [string, string]> = {
  初识: ["能说：交换粗信息（在哪个城市、在读还是工作）", "别说：学校全名、校区、住址"],
  网聊: ["能说：顺着她的话补一件自己的具体小事", "别说：网聊阶段不推见面，先把信息换到位"],
  暧昧: ["能说：给一次有由头的轻邀约，别定死", "别说：还没换微信就要时间地点"],
  约会: ["能说：把时间地点定死，说清怎么走", "别说：反复确认、加码试探"],
  关系: ["能说：直接说你要什么", "别说：绕圈子、试探"],
};

function n(sig: Record<string, unknown> | null | undefined, key: string): number {
  const v = (sig ?? {})[key];
  if (typeof v === "boolean") return v ? 1 : 0;
  if (Array.isArray(v)) return v.length;
  const num = Number(v ?? 0);
  return Number.isFinite(num) ? Math.trunc(num) : 0;
}

function checks(
  stage: string,
  sig: Record<string, unknown> | null | undefined,
  temp: string | null | undefined,
  readiness: number,
  met: boolean | null | undefined,
): Array<{ ok: boolean; label: string; why: string }> {
  const out: Array<{ ok: boolean; label: string; why: string }> = [];
  for (const [label, why] of NEEDS[stage] ?? []) {
    let ok = false;
    if (label === "聊得起来") {
      ok =
        stage === "初识"
          ? n(sig, "her_count") >= 1 || n(sig, "ctx_len") >= 1
          : n(sig, "her_count") >= 3 || n(sig, "disclose") >= 1 || n(sig, "questions") >= 2;
    } else if (label.startsWith("温度")) {
      ok = temp === "温" || temp === "热";
    } else if (label === "微信已经加上" || label === "见过面") {
      ok = Boolean(met);
    } else if (label === "她给过口子") {
      ok = Number(readiness || 0) >= 2;
    } else if (label === "她主动靠近") {
      ok = n(sig, "intimate") >= 1;
    }
    out.push({ ok, label, why });
  }
  return out;
}

export interface LadderView {
  index: number;
  stage: string;
  next: string;
  need: Array<{ ok: boolean; label: string; why: string }>;
  text: string;
}

export function ladder(
  stage: string | null | undefined,
  sig?: Record<string, unknown> | null,
  temp?: string | null,
  readiness = 0,
  met?: boolean | null,
  confident = true,
): LadderView | null {
  const name = stage ?? "";
  if (!STAGES.includes(name as (typeof STAGES)[number])) return null;
  const i = STAGES.indexOf(name as (typeof STAGES)[number]);
  const next = i + 1 < STAGES.length ? STAGES[i + 1] : "";
  const list = checks(name, sig, temp, readiness, met);
  let text = `阶梯：${name}（${i + 1}/${STAGES.length}）`;
  if (next) {
    text += ` → 下一档 ${next}`;
    if (list.length) text += "；" + list.map((c) => (c.ok ? "✓ " : "✗ ") + c.label).join("、");
  } else {
    text += "（已经在最后一档）";
  }
  if (!confident) text += "；阶段只是暂定：按低一档处理，别提前做下一档的事";
  return { index: i + 1, stage: name, next, need: list, text };
}

export function speech(stage: string | null | undefined): string | null {
  const pair = SPEECH[stage ?? ""];
  return pair ? `这一档：${pair[0]}；${pair[1]}` : null;
}
