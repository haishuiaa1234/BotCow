"""Remote Git Worktree isolation for concurrent distributed Bot tasks.

Uses the existing ``command/exec`` RPC on a connected Codex/Claude/Antigravity
node to spin up an isolated Git worktree branch per dispatched task, collect
change summaries, and clean up untouched worktrees automatically.
"""

from __future__ import annotations

import logging
import posixpath
import re
import secrets
from dataclasses import dataclass
from typing import Any

from octop.infra.codex_hub.git import TOPLEVEL
from octop.infra.errors import OctopError

logger = logging.getLogger(__name__)

_WORKTREE_TIMEOUT = 30.0
_FULL_ACCESS = {"type": "dangerFullAccess"}
_SAFE_SLUG = re.compile(r"[^a-zA-Z0-9._-]+")
_GIT_BASE = ["git", "-c", "core.quotepath=off", "-c", "color.ui=never"]


@dataclass(frozen=True)
class WorktreeLease:
    """An active isolated Git worktree created on a remote node."""

    repo_root: str
    worktree_path: str
    branch: str


@dataclass(frozen=True)
class WorktreeSummary:
    """Post-turn summary of changes inside an isolated worktree."""

    branch: str
    worktree_path: str
    changed_files: tuple[str, ...]
    diff_stat: str
    cleaned_up: bool = False


def _join_remote_path(root: str, *parts: str) -> str:
    """Join path segments preserving Windows backslash vs POSIX slash style."""
    if "\\" in root and "/" not in root:
        base = root.rstrip("\\")
        return "\\".join([base, *parts])
    return posixpath.join(root.rstrip("/"), *parts)


def _exec_ok(res: Any) -> tuple[bool, str, str]:
    if not isinstance(res, dict):
        return False, "", ""
    code = res.get("exitCode")
    stdout = str(res.get("stdout") or "")
    stderr = str(res.get("stderr") or "")
    return code in (0, None), stdout, stderr


async def prepare_isolated_worktree(
    relay: Any,
    node_id: str,
    cwd: str,
    *,
    task_slug: str | None = None,
) -> WorktreeLease | None:
    """Create an isolated Git worktree for *cwd* on *node_id*.

    Returns ``None`` if *cwd* is not inside a Git repository or if worktree
    creation fails (callers gracefully fall back to the shared *cwd*).
    """
    try:
        top_res = await relay.call(
            node_id,
            "command/exec",
            {"command": TOPLEVEL, "cwd": cwd},
            timeout=_WORKTREE_TIMEOUT,
        )
    except (OctopError, Exception):
        logger.debug("worktree probe failed node=%s cwd=%s", node_id, cwd, exc_info=True)
        return None

    ok, stdout, _ = _exec_ok(top_res)
    repo_root = stdout.strip()
    if not ok or not repo_root:
        return None

    raw_id = _SAFE_SLUG.sub("-", (task_slug or "").strip()).strip("-")[:24]
    suffix = raw_id or secrets.token_hex(4)
    branch = f"octop/task-{suffix}"
    worktree_path = _join_remote_path(repo_root, ".octop-worktrees", f"task-{suffix}")

    try:
        add_res = await relay.call(
            node_id,
            "command/exec",
            {
                "command": [*_GIT_BASE, "worktree", "add", "-b", branch, worktree_path],
                "cwd": repo_root,
                "sandboxPolicy": _FULL_ACCESS,
            },
            timeout=_WORKTREE_TIMEOUT,
        )
    except (OctopError, Exception):
        logger.warning(
            "git worktree add failed node=%s repo=%s branch=%s",
            node_id,
            repo_root,
            branch,
            exc_info=True,
        )
        return None

    ok, _, stderr = _exec_ok(add_res)
    if not ok:
        logger.warning(
            "git worktree add exited non-zero node=%s branch=%s stderr=%s",
            node_id,
            branch,
            stderr.strip()[:300],
        )
        return None

    return WorktreeLease(repo_root=repo_root, worktree_path=worktree_path, branch=branch)


async def finalize_isolated_worktree(
    relay: Any,
    node_id: str,
    lease: WorktreeLease,
) -> WorktreeSummary:
    """Collect changed files / diff stat; auto-remove if the worktree is clean."""
    changed_files: list[str] = []
    diff_stat = ""
    has_commits = False

    try:
        status_res = await relay.call(
            node_id,
            "command/exec",
            {
                "command": [*_GIT_BASE, "status", "--porcelain=v1", "--untracked-files=all"],
                "cwd": lease.worktree_path,
            },
            timeout=_WORKTREE_TIMEOUT,
        )
        ok, stdout, _ = _exec_ok(status_res)
        if ok:
            for line in stdout.splitlines():
                if len(line) >= 4:
                    path = line[3:].strip()
                    if " -> " in path:
                        path = path.split(" -> ", 1)[1].strip()
                    if path:
                        changed_files.append(path)
    except (OctopError, Exception):
        logger.debug("worktree status failed node=%s", node_id, exc_info=True)

    try:
        diff_res = await relay.call(
            node_id,
            "command/exec",
            {"command": [*_GIT_BASE, "diff", "--stat"], "cwd": lease.worktree_path},
            timeout=_WORKTREE_TIMEOUT,
        )
        ok, stdout, _ = _exec_ok(diff_res)
        if ok:
            diff_stat = stdout.strip()[:4000]
    except (OctopError, Exception):
        logger.debug("worktree diff stat failed node=%s", node_id, exc_info=True)

    try:
        head_wt = await relay.call(
            node_id,
            "command/exec",
            {"command": [*_GIT_BASE, "rev-parse", "HEAD"], "cwd": lease.worktree_path},
            timeout=_WORKTREE_TIMEOUT,
        )
        head_main = await relay.call(
            node_id,
            "command/exec",
            {"command": [*_GIT_BASE, "rev-parse", "HEAD"], "cwd": lease.repo_root},
            timeout=_WORKTREE_TIMEOUT,
        )
        ok_wt, sha_wt, _ = _exec_ok(head_wt)
        ok_main, sha_main, _ = _exec_ok(head_main)
        if ok_wt and ok_main and sha_wt.strip() and sha_main.strip():
            has_commits = sha_wt.strip() != sha_main.strip()
    except (OctopError, Exception):
        pass

    cleaned_up = False
    if not changed_files and not has_commits:
        cleaned_up = await _remove_clean_worktree(relay, node_id, lease)

    return WorktreeSummary(
        branch=lease.branch,
        worktree_path=lease.worktree_path,
        changed_files=tuple(changed_files),
        diff_stat=diff_stat,
        cleaned_up=cleaned_up,
    )


async def _remove_clean_worktree(relay: Any, node_id: str, lease: WorktreeLease) -> bool:
    try:
        rm_res = await relay.call(
            node_id,
            "command/exec",
            {
                "command": [*_GIT_BASE, "worktree", "remove", lease.worktree_path],
                "cwd": lease.repo_root,
                "sandboxPolicy": _FULL_ACCESS,
            },
            timeout=_WORKTREE_TIMEOUT,
        )
        ok, _, _ = _exec_ok(rm_res)
        if not ok:
            return False
        await relay.call(
            node_id,
            "command/exec",
            {
                "command": [*_GIT_BASE, "branch", "-d", lease.branch],
                "cwd": lease.repo_root,
                "sandboxPolicy": _FULL_ACCESS,
            },
            timeout=_WORKTREE_TIMEOUT,
        )
        return True
    except (OctopError, Exception):
        logger.debug("worktree cleanup failed node=%s", node_id, exc_info=True)
        return False
