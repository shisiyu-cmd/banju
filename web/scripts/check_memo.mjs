// 会话备忘（半句的「记住」）回归检查。
// 直接跑：node web/scripts/check_memo.mjs
// 依赖 Node 的类型剥离（Node 22.18+ 默认开启），memo.ts 只有 type import，剥完就无依赖。

import assert from "node:assert/strict";
import { convMemo, refusedBefore } from "../src/core/memo.ts";

const filler = Array.from({ length: 6 }, (_, i) => ({
  side: i % 2 ? "她" : "我",
  text: i % 2 ? "嗯嗯" : "刚下课",
}));

// 1) 她说过「我不敢」——必须判出拒绝，并且提示词里明确叫她别提见面
{
  const msgs = [
    { side: "我", text: "那明晚食堂门口碰" },
    { side: "她", text: "我不敢" },
    { side: "我", text: "那我先到 你随意" },
    ...filler,
  ];
  const m = convMemo(msgs);
  assert.equal(m.refused, true, "「我不敢」必须判成拒绝见面");
  assert.match(m.text, /不敢\/不想见面/, "提示词要写明她不敢见面");
  assert.match(m.text, /别提见面/, "要明确禁止再提见面");
}

// 2) 拒绝的话已经滑出最近 10 条：不再判拒绝（她可能后来改口了）
{
  const msgs = [
    { side: "她", text: "我不敢" },
    ...Array.from({ length: 24 }, (_, i) => ({
      side: i % 2 ? "她" : "我",
      text: i % 2 ? "哈哈" : "刚吃完",
    })),
  ];
  assert.equal(convMemo(msgs).refused, false, "10 条以外的不再算拒绝");
  assert.equal(refusedBefore(msgs), false);
}

// 3) 我约过一次：要提醒别再重复约
{
  const msgs = [
    { side: "她", text: "好呀" },
    { side: "我", text: "那明晚六点 食堂门口" },
    { side: "她", text: "行" },
  ];
  const m = convMemo(msgs);
  assert.equal(m.invited, true);
  assert.match(m.text, /我已经约过/, "要约过提醒");
  assert.match(m.text, /别再重复约/);
}

// 4) 样本太薄不下长度结论（一句「26」不能被算成「中位 4 字」）
{
  const m = convMemo([{ side: "她", text: "26" }, { side: "我", text: "21" }]);
  assert.doesNotMatch(m.text, /回话一般/, "少于 3 句不判长度");
}

// 5) 身份与说过的事实：学校/城市/年级不能重复介绍
{
  const msgs = [
    { side: "她", text: "你是哪个学校的" },
    { side: "我", text: "东北大学 在沈阳" },
    { side: "我", text: "读大三" },
    { side: "她", text: "哦哦" },
    { side: "她", text: "那你多大" },
  ];
  const m = convMemo(msgs);
  assert.match(m.text, /东北大学/, "我说过的学校要记下来");
  assert.match(m.text, /别再重复介绍/, "要提醒别再重复说");
}

// 6) 雷区：她说过不喜欢被催
{
  const m = convMemo([
    { side: "她", text: "我不喜欢别人催我" },
    { side: "她", text: "慢慢来" },
    { side: "我", text: "好" },
  ]);
  assert.match(m.text, /她说过不喜欢/);
  assert.match(m.text, /催我/, "要把具体雷区带上");
}

console.log("memo checks OK (6)");
