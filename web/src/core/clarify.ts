// 缺一条关键信息时，反问一句（与 server/fusion_clarify.py 逐字对应）。
//
// 判断层能算的有限：「见过面没有」「认识多久」这类关系事实，文本里常常没有。
// 缺了它，同一句话给的建议会完全相反。宁可多问一句，也不假装知道。

export const Q_CTX = "再贴两句前面的聊天，温度会判得更准";
export const Q_MET = "你们见过面吗？见过和没见过，约法不一样";
export const Q_TIME = "你们认识多久了？这决定这句话能有多重";
export const Q_TABOO = "她有什么忌口或者不能去的地方吗？";

const RISK_MARK = ["是不是只想", "只想跟", "是不是真的", "图什么", "认真的吗"];

export interface ClarifyInput {
  reply?: { should?: boolean } | null;
  temp?: string | null;
  attract?: string | null;
  text?: string;
}

export function clarifyAsk(
  a: ClarifyInput,
  routed: { intent?: string | null } | null | undefined,
  mem: { stage?: string | null; taboo?: string | null } | null | undefined,
  ctxLen = 0,
): string | null {
  if (!a?.reply?.should) return null;
  const m = mem || {};
  const intent = routed?.intent || "";
  const stage = String(m.stage || "").trim();
  const temp = a.temp;
  const attract = a.attract;

  if (ctxLen <= 1 && (!temp || temp === "—" || temp === "未知" || !attract || attract === "未知")) {
    return Q_CTX;
  }
  if ((intent === "invite_push" || intent === "closing") && stage !== "约会" && stage !== "关系") {
    return Q_MET;
  }
  const text = a.text || "";
  if (ctxLen <= 2 && RISK_MARK.some((k) => text.includes(k))) return Q_TIME;
  if (intent === "invite_push" && stage === "约会" && !String(m.taboo || "").trim()) return Q_TABOO;
  return null;
}
