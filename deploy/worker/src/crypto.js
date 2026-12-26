// 密码哈希：PBKDF2-SHA256（WebCrypto，Workers 原生支持）
//
// 为什么不用「sha256(salt+pw)」：那玩意一秒能算几亿次，库被拖了就完了。
// PBKDF2 10 万次迭代，一次登录约 30ms，暴力破解成本高两个数量级。
//
// 存储格式（单列）：pbkdf2$<iterations>$<salt-base64>$<hash-base64>
// 好处：以后调参不用改表结构，老密码仍能验证，登录成功时顺便升级。

// Cloudflare Workers 的 PBKDF2 **上限就是 10 万次**，写 12 万会直接抛
// NotSupportedError（报错信息：iteration counts above 100000 are not supported）。
// 10 万次已经比「一遍 sha256」强几个数量级，够用。
const ITER = 100000;

function b64(buf) {
  const bytes = new Uint8Array(buf);
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}

function unb64(str) {
  const bin = atob(str);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function derive(password, salt, iter) {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(password),
    "PBKDF2",
    false,
    ["deriveBits"],
  );
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt, iterations: iter, hash: "SHA-256" },
    key,
    256,
  );
  return b64(bits);
}

export async function hashPassword(password) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const hash = await derive(password, salt, ITER);
  return `pbkdf2$${ITER}$${b64(salt)}$${hash}`;
}

export async function verifyPassword(password, stored) {
  try {
    const [scheme, iterStr, saltStr, hashStr] = String(stored).split("$");
    if (scheme !== "pbkdf2") return false;
    const iter = Number(iterStr) || ITER;
    const got = await derive(password, unb64(saltStr), iter);
    // 定长比较，避免时间侧信道
    if (got.length !== hashStr.length) return false;
    let diff = 0;
    for (let i = 0; i < got.length; i++) diff |= got.charCodeAt(i) ^ hashStr.charCodeAt(i);
    return diff === 0;
  } catch {
    return false;
  }
}

export function randomToken(bytes = 24) {
  const buf = crypto.getRandomValues(new Uint8Array(bytes));
  return [...buf].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** 简单邮箱校验：够用即可，不追求 RFC 完整性 */
export function validEmail(s) {
  const v = String(s || "").trim();
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v) && v.length <= 120;
}
