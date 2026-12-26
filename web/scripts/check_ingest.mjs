// 输入归一（一句话 / 整段记录 / 她的话+我的草稿 / 一个提问）回归检查。
// 直接跑：node web/scripts/check_ingest.mjs
// 依赖 Node 的类型剥离（Node 22.18+ 默认开启）；ingest.ts 没有任何 import。

import assert from "node:assert/strict";
import { ingest } from "../src/core/ingest.ts";

// 1) 最常见的一种：就一句她的话
{
  const r = ingest("今天好累啊");
  assert.equal(r.kind, "single");
  assert.equal(r.hers, "今天好累啊");
  assert.deepEqual(r.context, []);
  assert.equal(r.draft, "");
}

// 2) 用户自己整理过的三段
{
  const r = ingest("她：今天好累啊\n我：怎么了\n她：被老板骂了");
  assert.equal(r.kind, "transcript");
  assert.equal(r.hers, "被老板骂了");
  assert.deepEqual(r.context, ["她：今天好累啊", "我：怎么了"]);
}

// 3) 微信 PC 复制：昵称 + 时间头 + 空行分块
{
  const r = ingest("小雨 21:03\n今天好累啊\n\n我 21:05\n怎么了\n\n小雨 21:06\n被老板骂了一整天");
  assert.equal(r.kind, "transcript");
  assert.equal(r.hers, "被老板骂了一整天");
  assert.deepEqual(r.context, ["她：今天好累啊", "我：怎么了"]);
  assert.equal(r.source, "wechat");
  assert.ok(r.notes.some((n) => n.includes("时间戳")), "要说明去掉了时间戳");
}

// 4) 她的消息 + 我已经想好的草稿
{
  const r = ingest("她：今天好累啊\n我想回：那你早点睡");
  assert.equal(r.kind, "draft");
  assert.equal(r.hers, "今天好累啊");
  assert.equal(r.draft, "那你早点睡");
  assert.deepEqual(r.context, []);
}

// 5) 草稿写在整段记录的末尾
{
  const r = ingest("她：今天好累啊\n我：怎么了\n她：被骂了\n帮我改：那别看手机了");
  assert.equal(r.kind, "draft");
  assert.equal(r.hers, "被骂了");
  assert.equal(r.draft, "那别看手机了");
  assert.equal(r.context.length, 2);
}

// 6) 不是她的话，是一个问题：要提示切「问教练」
{
  const r = ingest("她说最近都很忙是不是不想理我了？");
  assert.equal(r.kind, "question");
  assert.equal(r.looksQuestion, true);
}

// 6b) 她发来的问句（「在吗？」「你睡了吗？」）：这是她的话，不是用户提问
{
  for (const s of ["在吗？", "你睡了吗？", "在干嘛呢?", "吃了吗？"]) {
    const r = ingest(s);
    assert.equal(r.looksQuestion, false, s + " 不该被判成提问");
    assert.equal(r.kind, "single", s + " 应按一句话处理");
  }
}

// 6c) 带问号但明显在说局面：照样算提问
{
  for (const s of ["她这样是不是在拒绝我？", "我要不要主动约她？", "她突然不回消息了怎么办？"]) {
    const r = ingest(s);
    assert.equal(r.looksQuestion, true, s + " 应判成提问");
  }
}

// 7) 没有前缀的多行：按一她一你交替，首条当她
{
  const r = ingest("在吗\n在的\n今天好累啊");
  assert.equal(r.kind, "transcript");
  assert.deepEqual(r.lines, ["她：在吗", "我：在的", "她：今天好累啊"]);
  assert.equal(r.hers, "今天好累啊");
}

// 8) A / B 这种代称：先出现的当对方，后一个当你
{
  const r = ingest("A: 在吗\nB: 在\nA: 我在楼下");
  assert.deepEqual(r.lines, ["她：在吗", "我：在", "她：我在楼下"]);
  assert.equal(r.hers, "我在楼下");
}

// 9) 系统提示与占位符要丢掉，不能当成她说的话
{
  const r = ingest("以下为新消息\n她：今天好累啊\n[图片]\n我：[表情]");
  assert.equal(r.hers, "今天好累啊");
  assert.ok(r.dropped.length >= 2, "噪声行要记下来");
}

// 10) 最后一句是我说的：按她上一句判，我的那句进上文
{
  const r = ingest("她：今天好累啊\n我：那你早点睡");
  assert.equal(r.hers, "今天好累啊");
  assert.deepEqual(r.context, ["我：那你早点睡"]);
  assert.ok(r.notes.some((n) => n.includes("你说的")), "要说明为什么不是最后一句");
}

// 11) 只粘了草稿、没有她的原话：留着 draft，hers 空，由上层兜底
{
  const r = ingest("帮我改：那你早点睡吧早点休息");
  assert.equal(r.kind, "draft");
  assert.equal(r.hers, "");
  assert.equal(r.draft, "那你早点睡吧早点休息");
  assert.ok(r.notes.some((n) => n.includes("没看到她的话")), "要说明只看到草稿");
}

// 12) 手动指定来源：按用户选的算，不再自动猜
{
  const r = ingest("她：在吗", "wechat");
  assert.equal(r.source, "wechat");
}



// 13) 微信桌面版复制：昵称 + 日期时间独占一行，两块
{
  const r = ingest(`小鹿 2026/11/24 20:31
今天加班到九点，回家路上下雨了

我 2026/11/24 20:32
怎么不打车`);
  assert.equal(r.source, "wechat");
  assert.deepEqual(r.lines, ["她：今天加班到九点，回家路上下雨了", "我：怎么不打车"]);
  assert.equal(r.hers, "今天加班到九点，回家路上下雨了");
}

// 14) 昵称单独一行（微信手机版）：小鹿 / 我
{
  const r = ingest(`小鹿
今天加班到九点，回家路上下雨了

我
打车太贵了，而且就两站路

小鹿
那你到家用热水冲一下`);
  assert.deepEqual(r.lines, [
    "她：今天加班到九点，回家路上下雨了",
    "我：打车太贵了，而且就两站路",
    "她：那你到家用热水冲一下",
  ]);
  assert.equal(r.hers, "那你到家用热水冲一下");
  assert.equal(r.kind, "transcript");
}

// 15) 两行消息（不是昵称）别被误认成说话人
{
  const r = ingest(`今天加班到九点
回家路上下雨了

打车太贵了
而且就两站路`);
  assert.equal(r.lines.length, 4);
  assert.ok(r.lines.every((l) => l.startsWith("她：") || l.startsWith("我：")));
  // 交替解读：她 / 我 / 她 / 我 —— 最后一轮是她先说完、我在说，所以回她上面那句
  assert.equal(r.hers, "打车太贵了");
  assert.ok(r.notes.some((n) => n.includes("一她一你交替")), "要说清是按交替猜的");
}

// 16) 只有日期时间行、系统行：丢掉不报错
{
  const r = ingest(`2026年11月24日 20:31
[图片]
她：今天好累啊`);
  assert.deepEqual(r.lines, ["她：今天好累啊"]);
  assert.equal(r.hers, "今天好累啊");
}

console.log("check_ingest: 16 组全部通过（单句 / 带前缀 / 微信两种粘贴格式 / 无前缀交替 / 草稿 / 只草稿 / 提问 / 噪声 / 来源指定）");
