# 安全现状

> 一句话：**服务端已经不存对话内容了；剩下的风险在浏览器和模型供应商。**

---

## 一、已经做到的

| 项 | 做法 | 在哪 |
|---|---|---|
| 密码存储 | PBKDF2-SHA256，20 万轮，每人随机盐 | `fusion_accounts._hash` |
| 密码比对 | `hmac.compare_digest`（防时序侧信道） | `fusion_accounts._check` |
| 会话凭证 | `secrets.token_urlsafe(24)` | `login()` |
| 会话落库 | **只存 SHA-256 哈希**，明文不落库 | `fusion_accounts._tok_hash` |
| 会话过期 | 30 天闲置自动失效 | `user_by_token` |
| 登录防爆破 | 同一「用户名+IP」15 分钟内失败 5 次 → 锁 15 分钟 | `fusion_limits` |
| 接口限流 | 按 IP 滑动窗口 | `fusion_limits.hit` |
| 传输加密 | **可选 HTTPS**（`--tls`，自签证书） | `app.py::_wrap_tls` |
| 响应安全头 | CSP / nosniff / X-Frame DENY / no-referrer / Permissions-Policy / HSTS | `app.py::_security_headers` |
| 课程原文 | 只走白名单投影 + 8 字片段审计 | `member_policy` |
| 导师做法 | 不再发给浏览器（3.13.3） | `client_view` |
| 密钥文件 | `config.local.json` 在 `.gitignore` 里 | — |
| 导出/删除 | `/api/me/export`、注销即清数据 | `auth_routes` |

---

## 二、还没做的（按风险排序）

### ① 数据库文件本身没有加密 ★★★

`data/workbench.db` 是明文的。谁能拿到这个文件，就能读到：

- 她说的每一句话
- 你和她的事实记忆
- 账户与密码哈希（哈希不可逆，但可以离线爆破弱密码）

**缓解**：Windows 开 BitLocker；或者把 `data/` 放在 VeraCrypt 容器里。

**要根治**：SQLCipher（需要额外依赖），或对 `her_text` / `facts.text`
做字段级加密（Windows 上可用 DPAPI，用登录凭据派生密钥）。

### ② 局域网默认是 HTTP ★★☆

`启动.bat` 绑 `127.0.0.1`，只有本机能访问，风险低。
`启动-手机.bat` **已经默认带 `--tls`**，但它用的是自签证书：

- 链路是加密的（防同网段嗅探）✅
- 浏览器会警告「不受信任」，用户要手动点继续 ⚠️
- 挡不住中间人（自签没有可信根）⚠️

**要更稳**：用 `mkcert` 在手机和电脑上装同一个本地 CA；或者给域名签真证书。

### ③ 供应商能看到提示词 ★★☆

生成话术时，提示里包含导师做法、她的原话、你们的历史。
这些会发到模型供应商（OpenCode / DeepSeek 等）。

**三条路**：信任厂商 / 只发动作不发骨架 / 换本地模型（vLLM、LM Studio）。

### ④ 令牌存在浏览器 localStorage ★☆☆

XSS 能偷走它。缓解措施是 CSP（已加，禁止内联脚本和外部脚本）+
令牌可随时在服务端失效（`logout` 会删会话）。

### ⑤ 没有审计日志 ★☆☆

谁在什么时候登录、导出了什么，目前不记录。多用户场景下这会是个问题。

---

## 三、怎么用 HTTPS

```bat
python -X utf8 tools\make_cert.py          :: 生成到 data/tls/（825 天）
python -X utf8 server\app.py --host 0.0.0.0 --port 8770 --tls
```

或者直接双击 `启动-手机.bat`（已经带 `--tls`）。

手机第一次会提示证书不受信任 → 高级 → 继续访问。链路仍然加密，
只是浏览器无法验证「这台服务器是不是真的是你的电脑」。

想彻底消掉警告：

```bat
:: 装 mkcert（一次）
mkcert -install
mkcert -cert-file data\tls\cert.pem -key-file data\tls\key.pem 10.101.46.227 localhost
:: 手机装 mkcert 的根证书（导出 rootCA.pem 传到手机安装）
```

---

## 四、威胁模型

| 攻击者 | 能不能得手 | 靠什么挡 |
|---|---|---|
| 同一 Wi-Fi 的旁人（嗅探） | 用 HTTPS 后不能 | TLS |
| 同一局域网猜密码 | 15 分钟 5 次就锁 | 登录限速 |
| 拿到你电脑文件的人 | **能**读到全部聊天 | 需要 BitLocker / 字段加密 |
| 恶意网页诱导你点（CSRF） | 不能 | 令牌在请求头 + CSP |
| 被注入的外部脚本 | 不能 | CSP `script-src 'self'` |
| 模型供应商 | 能读到提示词 | 需本地模型 |
| 浏览器插件 / 键盘记录 | 能 | 超出应用范围 |

### 语料保护的真实口径（3.43.0 之后）

- **静态包没有全量语料**：线上远程包（548 KB）里 K/D 原则做法 0 命中，逐字复制 JS 抄不到原文。
- **API 按需给有限片段**：`/api/analyze` 的响应会带命中的 `k_evidence.example`、`move.do/skeletons/avoid`、`mentor.when/do/skeletons/avoid`（每处只截 2 条），足够本地渲染，不够重建语料库。
- **彻底防收集只有一条路**：把话术生成也搬到服务端、响应只回决策码和成品句——代价是离线能力消失。目前权衡停在前两档。
- 本机 8770 引擎仍遵守旧口径：K 层原则原文不出服务器、外发过 `member_policy` 白名单投影与 8 字片段审计。

---


---

## 六、数据放在哪（3.15.0 之后）

| 数据 | 存在哪 | 谁能看到 |
|---|---|---|
| 账号、密码哈希 | 服务端 SQLite | 拿到库文件的人（哈希不可逆） |
| 每日额度用量 | 服务端 SQLite | 同上 |
| **她说过的话、回合** | **浏览器 localStorage** | 这台设备、这个浏览器 |
| **事实记忆** | **浏览器 localStorage** | 同上 |
| 关系档案 | 浏览器 localStorage | 同上 |
| 会话凭证 | 浏览器 localStorage + 服务端哈希 | — |

服务端现在**不写** `messages / turns / facts / clues` 四张表，
分析完不会多一行（有测试守着：`tests/test_stateless.py`）。

### 这样做的好处

- 服务器被入侵，攻击者拿不到你和她的聊天
- 备份、云同步、U 盘里的数据库都不含对话
- 删除 = 清浏览器数据，服务端没有副本

### 代价

- 清缓存 / 换浏览器 / 换设备 = 记录没了（服务端没有备份）
- 手机和电脑各存各的，不互通
- 仍然会经过模型供应商（生成话术必须）

## 五、一句话建议

自己用（本机 + 手机）：现在够用 —— 密码、会话、传输都处理了，
唯一要自己动手的是**给 data 目录加密**（BitLocker 最简单）。

如果要给别人用（尤其是放到公网）：
数据库加密 + 真证书 + 审计日志，这三样是必须补的。
