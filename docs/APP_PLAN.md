# 把「半句」做成 App：方案

> ⚠️ 2026-11-13 起：Android（Capacitor 壳）形态**已彻底删除，以后不再做**。
> 本文以下内容只作历史记录，不再维护；现行形态只有 Web / 本地服务版。（原「陌陌机器人」已于 2026-11-24 删除）

> 目标：**Windows / macOS / iOS / Android 四端可用，数据只存在用户设备上，
> 换设备靠导出文件搬迁。**

---

## 零、先说结论

| 问题 | 答案 |
|---|---|
| 能不能做成 App | 能 |
| 第一个该做什么 | **导出/导入**（已完成，见第六节） |
| 用什么壳 | 移动端 **Capacitor**，桌面端 **Tauri v2**（同一个 React 代码库） |
| 数据存哪 | 每台设备一个 **SQLite**（SQLCipher 加密） |
| 换设备怎么办 | 导出一个 `.json` / `.bjz` 文件 → 另一台导入（已实现） |
| 能不能自动同步 | 能，但那是第二期，且需要你决定「要不要有服务器」 |

最重要的一句话：**真正的工作量不在「做成 App」，在「把 Python 内核搬到客户端」。**

---

## 一、为什么「壳」不是难点

现在的界面是 React 19 + Vite 打包出来的静态文件，**没有任何服务端渲染**。
把静态文件塞进一个原生壳，是最成熟的路径，没有争议。

真正的问题是：现在的「大脑」在 Python 里。

```
server/
  fusion_signals.py     关键词、温度、吸引力信号
  runtime/detectors.py  类型识别
  runtime/type_clf.py   JSON 权重 + 稀疏点积
  runtime/affect_clf.py 同上
  fusion_intent.py      10 类意图，正则
  fusion_subtext.py     潜台词
  fusion_knowledge.py   416 万字知识库检索
  fusion_member_policy 白名单投影与审计
  fusion_model.py       拼提示词、调模型
```

手机上没有 Python（iOS 禁止 JIT 和动态加载，BeeWare / Chaquopy 都不适合上架）。
所以只有一条正路：**把这套逻辑用 TypeScript 重写一遍，然后四端共用。**

好消息是它比你想象的容易：

| 模块 | 移植难度 | 说明 |
|---|---|---|
| `type_clf` / `affect_clf` | ★☆☆☆☆ | 就是 JSON 权重 + 稀疏点积，30 行 TS |
| `fusion_intent` / `subtext` / `signals` | ★★☆☆☆ | 正则表，逐条搬 |
| `detectors` / `judge` / `gate` | ★★☆☆☆ | 规则链，逐条搬 |
| `knowledge` 检索 | ★★★☆☆ | 需要中文分词/BM25，JS 有现成库（`tiny-segmenter`、`minisearch`、`flexsearch`） |
| `model` 拼提示词 | ★★★☆☆ | 逻辑简单，但提示词是核心资产，要逐字对拍 |
| `accounts` / `quota` | ★☆☆☆☆ | App 里根本不需要 |

**关键做法：Python 版本留着当「参考答案」。**
每个模块在 Python 里跑一批输入存成 `fixtures/*.json`，TS 版本必须逐条对齐，
CI 里跑对拍。这样「重写」不会变成「重写错了」。

---

## 二、三条路线，选哪条

### 路线 A：包装现有 Web（1 周）—— 不推荐

Capacitor 套壳，仍然连回电脑上的 Python。

- ✅ 一周能出安装包
- ❌ 手机上必须连电脑，电脑关机就不能用
- ❌ 出门就没法用

**结论：只能当过渡，不能当答案。**

### 路线 B：移植内核到 TS（推荐，8–12 周）

```
┌─────────────────────────────────────────────┐
│  UI（React，现有代码复用 90%）                │
├─────────────────────────────────────────────┤
│  内核 core/（TypeScript）                     │
│  信号 → 判断 → 意图 → 潜台词 → 知识检索 → 提示词 │
├─────────────────────────────────────────────┤
│  SQLite（SQLCipher 加密）                     │
│  会话 / 回合 / 事实 / 设置                     │
├─────────────────────────────────────────────┤
│  模型调用：直连（用户自己的 key）               │
└─────────────────────────────────────────────┘
```

