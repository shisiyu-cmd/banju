// 远程模式用的空语料。
//
// 构建时（MRW_REMOTE=1）vite 把 "./corpus" alias 到这份文件，
// 于是 687 KB 的原则 / 做法 / 例句 / IDF 一条都不会进客户端包。
//
// 为什么不是「删掉 import、把函数改成远程调用」
// --------------------------------------------
// 判断链、渲染、阶梯这些本地仍然要能跑（断网只判不查、测试也要跑）。
// 只把**数据**抽空，逻辑保持同一份，行为差异只体现在：检索必然为空、
// 例句必然为 null、做法命中为空 —— 也就是「离线只判不查」。
export interface KEntry {
  id: string;
  text: string;
  stages?: string[];
  primary?: string;
  scene?: string;
}

export interface KBFile {
  entries: KEntry[];
  map: {
    scenes?: Record<string, string>;
    scene_to_stages?: Record<string, string[]>;
    stage_to_scene?: Record<string, string>;
  };
}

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

// 形状必须与真语料一致：knowledge.ts 里是 `[...bundled.entries]`、
// `bundled.map`、`{terms, idf}`。形状对不上会在模块加载时就抛
// 「xxx.entries is not iterable」—— 整个 bundle 直接白屏，不是退化成空检索。
export const KB_BUNDLE: KBFile = { entries: [], map: {} };
export const KB_IDF: IdfFile = { terms: [], idf: [] };
export const PLAYBOOK: PlaybookFile = { rules: [], phrases: [] };
export const EXAMPLES: ExampleFile = { idf: {}, items: [] };

export const CORPUS_LOCAL = false;
