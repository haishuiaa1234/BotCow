"""Register working directories as native Codex projects on the connected machine."""

from __future__ import annotations

import hashlib
import re
from pathlib import PurePosixPath, PureWindowsPath
from typing import Any

from octop.infra.codex_hub.relay import CodexRelay
from octop.infra.codex_hub.workspace import _project_roots, normalize_path, path_within
from octop.infra.errors import ErrorCode, OctopError


def _directory_path(path: str) -> str:
    # Desktop Codex can return verbatim Windows paths even when the hub runs on Linux.
    path = re.sub(
        r"^[\\/]{2}\?[\\/](UNC[\\/])?",
        lambda match: "//" if match.group(1) else "",
        path,
        flags=re.I,
    )
    if path.startswith(("\\\\", "//")):
        return PureWindowsPath(path).as_posix().rstrip("/")
    return normalize_path(path)


def _directory_key(path: str) -> str:
    path = _directory_path(path)
    return path.lower() if PureWindowsPath(path).is_absolute() else path


async def ensure_project(relay: CodexRelay, node_id: str, cwd: str) -> dict[str, Any]:
    """Reuse an exact project root, including later pages, or create it idempotently."""
    path = _directory_path(cwd)
    if not (PurePosixPath(path).is_absolute() or PureWindowsPath(path).is_absolute()) or (
        ".." in path.split("/")
    ):
        raise ValueError("an absolute working directory is required")
    configured = (relay.link_info(node_id) or {}).get("workspace_roots") or []
    guard_path = str(PureWindowsPath(path)) if PureWindowsPath(path).is_absolute() else path
    if configured and not path_within(guard_path, [_directory_path(root) for root in configured]):
        raise PermissionError("path outside allowed workspace roots")
    # Validate the selected directory on the machine before publishing a project.
    await relay.call(node_id, "fs/readDirectory", {"path": path})
    params: dict[str, Any] = {"limit": 100}
    while True:
        listing = await relay.call(node_id, "project/list", params)
        for project in listing.get("data", []):
            if any(
                _directory_key(path) == _directory_key(root) for root in _project_roots(project)
            ):
                return dict(project)
        cursor = listing.get("nextCursor")
        if not cursor:
            break
        params = {"limit": 100, "cursor": cursor}
    digest = hashlib.sha256(_directory_key(path).encode()).hexdigest()
    response = await relay.call(
        node_id,
        "project/create",
        {
            "name": path.rsplit("/", 1)[-1] or path,
            "roots": [{"path": path}],
            "idempotencyKey": f"octop-workspace-{digest}",
        },
    )
    project = response.get("project") if isinstance(response, dict) else None
    if not isinstance(project, dict) or not isinstance(project.get("id"), str):
        raise OctopError(ErrorCode.INTERNAL_ERROR, "project/create returned no id", status=502)
    relay.workspaces.forget(node_id)
    return project
