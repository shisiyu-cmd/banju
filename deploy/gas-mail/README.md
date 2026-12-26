# 邮件桥（Gmail → Apps Script）

验证码邮件不经过 Brevo 共享发件域，而是用部署者的 Gmail 直接发，解决「进垃圾箱」。

## 链路

```
Worker (MAIL_PROVIDER=gas) --HTTPS POST--> Apps Script Web App --> GmailApp.sendEmail()
```

## 配置

Worker secrets：

| 名称 | 值 |
| --- | --- |
| `MAIL_PROVIDER` | `gas` |
| `GAS_URL` | Apps Script 部署后拿到的 `https://script.google.com/macros/s/.../exec` |
| `GAS_SECRET` | `Code.gs` 里的 `SECRET` 常量（两处必须一致） |

`MAIL_FROM` / `MAIL_KEY` 在 gas 模式下不再需要（留着也不影响，方便切回 Brevo）。

## 部署步骤

1. 打开 <https://script.google.com/home/projects/create>
2. 删掉默认的 `myFunction`，粘贴 `Code.gs` 全部内容，Ctrl+S 保存
3. 「部署」→「新建部署」→ 齿轮图标选「网页应用」
   - 说明：`banju-mail`
   - 执行身份：**我**
   - 访问权限：**任何人**
4. 点「部署」，授权 Google 账号（会提示「此应用未经验证」，点「高级」→「转至…」）
5. 复制 `.../exec` 网址，填进 Worker 的 `GAS_URL`

## 验证

```powershell
# 浏览器打开应返回 {"ok":true,"service":"banju-mail-bridge"}
curl.exe <GAS_URL>
```

改完 `Code.gs` 后要「部署 → 管理部署 → 编辑 → 版本：新版本」才会生效。

## 限额

- 消费者账号：**100 个收件人/天**（Google 官方配额，脚本运行 90 分钟/天）
- 发件人是该 Google 账号地址，显示名可用 `MAIL_NAME` 控制（默认「半句」）
