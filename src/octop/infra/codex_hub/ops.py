"""Workspace panel operations behind the Codex Hub browser socket.

Files, git and the web terminal (CloudCLI-style) all run on the member's
machine through its ``codex app-server``. This module holds the rules the
router applies before relaying: workspace scoping for teammates, fixed git
commands, and one-browser-per-terminal routing.
"""

from __future__ import annotations

import secrets
from typing import Any

from octop.infra.codex_hub.git import (
    READ_ACTIONS,
    TOPLEVEL,
    WRITE_ACTIONS,
    build_git,
    shape_result,
)
from octop.infra.codex_hub.mentions import THREAD_PARAM, resolve_dots
from octop.infra.codex_hub.policy import PATH_METHODS, NodeAccess
from octop.infra.codex_hub.projects import ensure_project
from octop.infra.codex_hub.relay import BrowserClient, CodexRelay
from octop.infra.codex_hub.workspace import is_sensitive, readable

PROCESS_METHODS = frozenset({"process/writeStdin", "process/resizePty", "process/kill"})
_FULL_ACCESS = {"type": "dangerFullAccess"}
GIT_TIMEOUT = 60.0


async def ensure_workspace_project(
    relay: CodexRelay, client: BrowserClient, cwd: Any
) -> dict[str, Any]:
    if not isinstance(cwd, str) or not cwd.strip():
        raise ValueError("cwd required")
    if not client.is_node_owner:
        roots = await relay.workspaces.roots(relay, client.node_id)
        if not readable(cwd, roots):
            raise PermissionError(f"path outside shared workspaces: {cwd}")
    return await ensure_project(relay, client.node_id, cwd)


def _paths_of(method: str, params: dict[str, Any]) -> list[Any]:
    if method == "fuzzyFileSearch":
        roots = params.get("roots")
        return list(roots) if isinstance(roots, list) and roots else [None]
    return [params.get("path")]


async def guard_paths(
    relay: CodexRelay, client: BrowserClient, method: str, params: dict[str, Any]
) -> None:
    """Teammates may only read inside the node's workspaces, never secrets.

    A preview may also name the thread it comes from (``octopThreadId``): a
    path that thread mentions is readable even outside the workspaces.
    """
    thread_id = params.pop(THREAD_PARAM, None)
    # This marker is hub-owned: never accept one supplied by a browser.
    params.pop("octopCitedPath", None)
    if method not in PATH_METHODS:
        return
    citation_read = method in {"fs/readFile", "fs/getMetadata"}
    if client.is_node_owner and not (
        citation_read
        and thread_id
        and (relay.link_info(client.node_id) or {}).get("workspace_roots")
    ):
        return
    roots = await relay.workspaces.roots(relay, client.node_id)
    for path in _paths_of(method, params):
        if isinstance(path, str) and readable(path, roots):
            continue
        if (
            isinstance(path, str)
            and isinstance(thread_id, str)
            and thread_id
            and method != "fuzzyFileSearch"
            and not is_sensitive(path)
            and await relay.mentions.allows(relay, client.node_id, thread_id, path)
        ):
            # ".." is folded so the node reads exactly the path that was checked.
            params["path"] = resolve_dots(path)
            if citation_read:
                # The connector must apply the same exact-file exception as
                # the hub, without widening its configured workspace roots.
                params["octopCitedPath"] = params["path"]
            continue
        if client.is_node_owner:
            continue  # The connector still enforces its configured roots.
        raise PermissionError(f"path outside shared workspaces: {path}")


def filter_result(client: BrowserClient, method: str, result: Any) -> Any:
    """Hide credential-like entries from teammates' directory listings."""
    if client.is_node_owner or method != "fs/readDirectory" or not isinstance(result, dict):
        return result
    entries = result.get("entries")
    if not isinstance(entries, list):
        return result
    kept = [
        e
        for e in entries
        if not (isinstance(e, dict) and is_sensitive(str(e.get("fileName") or "")))
    ]
    return {**result, "entries": kept}


def default_shell(platform: str | None) -> list[str]:
    system = (platform or "").split(" ", 1)[0].lower()
    if system == "windows":
        return ["powershell.exe", "-NoLogo"]
    if system == "darwin":
        return ["/bin/zsh", "-l"]
    return ["/bin/bash", "-l"]


async def spawn_terminal(
    relay: CodexRelay, client: BrowserClient, params: dict[str, Any]
) -> dict[str, Any]:
    """Start the owner's login shell in ``cwd`` with a PTY bound to this browser."""
    info = relay.link_info(client.node_id) or {}
    handle = f"web-{secrets.token_hex(8)}"
    spawn: dict[str, Any] = {
        "command": default_shell(info.get("platform")),
        "processHandle": handle,
        "tty": True,
        "sandboxPolicy": _FULL_ACCESS,
    }
    if isinstance(params.get("cwd"), str) and params["cwd"]:
        spawn["cwd"] = params["cwd"]
    relay.bind_process(client, handle)
    try:
        await relay.call(client.node_id, "process/spawn", spawn)
    except Exception:
        relay.release_process(client.node_id, handle)
        raise
    return {"processHandle": handle}


def check_process(relay: CodexRelay, client: BrowserClient, params: dict[str, Any]) -> None:
    if relay.process_owner(client.node_id, params.get("processHandle")) is not client:
        raise PermissionError("not your terminal")


async def run_git(relay: CodexRelay, client: BrowserClient, msg: dict[str, Any]) -> dict[str, Any]:
    action = str(msg.get("action") or "")
    cwd = msg.get("cwd")
    if not isinstance(cwd, str) or not cwd:
        raise ValueError("cwd required")
    raw_args = msg.get("args")
    args: dict[str, Any] = raw_args if isinstance(raw_args, dict) else {}
    if action in WRITE_ACTIONS:
        if not client.is_node_owner:
            raise PermissionError("only the machine owner can change the repository")
    elif action in READ_ACTIONS:
        if client.access < NodeAccess.VIEW:
            raise PermissionError("no access")
        if not client.is_node_owner:
            roots = await relay.workspaces.roots(relay, client.node_id)
            if not readable(cwd, roots):
                raise PermissionError(f"path outside shared workspaces: {cwd}")
    argv = build_git(action, args)
    params: dict[str, Any] = {"command": argv, "cwd": cwd}
    if action in WRITE_ACTIONS:
        params["sandboxPolicy"] = _FULL_ACCESS
    result = await relay.call(client.node_id, "command/exec", params, timeout=GIT_TIMEOUT)
    shaped = shape_result(action, result)
    if action == "status":
        top = await relay.call(
            client.node_id, "command/exec", {"command": TOPLEVEL, "cwd": cwd}, timeout=GIT_TIMEOUT
        )
        shaped["root"] = str((top or {}).get("stdout") or "").strip() or cwd
    return shaped
