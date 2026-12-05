#!/usr/bin/env sh
# Workspace Antigravity Bot: one-click installer (macOS / Linux).
#
#   curl -fsSL <server>/api/codex/antigravity-connect.sh | OCTOP_CODEX_SERVER=<server> OCTOP_CODEX_TOKEN=<token> sh
set -eu

SERVER="${OCTOP_CODEX_SERVER:-}"
TOKEN="${OCTOP_CODEX_TOKEN:-}"
CODE="${OCTOP_CODEX_ENROLLMENT:-}"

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
if cfg_path.is_file():
    try:
        old = json.loads(cfg_path.read_text(encoding="utf-8"))
        if isinstance(old.get("token"), str) and old["token"].startswith("cxn_"):
            body["existing_token"] = old["token"]
    except Exception:
        pass
req = urllib.request.Request(
    f"{server}/api/codex/enrollments/redeem",
    data=json.dumps(body).encode("utf-8"),
    headers={"Content-Type": "application/json"},
    method="POST",
)
with urllib.request.urlopen(req, timeout=30) as resp:
    data = json.loads(resp.read().decode("utf-8"))
print(data["token"])
PY
)"
fi

VENV="$DIR/venv"
if [ ! -x "$VENV/bin/python" ]; then
  "$PYTHON" -m venv "$VENV"
fi
"$VENV/bin/pip" install --quiet --upgrade pip websockets

if ! command -v agy >/dev/null 2>&1; then
  "$VENV/bin/pip" install --quiet google-antigravity || true
fi

curl -fsSL "$SERVER/api/codex/antigravity-connector.py" -o "$DIR/antigravity_connector.py"

"$PYTHON" - "$SERVER" "$TOKEN" "$HOME" "$CONFIG" <<'PY'
import json, pathlib, sys
server, token, root, cfg_path = sys.argv[1:]
p = pathlib.Path(cfg_path)
p.write_text(json.dumps({"server": server, "token": token, "workspace_roots": [root]}, indent=2), encoding="utf-8")
p.chmod(0o600)
PY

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
echo "Antigravity Bot connector installed and running in background (log: $DIR/connector.log)."
