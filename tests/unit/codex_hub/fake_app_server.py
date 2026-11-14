"""Minimal stand-in for ``codex app-server`` (line-delimited JSON-RPC on stdio)."""

from __future__ import annotations

import json
import sys


def send(msg: dict[str, object]) -> None:
    sys.stdout.write(json.dumps(msg) + "\n")
    sys.stdout.flush()


initialized = False
for line in sys.stdin:
    msg = json.loads(line)
    method = msg.get("method")
    if method == "initialize":
        send({"id": msg["id"], "result": {"userAgent": "fake"}})
    elif method == "initialized":
        initialized = True
    elif method == "thread/list":
        send({"id": msg["id"], "result": {"data": [{"id": "t1"}], "nextCursor": None}})
    elif method == "thread/start":
        cwd = (msg.get("params") or {}).get("cwd")
        send({"id": msg["id"], "result": {"thread": {"id": "t2", "cwd": cwd}}})
        send({"id": 7, "method": "item/fileChange/requestApproval", "params": {"threadId": "t2"}})
    elif "method" not in msg:
        send({"method": "test/answered", "params": {"id": msg.get("id"), "ok": initialized}})
