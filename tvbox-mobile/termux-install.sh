#!/data/data/com.termux/files/usr/bin/bash
# TVBox Spider · 手机版一键安装（Android + Termux）
# 用法：在 Termux 里执行：
#   bash termux-install.sh
# 或先下载再执行：
#   curl -fsSL <本文件地址> -o termux-install.sh && bash termux-install.sh
#
# 原理：原项目本身就是纯 Python 服务（Python 标准库 HTTP 服务 + requests
# 等依赖），不需要 Docker。Termux 提供 Android 上的 Python 环境，
# 直接跑 app/main.py，监听 0.0.0.0:8901，局域网里的电视 / TVBox
# 客户端就能访问订阅链接。
set -e
export DEBIAN_FRONTEND=noninteractive

echo "== 1/5 检查 Termux 环境 =="
if [ -z "$PREFIX" ] || [ ! -d "$PREFIX/bin" ]; then
  echo "错误：请在 Android 手机的 Termux App 里运行本脚本，不要在电脑上运行。"
  echo "Termux 下载：F-Droid（推荐）或 GitHub Releases，安装后先跑一次 termux-setup-storage。"
  exit 1
fi

echo "== 2/5 安装系统依赖 =="
pkg update -y
pkg install -y python git termux-api 2>/dev/null || pkg install -y python git
# lxml / cryptography 在 Termux 下用系统包更稳，避免 pip 编译
pkg install -y libxml2 libxslt libffi openssl 2>/dev/null || true

echo "== 3/5 获取 / 更新 tvbox-spider =="
cd "$HOME"
if [ -d "$HOME/tvbox-spider/.git" ]; then
  cd "$HOME/tvbox-spider" && git pull --ff-only || true
else
  git clone --depth 1 https://github.com/joelee7928/tvbox-spider.git "$HOME/tvbox-spider"
  cd "$HOME/tvbox-spider"
fi

echo "== 4/5 安装 Python 依赖 =="
pip install --upgrade pip
pip install -r requirements.txt

echo "== 5/5 生成手机版配置与启动命令 =="
mkdir -p "$HOME/tvbox-data" "$HOME/.termux/boot" "$HOME/bin"

# 局域网 IP（取 wlan0 / 第一个非回环地址）
LAN_IP="$(ip -4 addr show wlan0 2>/dev/null | awk '/inet /{print $2}' | cut -d/ -f1 | head -n1)"
[ -z "$LAN_IP" ] && LAN_IP="$(ip -4 addr 2>/dev/null | awk '/inet / && $NF !~ /lo/{print $2}' | cut -d/ -f1 | grep -v '^127\.' | head -n1)"
[ -z "$LAN_IP" ] && LAN_IP="127.0.0.1"

# .env：只在不存在时生成，不覆盖已有密码
if [ ! -f "$HOME/tvbox-spider/.env" ]; then
  PASS="$(head -c 12 /dev/urandom | od -An -tx1 | tr -d ' \n' | head -c 12)"
  cat > "$HOME/tvbox-spider/.env" <<EOF
LAN_HOST=$LAN_IP
ADMIN_PASSWORD=$PASS
PORT=8901
EOF
  echo "已生成初始管理密码（请记好，首次登录后在管理台改掉）：$PASS"
else
  echo "已存在 .env，不覆盖已有密码。"
fi

# 启动 / 管理命令：tvbox start|stop|status|restart|logs|open
cat > "$HOME/bin/tvbox" <<'EOS'
#!/data/data/com.termux/files/usr/bin/bash
# tvbox — 手机版 TVBox Spider 管理命令
APP="$HOME/tvbox-spider"
DATA="$HOME/tvbox-data"
PIDFILE="$DATA/server.pid"
LOG="$DATA/server.log"
export DATA_DIR="$DATA"
export PORT="${PORT:-8901}"
cd "$APP" || exit 1
# 从 .env 读 LAN_HOST（有则用，没有则自动取 wlan0）
if [ -f "$APP/.env" ]; then
  set -a; . "$APP/.env" 2>/dev/null; set +a
