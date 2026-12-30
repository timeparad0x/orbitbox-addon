#!/data/user/0/ai.antigem/files/usr/bin/bash
# OrbitBox Fast — addon server manager (start|stop|restart|status|url|logs)
set -u

ADDON_DIR="${ORBITBOX_DIR:-$HOME/projects/chunks/orbitbox-addon}"
PORT="${ORBITBOX_PORT:-8080}"
NODE_BIN="$(command -v node 2>/dev/null || echo /data/user/0/ai.antigem/files/usr/bin/node)"
SERVER_PID_FILE="$ADDON_DIR/.server.pid"
TUNNEL_PID_FILE="$ADDON_DIR/.tunnel.pid"
SERVER_LOG="$ADDON_DIR/.server.log"
TUNNEL_LOG="$ADDON_DIR/.tunnel.log"

pid_alive() {
  local f="$1"
  [ -f "$f" ] || return 1
  local pid
  pid="$(tr -d ' \r\n' < "$f" 2>/dev/null || true)"
  [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null
}

kill_pid_file() {
  local f="$1"
  [ -f "$f" ] || return 0
  local pid
  pid="$(tr -d ' \r\n' < "$f" 2>/dev/null || true)"
  if [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null; then
    kill "$pid" 2>/dev/null || true
    sleep 0.3
    kill -9 "$pid" 2>/dev/null || true
  fi
  rm -f "$f"
}

server_healthy() {
  curl -fsS -m 3 "http://127.0.0.1:$PORT/manifest.json" >/dev/null 2>&1
}

tunnel_url() {
  grep -o 'https://[a-zA-Z0-9-]*\.trycloudflare\.com' "$TUNNEL_LOG" 2>/dev/null | tail -1 || true
}

start_server() {
  termux-wake-lock </dev/null >/dev/null 2>&1 || true
  if pid_alive "$SERVER_PID_FILE" && server_healthy; then
    echo "[OK] Server already running (pid $(tr -d ' \r\n' < "$SERVER_PID_FILE"))"
    return 0
  fi
  kill_pid_file "$SERVER_PID_FILE"
  echo "[*] Starting addon server on 127.0.0.1:$PORT ..."
  nohup "$NODE_BIN" "$ADDON_DIR/scripts/serve.js" "$PORT" >> "$SERVER_LOG" 2>&1 &
  echo $! > "$SERVER_PID_FILE"
  local i
  for i in 1 2 3 4 5 6 7 8 9 10; do
    server_healthy && { echo "[OK] Server healthy."; return 0; }
    sleep 0.5
  done
  echo "[!] Server did not become healthy — see $SERVER_LOG"
  return 1
}

start_tunnel() {
  if [ "${DISABLE_TUNNEL:-0}" = "1" ]; then
    echo "[i] Tunnel disabled (DISABLE_TUNNEL=1) — local URL only."
    return 0
  fi
  if ! command -v cloudflared >/dev/null 2>&1; then
    echo "[i] cloudflared not installed — local URL only."
    return 0
  fi
  if pid_alive "$TUNNEL_PID_FILE"; then
    echo "[OK] Tunnel already running (pid $(tr -d ' \r\n' < "$TUNNEL_PID_FILE"))"
    return 0
  fi
  kill_pid_file "$TUNNEL_PID_FILE"
  echo "[*] Starting Cloudflare quick tunnel ..."
  : > "$TUNNEL_LOG"
  nohup cloudflared tunnel --url "http://127.0.0.1:$PORT" >> "$TUNNEL_LOG" 2>&1 &
  echo $! > "$TUNNEL_PID_FILE"
  local i url=""
  for i in $(seq 1 60); do
    url="$(tunnel_url)"
    [ -n "$url" ] && break
    sleep 0.5
  done
  if [ -n "$url" ]; then
    echo "[OK] Tunnel up: $url"
  else
    echo "[!] Tunnel URL not ready yet — run 'orbitbox url' in a few seconds (or 'orbitbox logs')"
  fi
}

show_summary() {
  local turl
  turl="$(tunnel_url)"
  echo ""
  echo "============================================================"
  echo " [OK] OrbitBox Fast"
  echo "------------------------------------------------------------"
  echo " Copy this link into Nuvio -> Settings -> Plugins:"
  echo ""
  echo "   http://127.0.0.1:$PORT/manifest.json"
  if [ -n "$turl" ]; then
    echo ""
    echo " HTTPS alternative (works on other devices too):"
    echo ""
    echo "   $turl/manifest.json"
  fi
  echo "------------------------------------------------------------"
  echo " Commands: orbitbox start|stop|restart|status|url|logs"
  echo " Auto-start: enabled (disable: touch $ADDON_DIR/.no-autostart)"
  echo "============================================================"
}

case "${1:-start}" in
  start)
    start_server && start_tunnel
    show_summary
    ;;
  stop)
    kill_pid_file "$SERVER_PID_FILE"
    kill_pid_file "$TUNNEL_PID_FILE"
    echo "[OK] OrbitBox stopped (server + tunnel)"
    ;;
  restart)
    kill_pid_file "$SERVER_PID_FILE"
    kill_pid_file "$TUNNEL_PID_FILE"
    sleep 0.5
    start_server && start_tunnel
    show_summary
    ;;
  status)
    pid_alive "$SERVER_PID_FILE" && server_healthy \
      && echo "[OK] server running (pid $(tr -d ' \r\n' < "$SERVER_PID_FILE"))" \
      || echo "[X] server NOT running"
    if pid_alive "$TUNNEL_PID_FILE"; then
      echo "[OK] tunnel running (pid $(tr -d ' \r\n' < "$TUNNEL_PID_FILE"))"
    else
      echo "[X] tunnel not running"
    fi
    ;;
  url)
    echo "http://127.0.0.1:$PORT/manifest.json"
    local_turl="$(tunnel_url)"
    [ -n "$local_turl" ] && echo "$local_turl/manifest.json"
    ;;
  logs)
    echo "=== server log ==="
    tail -n 20 "$SERVER_LOG" 2>/dev/null || echo "(empty)"
    if [ -s "$TUNNEL_LOG" ]; then
      echo "=== tunnel log ==="
      tail -n 20 "$TUNNEL_LOG"
    fi
    ;;
  *)
    echo "Usage: orbitbox [start|stop|restart|status|url|logs]"
    exit 1
    ;;
esac