#!/data/user/0/ai.antigem/files/usr/bin/bash
# OrbitBox Fast — one-shot installer (creator-style flow).
# Run once:  bash ~/projects/chunks/orbitbox-addon/scripts/install.sh
# Then copy the printed JSON link into Nuvio -> Settings -> Plugins.
#
# Env overrides:
#   ORBITBOX_DIR     addon folder      (default ~/projects/chunks/orbitbox-addon)
#   ORBITBOX_PORT    server port       (default 8080)
#   DISABLE_TUNNEL=1 skip the cloudflared HTTPS tunnel
set -euo pipefail

ADDON_DIR="${ORBITBOX_DIR:-$HOME/projects/chunks/orbitbox-addon}"
PORT="${ORBITBOX_PORT:-8080}"
# GitHub repo this installer is served from (used to clone when the folder is missing).
REPO="${ORBITBOX_REPO:-timeparad0x/orbitbox-addon}"
export ORBITBOX_DIR="$ADDON_DIR" ORBITBOX_PORT="$PORT"

echo "[*] OrbitBox Fast installer"

if ! command -v node >/dev/null 2>&1; then
  echo "[!] node not found in PATH — install it first (pkg install node)" >&2
  exit 1
fi
if [ ! -f "$ADDON_DIR/scripts/serve.js" ]; then
  # Fresh machine (e.g. curl | bash from GitHub): clone the repo first.
  if command -v git >/dev/null 2>&1; then
    echo "[*] Addon folder not found — cloning github.com/$REPO ..."
    rm -rf "$ADDON_DIR"
    git clone --depth 1 "https://github.com/$REPO.git" "$ADDON_DIR" || {
      echo "[!] git clone failed — check ORBITBOX_REPO (currently $REPO)" >&2
      exit 1
    }
  else
    echo "[!] serve.js missing and git not installed — cannot fetch the addon" >&2
    exit 1
  fi
fi
chmod +x "$ADDON_DIR/scripts/orbitbox.sh" "$ADDON_DIR/scripts/serve.js" 2>/dev/null || true

# 1. Install the `orbitbox` management command.
BIN_DIR=""
for cand in "${PREFIX:-/data/user/0/ai.antigem/files/usr}/bin" "$HOME/.local/bin"; do
  if [ -d "$cand" ] && [ -w "$cand" ]; then BIN_DIR="$cand"; break; fi
done
if [ -z "$BIN_DIR" ]; then
  mkdir -p "$HOME/.local/bin" && BIN_DIR="$HOME/.local/bin"
fi

# Detect bash and normalize script shebangs (repo ships AntiGem paths; other
# environments such as plain Termux need their own absolute bash path).
BASH_PATH="$(command -v bash 2>/dev/null || echo /usr/bin/env bash)"
sed -i "1s|^#!.*|#!$BASH_PATH|" "$ADDON_DIR/scripts/orbitbox.sh" "$ADDON_DIR/scripts/install.sh" 2>/dev/null || true

cat > "$BIN_DIR/orbitbox" <<EOF
#!$BASH_PATH
exec "$ADDON_DIR/scripts/orbitbox.sh" "\$@"
EOF
chmod +x "$BIN_DIR/orbitbox"
echo "[OK] Installed 'orbitbox' command -> $BIN_DIR/orbitbox"

# 2. Auto-start the server when an interactive shell opens (idempotent, both zsh and bash).
AUTOSTART_BLOCK="# orbitbox-addon autostart (disable: touch $ADDON_DIR/.no-autostart)
if [ -z \"\${ORBITBOX_AUTOSTARTED:-}\" ] && [ -x \"$ADDON_DIR/scripts/orbitbox.sh\" ] && [ ! -f \"$ADDON_DIR/.no-autostart\" ]; then
  case \"\$-\" in
    *i*) export ORBITBOX_AUTOSTARTED=1; (\"$ADDON_DIR/scripts/orbitbox.sh\" start >/dev/null 2>&1 &) ;;
  esac
fi"
for rc in "$HOME/.zshrc" "$HOME/.bashrc"; do
  if [ -f "$rc" ] && ! grep -q '# orbitbox-addon autostart' "$rc" 2>/dev/null; then
    printf '\n%s\n' "$AUTOSTART_BLOCK" >> "$rc"
    echo "[OK] Auto-start added to $rc"
  fi
done

# 3. Start server (+ optional cloudflared tunnel) and print the links.
bash "$ADDON_DIR/scripts/orbitbox.sh" start

echo ""
echo "[TIP] Later, manage it with: orbitbox start|stop|restart|status|url|logs"
echo "[TIP] To install the same way as the creator (curl | bash), push this folder"
echo "      to GitHub and serve install.sh from the raw URL."