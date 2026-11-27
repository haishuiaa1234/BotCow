#!/bin/sh
# Workspace Codex Mirror: connect this machine's Codex CLI (macOS / Linux).
#
#   curl -fsSL <server>/api/codex/connect.sh | OCTOP_CODEX_SERVER=<server> OCTOP_CODEX_TOKEN=<token> sh
#
# Installs the Codex CLI if missing, signs in if needed, then runs the
# connector as a background service (macOS: launchd LaunchAgent, Linux:
# systemd --user unit) that starts at login and restarts on failure.
# Afterwards: ~/.octop-codex/restart.sh / stop.sh / connector.log
# Everything is wrapped in main() so `curl | sh` parses the whole script first.

main() {
  set -eu
  server="${OCTOP_CODEX_SERVER:-}"
  token="${OCTOP_CODEX_TOKEN:-}"
  code="${OCTOP_CODEX_ENROLLMENT:-}"
  server="${server%/}"
  [ -n "$server" ] && { [ -n "$token" ] || [ -n "$code" ]; } ||
    die "Workspace server and an enrollment code or connector token are required."
  if [ -z "$token" ]; then
    case "$server" in
      https://*|http://localhost|http://localhost:[0-9]*|http://127.0.0.1|http://127.0.0.1:[0-9]*|http://\[::1\]|http://\[::1\]:[0-9]*) ;;
      *) die "Workspace enrollment requires HTTPS or a localhost server." ;;
    esac
    case "$code" in
      cxe_*) ;;
      *) die "Invalid Workspace enrollment code." ;;
    esac
    case "$code" in *[!a-zA-Z0-9_-]*) die "Invalid Workspace enrollment code." ;; esac
    [ "${#code}" -eq 47 ] || die "Invalid Workspace enrollment code."
  fi
  dir="${OCTOP_CODEX_HOME:-$HOME/.octop-codex}"
  if [ -z "$token" ] && [ -f "$dir/connector.json" ]; then
    printf '%s' 'Replace the existing Workspace Codex connection on this computer? [y/N] '
    IFS= read -r choice </dev/tty || die "Workspace Codex setup cancelled."
    case "$choice" in [yY]|[yY][eE][sS]) ;; *) die "Workspace Codex setup cancelled." ;; esac
  fi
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
  elif command -v npm >/dev/null 2>&1 && npm ls -g @openai/codex --depth=0 >/dev/null 2>&1 </dev/null; then
    # Keep an npm-installed CLI current: an old one cannot open threads
    # written by the Codex desktop app ("paginated_threads is not supported yet").
    current=$(codex --version 2>/dev/null </dev/null | grep -Eo '[0-9]+\.[0-9]+\.[0-9]+' | head -n 1 || true)
    latest=$(npm view @openai/codex version 2>/dev/null </dev/null | grep -Eo '[0-9]+\.[0-9]+\.[0-9]+' | head -n 1 || true)
    if [ -n "$current" ] && [ -n "$latest" ] && version_lt "$current" "$latest"; then
      say "Updating Codex CLI $current -> $latest"
      npm install -g @openai/codex@latest </dev/null ||
        say "Could not update Codex CLI (try: sudo npm install -g @openai/codex@latest); continuing with $current."
    fi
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

  # 4. Background service. The token lives in connector.json (mode 600),
  #    never on the process command line.
  py="$dir/venv/bin/python"
  script="$dir/octop_codex_connector.py"
  config="$dir/connector.json"
  log="$dir/connector.log"
  label="com.octop.codex-connector"
  unit="octop-codex.service"
  if [ -z "$token" ]; then
    token=$(printf '{"code":"%s"}' "$code" |
      curl -fsS --max-time 15 --header 'Content-Type: application/json' --data-binary @- \
        "$server/api/codex/enrollments/redeem" |
      "$py" -c 'import json, re, sys; t = json.load(sys.stdin)["token"]; print(t) if re.fullmatch(r"cxn_[A-Za-z0-9_-]{43}", t) else sys.exit(1)') ||
      die "Workspace enrollment failed. Return to the workbench and generate a new setup code."
  fi
  stop_existing
  curl -fsSL "$server/api/codex/connector.py" -o "$script"
  umask 077
  OCTOP_CODEX_TOKEN="$token" "$py" - "$config" "$server" "$(command -v codex)" <<'PY'
import json, os, sys
path, server, codex = sys.argv[1:4]
with open(path, "w", encoding="utf-8") as fh:
    json.dump({"server": server, "token": os.environ["OCTOP_CODEX_TOKEN"], "codex_bin": codex}, fh)
PY
  chmod 600 "$config"
  : >"$log"

  mode=nohup
  if [ "$(uname -s)" = "Darwin" ]; then
    plist="$HOME/Library/LaunchAgents/$label.plist"
    mkdir -p "$HOME/Library/LaunchAgents"
    cat >"$plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$label</string>
  <key>ProgramArguments</key>
  <array>
    <string>$py</string><string>$script</string>
    <string>--config</string><string>$config</string>
    <string>--log-file</string><string>$log</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict><key>PATH</key><string>$PATH</string></dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
  <key>ThrottleInterval</key><integer>30</integer>
  <key>StandardErrorPath</key><string>$dir/connector.err.log</string>
