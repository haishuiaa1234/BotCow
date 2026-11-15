"""Workspace scoping for the Codex Hub file / git panels (CloudCLI-style).

A *workspace* is a project directory on a member's machine: a Codex project
root (``project/list``), the ``cwd`` of an existing thread, or a root the
connector was started with (``--workspace-root``). Teammates other than the
machine owner may only read paths inside those workspaces, and never
credential-like files (``.ssh``, ``.env`` …). Paths come from the remote
machine, so they are compared as strings (POSIX or Windows), not with the
server's own ``pathlib`` flavour.
"""

from __future__ import annotations

import re
import time
from collections.abc import Iterable
from dataclasses import dataclass
from typing import Any, Protocol

SENSITIVE_NAMES = frozenset(
    {
        ".ssh",
        ".gnupg",
        ".aws",
        ".azure",
        ".kube",
        ".docker",
        ".codex",
        ".octop-codex",
        ".netrc",
        ".git-credentials",
        ".npmrc",
        ".pypirc",
    }
)
_DRIVE = re.compile(r"^[A-Za-z]:")
_URL_DRIVE = re.compile(r"^/+[A-Za-z]:")
INDEX_TTL = 30.0


def _windowsish(path: str) -> bool:
    return bool(_DRIVE.match(path)) or bool(_URL_DRIVE.match(path)) or path.startswith("\\\\")


def normalize_path(path: str) -> str:
    """Forward slashes, no duplicate/trailing separators, lower-case drive letter."""
    norm = re.sub(r"/+", "/", path.replace("\\", "/"))
    if _URL_DRIVE.match(norm):
        norm = norm.lstrip("/")
    if len(norm) > 1:
        norm = norm.rstrip("/")
    if _DRIVE.match(norm):
        norm = norm[0].lower() + norm[1:]
    return norm


def _segments(path: str) -> list[str]:
    return [s for s in normalize_path(path).split("/") if s]


def usable_root(path: str) -> bool:
    """Skip filesystem roots ("/", "C:/") — they would expose the whole disk."""
    segs = _segments(path)
    return len(segs) >= (2 if _windowsish(path) else 1)


def path_within(path: str, roots: Iterable[str]) -> bool:
    if not path or ".." in _segments(path):
        return False
    fold = str.lower if _windowsish(path) else str
    target = fold(normalize_path(path))
    for root in roots:
        base = fold(normalize_path(root))
        if target == base or target.startswith(base.rstrip("/") + "/"):
            return True
    return False


def is_sensitive(path: str) -> bool:
    for seg in _segments(path):
        low = seg.lower()
        if low in SENSITIVE_NAMES or low.startswith(".env"):
            return True
    return False


def readable(path: str, roots: Iterable[str]) -> bool:
    """May a non-owner read ``path``?"""
    return path_within(path, roots) and not is_sensitive(path)


def _project_roots(project: Any) -> list[str]:
    roots = project.get("roots") if isinstance(project, dict) else None
    out: list[str] = []
    for root in roots if isinstance(roots, list) else []:
        if isinstance(root, str):
            out.append(root)
        elif isinstance(root, dict):
            value = root.get("path") or root.get("root")
            if isinstance(value, str):
                out.append(value)
    return out


class _Caller(Protocol):
    async def call(self, node_id: str, method: str, params: dict[str, Any]) -> Any: ...

    def link_info(self, node_id: str) -> dict[str, Any] | None: ...


@dataclass
class _Entry:
    roots: list[str]
    at: float


class WorkspaceIndex:
    """Per-node cache of workspace roots, refreshed from the node itself."""

    def __init__(self) -> None:
        self._cache: dict[str, _Entry] = {}

    def forget(self, node_id: str) -> None:
        self._cache.pop(node_id, None)

    async def roots(self, relay: _Caller, node_id: str, *, refresh: bool = False) -> list[str]:
        entry = self._cache.get(node_id)
        if entry is not None and not refresh and time.monotonic() - entry.at < INDEX_TTL:
            return entry.roots
        info = relay.link_info(node_id) or {}
        configured = [r for r in info.get("workspace_roots") or [] if isinstance(r, str)]
        if configured:
            roots = configured
        else:
            found: list[str] = []
            listing = await relay.call(node_id, "thread/list", {"limit": 200})
            for thread in (listing or {}).get("data") or []:
                cwd = thread.get("cwd") if isinstance(thread, dict) else None
                if isinstance(cwd, str):
                    found.append(cwd)
            try:
                projects = await relay.call(node_id, "project/list", {})
            except Exception:  # noqa: BLE001 - older connectors lack experimentalApi
                projects = None
            for project in (projects or {}).get("data") or []:
                found.extend(_project_roots(project))
            roots = sorted({r for r in found if usable_root(r)})
        self._cache[node_id] = _Entry(roots=roots, at=time.monotonic())
        return roots
