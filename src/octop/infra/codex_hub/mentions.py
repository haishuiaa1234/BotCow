"""Paths a Codex thread itself mentions — teammates may preview those.

Outside the node's workspaces a teammate may still read a file (or list a
directory) when the thread they are looking at names that exact path: a file
change, a command's cwd, an agent answer linking a document. They can already
read the thread, so opening what it points at grants nothing new; credential
files stay blocked (``workspace.readable`` rules are applied by the caller).
"""

from __future__ import annotations

import time
from collections.abc import Iterable, Iterator
from dataclasses import dataclass
from typing import Any, Protocol
from urllib.parse import unquote

from octop.infra.codex_hub.workspace import _windowsish, normalize_path

# Browser param naming the thread a preview comes from; stripped before relay.
THREAD_PARAM = "octopThreadId"
TTL = 30.0
# A miss refetches the thread (new turns may mention new files), at most this often.
REFRESH_AFTER = 3.0
_PATH_CHARS = frozenset("/._-~")


def resolve_dots(path: str) -> str:
    """Normalize and fold ``.`` / ``..`` segments (remote path, any flavour)."""
    norm = normalize_path(path)
    head = "/" if norm.startswith("/") else ""
    out: list[str] = []
    for seg in norm.split("/"):
        if seg in ("", "."):
            continue
        if seg == "..":
            if out and not (len(out) == 1 and out[0].endswith(":")):
                out.pop()
            continue
        out.append(seg)
    return head + "/".join(out)


def _strings(value: Any) -> Iterator[str]:
    if isinstance(value, str):
        yield value
    elif isinstance(value, dict):
        for v in value.values():
            yield from _strings(v)
    elif isinstance(value, list):
        for v in value:
            yield from _strings(v)


def _path_char(ch: str) -> bool:
    return ch.isalnum() or ch in _PATH_CHARS


def _contains(text: str, needle: str) -> bool:
    """``needle`` occurs in ``text`` as a whole path, not a prefix of a longer one."""
    start = 0
    while True:
        i = text.find(needle, start)
        if i < 0:
            return False
        before = text[i - 1] if i > 0 else ""
        end = i + len(needle)
        after = text[end] if end < len(text) else ""
        if after == "." and (end + 1 >= len(text) or not _path_char(text[end + 1])):
            after = ""  # sentence-ending period
        # "/d:/x" is the URL form of "d:/x".
        before_ok = not before or not _path_char(before) or (before == "/" and needle[1:2] == ":")
        if before_ok and not (after and _path_char(after)):
            return True
        start = i + 1


def _relative(target: str, base: str, fold: bool) -> str | None:
    t = [s for s in target.split("/") if s]
    b = [s for s in resolve_dots(base).split("/") if s]
    tf, bf = ([s.lower() for s in t], [s.lower() for s in b]) if fold else (t, b)
    n = 0
    while n < min(len(t), len(b)) and tf[n] == bf[n]:
        n += 1
    if n == 0:
        return None
    return "/".join([".."] * (len(b) - n) + t[n:]) or None


def mentioned(path: str, texts: Iterable[str], cwds: Iterable[str] = ()) -> bool:
    """Does any thread text name ``path`` (absolute, or relative to a thread cwd)?"""
    target = resolve_dots(path)
    fold = _windowsish(target)
    if fold:
        target = target.lower()
    if len([s for s in target.split("/") if s]) < 2:
        return False  # never a drive or filesystem root
    needles = {target}
    for cwd in cwds:
        rel = _relative(target, cwd, fold)
        if rel and "/" in rel:
            needles.add(rel)
    for raw in texts:
        text = unquote(raw).replace("\\", "/")
        if fold:
            text = text.lower()
        if any(_contains(text, n) for n in needles):
            return True
    return False


class RpcCaller(Protocol):
    async def call(self, node_id: str, method: str, params: dict[str, Any]) -> Any: ...


@dataclass
class _Entry:
    texts: list[str]
    cwds: list[str]
    at: float


async def read_thread(relay: RpcCaller, node_id: str, thread_id: str) -> tuple[Any, list[Any]]:
    try:
        res = await relay.call(
            node_id, "thread/read", {"threadId": thread_id, "includeTurns": True}
        )
        thread = (res or {}).get("thread") or {}
        return thread, list(thread.get("turns") or [])
    except Exception as exc:  # noqa: BLE001 - paginated threads need turns/list
        if "paginated" not in str(exc):
            raise
    res = await relay.call(node_id, "thread/read", {"threadId": thread_id})
    thread = (res or {}).get("thread") or {}
    turns: list[Any] = []
    cursor: str | None = None
    while True:
        page = await relay.call(
            node_id,
            "thread/turns/list",
            {
                "threadId": thread_id,
                "cursor": cursor,
                "limit": 100,
                "sortDirection": "asc",
                "itemsView": "full",
            },
        )
        turns.extend((page or {}).get("data") or [])
        cursor = (page or {}).get("nextCursor")
        if not cursor:
            return thread, turns


class ThreadMentions:
    """Per-thread cache of the strings a thread contains."""

    def __init__(self) -> None:
        self._cache: dict[tuple[str, str], _Entry] = {}

    def forget(self, node_id: str) -> None:
        for key in [k for k in self._cache if k[0] == node_id]:
            del self._cache[key]

    async def allows(self, relay: RpcCaller, node_id: str, thread_id: str, path: str) -> bool:
        key = (node_id, thread_id)
        entry = self._cache.get(key)
        age = time.monotonic() - entry.at if entry else None
        if entry is None or age is None or age > TTL:
            entry = await self._load(relay, node_id, thread_id)
        if mentioned(path, entry.texts, entry.cwds):
            return True
        if age is not None and age > REFRESH_AFTER and age <= TTL:
            entry = await self._load(relay, node_id, thread_id)
            return mentioned(path, entry.texts, entry.cwds)
        return False

    async def _load(self, relay: RpcCaller, node_id: str, thread_id: str) -> _Entry:
        thread, turns = await read_thread(relay, node_id, thread_id)
        cwds = [c for c in [thread.get("cwd")] if isinstance(c, str) and c]
        now = time.monotonic()
        entry = _Entry(texts=list(_strings(turns)), cwds=cwds, at=now)
        for stale in [k for k, e in self._cache.items() if now - e.at > TTL]:
            del self._cache[stale]
        self._cache[(node_id, thread_id)] = entry
        return entry