fi
if [ -z "$LAN_HOST" ] || [ "$LAN_HOST" = "127.0.0.1" ]; then
  IP="$(ip -4 addr show wlan0 2>/dev/null | awk '/inet /{print $2}' | cut -d/ -f1 | head -n1)"
  [ -n "$IP" ] && export LAN_HOST="$IP"
fi
export LAN_HOST="${LAN_HOST:-127.0.0.1}"
case "${1:-status}" in
  start)
    if [ -f "$PIDFILE" ] && kill -0 "$(cat "$PIDFILE")" 2>/dev/null; then
      echo "已在运行：http://$LAN_HOST:$PORT（PID $(cat "$PIDFILE")）"
      exit 0
    fi
    mkdir -p "$DATA"
    nohup python -u app/main.py >> "$LOG" 2>&1 &
    echo $! > "$PIDFILE"
    sleep 3
    if curl -fsS "http://127.0.0.1:$PORT/health" >/dev/null 2>&1; then
      echo "启动成功：http://$LAN_HOST:$PORT"
      echo "订阅示例：http://$LAN_HOST:$PORT/clean.json"
      echo "日志：tail -f $LOG"
    else
      echo "启动失败，看日志：tail -50 $LOG"
      exit 1
    fi
    ;;
  stop)
    [ -f "$PIDFILE" ] && kill "$(cat "$PIDFILE")" 2>/dev/null || true
    pkill -f "app/main.py" 2>/dev/null || true
    rm -f "$PIDFILE"
    echo "已停止"
    ;;
  restart) "$0" stop; sleep 1; "$0" start ;;
  status)
    if [ -f "$PIDFILE" ] && kill -0 "$(cat "$PIDFILE")" 2>/dev/null; then
      echo "运行中：http://$LAN_HOST:$PORT（PID $(cat "$PIDFILE")）"
      curl -fsS "http://127.0.0.1:$PORT/health" | head -c 300; echo
    else
      echo "未运行。执行 tvbox start 启动。"
    fi
    ;;
  logs) tail -f "$LOG" ;;
  open)
    termux-open-url "http://$LAN_HOST:$PORT" 2>/dev/null || echo "打开 http://$LAN_HOST:$PORT"
    ;;
  *) echo "用法：tvbox {start|stop|restart|status|logs|open}" ;;
esac
EOS
chmod +x "$HOME/bin/tvbox"

# 开机自启（需安装 Termux:Boot，首次开机后才会生效）
cp "$HOME/tvbox-spider/../tvbox-mobile/boot/tvbox-boot.sh" "$HOME/.termux/boot/tvbox.sh" 2>/dev/null || cat > "$HOME/.termux/boot/tvbox.sh" <<'EOS'
#!/data/data/com.termux/files/usr/bin/bash
sleep 5
$HOME/bin/tvbox start
EOS
chmod +x "$HOME/.termux/boot/tvbox.sh"

echo ""
echo "安装完成。接下来："
echo "  1) 启动服务：tvbox start"
echo "  2) 手机浏览器打开管理台：http://$LAN_IP:8901"
echo "     （同一 Wi-Fi 下的电视 / TVBox 用这个地址填订阅）"
echo "  3) 订阅示例：http://$LAN_IP:8901/clean.json"
echo "  4) 停止：tvbox stop；状态：tvbox status；日志：tvbox logs"
echo ""
echo "注意："
echo "  - 手机不要开省电限制 Termux 后台，否则服务会被系统杀掉；"
echo "    建议在系统设置里把 Termux 设为「不受电池优化限制」，并在通知栏保持 Termux 前台运行。"
echo "  - 想开机自启，另装 Termux:Boot（与 Termux 同渠道下载）。"
echo "  - iPhone 不能这样跑 Python 服务，这个手机版只针对 Android。"
