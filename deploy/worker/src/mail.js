// 发信：只支持 HTTP API（Worker 里没有 SMTP 出口）
//
// 三家可选，靠环境变量切换：
//   MAIL_PROVIDER=brevo   MAIL_KEY=<brevo api key>   MAIL_FROM=<已验证的发件邮箱>
//   MAIL_PROVIDER=resend  MAIL_KEY=<resend api key>  MAIL_FROM=<已验证域名下的地址>
//   MAIL_PROVIDER=gas     GAS_URL=<Apps Script 网页应用地址>  GAS_SECRET=<共享密钥>
//                         （用部署者的 Gmail 发信，不需要域名，免费 100 封/天）
//
// 没配 MAIL_KEY 时：不发信，把链接写进日志并在响应里返回（MAIL_DEV=1 限定），
// 方便没有邮箱服务时先跑通流程。

function providerOf(cfg) {
  return String((cfg && cfg.MAIL_PROVIDER) || "brevo").toLowerCase();
}

function ok(cfg) {
  if (!cfg) return false;
  if (providerOf(cfg) === "gas") return !!(cfg.GAS_URL && cfg.GAS_SECRET);
  return !!(cfg.MAIL_KEY && cfg.MAIL_FROM);
}

// 纯文本兜底：只有 HTML 的邮件更容易被判为营销邮件
function htmlToText(html) {
  return String(html || "")
    .replace(/<style[\s\S]*?<\/style>/gi, "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|tr|h[1-6])>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export async function sendMail(env, { to, subject, html }) {
  if (!ok(env)) {
    return { ok: false, reason: "no-provider" };
  }

  const fromName = env.MAIL_NAME || "半句";
  const provider = providerOf(env);
  // 发信卡死会拖住整个请求：统一 15 秒超时
  const SIG = () => ({ signal: AbortSignal.timeout(15000) });

  try {
    if (provider === "gas") {
      // Apps Script 网页应用：POST 后 302 到 googleusercontent，fetch 会自动跟随
      const res = await fetch(env.GAS_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          secret: env.GAS_SECRET,
          to,
          subject,
          html,
          text: htmlToText(html),
          fromName,
        }),
        ...SIG(),
      });
      const raw = await res.text();
      let data = null;
      try {
        data = JSON.parse(raw);
      } catch (_) {}
      if (!res.ok || !data || !data.ok) {
        return {
          ok: false,
          reason: `gas ${res.status} ${(data && data.error) || raw.slice(0, 200)}`,
        };
      }
      return { ok: true };
    }

    if (provider === "resend") {
      const res = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${env.MAIL_KEY}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          from: `${fromName} <${env.MAIL_FROM}>`,
          to: [to],
          subject,
          html,
        }),
        ...SIG(),
      });
      if (!res.ok) return { ok: false, reason: `resend ${res.status} ${await res.text()}` };
      return { ok: true };
    }

    // 默认 brevo
    const res = await fetch("https://api.brevo.com/v3/smtp/email", {
      method: "POST",
      headers: {
        "api-key": env.MAIL_KEY,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        sender: { name: fromName, email: env.MAIL_FROM },
        to: [{ email: to }],
        subject,
        htmlContent: html,
      }),
      ...SIG(),
    });
    if (!res.ok) return { ok: false, reason: `brevo ${res.status} ${await res.text()}` };
    return { ok: true };
  } catch (e) {
    return { ok: false, reason: String(e) };
  }
}

export function mailReady(env) {
  return ok(env);
}
