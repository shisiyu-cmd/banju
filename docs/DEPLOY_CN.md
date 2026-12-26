# 不挂 VPN 也能用 · 模型由你的服务器出

目标两条：

1. 国内网络直接打开就能用（不依赖 Cloudflare）；
2. 用户不用填任何 Key —— 模型调用走你自己的服务器。

这两件事其实是同一件事：**把 `server/app.py` 跑起来，让页面和 `/api` 同源**。页面在哪儿，模型就在哪儿，浏览器既不需要 Key，也不需要翻墙。

---

## 一、为什么现在不行

现在线上是 Cloudflare Pages（`*.pages.dev`）。国内访问它要经过 Cloudflare 的边缘节点，`pages.dev` / `workers.dev` 这两个域名在国内被污染和限速，表现为：时通时不通、首屏卡几十秒、接口 502。这不是代码问题，换任何前端优化都救不回来。

同时 Pages 只有静态文件，没有 `/api`，所以前端只能退回「本地模式」，让每个用户自己填 `baseUrl` + `apiKey` —— 这就是你现在看到的那一步。

---

## 二、三条路，选一条

| 方案 | 国内访问 | 备案 | 月成本 | 说明 |
| --- | --- | --- | --- | --- |
| **A. 香港 / 新加坡轻量 VPS**（推荐先做） | 直连，通常几十毫秒 | 不需要 | ¥24–40 | 一台机器同时跑页面和接口，当天能上线 |
| B. 国内云服务器 + 备案域名 | 最快最稳 | 需要（7–20 天） | ¥60 起 | 面向真实用户长期运营时再迁 |
| C. 国内 OSS/COS + CDN 放静态，接口留在境外 | 静态快、判断慢 | 需要 | ¥5 起 | 不推荐：一半请求还是要出海 |

下面按 A 写，B 只是把「买机器」换成国内厂商、再加一步备案，其余完全一样。

---

## 三、上线步骤（A：香港轻量）

### 1. 买机器

- 规格：2 核 2G、40G 盘、3M 带宽起步就够（判断是文本请求，不吃带宽）。
- 系统：Ubuntu 22.04 或 24.04。
- 安全组放行：22、80、443。**不要**放行 8770。

### 2. 域名

- 随便注册一个域名，A 记录指向服务器 IP。
- DNS 建议用国内解析（DNSPod / 阿里云 DNS）：国外解析商在国内偶尔被污染。
- 香港机器不需要备案，域名解析过去就能用。

### 3. 本机构建 + 打包

```powershell
cd 半句开发
powershell -File tools/deploy_vps.ps1 -Host 1.2.3.4 -User root
```

脚本会：`vite build` → `tools/pack_fonts.py` → 打 tar → scp → 服务器上解到 `/opt/banju` → 重启服务。

### 4. 服务器上装一遍（只第一次）

```bash
sudo bash /opt/banju/deploy/install.sh banju.你的域名.com 你的邮箱@example.com
```

它做七件事：装 python/nginx/certbot → 建 venv → 建 `banju` 系统用户 → 写 `/etc/banju.env` → 装 systemd 服务 → 配 nginx → 申请证书。

跑完打开 `https://banju.你的域名.com/api/health`，能看到 `"providers": ["deepseek","stub"]` 就说明后端活了。

### 5. 把模型 Key 放到服务器

两种都行，选一个：

```bash
# 方式一：写进 provider 注册表（推荐，可视化面板也读它）
sudo -u banju nano /opt/banju/data/runtime/providers.json
# {"active":"deepseek","items":[{"id":"deepseek","name":"DeepSeek","kind":"openai",
#   "base_url":"https://api.deepseek.com","model":"deepseek-chat",
#   "api_key":"sk-...","enabled":true}]}

# 方式二：环境变量
echo 'DEEPSEEK_API_KEY=sk-...' | sudo tee -a /etc/banju.env
sudo systemctl restart banju
```

重启后 `/api/health` 的 `active_model` 应该变成你配的模型名，`model_unavailable` 为 `null`。

### 6. 打开页面

第一次访问时，前端会自己探一次 `/api/health`：

- 探到真模型 → 自动切到**服务端模式**，`localStorage` 里记一个 `mrw_mode_probed`；
- 设置面板顶部会显示「本站已经配好模型，走服务器上的 xxx，你什么都不用填」。

用户从此不需要 Key。想手动切回去，设置里勾「启用本地模式」即可。

### 7. 限额（防止被白嫖）

