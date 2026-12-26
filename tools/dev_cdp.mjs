// 通过 Chrome DevTools 协议操作手机上的 WebView（debug 包）。
//
// 为什么需要它
// ------------
// adb 只能往输入框里打 ASCII，中文打不进去；也读不到页面结构。
// 打开 WebView 调试后，可以像在桌面浏览器里一样 evaluate JS：
// 直接把中文写进输入框、点按钮、读 DOM、看控制台报错。
//
// 用法
// ----
//   1) adb forward tcp:9222 localabstract:webview_devtools_remote_<pid>
//   2) node tools/dev_cdp.mjs "表达式"
//      node tools/dev_cdp.mjs --file expr.js
//
// 表达式在页面里以 async 函数体求值，可以直接 await。

import fs from "node:fs";

const ENDPOINT = process.env.CDP_ENDPOINT || "http://127.0.0.1:9222";

async function main() {
  const args = process.argv.slice(2);
  let expr = "";
  if (args[0] === "--file") {
    expr = fs.readFileSync(args[1], "utf8");
  } else {
    expr = args.join(" ");
  }
  if (!expr.trim()) {
    console.error("用法: node tools/dev_cdp.mjs \"<js 表达式>\"");
    process.exit(2);
  }

  const targets = await (await fetch(`${ENDPOINT}/json`)).json();
  const page = targets.find((t) => t.type === "page" && t.webSocketDebuggerUrl);
  if (!page) {
    console.error("没有可用的页面目标（app 开了吗？debug 包吗？）");
    process.exit(3);
  }

  const ws = new WebSocket(page.webSocketDebuggerUrl);
  let id = 0;
  const pending = new Map();

  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const mid = ++id;
      pending.set(mid, { resolve, reject });
      ws.send(JSON.stringify({ id: mid, method, params }));
    });

  ws.addEventListener("message", (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(JSON.stringify(msg.error)));
      else resolve(msg.result);
    }
  });

  await new Promise((res, rej) => {
    ws.addEventListener("open", res);
    ws.addEventListener("error", rej);
  });

  const wrapped = `(async () => { ${expr} })()`;
  const res = await send("Runtime.evaluate", {
    expression: wrapped,
    awaitPromise: true,
    returnByValue: true,
    userGesture: true,
  });

  if (res.exceptionDetails) {
    console.error("页面里抛错：" + (res.exceptionDetails.exception?.description ||
      res.exceptionDetails.text));
    process.exit(4);
  }
  const value = res.result?.value;
  console.log(typeof value === "string" ? value : JSON.stringify(value, null, 2));
  ws.close();
}

main().catch((e) => {
  console.error("失败:", e.message);
  process.exit(1);
});
