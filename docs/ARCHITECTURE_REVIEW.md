# 架构评审

> ⚠️ 2026-11-13 起：Android（Capacitor 壳）形态**已彻底删除，以后不再做**。
> 本文以下内容只作历史记录，不再维护；现行形态只有 Web / 本地服务版。（原「陌陌机器人」已于 2026-11-24 删除）

> 时间：2026-11-08　版本 3.24.0
> 结论先说：**功能是通的，但结构上有五处会在半年内咬人。**

---

## 一、致命项：两套内核，靠「记得重新生成夹具」维持一致

现状：

```
server/  Python 内核  ← 线上实际在跑
web/src/core/  TS 内核 ← App 里在跑
data/fixtures/kernel.json  7.4 MB   ← 唯一的对齐依据
```

对拍 50,500 个字段全绿，但**这个绿灯依赖一个手工动作**：

```bat
python -X utf8 tools/make_fixtures.py   # 忘了跑 → 夹具是旧的 → 对拍照样绿
cd web && npm run parity
```

只要有人改了 Python 的一条正则、忘了重新生成夹具，两套内核就开始分叉，
而测试仍然全绿。**没有 CI，这件事迟早会发生在某次赶工里。**

### 改法

1. 加 CI（GitHub Actions），每次 push 跑：
   ```
   python tools/make_fixtures.py
   git diff --exit-code data/fixtures/kernel.json   # 夹具变了 = 必须提交
   python tests/run_all.py -q
   cd web && npm run parity
   ```
2. 长期：**Python 退成只服务网页版**，TS 内核成为唯一实现；
   或者反过来，删掉 TS 内核，App 走本地服务。
   现在两条都活着的状态最贵 —— 每个功能要改两遍。

---

## 二、致命项：App 里仍然用 localStorage，5 MB 天花板

`web/src/localstore.ts` 里写死了：

```ts
const MAX_BYTES = 3_500_000;   // localStorage 一般 5MB，留点余量
```

现在 8,637 轮记录占 1.7 MB，还能撑。但：

- 用户平均每天聊 20 轮，一年多就撞墙
- 撞墙后的行为是**静默砍掉最老的一半**（`all[conv] = slim.slice(-half)`）
- 用户不会知道自己的记录被删了

Capacitor 有现成的 `@capacitor-community/sqlite`，能直接换成 SQLite，
无实际上限，还能加密（SQLCipher）。

**这是「App」和「玩具」的分界线之一。**

---

## 三、严重项：本地模式有一条腿还长在服务器上

```ts
const refineFacts = useCallback(async (name, text) => {
  const d = await api.extractFacts(...);     // ← 调服务端
  if (d?.facts?.length) local.mergeFacts(name, d.facts);
}, [api]);
```

离线时这个请求直接失败（被 `catch` 吞掉）。后果：

- 事实记忆**不再增长**，但界面不提示
- 用户以为「它记得我们聊过」，其实只会记住断网前那些

同样的问题还有几处：会话列表、导出前校验都调了 `api.*`。
本地模式应该**完全不依赖** `api`，现在依赖了 13 处，只是大部分失败时静默降级。

### 改法

把抽事实的规则版搬成 TS（`extract_rules` 只有几十行正则），
本地模式走本地抽取；`api` 相关调用用 `localCfg.enabled` 短路。

---

## 四、严重项：版本号三处各说各话

| 位置 | 当前值 |
|---|---|
| `server/fusion_config.py` | 3.24.0 |
| `web/package.json` | 3.24.0 |
| Android `build.gradle` | **versionCode 1 / versionName "1.0"** |

应用商店的更新判断只看 `versionCode`。现在每次发版都是 1，
**上传第二个版本会被拒绝**（"Version code 1 has already been used"）。

### 改法

单一来源 `version.json`，构建脚本生成：

```json
{ "version": "3.24.0", "versionCode": 32400 }
```

`versionCode` 用 `major*10000 + minor*100 + patch` 算出来，永远不会撞。

---

## 五、严重项：Android 工程不在版本库里，构建不可复现

`.gitignore` 里我加了 `app/android/`。后果：

- 签名配置、阿里云镜像、`keystore.properties` 的接线**只存在于 `D:\dev\banju`**
- 换台机器 → `cap add android` 生成的是干净的默认工程 → 出不了签名包

### 改法

Android 工程进版本库（它本来就是源码，不是产物）；
只忽略 `android/app/build/`、`android/.gradle/`、`keystore.properties`。

---

## 六、中等项：另外五个隐患

### ① 网页版和 App 的结论不一致

服务器侧导师检索带 LSA 语义混合，客户端只有字面。
同一句话，「同类处境下导师的做法」可能给出不同的两条。实测 top-1 一致率 87.5%。

用户如果两个端都用，会觉得「App 变笨了」。

### ② Android 允许系统备份，聊天记录可能进 Google Drive

```xml
android:allowBackup="true"
```

`localStorage` 里的聊天记录和模型 Key 都会被备份出去。
应该设 `allowBackup="false"` 或配 `dataExtractionRules` 只备份白名单。

### ③ 桌面端 CSP 是 null

```json
"security": { "csp": null }
```

WebView 里没有内容安全策略，一旦有注入就没有第二道防线。网页版是有的
（`server/app.py` 里加了 CSP），桌面壳反而漏了。

