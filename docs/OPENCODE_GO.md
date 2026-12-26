# OpenCode Go 接入记录

> 用真实订阅 Key 实测通过（2026-11-08）。
> 结论：**能拉到模型列表，也能真的生成话术**，但有两道坎必须处理。

---

## 一、端点与模型

| 用途 | 地址 |
|---|---|
| 拉模型列表 | `https://opencode.ai/zen/go/v1/models` |
| 对话补全 | `https://opencode.ai/inference/go/openai/v1/chat/completions` |

应用里 baseUrl 填 `https://opencode.ai/zen/go/v1` 即可：拉列表用它，
对话会自动落到兼容路径（实测两种路径都通）。

模型 id 用 `deepseek-v4.1-flash`（显示名 DeepSeek V4.1 Flash）。

---

## 二、坎 1：缺 `x-opencode-session` 直接 400

不带这个头，服务端返回：

```json
{"type":"error","error":{"type":"MissingSessionID",
 "message":"Request is missing x-opencode-session and cannot be routed efficiently."}}
```

官方文档说明：每个会话要带一个**稳定的会话 id**，他们用它做路由与提示词缓存，
并要求客户端用自己的 User-Agent。

处理：`core/generate.ts` 里生成一次 UUID 存本机，之后所有请求复用。

---

## 三、坎 2：浏览器跨域过不去

- `GET /models` 允许 CORS（`Access-Control-Allow-Origin: *`）
- 但 **POST 的预检直接 404**，允许的方法只有 `GET, OPTIONS`

也就是说网页版（以及没有原生桥的 WebView）**无法直接调对话接口**。

当时的处理是 Capacitor 壳里开 `CapacitorHttp`（把 `fetch` 交给原生层发，绕过同源）。
**那个壳已经删了**，所以现在只有一条路：网页版要用 Go 的对话接口，必须走本地代理
（`server/app.py` 的 `/api/chat`）或 Cloudflare Pages 的 `/api/relay`。

---

## 四、实测记录

```
拉列表：30 个模型，第一个就是 deepseek-v4.1-flash
生成：输入「她说明天再说吧」
      → 判断：回。现在发 / 情绪 ✓ 吸引 ✗ 先稳住
      → 话术：行，那就明天再说，看展的事我先记着
```

返回体里也有用量信息（`opencode.billing_source=go`、`allowance`、`cost`），
后续要做额度显示可以直接读这里。

---

## 五、顺手修掉的一个真 bug

改完模型后点「判断」，提示「还没配置模型」——因为 `run()` 的
`useCallback` 依赖里漏了 `localCfg`，闭包拿的还是旧配置。
补上依赖后正常。**这类 bug 只有真机的真实调用链才会暴露。**

---

## 六、安全提醒

Key 存在设备的 localStorage 里（应用沙箱内，不会上传）。
如果这台设备会借给别人、或者 Key 曾经出现在聊天/截图里，**建议去控制台重置一次**。
---

## 七、OpenCode 的模型爱写句号

实测第一句被质量闸门拦下，理由是「标点」：`deepseek-v4.1-flash` 习惯在句尾
补一个句号，而我们的规则是「微信里没人这么写」。

直接丢掉这条话术太浪费——**该修的是标点，不是把话扔掉**。
所以在进闸门之前先洗一遍（`sanitizeScript`）：

- 去掉整句的引号
- 多个感叹号并成一个
- 去掉句尾的 `。．.，,、~～`

洗完之后再判，第二次就通过了：

```
输入：她说周末想去看展，但不想太挤
话术：周六早九点，市美术馆门口，我提前到那儿等你
```
