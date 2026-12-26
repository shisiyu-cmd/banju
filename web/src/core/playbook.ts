// 动作库：把原则翻成「这一句该怎么起手」。
// 对应 `server/fusion_playbook.py`，数据由 tools/bundle_playbook.py 导出，不手抄。
//
// 这里的文字全部是**我们自己写的**，不是课程原文 —— 课程原文不外发是硬约束。

import data from "../../../data/playbook.json";

export interface Move {
  name: string;
  do: string;
  skeletons: string[];
  avoid: string;
}

const playbook = data as unknown as {
  moves: Record<string, Move>;
  stage_fallback: Record<string, string>;
};

export const MOVES: Record<string, Move> = playbook.moves;
export const STAGE_FALLBACK: Record<string, string> = playbook.stage_fallback;
export const MAX_SKELETONS = 2;

/** 按优先级挑一条动作：意图 > 类型 > 场景 > 默认。 */
export function pick(
  intent?: string | null,
  mtype?: string | null,
  stage?: string | null,
): Move {
  for (const key of [intent, mtype]) {
    if (key && key in MOVES) return MOVES[key];
  }
  if (stage && stage in STAGE_FALLBACK) {
    return {
      name: "按场景起手",
      do: STAGE_FALLBACK[stage],
      skeletons: [],
      avoid: "",
    };
  }
  return {
    name: "接住她这句话",
    do: "抓她话里最具体的一个点接住，再补一句你自己的具体的事。",
    skeletons: ["<她的细节>，<你的一句>"],
    avoid: "",
  };
}
