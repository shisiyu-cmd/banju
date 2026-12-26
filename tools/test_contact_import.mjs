/**
 * 单联系人历史记录脱敏导入与自动建档回归测试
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
  });
  const b64 = Buffer.from(res.outputFiles[0].text, "utf8").toString("base64");
  return import(`data:text/javascript;base64,${b64}`);
}

const { sanitizeLine, buildContactImportPreview, discoverContactsFromSource } = await loadTs("web/src/core/contactImport.ts");

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log(`  ✓ ${name}`);
}

console.log("=== 1. PII 本地脱敏测试 ===");
test("手机号 / 身份证 / 银行卡 / 邮箱 / 精确门牌 / 金额 / 链接全部脱敏", () => {
  const stats = { phones: 0, idsAndCards: 0, emailsAndAccounts: 0, addresses: 0, money: 0, links: 0, total: 0 };
  const s1 = sanitizeLine("我电话 13812345678 身份证 11010119980512123X 卡号 6222021234567890123", undefined, stats);
  assert.ok(!s1.includes("13812345678") && s1.includes("[手机号]"));
  assert.ok(!s1.includes("11010119980512123X") && s1.includes("[证件号]"));
  assert.ok(!s1.includes("6222021234567890123") && s1.includes("[卡号]"));

  const s2 = sanitizeLine("邮箱 xiaoyu@qq.com 微信号 wx_xiaoyu99 住幸福小区3号楼2单元1502室 转账 520.00 https://example.com/a?b=1", undefined, stats);
  assert.ok(!s2.includes("xiaoyu@qq.com") && s2.includes("[邮箱]"));
  assert.ok(!s2.includes("wx_xiaoyu99") && s2.includes("[账号]"));
  assert.ok(!s2.includes("1502室") && s2.includes("[详细地址]"));
  assert.ok(!s2.includes("520.00") && s2.includes("[金额]"));
  assert.ok(!s2.includes("example.com") && s2.includes("[链接]"));
  assert.ok(stats.total >= 8, `expected >= 8 redactions, got ${stats.total}`);
});

console.log("=== 2. 4 类非私聊联系人拦截 ===");
test("群聊/公众号/服务号/企业号在导入预览即被识别拦截", () => {
  assert.equal(buildContactImportPreview({ contactName: "周末露营群(18)", rawText: "A: hi" }).filterVerdict.blocked, true);
  assert.equal(buildContactImportPreview({ contactName: "微信支付", rawText: "支付成功" }).filterVerdict.blocked, true);
  assert.equal(buildContactImportPreview({ contactName: "张三@某科技", rawText: "在吗" }).filterVerdict.blocked, true);
  assert.equal(buildContactImportPreview({ contactName: "林夕", rawText: "林夕：今天加班了" }).filterVerdict.blocked, false);
});

console.log("=== 3. 多格式解析（TXT / CSV / JSON）+ 自动建档 ===");
test("微信 TXT 导入 + 自动提炼年龄/MBTI/星座/画像/喜好/雷区/阶段/记忆", () => {
  const raw = [
    "林夕 2026-12-01 21:10",
    "我今年25岁啦，ENFP 天蝎座，刚和朋友介绍加的你",
    "我 2026-12-01 21:12",
    "行 那你平时周末都干嘛",
    "林夕 2026-12-01 21:15",
    "平时做UI设计师经常加班，家里养了只猫，超爱吃火锅和喝咖啡，但我绝对不吃香菜！",
    "林夕 2026-12-02 22:01",
    "对了别提我前男友，手机13988887777有急事打这个",
    "我 2026-12-02 22:05",
    "周六晚上出来吃顿火锅",
    "林夕 2026-12-02 22:08",
    "好呀，不过我有点慢热，慢慢来",
  ].join("\n");

  const pv = buildContactImportPreview({ contactName: "林夕", rawText: raw });
  assert.equal(pv.filterVerdict.blocked, false);
  assert.equal(pv.redacted.phones, 1);
  assert.ok(pv.msgs.every((m) => !m.text.includes("13988887777")));
  assert.equal(pv.profile.name, "林夕");
  assert.equal(pv.profile.age, "25");
  assert.equal(pv.profile.mbti, "ENFP");
  assert.equal(pv.profile.zodiac, "天蝎");
  assert.ok(pv.profile.profile.includes("养猫") && pv.profile.profile.includes("设计"));
  assert.ok((pv.profile.likes || "").includes("火锅") && (pv.profile.likes || "").includes("咖啡"));
  assert.equal(pv.profile.met, "朋友介绍");
  assert.ok(pv.profile.taboo.includes("不吃香菜") && pv.profile.taboo.includes("前任"));
  assert.ok(pv.facts.length >= 2);
});

test("WeChatMsg CSV 导出解析（忽略图片类型，保留单联系人对话）", () => {
  const csv = [
    "Type,IsSender,StrContent,NickName",
    "1,0,\"刚下班好饿，想吃日料\",苏晴",
    "3,0,\"[图片]\",苏晴",
    "1,1,\"走 周五晚七点带你去吃\",我",
    "1,0,\"我99年的双鱼座，不喝酒哦\",苏晴",
  ].join("\n");
  const pv = buildContactImportPreview({ contactName: "苏晴", rawText: csv, fileName: "suqing.csv" });
  assert.equal(pv.format, "csv");
  assert.equal(pv.msgs.length, 3);
  assert.equal(pv.droppedNoise, 1);
  assert.equal(pv.profile.zodiac, "双鱼");
  assert.ok((pv.profile.likes || "").includes("日料"));
  assert.ok(pv.profile.taboo.includes("不喝酒"));
});

test("JSON 导出解析 + 条数上限截断（不把全量 500 条灌爆记忆）", () => {
  const arr = Array.from({ length: 150 }, (_, i) => ({
    isSender: i % 2,
    content: i === 148 ? "我是INTJ，周末喜欢看展" : `消息 ${i}`,
  }));
  const pv = buildContactImportPreview({
    contactName: "念念",
    rawText: JSON.stringify(arr),
    fileName: "niannian.json",
    maxMessages: 50,
  });
  assert.equal(pv.format, "json");
  assert.equal(pv.totalParsed, 150);
  assert.equal(pv.msgs.length, 50);
  assert.equal(pv.profile.mbti, "INTJ");
});

test("多说话人文本自动拆分为独立可选聊天对象（无需手输名字）", () => {
  const txt = [
    "小雨：周末去吃日料吗",
    "我：行啊",
    "林夕：今天加班好累",
    "我：先歇会",
  ].join("\n");
  const found = discoverContactsFromSource({ rawText: txt, sourceLabel: "粘贴记录" });
  assert.equal(found.length, 2);
  assert.deepEqual(
    found.map((c) => c.contactName).sort(),
    ["小雨", "林夕"].sort(),
  );
  for (const c of found) {
    assert.equal(c.preview.herCount, 1);
    assert.equal(c.preview.myCount, 1);
    assert.equal(c.defaultSelected, true);
  }
});

console.log(`\nALL ${passed} CONTACT-IMPORT TESTS PASSED!`);
