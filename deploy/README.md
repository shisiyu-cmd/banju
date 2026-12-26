# 路 B：Cloudflare 免费部署（Pages + Worker + D1）

> 目标：10 个测试用户，iPhone / 鸿蒙 / 安卓都能用，**全程 0 元、不需要信用卡**。
> 需要的东西只有一样：**一个 Cloudflare 账号（邮箱注册）**。

---

## 已经做完的部分

| 项 | 状态 |
|---|---|
| Worker 代码（模型转发 + 按设备计量） | ✅ `deploy/worker/src/index.js` |
| Worker 已在临时账号部署并实测通过 | ✅ HTTP 200，转发 OpenCode 成功 |
| 客户端支持转发（设置里填地址即可） | ✅ 已构建进 `web/dist` |
| 本地等价实现（自建部署也能用） | ✅ `server/api/relay_routes.py`，`POST /api/relay` |
| wrangler CLI | ✅ 已装在 `node_modules`（4.158.0） |

---

## 你要做的三步（约 15 分钟）

### 第 1 步：认领现在这个 Worker（60 分钟内有效）

我已经用一个临时账号把它部署出来了：

```
https://banju-relay.swamp-conchoraptor.workers.dev
```

打开下面这个链接、用邮箱注册/登录 Cloudflare，它就转到你账号下：

```
https://dash.cloudflare.com/claim-preview?claimToken=fUfIjWTAh5ruYwPX7F_dXnbb-uCs489lY6jNHEHv4XU
```

> 超过 60 分钟没认领，这个地址会失效，但代码还在，重新部署一次即可（第 2 步）。

### 第 2 步：登录 wrangler 并重新部署（可选，但建议）

```powershell
cd .

# 登录（会打开浏览器，用刚才那个账号授权）
node node_modules\wrangler\bin\wrangler.js login

# 部署转发服务
cd deploy\worker
node ..\..\node_modules\wrangler\bin\wrangler.js deploy
```

它会给你一个你自己名下的地址，形如：

```
https://banju-relay.<你的子域>.workers.dev
```

### 第 3 步：把网页传上去

```powershell
cd .
node node_modules\wrangler\bin\wrangler.js pages deploy web\dist --project-name banju
```

第一次会让你建项目 → 选 **Direct Upload**（不需要连 GitHub）。
完成后得到：

```
https://banju.pages.dev
```

---

## 可选：给转发加数据库（记每日额度）

不加也能用（只是不计数）。加了之后每台设备每天 100 次封顶。

```powershell
cd deploy\worker
node ..\..\node_modules\wrangler\bin\wrangler.js d1 create banju
```

把返回的 `database_id` 填进 `wrangler.toml` 里被注释掉的那三行，然后：

```powershell
node ..\..\node_modules\wrangler\bin\wrangler.js d1 execute banju --remote --file schema.sql
node ..\..\node_modules\wrangler\bin\wrangler.js deploy
```

---

## 用户怎么用

1. 打开 `https://banju.pages.dev`
2. 右上角点模型图标 → 设置
3. 填 **地址**（例如 `https://opencode.ai/zen/go/v1`）和 **Key**
4. **转发** 填 `https://banju-relay.<你的子域>.workers.dev/api/relay`
   - 用 DeepSeek / OpenRouter 可以不填（浏览器能直连）
   - 用 OpenCode Go / OpenAI **必须填**（否则跨域会被拦）
5. 点「拉取列表」→ 选模型 → 保存并关闭
6. iPhone 上「分享 → 添加到主屏幕」，就是一个 App 图标

---

## 已实测的三条链路

| 链路 | 结果 |
|---|---|
| 浏览器 → 本机 Python 转发 `/api/relay` → OpenCode | ✅ 200，拿到话术 |
| curl → Cloudflare Worker → OpenCode | ✅ 200，`x-banju-used` / `x-banju-limit` 正常 |
| curl 预检 → Worker | ✅ 204，CORS 头齐全 |
| 沙箱浏览器 → Worker | ❌ 我的调试浏览器不能出外网，**不是代码问题** |

---

## 费用

| 项 | 免费额度 | 10 人测试实际用量 |
|---|---|---|
| Pages 静态托管 | 不限量 | — |
| Workers 请求 | 10 万次/天 | 每天几百次 |
| D1 存储 | 5 GB | 几 KB |

**全部 0 元，不需要信用卡。**
