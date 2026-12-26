-- 设备用量：一天一行，用来给免费额度兜底。
-- 为什么按设备而不是按 IP：手机换基站就换 IP，按 IP 限流会把同一个人反复拦下；
-- 设备 id 是客户端首次运行生成的随机值（mrw_device_id），清缓存才会换。
CREATE TABLE IF NOT EXISTS usage (
  device TEXT NOT NULL,
  day    TEXT NOT NULL,
  n      INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (device, day)
);

CREATE INDEX IF NOT EXISTS idx_usage_day ON usage (day);

-- 出口 IP 用量：一天一行，是设备额度上面再叠的一层硬顶。
-- 设备 id 是客户端生成的随机值，脚本可以换 100 个 device 继续打；
-- 出口 IP 换不了那么快 —— 这层不设验证码续命，到了就是到了。
-- 隐私：ip 列存的不是明文，是 HMAC-SHA256(IP, IP_SALT) 前 12 字节的十六进制，
-- 只够做「同一个来源」的对比，还原不出 IP。
CREATE TABLE IF NOT EXISTS usage_ip (
  ip  TEXT NOT NULL,
  day TEXT NOT NULL,
  n   INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (ip, day)
);

CREATE INDEX IF NOT EXISTS idx_usage_ip_day ON usage_ip (day);


-- ── 知识库正文解耦表（从 Worker 3MB 代码包迁入 5GB D1，彻底解除容量上限） ────────
CREATE TABLE IF NOT EXISTS kb_entries (
  id            TEXT PRIMARY KEY,
  text          TEXT NOT NULL,
  primary_stage TEXT NOT NULL DEFAULT 'online',
  stages        TEXT NOT NULL DEFAULT '["online"]',
  scene         TEXT NOT NULL DEFAULT 'online',
  src           TEXT NOT NULL DEFAULT 'corpus'
);
CREATE INDEX IF NOT EXISTS idx_kb_primary ON kb_entries (primary_stage);

CREATE TABLE IF NOT EXISTS pb_rules (
  id        TEXT PRIMARY KEY,
  when_txt  TEXT NOT NULL,
  do_txt    TEXT NOT NULL,
  skeletons TEXT NOT NULL DEFAULT '[]',
  stage     TEXT NOT NULL DEFAULT 'online',
  avoid     TEXT NOT NULL DEFAULT '',
  src       TEXT NOT NULL DEFAULT 'mikey'
);
CREATE INDEX IF NOT EXISTS idx_pb_stage ON pb_rules (stage);

CREATE TABLE IF NOT EXISTS pair_items (
  id     TEXT PRIMARY KEY,
  her    TEXT NOT NULL,
  reply  TEXT NOT NULL,
  tactic TEXT NOT NULL DEFAULT '',
  angle  TEXT NOT NULL DEFAULT '推拉调侃',
  stage  TEXT NOT NULL DEFAULT 'online',
  src    TEXT NOT NULL DEFAULT 'mikey'
);
CREATE INDEX IF NOT EXISTS idx_pair_stage ON pair_items (stage);


-- ── 第 4 层知识资产：完整多轮实战战役棋谱（喂给问教练 /api/ask 与下两步预案） ────
CREATE TABLE IF NOT EXISTS case_playbooks (
  id            TEXT PRIMARY KEY,
  title         TEXT NOT NULL,
  stage         TEXT NOT NULL DEFAULT 'online',
  opening_state TEXT NOT NULL DEFAULT '',
  turns         TEXT NOT NULL DEFAULT '[]',
  turning_point TEXT NOT NULL DEFAULT '',
  takeaway      TEXT NOT NULL DEFAULT '',
  src           TEXT NOT NULL DEFAULT 'mikey'
);
CREATE INDEX IF NOT EXISTS idx_case_stage ON case_playbooks (stage);
