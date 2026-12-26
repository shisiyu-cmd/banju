/**
 * 半句 · 邮件桥（Google Apps Script）
 *
 * 作用：把 Cloudflare Worker 的 HTTPS 请求转成 Gmail 发信。
 * 好处：不需要自有域名，Gmail 自带 SPF/DKIM，进 QQ 收件箱的概率远高于共享发件域。
 * 限制：消费者账号每天 100 个收件人（官方配额），发件人是部署这个脚本的 Google 账号。
 *
 * 部署步骤：
 *   1. 打开 https://script.google.com/home/projects/create 新建项目
 *   2. 删掉默认代码，粘贴本文件全部内容，保存
 *   3. 部署 → 新建部署 → 类型选「网页应用」
 *      执行身份：我（Me）    访问权限：任何人（Anyone）
 *   4. 复制生成的 /exec 网址，填进 Worker 的 GAS_URL
 *   5. 下面的 SECRET 原样填进 Worker 的 GAS_SECRET
 */

const SECRET = "25f503540c9ace8c501dc19d69193b1be221402a12fec4c7";

function doPost(e) {
  try {
    var body = JSON.parse((e && e.postData && e.postData.contents) || "{}");

    if (String(body.secret || "") !== SECRET) {
      return out({ ok: false, error: "unauthorized" });
    }

    var to = String(body.to || "").trim();
    var subject = String(body.subject || "").trim();
    var html = String(body.html || "");
    if (!to || !subject || !html) {
      return out({ ok: false, error: "missing-fields" });
    }

    var options = {
      htmlBody: html,
      name: String(body.fromName || "半句"),
    };
    var replyTo = String(body.replyTo || "").trim();
    if (replyTo) options.replyTo = replyTo;

    GmailApp.sendEmail(to, subject, String(body.text || ""), options);
    return out({ ok: true });
  } catch (err) {
    return out({ ok: false, error: String(err) });
  }
}

function doGet() {
  return out({ ok: true, service: "banju-mail-bridge" });
}

function out(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(
    ContentService.MimeType.JSON
  );
}
