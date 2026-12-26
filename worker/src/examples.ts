/**
 * 服务端例句库语义检索（对应 `server/fusion_examples.py`）：
 *   1. 用共享 `vectors.ts` 的 `@cf/baai/bge-m3` 把她的原话算成 1024 维单位向量；
 *   2. 对 `examples.pack.json` 里的 1,149 条成品短句先按 24 个场景簇粗筛（0.68），
 *      未命中再扫全局（0.76）；
 *   3. 任何异常或超时一律 fail-open 返回 null，绝不拖垮生成。
 */
import pack from "./examples.pack.json";
import type { AiLike } from "./rerank";
import {
  b64ToBytes,
  dotRow,
  EMBED_MODEL,
  embedOne,
  topK,
  unpackMatrix,
  type UnpackedMatrix,
} from "./vectors";

export { EMBED_MODEL };
export const MIN_SIM = 0.76;
export const SCENE_MIN = 0.62;
export const SCENE_FLOOR = 0.68;

const ASKS = /[？?]\s*$|吗\s*$/;
const HOSTILE = /滚|烦|闭嘴|不想跟你|关你什么事|有病|别联系|拉黑/;
const NEG_INPUT =
  /不想跟你|不想谈|别烦|别联系|滚|骂|分手|不合适|不适合|算了吧|不聊了|别找我|神经病|拉黑|讨厌|不理我/;
const TEST_Q =
  /你觉得我怎么样|我好看吗|我漂亮吗|你喜欢我吗|你是不是喜欢我|我是不是很|你会不会觉得我/;
const LEAD = /^(?:她说她|他说他|她说|他说|她|他)\s*/;

const EXPAND: readonly [string, string][] = [
  ["累", "有点累 没力气 想休息"],
  ["睡不着", "失眠 睡不着 熬夜 睡不着觉"],
  ["睡", "睡觉 困 睡一会儿"],
  ["胖", "胖 长肉 减肥"],
  ["加班", "加班 下班 忙"],
  ["心情不好", "心情不好 不开心 丧"],
  ["撩", "撩 会撩 暧昧"],
  ["海王", "海王 花心 渣"],
  ["男朋友", "男朋友 有对象 有主"],
  ["不合适", "不合适 算了 别聊了"],
  ["不想出来", "不想出门 懒 宅"],
  ["不想出门", "不想出门 懒 宅"],
  ["朋友", "朋友 关系 边界"],
  ["害怕", "害怕 有点怕 没安全感 紧张"],
  ["酒店", "酒店 宾馆 房间 一个人住"],
  ["太快", "太快 慢慢来 别急 节奏"],
  ["自拍", "自拍 照片 拍照 好看"],
  ["周末", "周末 有空 约 出来"],
  ["做什么工作", "做什么工作 上班 职业"],
];

export interface ExamplePick {
  text: string;
  sim: number;
  scene?: number;
}

interface IndexState {
  dim: number;
  texts: readonly string[];
  deny: Set<string>;
  assign: Uint8Array;
  cent: UnpackedMatrix;
  bank: UnpackedMatrix;
}

let cachedIndex: IndexState | null = null;

function getIndex(): IndexState {
  if (cachedIndex) return cachedIndex;
  const p = pack as {
    dim: number;
    centCount: number;
    bankCount: number;
    texts: string[];
    deny: string[];
    scenesB64: string;
    centB64: string;
    bankB64: string;
  };
  cachedIndex = {
    dim: p.dim,
    texts: p.texts,
    deny: new Set(p.deny),
    assign: b64ToBytes(p.scenesB64),
    cent: unpackMatrix(p.centB64, p.centCount, p.dim),
    bank: unpackMatrix(p.bankB64, p.bankCount, p.dim),
  };
  return cachedIndex;
}

