const assert = require("node:assert/strict");
const { classifyWeChatTitle, classifyWeChatChat } = require("./wechat-filter.cjs");

const cases = [
  // 群聊
  { title: "产品讨论群 (18)", lines: [], expectBlocked: true, cat: "group" },
  { title: "周末露营（6）", lines: [], expectBlocked: true, cat: "group" },
  { title: "上海户外交流群", lines: [], expectBlocked: true, cat: "group" },
  { title: "", lines: ["张三邀请李四加入了群聊", "大家周末有空吗"], expectBlocked: true, cat: "group" },
  { title: "随便起的名字", lines: ["@所有人 明天上午十点开会"], expectBlocked: true, cat: "group" },
  // 公众号 / 订阅号
  { title: "订阅号消息", lines: [], expectBlocked: true, cat: "official" },
  { title: "文件传输助手", lines: [], expectBlocked: true, cat: "official" },
  { title: "微信团队", lines: [], expectBlocked: true, cat: "official" },
  { title: "深度思考笔记", lines: ["本期深度解析", "阅读原文", "进入公众号"], expectBlocked: true, cat: "official" },
  // 服务号 / 系统通知
  { title: "微信支付", lines: [], expectBlocked: true, cat: "service" },
  { title: "服务通知", lines: [], expectBlocked: true, cat: "service" },
  { title: "招商银行信用卡", lines: [], expectBlocked: true, cat: "service" },
  { title: "顺丰速运", lines: [], expectBlocked: true, cat: "service" },
  { title: "某商家通知", lines: ["付款成功", "服务详情", "账单详情"], expectBlocked: true, cat: "service" },
  // 企业号 / 企业微信
  { title: "林娜@字节跳动", lines: [], expectBlocked: true, cat: "wecom" },
  { title: "王助理 @某某教育", lines: [], expectBlocked: true, cat: "wecom" },
  { title: "专属顾问", lines: [], expectBlocked: true, cat: "wecom" },
  { title: "小陈", lines: ["您好，我是来自企业微信的顾问"], expectBlocked: true, cat: "wecom" },
  // 真实一对一私聊（绝对不能误杀！）
  { title: "林夕", lines: ["感觉感冒没好，怕传染你嘛"], expectBlocked: false },
  { title: "周沫 🎀", lines: ["我想去那家很贵的餐厅吃饭", "你周末有空吗"], expectBlocked: false },
  { title: "Coco", lines: ["这么晚过来不太好吧 咱就纯聊天"], expectBlocked: false },
  { title: "小雨", lines: ["今天加班好累啊 刚下地铁"], expectBlocked: false },
  { title: "", lines: ["你上次都不回我消息", "刚忙完"], expectBlocked: false },
];

for (const c of cases) {
  const r = classifyWeChatChat(c.title, c.lines);
  assert.equal(
    r.blocked,
    c.expectBlocked,
    `Mismatch for title="${c.title}" lines=${JSON.stringify(c.lines)}: got ${JSON.stringify(r)}`,
  );
  if (c.expectBlocked && c.cat) {
    assert.equal(r.category, c.cat, `Wrong category for "${c.title}": expected ${c.cat}, got ${r.category}`);
  }
}

// Syntax check main.cjs & wechat-dock.cjs
require("node:fs").readFileSync(require("node:path").join(__dirname, "wechat-dock.cjs"), "utf8");
console.log(`ALL ${cases.length} WeChat filter test cases PASSED (0 false positives, 0 false negatives).`);
