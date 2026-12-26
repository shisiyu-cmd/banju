// 规则原文的「家在服务端」这件事，回归检查。
// 直接跑：node web/scripts/check_rulebook.mjs
//
// 两件事要一直成立：
//   1. 本地构建用 rulebook.ts：规则非空、按档案条件拼装（没填就不出现）；
//   2. 远程构建换成 rulebook.remote.ts：文本全空、RULES_LOCAL=false，
//      而且导出面必须和真身一致 —— 少一个导出，客户端构建当场报错。
//      真正的「包里没规则」由构建后的 scan 检查（.tmp/scan_rules.py）兜住。

import assert from "node:assert/strict";
import * as local from "../src/core/rulebook.ts";
import * as remote from "../src/core/rulebook.remote.ts";

// ---- 1) 导出面一致 ----
const KEYS = [
  "SYSTEM_RULES", "SYSTEM", "SYSTEM_ALT", "SYSTEM_MULTI",
  "GOAL_LABEL", "GOAL_LIST", "RULES_LOCAL",
  "personalLines", "profilePrefix", "buildSystem",
];
for (const k of KEYS) {
  assert.ok(k in local, `rulebook.ts 缺 ${k}`);
  assert.ok(k in remote, `rulebook.remote.ts 缺 ${k}`);
}

// ---- 2) 本地这份：有内容、能按档案拼 ----
assert.ok(local.RULES_LOCAL === true, "本地 rulebook 应该 RULES_LOCAL=true");
assert.ok(local.SYSTEM_RULES.length > 400, "本地规则太短，像被清空了");
assert.equal(local.SYSTEM, local.SYSTEM_RULES);
assert.ok(local.SYSTEM_ALT.length > 100, "SYSTEM_ALT 被清空");
assert.ok(local.SYSTEM_MULTI.includes(local.SYSTEM_RULES.slice(0, 20)), "SYSTEM_MULTI 应包含规则本体");

const empty = local.buildSystem({});
assert.equal(empty, local.SYSTEM_RULES, "没填档案时不该多出前缀");

const withCity = local.buildSystem({ city: "昆明", goal: "meet" });
assert.ok(withCity.length > empty.length, "填了城市+目标应该多出那几行");
assert.ok(withCity.includes("昆明"), "城市要出现在提示词里");
assert.ok(withCity.includes("见面"), "目标=约见面要出现「见面」那条");
assert.ok(!empty.includes("昆明"), "没填城市时不许出现任何城市");

// 「加微信了吗」只在目标是要微信（或没设）时才出那条，避免自相矛盾
const noWechatChat = local.buildSystem({ wechat: "no", goal: "chat" });
assert.ok(!noWechatChat.includes("主要目标是换到微信"), "目标是先聊着时不该说要微信");
const noWechatGoal = local.buildSystem({ wechat: "no", goal: "wechat" });
assert.ok(noWechatGoal.includes("主要目标是换到微信"), "目标是要微信时要出那条");

// ---- 3) 远程那份：一个字都不留 ----
assert.ok(remote.RULES_LOCAL === false, "空壳应该 RULES_LOCAL=false");
for (const k of ["SYSTEM_RULES", "SYSTEM", "SYSTEM_ALT", "SYSTEM_MULTI"]) {
  assert.equal(remote[k], "", `空壳里的 ${k} 必须为空串`);
}
assert.deepEqual(remote.personalLines({ city: "昆明", goal: "meet" }), [], "空壳不该拼档案");
assert.equal(remote.buildSystem({ city: "昆明" }), "", "空壳的 buildSystem 必须为空");
// 标签不是秘密：两边的标签要一样，界面上不能因为远程构建就变成空白
assert.deepEqual(remote.GOAL_LABEL, local.GOAL_LABEL);
assert.deepEqual(remote.GOAL_LIST, local.GOAL_LIST);

console.log("check_rulebook: 通过（本地有规则 / 空壳无规则 / 导出面一致）");