</dict>
</plist>
PLIST
    launchctl bootout "gui/$(id -u)/$label" >/dev/null 2>&1 || true
    if launchctl bootstrap "gui/$(id -u)" "$plist" 2>/dev/null || launchctl load -w "$plist" 2>/dev/null; then
      mode=launchd
    fi
  elif command -v systemctl >/dev/null 2>&1 && systemctl --user show-environment >/dev/null 2>&1; then
    mkdir -p "$HOME/.config/systemd/user"
    cat >"$HOME/.config/systemd/user/$unit" <<UNIT
[Unit]
Description=Octop Codex Hub connector
After=network-online.target

[Service]
ExecStart="$py" "$script" --config "$config" --log-file "$log"
Environment="PATH=$PATH"
Restart=on-failure
RestartSec=15

[Install]
WantedBy=default.target
UNIT
    systemctl --user daemon-reload
    if systemctl --user enable "$unit" >/dev/null 2>&1 && systemctl --user restart "$unit"; then
      mode=systemd
      # Keep running after logout (headless servers); may need admin rights.
      loginctl enable-linger "$(id -un)" >/dev/null 2>&1 ||
        say "Tip: run 'sudo loginctl enable-linger $(id -un)' to keep it online after you log out."
    fi
  fi
  if [ "$mode" = nohup ]; then
    nohup "$py" "$script" --config "$config" --log-file "$log" >/dev/null 2>&1 </dev/null &
  fi

  write_helpers

  # 5. Wait for the first connection so the user knows it worked.
  say "Starting the background connector ($mode)..."
  state=waiting
  i=0
  while [ $i -lt 30 ]; do
    sleep 1
    i=$((i + 1))
    if grep -q "connected to ws" "$log" 2>/dev/null; then state=ok; break; fi
    if grep -qE "rejected|not found|Traceback" "$log" 2>/dev/null; then state=error; break; fi
  done
  [ "$state" = error ] && die "Connector failed to start. See $log"
  if [ "$state" = ok ]; then
    say "Connected. Codex on this computer is now online and runs in the background."
  else
    say "Still connecting in the background; check the page in a moment (log: $log)."
  fi
  case "$mode" in
    launchd | systemd) say "It starts automatically when you log in. You can close this terminal." ;;
    *) say "Running in the background until reboot (no launchd/systemd user service available)." ;;
  esac
  say "Stop: $dir/stop.sh    Restart: $dir/restart.sh"
}

version_lt() {
  awk -v a="$1" -v b="$2" 'BEGIN {
    split(a, x, "."); split(b, y, ".")
    for (i = 1; i <= 3; i++) { if (x[i] + 0 < y[i] + 0) exit 0; if (x[i] + 0 > y[i] + 0) exit 1 }
    exit 1
  }'
}

stop_existing() {
  if [ "$(uname -s)" = "Darwin" ]; then
    launchctl bootout "gui/$(id -u)/com.octop.codex-connector" >/dev/null 2>&1 || true
  elif command -v systemctl >/dev/null 2>&1; then
    systemctl --user stop octop-codex.service >/dev/null 2>&1 || true
  fi
  pkill -f "$dir/octop_codex_connector.py" >/dev/null 2>&1 || true
}

write_helpers() {
  cat >"$dir/stop.sh" <<STOP
#!/bin/sh
# Stop the Octop Codex connector and remove it from login items.
if [ "\$(uname -s)" = "Darwin" ]; then
  launchctl bootout "gui/\$(id -u)/$label" >/dev/null 2>&1 || true
  rm -f "\$HOME/Library/LaunchAgents/$label.plist"
elif command -v systemctl >/dev/null 2>&1; then
  systemctl --user disable --now $unit >/dev/null 2>&1 || true
  rm -f "\$HOME/.config/systemd/user/$unit"
  systemctl --user daemon-reload >/dev/null 2>&1 || true
fi
pkill -f "$script" >/dev/null 2>&1 || true
echo "Octop Codex connector stopped."
STOP
  cat >"$dir/restart.sh" <<RESTART
#!/bin/sh
# Restart the Octop Codex connector in the background.
case "$mode" in
  launchd) launchctl kickstart -k "gui/\$(id -u)/$label" ;;
  systemd) systemctl --user restart $unit ;;
  *)
    pkill -f "$script" >/dev/null 2>&1 || true
    nohup "$py" "$script" --config "$config" --log-file "$log" >/dev/null 2>&1 </dev/null &
    ;;
esac
echo "Octop Codex connector restarted."
RESTART
  chmod 700 "$dir/stop.sh" "$dir/restart.sh"
  rm -f "$dir/connect.sh"
}

say() { printf '\033[1;36m==>\033[0m %s\n' "$*"; }
die() {
  printf '\033[1;31mxx\033[0m %s\n' "$*" >&2
  exit 1
}

main "$@"
