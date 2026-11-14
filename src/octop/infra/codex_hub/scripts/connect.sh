#!/bin/sh
# Octop Codex Hub: connect this machine's Codex CLI (macOS / Linux).
#
#   curl -fsSL <server>/api/codex/connect.sh | OCTOP_CODEX_SERVER=<server> OCTOP_CODEX_TOKEN=<token> sh
#
# Installs the Codex CLI if missing, signs in if needed, then keeps a
# connector running in this terminal. Re-run later with ~/.octop-codex/connect.sh
# Everything is wrapped in main() so `curl | sh` parses the whole script first.

main() {
  set -eu
  server="${OCTOP_CODEX_SERVER:-}"
  token="${OCTOP_CODEX_TOKEN:-}"
  [ -n "$server" ] && [ -n "$token" ] || die "OCTOP_CODEX_SERVER and OCTOP_CODEX_TOKEN are required"
  server="${server%/}"
  dir="${OCTOP_CODEX_HOME:-$HOME/.octop-codex}"
  mkdir -p "$dir"

  # 1. Codex CLI
  if ! command -v codex >/dev/null 2>&1; then
    if command -v npm >/dev/null 2>&1; then
      say "Installing Codex CLI: npm install -g @openai/codex"
      npm install -g @openai/codex </dev/null || sudo npm install -g @openai/codex </dev/null
    elif command -v brew >/dev/null 2>&1; then
      say "Installing Codex CLI: brew install --cask codex"
      brew install --cask codex </dev/null
    else
      die "Codex CLI not found. Install Node.js 18+ (https://nodejs.org), then run this command again."
    fi
    command -v codex >/dev/null 2>&1 || die "codex is installed but not on PATH; open a new terminal and run this command again."
  fi

  # 2. Sign in (ChatGPT account) if needed
  if ! codex login status >/dev/null 2>&1 </dev/null; then
    if [ "$(uname -s)" != "Darwin" ] && { [ -n "${SSH_CONNECTION:-}" ] || [ -z "${DISPLAY:-}${WAYLAND_DISPLAY:-}" ]; }; then
      say "Signing in to Codex (device code: open the link on any device)"
      codex login --device-auth </dev/tty
    else
      say "Signing in to Codex (a browser window will open)"
      codex login </dev/tty
    fi
  fi

  # 3. Python + websockets in a private venv
  py=""
  for cand in python3 python; do
    if command -v "$cand" >/dev/null 2>&1 &&
      "$cand" -c 'import sys; sys.exit(0 if sys.version_info >= (3, 10) else 1)' 2>/dev/null; then
      py="$cand"
      break
    fi
  done
  [ -n "$py" ] || die "Python 3.10+ not found. Install it (macOS: brew install python; Ubuntu: sudo apt install python3 python3-venv), then run again."
  if [ ! -x "$dir/venv/bin/python" ]; then
    say "Preparing connector environment in $dir"
    "$py" -m venv "$dir/venv" </dev/null ||
      die "python venv failed (Ubuntu/Debian: sudo apt install python3-venv), then run again."
  fi
  "$dir/venv/bin/python" -m pip install -q --disable-pip-version-check --upgrade websockets </dev/null

  # 4. Connector + launcher for next time
  curl -fsSL "$server/api/codex/connector.py" -o "$dir/octop_codex_connector.py"
  umask 077
  cat >"$dir/connect.sh" <<LAUNCHER
#!/bin/sh
exec "$dir/venv/bin/python" "$dir/octop_codex_connector.py" --server "$server" --token "$token" "\$@"
LAUNCHER
  chmod 700 "$dir/connect.sh"

  say "Connected machine stays online while this terminal is open. Next time run: $dir/connect.sh"
  exec "$dir/venv/bin/python" "$dir/octop_codex_connector.py" --server "$server" --token "$token" </dev/null
}

say() { printf '\033[1;36m==>\033[0m %s\n' "$*"; }
die() {
  printf '\033[1;31mxx\033[0m %s\n' "$*" >&2
  exit 1
}

main "$@"