### ④ 模型 Key 明文在 localStorage

App 沙盒内的 localStorage 能被 root 设备、备份、调试工具读到。
可以接受（用户自带 key），但应该在设置里说清楚，或接 Keychain/Keystore。

### ⑤ 没有观测

服务端有 `fusion_obs`（调用成功率、耗时、成本），App 侧什么都没有。
线上崩了、模型调不通、判断变慢 —— 全都看不见。

---

## 七、优先级

| 优先级 | 事项 | 工作量 |
|---|---|---|
| P0 | CI + 夹具一致性校验 | 半天 |
| P0 | localStorage → SQLite | 2–3 天 |
| P0 | 本地模式去掉服务端依赖（抽事实搬 TS） | 1 天 |
| P1 | 单一版本号来源 | 半天 |
| P1 | Android 工程进版本库 | 1 小时 |
| P1 | 关掉 allowBackup / 加 CSP | 1 小时 |
| P2 | 两端结论一致（补同义词或都关 LSA） | 2–3 天 |
| P2 | App 侧最小观测（错误上报） | 1–2 天 |

---

## 八、一句话总结

**现在这套是「能跑通的原型 + 生产级的判断内核」，不是「生产级的系统」。**

判断内核做得很好（对拍 50,500 字段、知识层零依赖、离线可跑），
但周边的工程基建（CI、存储、版本、构建可复现）还停在原型阶段。

P0 那三件事做完，它才算能交给别人用。

---

## 九、修复记录（2026-11-08，v3.25.0）

下面每一条都已经改完，并给了验证方式。

| # | 问题 | 怎么改的 | 证据 |
|---|---|---|---|
| P0-1 | 两套内核靠手工维持一致 | 加 `.github/workflows/ci.yml` + `tools/ci_local.py`；夹具改成**确定性生成**（固定时钟、固定 generated_at），CI 重新生成后逐字节比对 | 本地 `tools/ci_local.py` 三步全过 |
| P0-2 | localStorage 5 MB 上限 | 换成 **IndexedDB**（`web/src/idb.ts`）；同步读走内存、异步写盘；老数据自动迁移并清掉 | 浏览器实测：DB `banju` 建立，10 个会话读到，localStorage 只剩 theme/token |
| P0-3 | 本地模式依赖服务端抽事实 | 规则抽取搬到 `core/facts.ts`，本地模式直接用它；记忆面板、顶栏条数也改读本地 | 对拍新增 `facts` 字段，51,060 个字段全绿 |
| P1-1 | 版本号四处不一致 | `version.json` 单一来源 + `tools/sync_version.py`；versionCode 用 `major*10000+minor*100+patch` | 四处校验：3.25.0 / 32500 |
| P1-2 | Android 工程不在版本库 | 工程移进 `app/android/`，只忽略 `build/`、`.gradle/`、`keystore.properties`、`*.jks` | 工程 1.5 MB，关键文件齐全 |
| P1-3 | 允许系统备份 / 桌面无 CSP | `allowBackup="false"`；Tauri 写入 CSP（与网页版同一套） | Manifest 已改；`tauri.conf.json` 有 csp |
| P2-1 | 两端导师检索结论不同 | 服务端默认改成字面检索（`MRW_MENTOR_LSA=0`），与客户端一致；要语义召回可显式打开 | `fusion_distilled.USE_LSA` |
| P2-2 | App 侧零观测 | `web/src/diagnostics.ts`：全局捕获 + 环形缓冲 + 设置里导出 | 浏览器实测：触发一次错误后 IndexedDB 里出现记录 |

顺带修掉的两个真 bug：

- **事实拼接跨消息**：`"".join(messages)` 让正则跨过两条消息边界，抽出
  「提到要明天要去上海出差三天你昨…」这种半句。改成用句号分隔。
- **夹具不确定**：`generated_at` 和固定时钟每跑一次都变，导致 CI 的
  「夹具是否最新」这道闸门永远亮红灯。改成常量后两次生成哈希一致。

### 还剩下的

| 事项 | 说明 |
|---|---|
| **没有版本控制** | 这个目录**根本不是一个 git 仓库**（`fatal: not a git repository`）。CI 配置已经写好，但 `git init` 之前它不会生效。 |
| mrw_memory_v1 仍在 localStorage | 单条小、数量少，暂时没搬；量大了要一起走 IndexedDB |
| iOS | 需要 macOS |
| 崩溃上报 | 现在是本地环形缓冲 + 手动导出，没有远端聚合 |

---

## 十、闸门本身要验证（2026-11-08 补）

加了 CI 之后，必须确认它**真的会红**，否则只是一段好看的配置。

做法：把 `server/fusion_controls.py` 里的 `MIN_MARGIN` 从 0.012 改成 0.2
（一个会真实影响判断结果的改动），然后跑 `tools/ci_local.py`：

```
==> 检查夹具是否与内核同步
!! 夹具和内核不一致：
   改了 server/ 或 web/src/core/ 之后，请把新的 data/fixtures/kernel.json 一起提交
```

还原之后重新生成夹具，恢复全绿。**闸门是活的。**

同时修掉一个会让闸门变成噪音的问题：夹具原来记录了发布版本号
（`kernel_version: "3.25.0"`），每次发版都要重新生成。现在改成固定标记，
只比 `cases`，版本号变了不算分叉。
