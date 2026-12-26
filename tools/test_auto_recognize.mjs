/**
 * 自动识别回归测试：覆盖 ingest.ts / ocrLocal.ts (classifyBubbleSide) / mode.ts
 * 用 esbuild 现场把 TS 编译成 ESM 跑 28 组真实高频边界用例，确保 0 误判。
 */
import assert from "node:assert/strict";
import { buildSync } from "esbuild";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function loadTs(relPath) {
  const res = buildSync({
    entryPoints: [path.join(ROOT, relPath)],
    bundle: true,
    format: "esm",
    platform: "neutral",
    write: false,
    external: ["onnxruntime-web/wasm"],
  });
  const code = res.outputFiles[0].text;
  const b64 = Buffer.from(code, "utf8").toString("base64");
  return import(`data:text/javascript;base64,${b64}`);
}

const { ingest } = await loadTs("web/src/core/ingest.ts");
const { classifyBubbleSide } = await loadTs("web/src/core/ocrLocal.ts");
const { inferMode } = await loadTs("web/src/core/mode.ts");

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log(`  ✓ ${name}`);
}

console.log("=== 1. ingest.ts: 绝不把女生发来的问句误判成「问教练」 ===");
for (const herQ of [
  "你是不是对每个女生都这样",
  "你今天怎么这么晚才回我？",
  "周末要不要一起吃饭？",
  "我们还能做朋友吗",
  "你平时周末一般都干嘛呀？",
  "你多大了？",
  "你在干嘛呢？",
  "你为什么不说话了？",
  "你是海王吗？",
  "去你家是不是太快了？",
]) {
  test(`她的话不是问教练: "${herQ}"`, () => {
    const r = ingest(herQ);
    assert.equal(r.kind, "single", `expected single, got ${r.kind}`);
    assert.equal(r.looksQuestion, false);
    assert.equal(r.hers, herQ);
  });
}

console.log("=== 2. ingest.ts: 真正的教练提问应精准识别为 question ===");
for (const coachQ of [
  "她回了个嗯怎么回",
  "她这么说是什么意思？",
  "这种情况该不该约她",
  "她是不是不喜欢我？",
  "已读不回怎么办",
  "这样回行吗",
  "她问我是不是对每个女生都这样，这是废测吗？",
]) {
  test(`识别为问教练: "${coachQ}"`, () => {
    const r = ingest(coachQ);
    assert.equal(r.kind, "question", `expected question, got ${r.kind}`);
    assert.equal(r.looksQuestion, true);
  });
}

console.log("=== 3. ingest.ts: 女生无前缀连发 vs 手动交替 vs 微信/引用/草稿 ===");
test("女生连发 2 条无前缀短句不误判第 2 条为「我」", () => {
  const r = ingest("今天累死了\n下班还下雨了");
  assert.equal(r.kind, "single");
  assert.equal(r.unprefixedMulti, true);
  assert.equal(r.hers, "今天累死了 下班还下雨了");
  assert.deepEqual(r.context, []);
});

test("手动开启 forceAlternate 时按一她一我拆开", () => {
  const r = ingest("今天累死了\n刚到家先歇会\n嗯嗯好想喝奶茶", "auto", { forceAlternate: true });
  assert.equal(r.kind, "transcript");
  assert.equal(r.hers, "嗯嗯好想喝奶茶");
  assert.deepEqual(r.context, ["她：今天累死了", "我：刚到家先歇会"]);
});

test("PC 微信 4.0 带日期时间戳记录解析 + 末尾连发合并", () => {
  const raw = [
    "小雨 2026-12-06 21:14:03",
    "今天加班到九点",
    "我 2026-12-06 21:16:10",
    "刚到健身房 晚点聊",
    "小雨 昨天 21:18",
    "你也太卷了吧",
    "那你先练",
  ].join("\n");
  const r = ingest(raw);
  assert.equal(r.kind, "transcript");
  assert.equal(r.source, "wechat");
  assert.equal(r.hers, "你也太卷了吧 那你先练");
  assert.equal(r.context.length, 2);
});

test("微信引用回复解析（剥离分隔线，引用入上文）", () => {
  const raw = "「我：周末去吃日料」\n- - - - - - - - -\n好呀 几点";
  const r = ingest(raw);
  assert.equal(r.kind, "transcript");
  assert.equal(r.hers, "好呀 几点");
  assert.deepEqual(r.context, ["我：周末去吃日料"]);
});

test("她的话 + 草稿改写解析", () => {
  const raw = "感觉感冒没好怕传染你\n我想回：没事我不介意感冒";
  const r = ingest(raw);
  assert.equal(r.kind, "draft");
  assert.equal(r.hers, "感觉感冒没好怕传染你");
  assert.equal(r.draft, "没事我不介意感冒");
});

test("仅粘草稿帮我改自然", () => {
  const raw = "帮我改：你今天累不累呀早点休息";
  const r = ingest(raw);
  assert.equal(r.kind, "draft");
  assert.equal(r.hers, "");
  assert.equal(r.draft, "你今天累不累呀早点休息");
});

console.log("=== 4. ocrLocal.ts: 气泡颜色 + 边距双信号分类 ===");
test("铺满全宽的微信绿气泡（cx=0.50）精准判为「我」而不是丢弃", () => {
  assert.equal(classifyBubbleSide(160, 840, 1000, "me_colored"), "我");
});
test("铺满全宽的微信白/灰气泡（cx=0.50）精准判为「她」而不是丢弃", () => {
  assert.equal(classifyBubbleSide(160, 840, 1000, "neutral"), "她");
});
test("左侧短气泡判为「她」", () => {
  assert.equal(classifyBubbleSide(160, 420, 1000, "neutral"), "她");
});
test("右侧短气泡判为「我」", () => {
  assert.equal(classifyBubbleSide(580, 840, 1000, "me_colored"), "我");
});
test("居中时间戳短行判为空并过滤", () => {
  assert.equal(classifyBubbleSide(380, 620, 1000, "unknown"), "");
});

console.log("=== 5. mode.ts: 单句来信不误判为「第一次说话」 ===");
test("单句没上下文时默认判为 reply 而不是 open/starter", () => {
  const m = inferMode({ type: "B", intent: "chat", context: [] });
  assert.equal(m.mode, "reply");
});

console.log("=== 6. 第三人称假设 / 担忧类问教练识别 ===");
const worryAskCases = [
  "万一后面她再也没开口了",
  "要是她后面不回我了",
  "我怕她觉得我太急",
  "发这句会不会太冷",
  "如果冷场了怎么办",
  "她和我说分手",
  "她把我删了",
];
for (const q of worryAskCases) {
  test(`第三人称假设/担忧 "${q}" -> question`, () => {
    const r = ingest(q);
    assert.equal(r.kind, "question", `expected question for "${q}", got ${r.kind}`);
    assert.equal(r.looksQuestion, true);
  });
}

console.log(`\nALL ${passed} AUTO-RECOGNITION TESTS PASSED!`);
