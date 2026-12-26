// 限速：按 key + 动作 + 固定窗口计数（D1）
//
// 为什么不用内存计数：Worker 是无状态的，同一个 IP 的请求可能落到不同 isolate，
// 内存计数既不准也不持久。D1 一次 insert-or-update 成本很低，够用。
//
// 原子性：先 INSERT OR IGNORE 保证行存在，再用条件 UPDATE（n < max）占额。
// 不先 SELECT——并发的两个请求里只有一个能把 n 加到 max，另一个 changes=0 直接拒。
//
// key 默认取出口 IP 的 HMAC（不落明文）；调用方也可以传自己的维度（如邮箱哈希），
// 传进来的 key 会原样落进 ip 列，所以调用方应先做哈希再传。
//
// 窗口：默认 1 小时。额度按动作分别设。

export async function rateLimit(env, request, kind, max, windowSec = 3600, key = null) {
  if (!env.DB) return { ok: true, left: max };

  const k = key || (await ipKey(env, request));
  const win = Math.floor(Date.now() / 1000 / windowSec);

  // 行不存在时先建（n=0），存在则忽略
  await env.DB.prepare(
    "INSERT OR IGNORE INTO rate_limit(ip, kind, win, n) VALUES(?,?,?,0)",
  )
    .bind(k, kind, win)
    .run();

  // 原子占额：只有 n < max 时这一条 UPDATE 才会改动行
  const upd = await env.DB.prepare(
    "UPDATE rate_limit SET n = n + 1 WHERE ip = ? AND kind = ? AND win = ? AND n < ?",
  )
    .bind(k, kind, win, max)
    .run();

  if (!upd.meta.changes) {
    return { ok: false, left: 0, retryAfter: windowSec };
  }

  // 不同操作的窗口长度不同，小时窗口不能顺带删掉当天的读图计数。
  await env.DB.prepare("DELETE FROM rate_limit WHERE kind = ? AND win < ?")
    .bind(kind, win - 2)
    .run()
    .catch(() => {});

  // 占额成功后回读精确余额（此时 n 已稳定）
  const row = await env.DB.prepare(
    "SELECT n FROM rate_limit WHERE ip = ? AND kind = ? AND win = ?",
  )
    .bind(k, kind, win)
    .first();
  const n = row ? row.n : max;
  return { ok: true, left: Math.max(0, max - n) };
}

export function clientIp(request) {
  return request.headers.get("cf-connecting-ip") || "unknown";
}

/** 出口 IP 不落明文：HMAC-SHA256 前 12 字节做键。盐 env.IP_SALT，没设用内置常量。 */
export async function ipKey(env, request) {
  if (!request) return "-";
  const ip = clientIp(request);
  const salt = (env && env.IP_SALT) || "banju-ip-salt-2026";
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(salt),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(ip));
  return "ip_" + [...new Uint8Array(sig)].slice(0, 12).map((b) => b.toString(16).padStart(2, "0")).join("");
}
