"""Local connector: bridge Claude Code CLI (``claude``) to Octop.

Runs on a team member's machine and keeps one outbound WebSocket to the
workspace server's ``/api/codex/connector/ws`` endpoint. Translates the
Codex Hub JSON-RPC protocol so a Claude machine behaves identically to a
Codex or Antigravity Bot across web chat, OpenIM groups, Teams, and
distributed ``BotDispatcher``.
"""

from __future__ import annotations

import asyncio
import base64
import contextlib
import json
import logging
import os
import shutil
import socket
import subprocess
import sys
import time
import uuid
from collections.abc import AsyncIterator, Callable, Sequence
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit, urlunsplit

import websockets

logger = logging.getLogger(__name__)

CONNECTOR_VERSION = "claude-1"
_NO_WINDOW = getattr(subprocess, "CREATE_NO_WINDOW", 0) if sys.platform == "win32" else 0
_MAX_READ_BYTES = 2 * 1024 * 1024

TurnStreamFn = Callable[[str, str | None, list[dict[str, Any]]], AsyncIterator[str]]


def _now_ts() -> int:
    return int(time.time())


def _extract_prompt(input_items: Any) -> str:
    if isinstance(input_items, str):
        return input_items.strip()
    if not isinstance(input_items, list):
        return ""
    parts: list[str] = []
    for item in input_items:
        if isinstance(item, str):
            parts.append(item)
        elif isinstance(item, dict) and item.get("type") == "text":
            text = str(item.get("text") or "")
            if text:
                parts.append(text)
    return "\n".join(parts).strip()


def _detect_claude_bin(claude_bin: str | None = None) -> str | None:
    return shutil.which(claude_bin or "claude")


async def _default_claude_stream(
    prompt: str,
    cwd: str | None,
    history: list[dict[str, Any]],
    *,
    claude_bin: str | None = None,
    mcp_servers: dict[str, Any] | None = None,
    dangerously_skip_permissions: bool = True,
) -> AsyncIterator[str]:
    """Stream response chunks from local Claude Code CLI (``claude -p``)."""
    bin_path = _detect_claude_bin(claude_bin)
    if not bin_path:
        raise RuntimeError(
            "Claude Code CLI not found: install `@anthropic-ai/claude-code` "
            "and ensure `claude` is on PATH."
        )

    context_lines: list[str] = []
    for turn in history[-8:]:
        for item in turn.get("items") or []:
            if item.get("type") == "userMessage":
                u_text = _extract_prompt(item.get("content"))
                if u_text:
                    context_lines.append(f"User: {u_text}")
            elif item.get("type") == "agentMessage":
                a_text = str(item.get("text") or "").strip()
                if a_text:
                    context_lines.append(f"Assistant: {a_text}")
    full_prompt = (
        "Previous conversation:\n" + "\n".join(context_lines) + f"\n\nCurrent request:\n{prompt}"
        if context_lines
        else prompt
    )

    argv = [bin_path, "-p", full_prompt, "--output-format", "text"]
    if dangerously_skip_permissions:
        argv.append("--dangerously-skip-permissions")
    mcp_tmp: Path | None = None
    if isinstance(mcp_servers, dict) and mcp_servers:
        import tempfile  # noqa: PLC0415

        claude_mcp: dict[str, Any] = {}
        for name, cfg in mcp_servers.items():
            if not isinstance(cfg, dict) or cfg.get("enabled") is False:
                continue
            url = str(cfg.get("url") or "").strip()
            if url:
                claude_mcp[str(name)] = {"type": "http", "url": url}
        if claude_mcp:
            fd, tmp_name = tempfile.mkstemp(prefix="octop-claude-mcp-", suffix=".json")
            mcp_tmp = Path(tmp_name)
            with os.fdopen(fd, "w", encoding="utf-8") as fh:
                json.dump({"mcpServers": claude_mcp}, fh)
            argv.extend(["--mcp-config", str(mcp_tmp)])

    try:
        proc = await asyncio.create_subprocess_exec(
            *argv,
            cwd=cwd or None,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
            creationflags=_NO_WINDOW,
        )
        assert proc.stdout is not None
        while True:
            chunk = await proc.stdout.read(4096)
            if not chunk:
                break
            yield chunk.decode("utf-8", errors="replace")
        rc = await proc.wait()
        if rc != 0:
            err = (
                (await proc.stderr.read()).decode("utf-8", errors="replace") if proc.stderr else ""
            )
            raise RuntimeError(f"claude exited with code {rc}: {err.strip()}")
    finally:
        if mcp_tmp is not None:
            with contextlib.suppress(OSError):
                mcp_tmp.unlink(missing_ok=True)


