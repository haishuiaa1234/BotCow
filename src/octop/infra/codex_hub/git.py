"""Git panel for Codex Hub: fixed git invocations run via app-server ``command/exec``.

The browser never sends a command line. It names an action from a small set,
and the hub builds the argv here. Read actions run under the machine's own
Codex sandbox. Write actions (stage / unstage / commit / switch branch) are
machine-owner only and need full access, because the Codex sandbox keeps
``.git`` read-only.
"""

from __future__ import annotations

import re
from typing import Any

READ_ACTIONS = frozenset({"status", "diff", "log", "branches"})
WRITE_ACTIONS = frozenset({"stage", "unstage", "commit", "checkout"})
MAX_FILES = 2000
_BASE = ["git", "-c", "core.quotepath=off", "-c", "color.ui=never"]
_BRANCH = re.compile(r"^(?!-)(?!.*\.\.)[\w./@+-]{1,200}$")
_SEP = "\x1f"


class GitRequestError(ValueError):
    """The requested git action or its arguments are invalid."""


def _top(path: str) -> str:
    """Pathspec relative to the repository root (status paths are), from any cwd."""
    return f":(top){path}"


def _paths(args: dict[str, Any]) -> list[str]:
    raw = args.get("paths")
    if not isinstance(raw, list) or not raw:
        raise GitRequestError("paths required")
    paths = [p for p in raw if isinstance(p, str) and p.strip()]
    if len(paths) != len(raw) or len(paths) > 500:
        raise GitRequestError("invalid paths")
    return [_top(p) for p in paths]


def build_git(action: str, args: dict[str, Any]) -> list[str]:
    if action == "status":
        return [*_BASE, "status", "--porcelain=v1", "-b", "--untracked-files=all"]
    if action == "diff":
        path = args.get("path")
        cmd = [*_BASE, "diff", "--no-ext-diff"]
        if args.get("staged"):
            cmd.append("--cached")
        cmd.append("--")
        if isinstance(path, str) and path:
            cmd.append(_top(path))
        return cmd
    if action == "log":
        return [*_BASE, "log", "-n", "50", "--pretty=format:%H%x1f%h%x1f%an%x1f%at%x1f%s"]
    if action == "branches":
        return [*_BASE, "branch", "--format=%(HEAD)%1f%(refname:short)"]
    if action == "stage":
        return [*_BASE, "add", "--", *_paths(args)]
    if action == "unstage":
        return [*_BASE, "restore", "--staged", "--", *_paths(args)]
    if action == "commit":
        message = args.get("message")
        if not isinstance(message, str) or not message.strip() or len(message) > 5000:
            raise GitRequestError("commit message required")
        return [*_BASE, "commit", "-m", message.strip()]
    if action == "checkout":
        branch = args.get("branch")
        if not isinstance(branch, str) or not _BRANCH.match(branch):
            raise GitRequestError("invalid branch name")
        return [*_BASE, "switch", branch]
    raise GitRequestError(f"unknown git action: {action}")


TOPLEVEL = [*_BASE, "rev-parse", "--show-toplevel"]


def parse_status(stdout: str) -> dict[str, Any]:
    branch: str | None = None
    upstream: str | None = None
    ahead = behind = 0
    files: list[dict[str, str]] = []
    for line in stdout.splitlines():
        if line.startswith("## "):
            head = line[3:]
            if head.startswith("No commits yet on "):
                branch = head[len("No commits yet on ") :]
                continue
            m = re.match(r"^(.*?)(?:\.\.\.(\S+))?(?: \[(.*)\])?$", head)
            if m:
                branch, upstream = m.group(1), m.group(2)
                for part in (m.group(3) or "").split(","):
                    n = re.search(r"(ahead|behind) (\d+)", part)
                    if n and n.group(1) == "ahead":
                        ahead = int(n.group(2))
                    elif n:
                        behind = int(n.group(2))
            continue
        if len(line) < 4 or len(files) >= MAX_FILES:
            continue
        path = line[3:]
        orig = None
        if " -> " in path:
            orig, path = path.split(" -> ", 1)
        entry = {"index": line[0], "worktree": line[1], "path": path}
        if orig:
            entry["orig"] = orig
        files.append(entry)
    return {
        "branch": branch,
        "upstream": upstream,
        "ahead": ahead,
        "behind": behind,
        "files": files,
        "truncated": len(files) >= MAX_FILES,
    }


def parse_log(stdout: str) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    for line in stdout.splitlines():
        parts = line.split(_SEP)
        if len(parts) == 5:
            sha, short, author, at, subject = parts
            out.append(
                {
                    "sha": sha,
                    "short": short,
                    "author": author,
                    "at": int(at) if at.isdigit() else 0,
                    "subject": subject,
                }
            )
    return out


def parse_branches(stdout: str) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    for line in stdout.splitlines():
        head, _, name = line.partition(_SEP)
        if name:
            out.append({"name": name, "current": head.strip() == "*"})
    return out


def shape_result(action: str, result: Any) -> dict[str, Any]:
    """Turn a ``command/exec`` result into the panel payload; raise on git failure."""
    res = result if isinstance(result, dict) else {}
    code = res.get("exitCode")
    stdout = str(res.get("stdout") or "")
    stderr = str(res.get("stderr") or "")
    if code not in (0, None):
        if action == "log" and "does not have any commits" in stderr:
            return {"commits": []}
        raise GitRequestError((stderr or stdout).strip()[:2000] or f"git exited with {code}")
    if action == "status":
        return parse_status(stdout)
    if action == "log":
        return {"commits": parse_log(stdout)}
    if action == "branches":
        return {"branches": parse_branches(stdout)}
    if action == "diff":
        return {"diff": stdout[:2_000_000], "truncated": len(stdout) > 2_000_000}
    return {"ok": True, "output": (stdout + stderr).strip()[:4000]}
