// 性张力：让一句话「有来有回」，而不是句句满分。
//
// 为什么单开一层
// --------------
// 判断层只回答「她热不热、她投入不投入」，回答不了「这句话该收还是该放」。
// 文献给的约束：
//   - 激情是亲密度的**变化**，不是水平值（Baumeister & Bratslavsky 1999）；
//     她越热，越不能继续加码，否则下一轮就没有「变化」可给。
//   - 不确定感本身会提高吸引（Whitchurch, Wilson & Gilbert 2011），
//     但这是对「她还不确定你怎么想」的人有效，不是让你装冷淡。
//   - 善意调侃拉近、贬低式调侃拉远（Keltner et al. 1998）——所以「顶」只能是轻的，
//     而且只在她自己先开玩笑（A 型）时用，不拿她的认真话开刀。
//   - 回应性仍是底线（Reis et al. 2004）：张力不等于不接话。
//   - 主导行为提高男性吸引力（Sadalla et al. 1987），但长期择偶里威压式支配会被反感，
//     真正加分的是 prestige 味的主导：能定、稳、不索取确认（Cheng et al. 2013）；
//     「dominant + open」的组合最吸引（PNAS 2015）——所以主导必须和接住同时出现，
//     不能变成打压或冷淡。
//
// 因此这里只输出**一条**动作指令，由 route 挂进 prompt；
// 它不改变判断结果，也不在界面上展示。

export interface TensionState {
  temp?: string | null;
  attract?: string | null;
  type?: string | null;
  text?: string | null;
  intent?: string | null;
}

const SERIOUS = new Set(["D", "E", "X", "N"]);

/**
 * 按「温度 × 吸引 × 消息类型」给一条张力指令。
 * 返回 null 表示这一轮不加戏，正常接就行。
 */
export function tensionHint(a: TensionState): string | null {
  const temp = String(a.temp ?? "").trim();
  const attract = String(a.attract ?? "").trim();
  const type = String(a.type ?? "").trim().toUpperCase();

  // 认真/冷场/系统消息/明确要求停止：不加任何张力，按原本的规则走。
  if (SERIOUS.has(type)) return null;

  // 她已经在收尾：这句的目标是把话收干净，别再埋钩子。
  if (String(a.intent ?? "") === "closing") return null;

  const hot = temp === "热";
  const cold = temp === "凉" || temp === "冷";
  const high = attract === "高";
  const low = attract === "低";

  // 降温：不追比什么都重要。
  if (cold || low) {
    return "她在降温：这句不追、不解释，短，把下一次轻轻埋一句就停";
  }

  // 倾诉：先接情绪，别顶、别推进；主导在这里表现为稳——不哄、不辩解、给动作。
  if (type === "C") return "她是在倾诉：先接住情绪，不哄、不辩解，说一句你打算怎么做";

  // 提问：答完给判断，不把球抛回去。
  if (type === "Q") return "先答她的问题，答完给一句你自己的判断或安排，别把问题抛回去";

  if (hot && high) {
    return "她已经很热：别再要确认，说一半留一半，给她一个想追问的点";
  }

  // 她自己先开的玩笑：唯一允许「轻顶」的入口。
  if (type === "A") {
    return "她这句是玩笑：可以轻轻顶回去一句（不损、不抬杠、不否定她），再接温度";
  }

  if (hot) {
    return "接住她的情绪，再加一句你自己的具体事，不评价她";
  }
  if (high) {
    return "她已经在投入：你定下一步（时间、地点、一件小事），别问要不要";
  }

  // 温 + 中/未知：不顶，但别只应和 —— 接住具体细节，再补一句你自己的事。
  if (attract === "中" || attract === "未知") {
    return "别只应和：接住她话里那个具体的东西，再补一句你自己的看法或事";
  }

  return null;
}
