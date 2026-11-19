"""Codex Hub access rules — team roles, node access levels, JSON-RPC allowlists.

The hub relays ``codex app-server`` JSON-RPC between browsers and a member's
machine. Only the methods below cross the relay; everything else (login,
config writes, raw ``command/exec`` …) stays local to that machine. Git runs
through fixed hub-built commands (``codex_hub.git``), never a browser argv.
"""

from __future__ import annotations

from enum import IntEnum
from typing import Any

ROLE_OWNER = "owner"
ROLE_ADMIN = "admin"
ROLE_MEMBER = "member"
ROLE_VIEWER = "viewer"
TEAM_ROLES = (ROLE_OWNER, ROLE_ADMIN, ROLE_MEMBER, ROLE_VIEWER)
ASSIGNABLE_ROLES = (ROLE_ADMIN, ROLE_MEMBER, ROLE_VIEWER)


class NodeAccess(IntEnum):
    NONE = 0
    VIEW = 1
    OPERATE = 2


VIEW_METHODS = frozenset(
    {
        "thread/list",
        "thread/read",
        "thread/turns/list",
        "thread/resume",
        "thread/loaded/list",
        "model/list",
        "project/list",
        # Workspace file panel (non-owners are scoped to workspace roots).
        "fs/readDirectory",
        "fs/readFile",
        "fs/getMetadata",
        "fuzzyFileSearch",
    }
)

# Methods that take a filesystem location; non-owners are checked against the
# node's workspace roots (``codex_hub.workspace``).
PATH_METHODS = frozenset({"fs/readDirectory", "fs/readFile", "fs/getMetadata", "fuzzyFileSearch"})

OPERATE_METHODS = VIEW_METHODS | frozenset(
    {
        "thread/start",
        "thread/fork",
        "thread/archive",
        "thread/unarchive",
        "thread/name/set",
        "thread/revert",
        "thread/compact/start",
        "turn/start",
        "turn/steer",
        "turn/interrupt",
        "review/start",
    }
)

# Editing files and the web terminal act as the machine owner's own shell.
OWNER_METHODS = frozenset(
    {
        "fs/writeFile",
        "fs/createDirectory",
        "octop/removeDirectory",
        "process/spawn",
        "process/writeStdin",
        "process/resizePty",
        "process/kill",
    }
)

# Execution-policy overrides only the machine owner may send; teammates run
# under the owner's local ``~/.codex/config.toml`` defaults.
OWNER_ONLY_PARAMS = frozenset(
    {
        "approvalPolicy",
        "sandbox",
        "sandboxPolicy",
        "permissions",
        "config",
        "baseInstructions",
        "developerInstructions",
        "dynamicTools",
    }
)


def is_manager(role: str | None) -> bool:
    return role in (ROLE_OWNER, ROLE_ADMIN)


def node_access(
    *,
    member_role: str | None,
    is_node_owner: bool,
    node_shared: bool,
) -> NodeAccess:
    """Access a team member has on one registered machine."""
    if member_role is None:
        return NodeAccess.NONE
    if is_node_owner:
        return NodeAccess.OPERATE
    if not node_shared:
        return NodeAccess.NONE
    if member_role == ROLE_VIEWER:
        return NodeAccess.VIEW
    return NodeAccess.OPERATE


def method_allowed(method: str, access: NodeAccess, *, is_node_owner: bool = False) -> bool:
    if method in OWNER_METHODS:
        return is_node_owner
    if access >= NodeAccess.OPERATE:
        return method in OPERATE_METHODS
    if access >= NodeAccess.VIEW:
        return method in VIEW_METHODS
    return False


def sanitize_params(params: Any, *, is_node_owner: bool) -> dict[str, Any]:
    """Drop execution-policy overrides unless the caller owns the machine."""
    if not isinstance(params, dict):
        return {}
    if is_node_owner:
        return dict(params)
    return {k: v for k, v in params.items() if k not in OWNER_ONLY_PARAMS}


def thread_id_of(params: Any) -> str | None:
    """Best-effort thread id from app-server notification/request params."""
    if not isinstance(params, dict):
        return None
    for key in ("threadId", "conversationId"):
        value = params.get(key)
        if isinstance(value, str) and value:
            return value
    thread = params.get("thread")
    if isinstance(thread, dict):
        value = thread.get("id")
        if isinstance(value, str) and value:
            return value
    return None