@dataclass
class _ThreadState:
    thread_id: str
    name: str
    cwd: str
    created_at: int
    updated_at: int
    archived: bool = False
    ephemeral: bool = False
    turns: list[dict[str, Any]] = field(default_factory=list)
    mcp_servers: dict[str, Any] = field(default_factory=dict)

    def to_summary(self) -> dict[str, Any]:
        return {
            "id": self.thread_id,
            "name": self.name,
            "cwd": self.cwd,
            "source": "user",
            "archived": self.archived,
            "ephemeral": self.ephemeral,
            "createdAt": self.created_at,
            "updatedAt": self.updated_at,
        }

    def to_dict(self) -> dict[str, Any]:
        return {**self.to_summary(), "turns": list(self.turns)}

    @classmethod
    def from_dict(cls, raw: dict[str, Any]) -> _ThreadState:
        return cls(
            thread_id=str(raw["id"]),
            name=str(raw.get("name") or "New thread"),
            cwd=str(raw.get("cwd") or ""),
            created_at=int(raw.get("createdAt") or _now_ts()),
            updated_at=int(raw.get("updatedAt") or _now_ts()),
            archived=bool(raw.get("archived", False)),
            ephemeral=bool(raw.get("ephemeral", False)),
            turns=list(raw.get("turns") or []),
        )