`/etc/banju.env` 里三个旋钮：

| 变量 | 默认 | 作用 |
| --- | --- | --- |
| `MRW_GUEST` | 1 | 不登录也能用；设 0 就必须注册登录 |
| `MRW_DAILY_FREE` | 20 | 访客每天免费次数 |
| `MRW_RATE_LIMIT` / `MRW_RATE_WINDOW` | 30 / 60 | 每个 IP 每分钟上限 |

访客额度记在 `data/` 下的 SQLite 里；`X-Forwarded-For` 只信 nginx 加的最后一跳，用户伪造不了 IP。

### 8. 以后更新

```powershell
powershell -File tools/deploy_vps.ps1 -Host 1.2.3.4 -User root
```

只传 `server/`、`web/dist/`、`deploy/`，不动 `data/`（记忆、账号、Key 都在那儿）。

---

## 四、验证清单

在**没开代理**的手机 4G 上做：

- [ ] 打开首页 < 3 秒出内容（不是白屏）
- [ ] 贴一句「我不敢」点判断，能出四段结论
- [ ] 断网后重新打开，页面壳还在（静态资源被缓存）
- [ ] `/api/health` 里 `active_model` 不是空、`model_unavailable` 是 `null`
- [ ] 连点十几次判断会被限流（返回「太频繁」），说明 `MRW_RATE_LIMIT` 生效

---

## 五、常见坑

1. **SSE 不吐字**：nginx 里 `/api/` 必须 `proxy_buffering off`，否则整段生成完才一次性出现。
2. **截图上传 413**：`client_max_body_size 8m`，一张手机截图 base64 后能到 6MB。
3. **限流把所有人算成一个人**：漏了 `proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for`。
4. **服务起不来看不到日志**：`journalctl -u banju -n 100 --no-pager`。
5. **改了 Key 没生效**：provider 注册表是进程启动时读的，记得 `systemctl restart banju`。
6. **别把 `data/` 提交到仓库**：里面有账号、记忆、模型 Key。

---

## 六、和 Cloudflare Pages 的关系

Pages 那份部署不用删，留作海外访问和演示。两套前端是同一份 `web/dist`，区别只在有没有 `/api`：

- 有 `/api` → 服务端模式，免填 Key；
- 没有 → 本地模式，用户自己填 Key 或走 relay。

前端第一次访问时探测一次就自动选好了，不用手动配置。

---

## 七、安全默认值（2026-11-14 加固）

上公网前必须知道的几条，都是「默认就安全」而不是「记得去关」：

| 项 | 默认行为 | 怎么改 |
| --- | --- | --- |
| 谁能改模型配置 | 只有 `is_admin`，或**本机直连**的站长（对端回环且没有任何反代头） | 给别人管理员：`POST /api/admin/users {admin:true}` |
| 供应商地址校验 | 只收 http/https、不许带账号密码；字面量回环/内网/链路本地/云元数据地址一律拒 | 本机直连允许 `127.0.0.1`（LM Studio 这类本地模型） |
| relay 的 Key | **只认客户端自己带的** `x-relay-key`，服务端不再用 `MRW_RELAY_KEY` 兜底 | 想给公共额度就自己在前面加网关 |
| relay 额度 | 按「登录用户 id」或「访客:<IP>」计，`x-banju-device` 不再参与 | `MRW_RELAY_MAX_PER_DAY` |
| 管理员初始口令 | 随机生成，写到 `data/runtime/admin-password.txt`（0600），启动时打印一次；老库还是 `admin1234` 会自动换掉 | `MRW_ADMIN_PIN=xxx` 显式指定 |
| 访客额度 | 按 IP 分开计（`usage.user_id = guest:<ip>`），一个人刷不爆全站 | `MRW_DAILY_FREE` |
| `X-Forwarded-For` | **默认不信任**，只看 TCP 对端 | 躲 nginx/CF 后面时设 `MRW_TRUST_PROXY=1`（install.sh 已写） |
| `?token=` | 已停用，只认 `X-Token` 头和 `mrw_token` cookie | — |

一次性把老口令换掉的命令（可选，等价于重启时自动做的事）：

```bash
sudo -u banju /opt/banju/.venv/bin/python - <<'PY'
import sys; sys.path.insert(0, "/opt/banju/server")
import fusion_accounts as a
u = a.get_user_by_name("admin"); print("旧:", u["name"], "是否仍是默认口令:",
    a._check("admin1234", u["pw_hash"], u["pw_salt"]))
PY
```

