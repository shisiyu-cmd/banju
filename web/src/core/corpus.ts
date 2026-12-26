// 语料入口：本地引擎与 Worker 共用同一份结构。
//
// 为什么要多这一层
// ----------------
// 以前 knowledge.ts / mentor.ts / example.ts 各自 import 一份 JSON，语料和调用点
// 绑死，想「只在服务端带语料」就必须改三个模块。现在收口到这里：
//   · 本地模式（默认）→ 就是这份，语料随包分发；
//   · 远程模式（MRW_REMOTE=1）→ vite 用 alias 换成 corpus.remote.ts，
//     三个模块一行都不用改，语料自然从客户端包里消失。
import kb from "../../../plugin/skills/material-library/references/knowledge/_bundle.json";
import idf from "../../../data/k_index.idf.json";
import playbook from "../../../data/distill/playbook.client.json";
import examples from "../data/examples.lookup.json";

export interface KEntry {
  id: string;
  text: string;
  stages?: string[];
  primary?: string;
  scene?: string;
}

/** `_bundle.json` 的真实形状：entries 是原则原文，map 是场景/阶段的对照表。 */
export interface KBFile {
  entries: KEntry[];
  map: {
    scenes?: Record<string, string>;
    scene_to_stages?: Record<string, string[]>;
    stage_to_scene?: Record<string, string>;
  };
}

/** `k_index.idf.json` 是两个平行数组（terms / idf），不是字典 —— 别写成 Record。 */
export interface IdfFile {
  terms: string[];
  idf: number[];
}

export interface PlaybookFile {
  rules: [string, string, string, string[], string, string][];
  phrases?: [string, string][];
}

export interface ExampleFile {
  idf?: Record<string, number>;
  items?: [string, string][];
}

export const KB_BUNDLE = kb as unknown as KBFile;
export const KB_IDF = idf as unknown as IdfFile;
export const PLAYBOOK = playbook as unknown as PlaybookFile;
export const EXAMPLES = examples as unknown as ExampleFile;

/** 客户端包里有没有真语料（远程模式会变成 false，用于界面提示「离线只判不查」）。 */
export const CORPUS_LOCAL = true;
