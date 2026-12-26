# 半句 —— 部署

这个服务是**单进程、无外部队列、无 Redis** 的：一个 Python 进程 + 一个 SQLite 文件。
能这样是因为它的负载模型很简单（单用户手动触发，一轮几十毫秒到几秒）。
真要上多实例，需要换的是数据库（SQLite → Postgres）和限流存储（内存 → Redis），
其余不用动。

## 一、本机跑（最简单）

```powershell
双击 启动.bat
```

零依赖。装了 numpy 会用向量检索，没装会退回字面检索，功能都在。

## 二、Docker

```bash
# 1. 先构建前端（镜像只要 dist，不要 node_modules）
cd web && npm ci && npm run build && cd ..

# 2. 准备配置
cp config.example.json config.local.json   # 填入 deepseek_api_key

# 3. 构建并启动
docker build -t mrw:latest .
docker run -d --name mrw \
  -p 127.0.0.1:8770:8770 \
  -v mrw-data:/data \
  -v "$PWD/config.local.json:/app/config.local.json:ro" \
  -e MRW_GUEST=0 \
  mrw:latest
```

挂了卷之后，重建镜像不会丢数据库、台账和日志。

## 三、反向代理（必须配 SSE）

流式接口用 `text/event-stream`。**nginx 默认会缓冲响应**，
不关缓冲的话前端会等到整句生成完才一次性显示 —— 流式白做。

```nginx
server {
    listen 443 ssl http2;
    server_name example.com;

    ssl_certificate     /etc/letsencrypt/live/example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/example.com/privkey.pem;

    client_max_body_size 1m;

    location / {
        proxy_pass http://127.0.0.1:8770;
        proxy_http_version 1.1;
        proxy_set_header Host              $host;
        proxy_set_header X-Real-IP         $remote_addr;
        # 限流按最后一跳取值，所以这里必须覆盖而不是追加
        proxy_set_header X-Forwarded-For   $remote_addr;

        # ---- SSE 三件套：不关缓冲就没有流式 ----
        proxy_buffering    off;
        proxy_cache        off;
        proxy_read_timeout 300s;
        chunked_transfer_encoding on;
    }

    # 指标只给内网抓
    location = /metrics {
        allow 10.0.0.0/8;
        deny all;
        proxy_pass http://127.0.0.1:8770;
    }
}
```

Caddy 更省事，它默认不缓冲：

```
example.com {
    reverse_proxy 127.0.0.1:8770
}
```

> **`X-Forwarded-For` 一定要覆盖成 `$remote_addr`。** 如果代传客户端的原始值，
> 攻击者可以自己填一个假 IP，限流就形同虚设。服务端只用最后一跳，也是为此。

## 四、接第三方网关（以 OpenCode Go 为例）

界面上「模型 → ＋自定义」填三样就行：

| 字段 | OpenCode Go 的值 |
|---|---|
| 接口地址 | `https://opencode.ai/zen/go/v1` |
| 模型名 | `deepseek-v4.1-flash`（或列表里任一个） |
| API Key | 订阅页拿到的 `oc_sk_...` |

**有两个坑，代码里已经处理，换别的网关时也可能遇到：**

1. **默认 User-Agent 会被 WAF 挡**。Python 的 `Python-urllib/3.x` 发出去
   Cloudflare 直接回 `403 error code: 1010`。现在所有出站请求都带
   `MRW_HTTP_UA`（默认 `mrw/<版本>`），任何显式 UA 都能过。
2. **OpenCode Go 要求会话头**。不带 `x-opencode-session` 会返回
   `400 MissingSessionID`。现在每个会话（按「用户 + 会话名」）算出一个稳定的
   `mrw-xxxx` 传上去——它同时用于网关做路由和 prompt 缓存，
   所以**不要每轮换一个**。

如果换别的网关报类似的错，先看错误体里的字段名，多半也是缺某个头。

---

## 五、环境变量

配置都在 `server/fusion_config.py` 文件头有完整列表，常用的：

| 变量 | 默认 | 说明 |
|---|---|---|
| `MRW_HOST` / `MRW_PORT` | 127.0.0.1 / 8770 | 监听地址 |
| `MRW_GUEST` | 1 | 允许访客试用。对外服务建议设 0 |
| `MRW_DATA_DIR` | `data/` | 数据目录（容器里指向 `/data`） |
| `MRW_DAILY_FREE` | 20 | 新用户每日免费次数 |
| `MRW_SESSION_TTL_DAYS` | 30 | 会话闲置过期天数，0 = 不过期 |
| `MRW_RATE_LIMIT` / `MRW_RATE_WINDOW` | 30 / 60 | 每个 IP 每窗口最多几次分析 |
| `MRW_KB_WEIGHT` | 2.0 | 知识票权重，0 = 关掉 |
| `MRW_MODEL` | 空（auto） | 强制指定 provider：deepseek / stub（本地对话 Ollama 已移除） |
| `DEEPSEEK_MODEL` | deepseek-v4.1-flash | 默认那条 DeepSeek 的模型名 |
| `EMBED_URL` | http://127.0.0.1:11434 | 向量检索用的 bge-m3 地址（不起也行，会退回字面检索） |
| `MRW_MODEL_TIMEOUT` | 25 | 单次模型调用超时（秒） |
| `MRW_EXAMPLES` | 1 | 例句库注入开关。1 = 打开：命中时往提示词里加**一行** ≤35 字的成品话（不注原文）；设为 0 关闭 |
| `MRW_EXAMPLE_MIN` | 0.76 | 例句库相似度阈值。1,144 条的库实测：0.75 会把「我现在不想谈恋爱」配成「不想跟你说话」（0.776）。v2 加了「敌对输入直接跳过 + 差一点必须共享两段实词」两道闸，0.76 下 20 个真实场景命中 6 条、7 个危险输入 0 误配 |
| `MRW_OLLAMA` | http://127.0.0.1:11434 | 例句检索用的 bge-m3 地址；连不上就静默跳过，不影响生成 |
| `MRW_MENTOR_AVOID` | 1 | 导师规则的「别做」进不进提示词（1,242/1,280 条带这个字段）。0 = 关掉，用于 A/B 对照 |
| `MRW_SUBTEXT_SOFT` | 1 | 软拒绝识别（改天吧／下次吧／最近有点忙／等我忙完／看情况）。0 = 只认原来四类字面潜台词 |

