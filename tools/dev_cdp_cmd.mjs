// 直接给 CDP 发一条命令（调试用）。
//
//    node tools/dev_cdp_cmd.mjs Emulation.setDeviceMetricsOverride '{"width":1600,"height":1068,"deviceScaleFactor":2,"mobile":false}'
//
// 用来模拟平板尺寸、旋转屏幕等 —— 这些不是 evaluate 能做的。

import fs from "node:fs";

const ENDPOINT = process.env.CDP_ENDPOINT || "http://127.0.0.1:9222";

const args = process.argv.slice(2);
let method = args[0];
let params = {};
if (args[1]) {
  params = args[1].startsWith("{") ? JSON.parse(args[1]) : JSON.parse(fs.readFileSync(args[1], "utf8"));
}
if (!method) {
  console.error("用法: node tools/dev_cdp_cmd.mjs <Method> '<json params>'");
  process.exit(2);
}

const targets = await (await fetch(`${ENDPOINT}/json`)).json();
const page = targets.find((t) => t.type === "page" && t.webSocketDebuggerUrl);
if (!page) {
  console.error("没有可用的页面目标");
  process.exit(3);
}

const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((res, rej) => {
  ws.addEventListener("open", res);
  ws.addEventListener("error", rej);
});

const result = await new Promise((resolve, reject) => {
  ws.addEventListener("message", (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id === 1) {
      if (msg.error) reject(new Error(JSON.stringify(msg.error)));
      else resolve(msg.result);
    }
  });
  ws.send(JSON.stringify({ id: 1, method, params }));
  setTimeout(() => reject(new Error("超时")), 15000);
});

console.log(JSON.stringify(result ?? {}, null, 2));
ws.close();