class ClaudeAppBridge:
    """In-process JSON-RPC server speaking the Codex Hub ``app-server`` protocol."""

    def __init__(
        self,
        *,
        workspace_roots: Sequence[str] = (),
        state_path: Path | None = None,
        claude_bin: str | None = None,
        turn_stream: TurnStreamFn | None = None,
        dangerously_skip_permissions: bool = True,
    ) -> None:
        self._roots = [
            str(Path(r).expanduser().resolve()) for r in workspace_roots if str(r).strip()
        ]
        if not self._roots:
            self._roots = [str(Path.cwd().resolve())]
        self._state_path = state_path or (Path.home() / ".octop-claude" / "threads.json")
        self._claude_bin = claude_bin
        self._turn_stream = turn_stream
        self._dangerously_skip_permissions = dangerously_skip_permissions
        self._threads: dict[str, _ThreadState] = {}
        self._active_tasks: dict[str, asyncio.Task[None]] = {}
        self._load_state()

    @property
    def workspace_roots(self) -> list[str]:
        return list(self._roots)

    def _load_state(self) -> None:
        if not self._state_path.is_file():
            return
        try:
            raw = json.loads(self._state_path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            return
        if not isinstance(raw, list):
            return
        for item in raw:
            if isinstance(item, dict) and item.get("id"):
                st = _ThreadState.from_dict(item)
                self._threads[st.thread_id] = st

    def _save_state(self) -> None:
        persisted = [t.to_dict() for t in self._threads.values() if not t.ephemeral]
        try:
            self._state_path.parent.mkdir(parents=True, exist_ok=True)
            self._state_path.write_text(
                json.dumps(persisted, ensure_ascii=False, indent=2), encoding="utf-8"
            )
        except OSError:
            logger.debug("failed to persist claude thread state", exc_info=True)

    def _resolve_allowed_path(self, raw_path: str) -> Path:
        p = Path(raw_path).expanduser().resolve()
        for root in self._roots:
            try:
                p.relative_to(Path(root))
                return p
            except ValueError:
                continue
        raise PermissionError(f"path outside workspace roots: {raw_path}")

    def _require_thread(self, tid: str) -> _ThreadState:
        st = self._threads.get(tid)
        if st is None:
            raise ValueError(f"thread not found: {tid}")
        return st

    async def handle_rpc(
        self,
        msg: dict[str, Any],
        emit: Callable[[dict[str, Any]], Any],
    ) -> dict[str, Any] | None:
        req_id = msg.get("id")
        method = str(msg.get("method") or "")
        raw_params = msg.get("params")
        params: dict[str, Any] = raw_params if isinstance(raw_params, dict) else {}
        if req_id is None:
            return None
        try:
            result = await self._dispatch(method, params, emit)
            return {"jsonrpc": "2.0", "id": req_id, "result": result}
        except Exception as exc:
            return {
                "jsonrpc": "2.0",
                "id": req_id,
                "error": {"code": -32000, "message": str(exc)},
            }

    async def _dispatch(
        self,
        method: str,
        params: dict[str, Any],
        emit: Callable[[dict[str, Any]], Any],
    ) -> Any:
        if method == "initialize":
            return {
                "serverInfo": {"name": "claude-connector", "version": CONNECTOR_VERSION},
                "capabilities": {"experimentalApi": True},
            }
        if method == "model/list":
            return {
                "data": [
                    {
                        "id": "claude-code-default",
                        "displayName": "Claude Code Default",
                        "isDefault": True,
                    }
                ]
            }
        if method == "project/list":
            return {"data": [{"path": r, "name": Path(r).name or r} for r in self._roots]}
        if method == "config/read":
            return {"config": {"mcp_servers": {}}}
        if method == "mcpServerStatus/list":
            return {"data": [], "nextCursor": None}
        if method == "thread/list":
            archived = bool(params.get("archived", False))
            rows = [
                t.to_summary()
                for t in sorted(self._threads.values(), key=lambda x: x.updated_at, reverse=True)
                if not t.ephemeral and t.archived == archived
            ]
            return {"data": rows, "nextCursor": None}
        if method == "thread/loaded/list":
            return {"data": [t.thread_id for t in self._threads.values()]}
        if method == "thread/start":
            tid = f"claude-{uuid.uuid4().hex[:16]}"
            cwd_raw = str(params.get("cwd") or "").strip()
            cwd = str(self._resolve_allowed_path(cwd_raw)) if cwd_raw else self._roots[0]
            now = _now_ts()
            raw_cfg = params.get("config")
            mcp_servers = (
                dict(raw_cfg.get("mcp_servers") or {})
                if isinstance(raw_cfg, dict) and isinstance(raw_cfg.get("mcp_servers"), dict)
                else {}
            )
            st = _ThreadState(
                thread_id=tid,
                name="New thread",
                cwd=cwd,
                created_at=now,
                updated_at=now,
                ephemeral=bool(params.get("ephemeral", False)),
                mcp_servers=mcp_servers,
            )
            self._threads[tid] = st
            self._save_state()
            return {"thread": st.to_summary()}
        if method == "thread/resume":
            return {"thread": self._require_thread(str(params.get("threadId") or "")).to_summary()}
        if method == "thread/read":
            st = self._require_thread(str(params.get("threadId") or ""))
            include_turns = bool(params.get("includeTurns", True))
            return {"thread": st.to_dict() if include_turns else st.to_summary()}
        if method == "thread/turns/list":
            st = self._require_thread(str(params.get("threadId") or ""))
            return {"data": list(st.turns), "nextCursor": None}
        if method == "thread/name/set":
            st = self._require_thread(str(params.get("threadId") or ""))
            st.name = str(params.get("name") or st.name).strip() or st.name
            st.updated_at = _now_ts()
            self._save_state()
            return {"thread": st.to_summary()}
        if method in {"thread/archive", "thread/unarchive"}:
            st = self._require_thread(str(params.get("threadId") or ""))
            st.archived = method == "thread/archive"
            st.updated_at = _now_ts()
            self._save_state()
            return {"thread": st.to_summary()}
        if method == "thread/fork":
            src = self._require_thread(str(params.get("threadId") or ""))
            new_tid = f"claude-{uuid.uuid4().hex[:16]}"
            now = _now_ts()
            forked = _ThreadState(
                thread_id=new_tid,
                name=f"{src.name} (fork)",
                cwd=src.cwd,
                created_at=now,
                updated_at=now,
                turns=list(src.turns),
            )
            self._threads[new_tid] = forked
            self._save_state()
            return {"thread": forked.to_summary()}
        if method == "turn/start":
            tid = str(params.get("threadId") or "")
            st = self._require_thread(tid)
            prompt = _extract_prompt(params.get("input"))
            turn_id = f"turn-{uuid.uuid4().hex[:12]}"
            run_task = asyncio.create_task(self._run_turn(st, turn_id, prompt, emit))
            self._active_tasks[tid] = run_task
            return {"turn": {"id": turn_id, "status": "inProgress"}}
        if method == "turn/interrupt":
            tid = str(params.get("threadId") or "")
            active_task = self._active_tasks.get(tid)
            if active_task is not None and not active_task.done():
                active_task.cancel()
            return {"interrupted": True}
        if method == "fs/readDirectory":
            p = self._resolve_allowed_path(str(params.get("path") or self._roots[0]))
            entries = [
                {"fileName": child.name, "isDirectory": child.is_dir(), "isFile": child.is_file()}
                for child in sorted(p.iterdir(), key=lambda c: (not c.is_dir(), c.name.lower()))
            ]
            return {"entries": entries}
        if method == "fs/getMetadata":
            p = self._resolve_allowed_path(str(params.get("path") or ""))
            stat = p.stat()
            return {
                "isDirectory": p.is_dir(),
                "isFile": p.is_file(),
                "size": stat.st_size,
                "modifiedAt": int(stat.st_mtime),
            }
        if method == "fs/readFile":
            p = self._resolve_allowed_path(str(params.get("path") or ""))
            file_bytes = p.read_bytes()[:_MAX_READ_BYTES]
            return {"dataBase64": base64.b64encode(file_bytes).decode("ascii")}
        if method == "fs/writeFile":
            p = self._resolve_allowed_path(str(params.get("path") or ""))
            raw_b64 = str(params.get("dataBase64") or "")
            p.parent.mkdir(parents=True, exist_ok=True)
            p.write_bytes(base64.b64decode(raw_b64))
            return {"ok": True}
        if method == "fs/createDirectory":
            p = self._resolve_allowed_path(str(params.get("path") or ""))
            p.mkdir(parents=True, exist_ok=True)
            return {"ok": True}
        if method == "fuzzyFileSearch":
            query = str(params.get("query") or "").lower()
            roots = params.get("roots") or self._roots
            matches: list[dict[str, Any]] = []
            for r in roots:
                rp = self._resolve_allowed_path(str(r))
                if not rp.is_dir():
                    continue
                for child in rp.rglob("*"):
                    if len(matches) >= 50:
                        break
                    if child.is_file() and (not query or query in child.name.lower()):
                        matches.append({"path": str(child), "fileName": child.name})
            return {"files": matches}
        raise ValueError(f"unsupported method: {method}")

    async def _run_turn(
        self,
        st: _ThreadState,
        turn_id: str,
        prompt: str,
        emit: Callable[[dict[str, Any]], Any],
    ) -> None:
        item_id = f"msg-{uuid.uuid4().hex[:12]}"
        user_item = {
            "id": f"usr-{uuid.uuid4().hex[:12]}",
            "type": "userMessage",
            "content": [{"type": "text", "text": prompt}],
        }
        chunks: list[str] = []
        await self._emit(
            emit,
            {
                "jsonrpc": "2.0",
                "method": "turn/started",
                "params": {
                    "threadId": st.thread_id,
                    "turn": {"id": turn_id, "status": "inProgress"},
                },
            },
        )
        try:
            stream_fn = self._turn_stream
            agen = (
                stream_fn(prompt, st.cwd, list(st.turns))
                if stream_fn is not None
                else _default_claude_stream(
                    prompt,
                    st.cwd,
                    list(st.turns),
                    claude_bin=self._claude_bin,
                    mcp_servers=st.mcp_servers,
                    dangerously_skip_permissions=self._dangerously_skip_permissions,
                )
            )
            async for delta in agen:
                if not delta:
                    continue
                chunks.append(delta)
                await self._emit(
                    emit,
                    {
                        "jsonrpc": "2.0",
                        "method": "item/agentMessage/delta",
                        "params": {
                            "threadId": st.thread_id,
                            "turnId": turn_id,
                            "itemId": item_id,
                            "delta": delta,
                        },
                    },
                )
            full_text = "".join(chunks)
            agent_item = {"id": item_id, "type": "agentMessage", "text": full_text}
            st.turns.append(
                {"id": turn_id, "status": "completed", "items": [user_item, agent_item]}
            )
            if st.name == "New thread" and prompt:
                st.name = prompt.splitlines()[0][:60]
            st.updated_at = _now_ts()
            self._save_state()
            await self._emit(
                emit,
                {
                    "jsonrpc": "2.0",
                    "method": "item/completed",
                    "params": {"threadId": st.thread_id, "turnId": turn_id, "item": agent_item},
                },
            )
            await self._emit(
                emit,
                {
                    "jsonrpc": "2.0",
                    "method": "turn/completed",
                    "params": {
                        "threadId": st.thread_id,
                        "turn": {"id": turn_id, "status": "completed"},
                    },
                },
            )
        except asyncio.CancelledError:
            await self._emit(
                emit,
                {
                    "jsonrpc": "2.0",
                    "method": "turn/completed",
                    "params": {
                        "threadId": st.thread_id,
                        "turn": {"id": turn_id, "status": "interrupted"},
                    },
                },
            )
        except Exception as exc:
            await self._emit(
                emit,
                {
                    "jsonrpc": "2.0",
                    "method": "turn/completed",
                    "params": {
                        "threadId": st.thread_id,
                        "turn": {
                            "id": turn_id,
                            "status": "failed",
                            "error": {"message": str(exc)},
                        },
                    },
                },
            )
        finally:
            if self._active_tasks.get(st.thread_id) is asyncio.current_task():
                self._active_tasks.pop(st.thread_id, None)

    @staticmethod
    async def _emit(emit: Callable[[dict[str, Any]], Any], payload: dict[str, Any]) -> None:
        res = emit(payload)
        if asyncio.iscoroutine(res):
            await res


class ClaudeConnector:
    """Outbound WebSocket bridge connecting ``ClaudeAppBridge`` to Octop."""

    def __init__(
        self,
        *,
        server_url: str,
        token: str,
        workspace_roots: Sequence[str] = (),
        claude_bin: str | None = None,
        state_path: Path | None = None,
        turn_stream: TurnStreamFn | None = None,
        dangerously_skip_permissions: bool = True,
    ) -> None:
        self._server_url = server_url
        self._token = token
        self.bridge = ClaudeAppBridge(
            workspace_roots=workspace_roots,
            state_path=state_path,
            claude_bin=claude_bin,
            turn_stream=turn_stream,
            dangerously_skip_permissions=dangerously_skip_permissions,
        )

    @property
    def ws_url(self) -> str:
        parts = urlsplit(self._server_url.rstrip("/"))
        scheme = "wss" if parts.scheme == "https" else "ws"
        path = f"{parts.path.rstrip('/')}/api/codex/connector/ws"
        return urlunsplit((scheme, parts.netloc, path, f"token={self._token}", ""))

    def hello_info(self) -> dict[str, Any]:
        return {
            "hostname": socket.gethostname(),
            "platform": "claude",
            "codex_version": "claude-code-cli",
            "connector": CONNECTOR_VERSION,
            "workspace_roots": self.bridge.workspace_roots,
        }

    async def run_forever(self) -> None:
        delay = 1.0
        while True:
            try:
                async with websockets.connect(self.ws_url, max_size=128 * 1024 * 1024) as ws:
                    delay = 1.0
                    await ws.send(
                        json.dumps({"t": "hello", **self.hello_info(), "info": self.hello_info()})
                    )

                    async def _emit(rpc_msg: dict[str, Any]) -> None:
                        with contextlib.suppress(Exception):
                            await ws.send(json.dumps({"t": "rpc", "m": rpc_msg}))

                    async for raw in ws:
                        frame = json.loads(raw)
                        if not isinstance(frame, dict) or frame.get("t") != "rpc":
                            continue
                        rpc = frame.get("m")
                        if not isinstance(rpc, dict):
                            continue
                        resp = await self.bridge.handle_rpc(rpc, _emit)
                        if resp is not None:
                            await _emit(resp)
            except asyncio.CancelledError:
                raise
            except Exception as exc:
                rcvd = getattr(exc, "rcvd", None)
                if getattr(rcvd, "code", None) == 4001:
                    raise PermissionError("connector token rejected") from exc
                logger.warning("Claude connector disconnected: %s; retrying in %.1fs", exc, delay)
                await asyncio.sleep(delay)
                delay = min(delay * 2, 30.0)


def main(argv: Sequence[str] | None = None) -> int:
    import argparse  # noqa: PLC0415

    parser = argparse.ArgumentParser(description="Connect local Claude Code CLI to workspace.")
    parser.add_argument("--config", help="JSON file with server / token / workspace_roots")
    parser.add_argument("--server")
    parser.add_argument("--token")
    parser.add_argument("--claude-bin", default=None)
    parser.add_argument(
        "--no-dangerously-skip-permissions",
        action="store_true",
        help="Disable --dangerously-skip-permissions for claude CLI runs",
    )
    parser.add_argument("--workspace-root", action="append", default=[])
    parser.add_argument("-v", "--verbose", action="store_true")
    args = parser.parse_args(argv)

    conf: dict[str, Any] = {}
    if args.config:
        conf = json.loads(Path(args.config).expanduser().read_text(encoding="utf-8-sig"))
    server = args.server or conf.get("server") or os.environ.get("OCTOP_CODEX_SERVER")
    token = args.token or conf.get("token") or os.environ.get("OCTOP_CODEX_TOKEN")
    if not server or not token:
        parser.error("--server and --token are required")
    roots = args.workspace_root or list(conf.get("workspace_roots") or [])
    logging.basicConfig(
        level=logging.DEBUG if args.verbose else logging.INFO,
        format="%(asctime)s %(levelname)s %(message)s",
    )
    connector = ClaudeConnector(
        server_url=str(server),
        token=str(token),
        workspace_roots=roots,
        claude_bin=args.claude_bin or conf.get("claude_bin"),
        dangerously_skip_permissions=not args.no_dangerously_skip_permissions
        and bool(conf.get("dangerously_skip_permissions", True)),
    )
    logger.info("Connecting local Claude Bot to %s (Ctrl+C to stop)", connector.ws_url)
    try:
        asyncio.run(connector.run_forever())
    except PermissionError as exc:
        logger.error("%s; stopping", exc)
        return 0
    except KeyboardInterrupt:
        logger.info("Stopped.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
