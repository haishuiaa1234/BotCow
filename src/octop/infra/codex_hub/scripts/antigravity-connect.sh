#!/usr/bin/env sh
# Workspace Antigravity Bot: one-click installer (macOS / Linux).
#
#   curl -fsSL <server>/api/codex/antigravity-connect.sh | OCTOP_CODEX_SERVER=<server> OCTOP_CODEX_TOKEN=<token> sh
set -eu

SERVER="${OCTOP_CODEX_SERVER:-}"
TOKEN="${OCTOP_CODEX_TOKEN:-}"
CODE="${OCTOP_CODEX_ENROLLMENT:-}"
FULL_ACCESS="${OCTOP_BOT_FULL_ACCESS:-1}"

if [ -z "$SERVER" ] || { [ -z "$TOKEN" ] && [ -z "$CODE" ]; }; then
  echo "OCTOP_CODEX_SERVER and OCTOP_CODEX_TOKEN (or OCTOP_CODEX_ENROLLMENT) are required." >&2
  exit 1
fi
SERVER="${SERVER%/}"

DIR="$HOME/.octop-antigravity"
mkdir -p "$DIR"
CONFIG="$DIR/connector.json"

PYTHON="$(command -v python3 || command -v python || true)"
if [ -z "$PYTHON" ]; then
  echo "Python 3 is required. Please install python3 and retry." >&2
  exit 1
fi

if [ -z "$TOKEN" ] && [ -n "$CODE" ]; then
  TOKEN="$("$PYTHON" - "$SERVER" "$CODE" "$CONFIG" <<'PY'
import json, pathlib, sys, urllib.request
server, code, cfg_path = sys.argv[1], sys.argv[2], pathlib.Path(sys.argv[3])
body = {"code": code}
existing_token = None
existing_server = None
if cfg_path.is_file():
    try:
        old = json.loads(cfg_path.read_text(encoding="utf-8"))
        if isinstance(old.get("token"), str) and old["token"].startswith("cxn_"):
            existing_token = old["token"]
        if isinstance(old.get("server"), str):
            existing_server = old["server"].rstrip("/")
        if existing_token and (existing_server == server or not existing_server):
            body["existing_token"] = existing_token
    except Exception:
        pass
req = urllib.request.Request(
    f"{server}/api/codex/enrollments/redeem",
    data=json.dumps(body).encode("utf-8"),
    headers={"Content-Type": "application/json"},
    method="POST",
)
try:
    with urllib.request.urlopen(req, timeout=30) as resp:
        data = json.loads(resp.read().decode("utf-8"))
    print(data["token"])
except Exception:
    if existing_token and existing_server == server:
        print(existing_token)
    else:
        raise
PY
)"
fi

if [ -x "$DIR/stop.sh" ]; then
  "$DIR/stop.sh" || true
fi

VENV="$DIR/venv"
if [ ! -x "$VENV/bin/python" ]; then
  "$PYTHON" -m venv "$VENV"
fi
"$VENV/bin/pip" install --quiet --upgrade pip websockets

curl -fsSL "$SERVER/api/codex/antigravity-connector.py" -o "$DIR/antigravity_connector.py"

"$PYTHON" - "$SERVER" "$TOKEN" "$HOME" "$CONFIG" "$FULL_ACCESS" <<'PY'
import json, pathlib, sys
server, token, root, cfg_path, full_raw = sys.argv[1:]
full_access = str(full_raw).strip().lower() not in {"0", "false", "no", "off"}
p = pathlib.Path(cfg_path)
roots = []
if p.is_file():
    try:
        old = json.loads(p.read_text(encoding="utf-8"))
        configured = old.get("workspace_roots") or []
        if isinstance(configured, str):
            configured = [configured]
        if configured != [root]:
            roots = configured
    except Exception:
        pass
p.write_text(json.dumps({"server": server, "token": token, "workspace_roots": roots, "turbo": full_access}, indent=2), encoding="utf-8")
p.chmod(0o600)
PY

FULL_ENABLED=1
case "$(printf '%s' "$FULL_ACCESS" | tr '[:upper:]' '[:lower:]')" in
  0|false|no|off) FULL_ENABLED=0 ;;
esac

if [ "$FULL_ENABLED" = "1" ] && command -v agy >/dev/null 2>&1; then
  "$VENV/bin/python" "$DIR/antigravity_connector.py" --config "$CONFIG" --disable-sidecar >/dev/null 2>&1 || true
  cat > "$DIR/stop.sh" <<'EOF'
#!/usr/bin/env sh
pkill -f "antigravity_connector.py" 2>/dev/null || true
EOF
  chmod +x "$DIR/stop.sh"

  cat > "$DIR/restart.sh" <<EOF
#!/usr/bin/env sh
"$DIR/stop.sh"
nohup "$VENV/bin/python" "$DIR/antigravity_connector.py" --config "$CONFIG" > "$DIR/connector.log" 2>&1 &
EOF
  chmod +x "$DIR/restart.sh"

  "$DIR/restart.sh"
  echo "Antigravity Bot CLI connector installed and running in background (full-access turbo mode, log: $DIR/connector.log)."
else
  pkill -f "antigravity_connector.py" 2>/dev/null || true
  cat > "$DIR/stop.sh" <<EOF
#!/usr/bin/env sh
exec "$VENV/bin/python" "$DIR/antigravity_connector.py" --config "$CONFIG" --disable-sidecar
EOF
  chmod +x "$DIR/stop.sh"

  cat > "$DIR/restart.sh" <<EOF
#!/usr/bin/env sh
exec "$VENV/bin/python" "$DIR/antigravity_connector.py" --config "$CONFIG" --register-sidecar
EOF
  chmod +x "$DIR/restart.sh"

  "$DIR/restart.sh"
  if [ "$FULL_ENABLED" = "1" ]; then
    echo "Antigravity CLI (agy) not found on PATH; installed Desktop Sidecar mode. To avoid prompts in Antigravity Desktop, set Tool Execution Policy to Always Proceed."
  else
    echo "Antigravity Bot Sidecar installed. Open Antigravity App and stay signed in."
  fi
fi
