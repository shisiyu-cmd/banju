#!/usr/bin/env bash
# 半句 · 一键部署到 Ubuntu 22.04 / 24.04（Debian 12 亦可）
#
# 前提：
#   1) 代码已经放在 /opt/banju（rsync / git clone 都行）
#   2) 前端已经构建过：web/dist 存在（npm run build + python tools/pack_fonts.py）
#   3) 域名 A 记录已经指向这台机器
#
# 用法：
#   sudo bash deploy/install.sh 你的域名 你的邮箱
#
# 做的事：装依赖 → 建虚拟环境 → 建系统用户 → systemd → nginx → 证书。
# 重复跑是安全的（每一步都可重入）。

set -euo pipefail

DOMAIN="${1:-}"
EMAIL="${2:-}"
APP_DIR="${APP_DIR:-/opt/banju}"
SERVICE="banju"
PORT="${PORT:-8770}"

if [[ -z "$DOMAIN" ]]; then
  echo "用法: sudo bash deploy/install.sh <域名> <邮箱>" >&2
  exit 2
fi
if [[ $EUID -ne 0 ]]; then
  echo "要用 root 跑：sudo bash deploy/install.sh $DOMAIN" >&2
  exit 2
fi

say() { printf '\n\033[1;36m==> %s\033[0m\n' "$*"; }

say "1/7 安装系统依赖"
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq python3 python3-venv python3-pip nginx certbot python3-certbot-nginx rsync curl

say "2/7 检查前端产物"
if [[ ! -f "$APP_DIR/web/dist/index.html" ]]; then
  echo "缺少 $APP_DIR/web/dist/index.html：先在本机构建并同步上去" >&2
  echo "  cd web && npm run build && cd .. && python tools/pack_fonts.py" >&2
  exit 3
fi

say "3/7 建系统用户 + 虚拟环境"
if ! id -u "$SERVICE" >/dev/null 2>&1; then
  useradd --system --home "$APP_DIR" --shell /usr/sbin/nologin "$SERVICE"
fi
mkdir -p "$APP_DIR/data"
if [[ ! -x "$APP_DIR/.venv/bin/python" ]]; then
  python3 -m venv "$APP_DIR/.venv"
fi
"$APP_DIR/.venv/bin/pip" install -q --upgrade pip
if [[ -f "$APP_DIR/requirements.txt" ]]; then
  # 可选依赖（faiss / numpy）装了更好，装不上也别拦着：服务端会退回稀疏检索
  "$APP_DIR/.venv/bin/pip" install -q -r "$APP_DIR/requirements.txt" || \
    echo "  ! requirements.txt 有包装不上，继续（检索会退回 sparse）"
fi

say "4/7 环境变量"
if [[ ! -f /etc/banju.env ]]; then
  cat > /etc/banju.env <<EOF
# 只监听本机，外面由 nginx 进来
MRW_HOST=127.0.0.1
MRW_PORT=$PORT
# 访客模式：不登录也能用（每个 IP 每天 DAILY_FREE 次）
MRW_GUEST=1
# 躲在 nginx 后面，才认 X-Forwarded-For。直连时这个头是调用方自己写的。
MRW_TRUST_PROXY=1
MRW_DAILY_FREE=20
MRW_RATE_LIMIT=30
MRW_RATE_WINDOW=60
EOF
  echo "  已写 /etc/banju.env"
else
  echo "  /etc/banju.env 已存在，保持不动"
fi

say "5/7 systemd"
install -m 0644 "$APP_DIR/deploy/mrw.service" "/etc/systemd/system/$SERVICE.service"
systemctl daemon-reload
systemctl enable "$SERVICE" >/dev/null
systemctl restart "$SERVICE"
sleep 2
if ! curl -fsS "http://127.0.0.1:$PORT/api/health" >/dev/null; then
  echo "  服务没起来，看日志：journalctl -u $SERVICE -n 50 --no-pager" >&2
  exit 4
fi
echo "  本机 /api/health 正常"

say "6/7 nginx"
sed "s/banju\.example\.com/$DOMAIN/g" "$APP_DIR/deploy/nginx-banju.conf" \
  > "/etc/nginx/sites-available/$SERVICE"
ln -sf "/etc/nginx/sites-available/$SERVICE" "/etc/nginx/sites-enabled/$SERVICE"
rm -f /etc/nginx/sites-enabled/default
mkdir -p /var/www/html
nginx -t
systemctl reload nginx
chown -R "$SERVICE:$SERVICE" "$APP_DIR/data"

say "7/7 证书"
if [[ -n "$EMAIL" ]]; then
  certbot --nginx -d "$DOMAIN" --non-interactive --agree-tos -m "$EMAIL" --redirect || \
    echo "  ! certbot 失败（DNS 没生效？）。先跑 http，稍后再执行：certbot --nginx -d $DOMAIN"
else
  echo "  没给邮箱，跳过证书。手动执行：certbot --nginx -d $DOMAIN"
fi

echo
echo "完成。"
echo "  页面     https://$DOMAIN/     （或 http://$DOMAIN/）"
echo "  健康检查 https://$DOMAIN/api/health"
echo "  日志     journalctl -u $SERVICE -f"
echo
echo "第一次用之前，把模型 Key 写进 $APP_DIR/data/runtime/providers.json，"
echo "或者设 DEEPSEEK_API_KEY 到 /etc/banju.env，然后 systemctl restart $SERVICE。"