> 对话模型：**只走云端**（`data/runtime/providers.json` 里启用的那家，当前是 OpenCode Go / `deepseek-v4.1-flash`）。
> 本机 Ollama 只保留向量模型 `bge-m3`，`qwen2.5:7b` / `qwen2.5:14b` 已删除（2026-11-12）。
> 旧 Flask 站（`bot/`）同理：`bot/rag.py` 默认云端，`CHAT_BACKEND=ollama` 才回本地（需自行 pull 一个模型）。

例句库重建（有新素材时）：
```bash
python tools/mine_chat_examples.py      # 从微信截图 OCR 挖候选
python tools/mine_more_examples.py      # 扩库：LCCC 三份样本 + 剩余截图 OCR（6–30 字、丢问句）
python tools/label_examples.py          # 判「这句能不能直接发给女生」
python tools/label_examples.py --bank data/distill/examples.more.candidates.json \
       --out data/distill/examples.more.keep.json --batch 25
python tools/example_bank.py            # 合并成 data/distill/examples.bank.json
python tools/example_semantic.py --dump # 重算 examples.vectors.npy
```
当前库：**1,144 条**（more 850 / chat 257 / rule 23 / doc 16），`examples.vectors.npy` shape **(1144, 1024)**。
入库标准（`tools/example_bank.py::usable`）：6–24 字、无第三人称（出现「她/他」= 在转述）、无复读噪声、标点不超过两处。

### 「我的真实情况」档案（浏览器 `localStorage: mrw_me_v1`）

只在网页「设置 → 我是谁」里维护，存在本机浏览器；填了才拼进提示词，一条不填就等于纯规则。

| 字段 | 例子 | 拼进提示词的样子 |
|---|---|---|
| `city` / `school` / `age` / `job` | 沈阳浑南区 / 东北大学 / 20 / 大三学生 | 城市：…；学校：…；年龄：…；在做：… |
| `mbti` | INFP | MBTI：INFP |
| `zodiac` | 天秤 | 星座：天秤 |
| `sleep` / `hobbies` / `style` | 一点睡 / 摄影、做饭 / 短句、少感叹号 | 作息：…；爱好：…；说话风格：… |
| `avoid` / `never_say` | 前任 / `["舔狗"]` | 别提：前任；别说这些：舔狗 |

填了 MBTI 或星座时，块尾会多一句「只用来定语气、挑话题，别在回话里说出来，也别拿它解释她的行为」。
服务端 POST 是**按字段合并**：网页只提交改过的那几项，`notes` / `never_say` 不会被抹掉；字符串按 `ME_STR_MAX` 截断（mbti/zodiac 4 字，hobbies/avoid 40 字）。

## 六、可观测

- **日志**：`$MRW_DATA_DIR/runtime/app.log`，一行一个 JSON（`ts/event/path/status/ms/user`）。
- **指标**：`GET /api/metrics`（人看的 JSON）、`GET /metrics`（Prometheus 文本）。
- **健康检查**：`GET /api/health`，返回知识库条数、检索后端、可用模型。

Prometheus 抓取示例：

```yaml
scrape_configs:
  - job_name: mrw
    metrics_path: /metrics
    static_configs:
      - targets: ["127.0.0.1:8770"]
```

## 七、备份

要备份的只有 `$MRW_DATA_DIR`：

```bash
docker run --rm -v mrw-data:/data -v "$PWD:/backup" alpine \
  tar czf /backup/mrw-$(date +%F).tar.gz -C /data .
```

里面有：`runtime/workbench.db`（用户、会话、消息、档案）、
`runtime/ledger.jsonl`（计费台账，HMAC 链）、`runtime/app.log`、
`k_index.json` / `k_index.npz`（检索索引，可从知识库重建）。

## 八、上线前检查清单

- [ ] `MRW_GUEST=0`（别让陌生人白用你的模型额度）
- [ ] `config.local.json` 权限收紧，别进版本库
- [ ] nginx 关掉 `proxy_buffering`（否则流式失效）
- [ ] `X-Forwarded-For` 覆盖成 `$remote_addr`
- [ ] `/metrics` 只对内网开放
- [ ] 管理员默认密码已改（首次启动会建 `admin/admin1234`）
- [ ] 模型在界面上配好并测通（顶栏那个模型名就是入口）
- [ ] 数据目录挂了卷，且做过一次恢复演练