function grams(s: string): Set<string> {
  const han = (s || "").match(/[\u4e00-\u9fff]/g)?.join("") ?? "";
  const out = new Set<string>();
  for (let i = 0; i + 1 < han.length; i++) out.add(han.slice(i, i + 2));
  return out;
}

function sharedCount(a: Set<string>, b: Set<string>): number {
  let n = 0;
  for (const g of a) if (b.has(g)) n++;
  return n;
}

export function shouldSkipExample(text: string): boolean {
  const raw = (text ?? "").trim();
  return !raw || NEG_INPUT.test(raw) || TEST_Q.test(raw);
}

export function rewriteExampleQuery(text: string): string {
  const core = text.trim().replace(LEAD, "") || text;
  let q = core;
  for (const [key, add] of EXPAND) {
    if (core.includes(key)) q += " " + add;
  }
  return q.slice(0, 800);
}

/** 根据已算好的单位向量检索最像的一条例句（纯计算，便于测试与本地验证）。 */
export function pickFromVector(
  text: string,
  qv: ArrayLike<number>,
  minSim = MIN_SIM,
): ExamplePick | null {
  const idx = getIndex();
  if (!text || qv.length !== idx.dim || shouldSkipExample(text)) return null;

  const core = text.trim().replace(LEAD, "") || text;
  const qGrams = grams(core);
  const floor = minSim;

  if (idx.cent.count >= 2) {
    const cs: { idx: number; sim: number }[] = [];
    for (let c = 0; c < idx.cent.count; c++) {
      cs.push({ idx: c, sim: dotRow(idx.cent, c, idx.dim, qv) });
    }
    const top2 = topK(cs, 2);
    if (top2[0] && top2[0].sim >= SCENE_MIN) {
      const c0 = top2[0].idx;
      const c1 = top2[1]?.idx ?? -1;
      const candScores: { idx: number; sim: number }[] = [];
      for (let i = 0; i < idx.bank.count; i++) {
        const sc = idx.assign[i];
        if (sc !== c0 && sc !== c1) continue;
        candScores.push({ idx: i, sim: dotRow(idx.bank, i, idx.dim, qv) });
      }
      const low = Math.min(SCENE_FLOOR, floor);
      for (const hit of topK(candScores, 8)) {
        if (hit.sim < low - 0.04) break;
        const cand = idx.texts[hit.idx];
        if (HOSTILE.test(cand) || ASKS.test(cand) || idx.deny.has(cand)) continue;
        if (hit.sim < floor && sharedCount(qGrams, grams(cand)) < 1) continue;
        return {
          text: cand,
          sim: Math.round(hit.sim * 1000) / 1000,
          scene: idx.assign[hit.idx],
        };
      }
    }
  }

  const allScores: { idx: number; sim: number }[] = [];
  for (let i = 0; i < idx.bank.count; i++) {
    allScores.push({ idx: i, sim: dotRow(idx.bank, i, idx.dim, qv) });
  }
  for (const hit of topK(allScores, 8)) {
    if (hit.sim < floor - 0.04) break;
    const cand = idx.texts[hit.idx];
    if (HOSTILE.test(cand) || ASKS.test(cand) || idx.deny.has(cand)) continue;
    if (hit.sim < floor && sharedCount(qGrams, grams(cand)) < 2) continue;
    return { text: cand, sim: Math.round(hit.sim * 1000) / 1000 };
  }
  return null;
}

/** 用 Workers AI bge-m3 为她的原话挑一句参考说法；AI 不可用/超时一律 fail-open 返回 null。 */
export async function pickExampleSemantic(
  ai: AiLike | null | undefined,
  text: string,
  minSim = MIN_SIM,
): Promise<ExamplePick | null> {
  if (!ai || shouldSkipExample(text)) return null;
  const q = rewriteExampleQuery(text);
  const { dim } = getIndex();
  const qv = await embedOne(ai, q, 1500, dim);
  if (!qv) return null;
  return pickFromVector(text, qv, minSim);
}