- ✅ 四端一致，离线可用（除了调模型）
- ✅ 服务端可以彻底不存在 —— 数据天然不出设备
- ⚠️ 重写内核是主要工作量
- ⚠️ 用户要自己填 API key（或我们提供转发，见第五节）

### 路线 C：原生重写（Flutter / SwiftUI + Kotlin）（20 周+）

- ✅ 体验最好
- ❌ 三套 UI，两套逻辑
- ❌ 现有 React 代码全废

**结论：除非以后要做成上市公司，否则不值。**

---

## 三、技术选型（都带开源项目）

### 壳

| 平台 | 选择 | 理由 |
|---|---|---|
| iOS / Android | [Capacitor 6](https://capacitorjs.com/) | 移动端插件生态最成熟，直接复用现有 React |
| Windows / macOS | [Tauri v2](https://v2.tauri.app/) | 安装包 3–10MB（Electron 要 80MB+），内存占用低 |

> Tauri 2.0 已经[正式支持 iOS/Android](https://v2.tauri.app/blog/tauri-20/)，
> 但社区反馈[移动端仍偏粗糙](https://www.reddit.com/r/tauri/comments/1maezph/tauri_is_unsuitable_for_mobile/)。
> 所以「桌面用 Tauri、移动用 Capacitor」是当下最稳的组合 —— 同一个 `web/dist` 喂给两个壳。

### 存储

| 平台 | 库 | 加密 |
|---|---|---|
| Capacitor（iOS/Android） | [`@capacitor-community/sqlite`](https://github.com/capacitor-community/sqlite) | ✅ 支持 SQLCipher |
| Tauri（桌面） | [`tauri-plugin-sql`](https://v2.tauri.app/plugin/sql/) | ✅ 支持 SQLCipher |
| 备选（RN 路线） | [`op-sqlite`](https://github.com/OP-Engineering/op-sqlite) | ✅ [SQLCipher 支持](https://github.com/OP-Engineering/op-sqlite) |

密钥放 **iOS Keychain / Android Keystore / Windows DPAPI**，不写在代码里。

### 同步（第二期，可选）

| 方案 | 适合场景 |
|---|---|
| **文件同步**（iCloud Drive / OneDrive / 坚果云）| 最省事：导出的文件放进去，另一端导入 |
| [PowerSync](https://www.powersync.com/) | 要自动同步 + 自己掌控后端；[支持 SQLCipher](https://releases.powersync.com/announcements/announcing-sqlcipher-support) |
| [Automerge 3.0](https://automerge.org/) | 要多端同时编辑同一段记录；[3.0 内存占用降了约 100 倍](https://github.com/automerge/automerge/releases) |
| [Yjs](https://docs.yjs.dev/) | 文本协同编辑（本项目用不上） |
| [cr-sqlite](https://github.com/vlcn-io/cr-sqlite) | 想留在 SQLite 里做 CRDT |

**建议：第一期只做文件导出导入，第二期再看要不要自动同步。**
先做同步会把自己锁在一个后端上，而现在的价值是「数据不出设备」。

### 知识库检索

现在的 Python 版是自研 BM25 + 分片。TS 侧可换：

- [`minisearch`](https://github.com/lucaong/minisearch) —— 体积小，中文需配分词
- [`flexsearch`](https://github.com/nextapps-de/flexsearch) —— 快，支持分词器
- [`tiny-segmenter`](https://github.com/flowjs/tiny-segmenter) —— 中文分词

数据量：27.8MB 知识库，压缩后约 6–8MB，随包分发或首次启动下载。

---

## 四、数据模型（App 版）

```sql
CREATE TABLE conversations (
  id TEXT PRIMARY KEY,          -- uuid
  name TEXT NOT NULL,
  sort REAL,
  created REAL, updated REAL
);

CREATE TABLE turns (
  id TEXT PRIMARY KEY,          -- uuid，导入时用于去重
  conv_id TEXT NOT NULL,
  ts REAL NOT NULL,
  her TEXT NOT NULL,            -- 她说的那句
  blocks TEXT,                  -- 四段输出 JSON
  analysis TEXT,                -- 判断结果 JSON
  scripts TEXT,                 -- 生成的话术 JSON
  FOREIGN KEY(conv_id) REFERENCES conversations(id) ON DELETE CASCADE
);

CREATE TABLE facts (
  id TEXT PRIMARY KEY,
  conv_id TEXT NOT NULL,
  kind TEXT, subject TEXT, predicate TEXT, object TEXT,
  text TEXT NOT NULL,
  valid_from REAL, valid_to REAL
);
```

索引：`turns(conv_id, ts)`、`facts(conv_id)`。

---

## 五、模型调用：三种模式

| 模式 | 谁付钱 | 数据去哪 | 适用 |
|---|---|---|---|
| **自带 key**（默认） | 用户 | 用户 → 模型厂商 | 自己用、给朋友用 |
| **我们转发** | 我们 | 用户 → 我们的服务 → 厂商 | 要卖订阅时 |
| **本地模型** | 用户 | 只在本机 | 最安全，要有显卡（手机不行） |

App 里做成设置项：`API 地址 / Key / 模型名`。
默认引导用户填自己的 key，产品就不需要承担推理成本，也没有理由存用户数据。

---

## 六、导出 / 导入（已经做完了）

**这一条现在就能用，不需要等 App。**

侧栏底部：**导出** / **导入**。

导出格式（`半句-记录-2026-11-08.json`）：

```json
{
  "format": "banju.bundle",
  "version": 1,
  "exported_at": "2026-11-08T07:00:21.024Z",
  "app": "banju",
  "conversations": [
    { "name": "测试A",
      "turns": [{ "id": 1, "ts": 1762000000, "her": "我今天好累", "blocks": [], "generation": {...} }],
      "facts": [{ "id": 1, "text": "她妈在催婚", "kind": "person" }] }
  ]
}
```

导入采用**合并**而不是覆盖：

- 同一条（`ts + her` 相同）跳过，不会重复
- 时间排序后写回
- 重复导入同一个文件 = 新增 0 轮

实测：

```
导出 → 2 个会话
清空 localStorage → 导入 → 新增 2 轮，跳过 0
再导入同一个文件 → 新增 0 轮，跳过 2      ✅ 幂等
```

App 版会把这段逻辑原样搬过去，把「下载文件」换成系统文件选择器。

---

## 阶段 1 进展（进行中）

判断内核已经用 TypeScript 重写，并与 Python 逐字段对拍：

```
对拍 560 条样本 / 16,240 个字段
  通过 16240   失败 0
```

已搬：类型、温度/吸引、间隔、回不回、推进门槛、意图、潜台词、
四段输出、提示词拼装。
未搬：知识检索（K 层）与完整能力路由 —— 它们的结果目前由 Python 提供。

细节见 `docs/PHASE1_CORE.md`。

## 七、阶段计划

| 阶段 | 内容 | 工时 | 产出 |
|---|---|---|---|
| **0（已完成）** | 网页版导出/导入 | — | 现在就能换设备 |
| **1** | 抽 `core/` 包；对齐 fixtures；Python 保留作参考 | 2–3 周 | 内核可跑在浏览器/Node |
| **2** | Capacitor 壳 + SQLite + 文件导出 | 3 周 | iOS / Android 内测 |
| **3** | Tauri 壳（桌面）| 1–2 周 | Windows / macOS |
| **4** | 加密、生物锁、深色/字体打磨 | 1–2 周 | 可发布 |
| **5（可选）** | 自动同步（文件或 PowerSync） | 3 周+ | 多端自动一致 |

**阶段 1 是分水岭。** 在那之前做壳都是白做。

---

## 八、风险与合规

| 风险 | 说明 | 对策 |
|---|---|---|
| Python → TS 移植走样 | 判断结果不一致，用户会觉得「变笨了」 | fixtures 对拍，CI 卡住 |
| App Store 审核 | 内容涉及情感/两性建议，可能被要求年龄分级或说明 | 准备隐私政策、年龄分级、内容说明 |
| 出口加密合规 | 用了 TLS/加密就要申报（美国 EAR 有豁免条款） | 用系统自带加密（Keychain/SQLCipher），走豁免 |
| 体积 | 知识库 27.8MB | 压缩 + 首次启动按需下载 |
| 用户 key 泄露 | 存在设备上 | Keychain/Keystore，不写日志 |
| 单机丢数据 | 换手机没导出就没了 | 引导开启「自动备份到 iCloud/本地」 |

---

## 九、成本

| 项 | 费用 |
|---|---|
| Apple 开发者账号 | $99/年（上架 App Store 必需） |
| Google Play | $25 一次性 |
| 代码签名（Windows） | 约 $200/年（可选，不签会弹 SmartScreen） |
| 服务器 | **0**（自带 key 模式下不需要） |

---

## 十、需要你决定的三件事

1. **模型 key 谁出？**
   - 用户自带（推荐）→ 无服务器、无推理成本
   - 我们转发 → 要做订阅、要承担成本、要处理合规

2. **要不要自动同步？**
   - 不要（推荐先这样）→ 靠文件导出导入
   - 要 → 要么用 iCloud/OneDrive 文件夹，要么上 PowerSync

3. **先做哪个端？**
   - 手机优先（使用场景就是随时被问「她这句话什么意思」）
   - 桌面优先（现在就能用，改造成本最低）

我的建议：**手机优先，因为产品价值发生在「你正在聊天的时候」。**

---

## 参考

- [Tauri 2.0 发布公告（含移动端支持）](https://v2.tauri.app/blog/tauri-20/)
- [Capacitor 官网](https://capacitorjs.com/)
- [op-sqlite（React Native 最快的 SQLite，支持 SQLCipher）](https://github.com/OP-Engineering/op-sqlite)
- [PowerSync 宣布 SQLCipher 支持](https://releases.powersync.com/announcements/announcing-sqlcipher-support)
- [Automerge 3.0（内存降低约 100 倍）](https://github.com/automerge/automerge/releases)
- [Local-First Software：原则、模式与技术](https://wal.sh/research/local-first)
- [CRDT 移动端同步对比：Automerge / Yjs / cr-sqlite](https://mvpfactory.io/blog/crdts-for-offline-first-mobile-sync-automerge-vs-yjs-merge-semantics-and-the/)

---

## 十一、把服务端已有记录搬到本地（已实现）

`tools/export_server_history.py` 会把数据库里已有的对话导出成同一个 `banju.bundle`：

```bat
python -X utf8 tools\export_server_history.py
:: 会话 10 个 | 回合 8639 条 | 事实 16 条 | 3.0 MB
```

然后网页里点「导入」即可。**这是从旧架构迁到本地优先的一次性动作。**

实测导入后：10 个会话、8637 轮全部到位，生成过话术的回合**保留了四段输出**，
纯历史（导入的微信记录）只留「她说的那句 + 时间」，用来给判断提供上下文。

---

## 十二、存储上限：localStorage 只是过渡

浏览器 `localStorage` 只有约 **5MB**。8637 轮压到 1.7MB 还能放，但这个天花板很快会撞上。

所以：

| 现在（网页版） | App 版 |
|---|---|
| localStorage + 前端瘦身（丢掉历史回合的分析数据） | **SQLite**，无实际上限 |
| 单文件 JSON 导出 | 单文件导出 + 系统文件选择器 |
| 清缓存即丢 | App 沙盒内，卸载才丢 |

网页版已经做了瘦身：历史回合只存 `{id, ts, her}`，不再带 `analysis`/`blocks`。
真的做成 App 时换成 SQLite，这条限制消失。

---

## 十三、这一步之后，还剩什么

```
✅ 数据在本地
✅ 导出 / 导入换设备
✅ 服务端不存对话
⬜ 内核搬到客户端（TS）
⬜ 四端安装包
⬜ 自动同步（可选）
```
