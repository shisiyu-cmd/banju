-- 半句 · 后端数据表（Cloudflare D1）
--
-- 只存「谁、什么套餐、每天多少次、今天用了几次」。
-- 不存对话内容、不存 API Key；IP 只以 HMAC-SHA256(IP, IP_SALT) 前 12 字节的
-- 键形式入库（rate_limit.ip 列），还原不出明文。

CREATE TABLE IF NOT EXISTS users (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  name        TEXT NOT NULL,
  token       TEXT NOT NULL UNIQUE,          -- 账号码，发给客户的那串
  plan        TEXT NOT NULL DEFAULT 'trial',
  quota_daily INTEGER NOT NULL DEFAULT 50,   -- 每天可用次数
  expires_at  INTEGER NOT NULL DEFAULT 0,    -- unix 秒，0 = 不过期
  disabled    INTEGER NOT NULL DEFAULT 0,
  created_at  INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_users_token ON users(token);

-- 有账号的用量
CREATE TABLE IF NOT EXISTS usage_user (
  day     TEXT NOT NULL,
  user_id INTEGER NOT NULL,
  n       INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, user_id)
);

-- 没账号（游客）的用量，按设备
CREATE TABLE IF NOT EXISTS usage (
  day    TEXT NOT NULL,
  device TEXT NOT NULL,
  n      INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, device)
);


-- 登录账号（邮箱 + 密码）
CREATE TABLE IF NOT EXISTS accounts (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  email        TEXT NOT NULL UNIQUE,
  pw           TEXT NOT NULL,              -- pbkdf2
  verified     INTEGER NOT NULL DEFAULT 0, -- 邮箱验证过没有
  disabled     INTEGER NOT NULL DEFAULT 0,
  failed       INTEGER NOT NULL DEFAULT 0, -- 连续密码错误次数
  locked_until INTEGER NOT NULL DEFAULT 0, -- 锁定到什么时候（unix 秒）
  user_id      INTEGER,                    -- 对应 users.id（额度记录）
  created_at   INTEGER NOT NULL,
  last_login   INTEGER NOT NULL DEFAULT 0
);

-- 登录会话
CREATE TABLE IF NOT EXISTS sessions (
  token      TEXT PRIMARY KEY,
  account_id INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

-- 邮件里的令牌：验证邮箱 / 重置密码
CREATE TABLE IF NOT EXISTS email_tokens (
  token      TEXT PRIMARY KEY,
  email      TEXT NOT NULL,
  kind       TEXT NOT NULL,   -- verify | reset
  expires_at INTEGER NOT NULL,
  used       INTEGER NOT NULL DEFAULT 0
);


-- 限速：IP + 动作 + 固定窗口
CREATE TABLE IF NOT EXISTS rate_limit (
  ip   TEXT NOT NULL,
  kind TEXT NOT NULL,
  win  INTEGER NOT NULL,
  n    INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (ip, kind, win)
);

CREATE INDEX IF NOT EXISTS idx_rate_win ON rate_limit(win);

-- 错误日志（只存路径和错误信息，不存请求体）
CREATE TABLE IF NOT EXISTS errors (
  id      INTEGER PRIMARY KEY AUTOINCREMENT,
  ts      INTEGER NOT NULL,
  path    TEXT,
  message TEXT,
  detail  TEXT,
  ip      TEXT
);

CREATE INDEX IF NOT EXISTS idx_errors_ts ON errors(ts DESC);


-- 注册前的邮箱验证码（一次性）
CREATE TABLE IF NOT EXISTS signup_codes (
  email      TEXT PRIMARY KEY,
  code_hash  TEXT NOT NULL,
  expires    INTEGER NOT NULL,      -- 验证码过期时间
  tries      INTEGER NOT NULL DEFAULT 0,
  sent_at    INTEGER NOT NULL,
  ticket     TEXT,                  -- 验证通过后发的一次性凭证
  ticket_exp INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_signup_codes_exp ON signup_codes(expires);


-- 充值订单：用户下单 → 扫码付款 → 后台点「已收款」→ 自动开通
CREATE TABLE IF NOT EXISTS orders (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  order_no   TEXT NOT NULL UNIQUE,
  account_id INTEGER NOT NULL,
  user_id    INTEGER NOT NULL,
  plan       TEXT NOT NULL,                 -- month | quarter | year
  amount     REAL NOT NULL DEFAULT 0,       -- 元
  status     TEXT NOT NULL DEFAULT 'pending', -- pending | paid | cancelled
  channel    TEXT NOT NULL DEFAULT 'manual',
  note       TEXT,
  created_at INTEGER NOT NULL,
  paid_at    INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_orders_acc ON orders(account_id, id DESC);
CREATE INDEX IF NOT EXISTS idx_orders_status ON orders(status, id DESC);

-- 兑换码（卡密）：后台批量生成，用户输入即开通
CREATE TABLE IF NOT EXISTS redeem_codes (
  code       TEXT PRIMARY KEY,              -- BANJU-XXXX-XXXX-XXXX
  plan       TEXT NOT NULL,
  days       INTEGER NOT NULL,
  quota_daily INTEGER NOT NULL,
  note       TEXT,
  used_by    INTEGER NOT NULL DEFAULT 0,    -- users.id，0 = 没用过
  used_at    INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_codes_used ON redeem_codes(used_by);
