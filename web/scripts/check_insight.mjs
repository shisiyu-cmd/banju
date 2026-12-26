// 洞察层搬家后的验收：
//  - 真身（core/insight.ts）能按判断算出台词与反例；
//  - 空壳（core/insight.remote.ts）一律空结构，字段形状跟真身一致；
//  - 两边的导出面（类型名/函数名）对得上，客户端换实现不会编译不过。
//
// 跑法：node web/scripts/check_insight.mjs
//
// 为什么要先打包：core 里的模块互相用无扩展名相对导入（`./subtext`），
// Node 直接跑 .ts 会在这一步报 ERR_MODULE_NOT_FOUND —— 之前这条检查
// 只能靠手动 esbuild 才跑得起来，现在脚本自己打一次，谁跑都一样。
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import esbuild from "esbuild";

const here = (rel) => fileURLToPath(new URL(rel, import.meta.url));

// 打进同一个模块，两边同时拿到，省一次启动
const entry = [
  `export { insightOf as realInsight } from ${JSON.stringify(here("../src/core/insight.ts"))};`,
  `export * as remote from ${JSON.stringify(here("../src/core/insight.remote.ts"))};`,
].join("\n");

async function load() {
  // 不放系统临时目录：有的环境对它没有写权限（EPERM），仓库内自己开一块地
  const dir = here("../.checks");
  mkdirSync(dir, { recursive: true });
  const out = join(dir, "insight.mjs");
  writeFileSync(out, "");
  await esbuild.build({
    stdin: { contents: entry, resolveDir: here("../src/core"), loader: "ts" },
    bundle: true,
    format: "esm",
    platform: "neutral",
    target: "es2022",
    outfile: out,
    logLevel: "silent",
  });
  try {
    return await import(pathToFileURL(out).href + "?t=" + Date.now());
  } finally {
    // 文件已经 import 进内存了，删掉不影响
    rmSync(out, { force: true });
  }
}

const { realInsight: insightOf, remote } = await load();

let bad = 0;
const ok = (cond, msg) => {
  if (cond) console.log("  ok   " + msg);
  else {
    console.log("  FAIL " + msg);
    bad += 1;
  }
};

// 一句典型的「嘴上放你走」：她说完「你忙吧」，判断层给了 protest。
const analysis = {
  text: "你忙吧",
  type: "冷淡",
  temp: "冷",
  attract: "中",
  reply: { should: true, label: "要回" },
  stage: { stage: "热络" },
};

const real = insightOf({
  text: "你忙吧",
  analysis,
  context: ["她：今天加班到九点", "她：你忙吧"],
  routed: { intent: "casual" },
  mem: { stage: "热络", taboo: null, count: 2 },
});

console.log("真身：");
ok(typeof real.subtext === "string" && real.subtext.length > 0, "算出了「她其实在说什么」: " + real.subtext);
ok(typeof real.move === "string" && real.move.length > 0, "算出了「这一步该干什么」: " + real.move.slice(0, 20) + "…");
ok(Array.isArray(real.avoid) && real.avoid.every((x) => x && x.text && x.why), "反例每条都有 text+why");
ok(real.ask === null || typeof real.ask === "string", "ask 是字符串或 null");
ok(Array.isArray(real.askOptions), "askOptions 是数组");

// 不回的那一轮也要有形状（不抛错、不瞎编潜台词）
const quiet = insightOf({
  text: "嗯",
  analysis: { reply: { should: false }, stage: { stage: "初识" } },
  context: [],
  routed: {},
  mem: null,
});
ok(typeof quiet.subtext === "string", "不回的那轮也算得出结构（subtext 可为空串）");
ok(quiet.ask === null || typeof quiet.ask === "string", "不回的那轮 ask 合规");

console.log("空壳：");
const shell = remote.insightOf({
  text: "你忙吧",
  analysis: analysis,
  context: ["她：你忙吧"],
  routed: { intent: "casual" },
  mem: { stage: "热络" },
});
ok(shell.subtext === "" && shell.move === "" && shell.kind === "", "空壳不吐任何洞察文本");
ok(Array.isArray(shell.avoid) && shell.avoid.length === 0, "空壳没有反例");
ok(shell.ask === null && Array.isArray(shell.askOptions) && shell.askOptions.length === 0, "空壳没有提问");

console.log("导出面：");
const realKeys = new Set(Object.keys(real));
const shellKeys = new Set(Object.keys(shell));
ok(
  [...realKeys].sort().join(",") === [...shellKeys].sort().join(","),
  "两边字段一致: " + [...realKeys].sort().join(","),
);
ok(typeof remote.insightOf === "function", "空壳导出 insightOf");

if (bad) {
  console.log(`\n失败 ${bad} 项`);
  process.exit(1);
}
console.log("\ncheck_insight: 通过（真身有洞察 / 空壳无文本 / 字段一致）");
