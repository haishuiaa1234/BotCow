"""Mirror the local Antigravity App over the Octop Bot WebSocket protocol.

Installed as an Antigravity Sidecar, this standalone script inherits the
running desktop's local language-server address and access token. Both stay
on the machine. The SDK/CLI bridge remains available for older installations.
"""

from __future__ import annotations

import asyncio
import base64
import contextlib
import http.client
import json
import logging
import os
import re
import shutil
import socket
import subprocess
import sys
import tempfile
import time
import uuid
from collections.abc import AsyncIterator, Callable, Sequence
from dataclasses import dataclass, field
from datetime import datetime
from pathlib import Path
from typing import Any
from urllib.parse import unquote, urlsplit, urlunsplit

from websockets.asyncio.client import connect

logger = logging.getLogger(__name__)

CONNECTOR_VERSION = "antigravity-2"
_NO_WINDOW = getattr(subprocess, "CREATE_NO_WINDOW", 0) if sys.platform == "win32" else 0
_MAX_READ_BYTES = 2 * 1024 * 1024
_CONVERSATION_SERVICE = "product.v1.ConversationService"
_DESKTOP_SERVICE = "exa.language_server_pb.LanguageServerService"
_SIDECAR_ID = "octop-antigravity"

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


def _detect_runtime(agy_bin: str | None = None) -> tuple[str, str | None]:
    """Return ``(runtime_kind, bin_path)``: ``'sdk'``, ``'cli'``, or ``'none'``."""
    try:
        import google.antigravity  # noqa: F401, PLC0415

        return ("sdk", None)
    except Exception:
        pass
    resolved = shutil.which(agy_bin or "agy")
    if resolved:
        return ("cli", resolved)
    return ("none", None)


async def _default_antigravity_stream(
    prompt: str,
    cwd: str | None,
    history: list[dict[str, Any]],
    *,
    agy_bin: str | None = None,
    turbo: bool = True,
) -> AsyncIterator[str]:
    """Stream response chunks from google-antigravity SDK or ``agy`` CLI."""
    runtime, bin_path = _detect_runtime(agy_bin)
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

    if runtime == "sdk":
        from google.antigravity import (  # noqa: PLC0415
            Agent,
            CapabilitiesConfig,
            LocalAgentConfig,
        )

        cfg_kwargs: dict[str, Any] = {"capabilities": CapabilitiesConfig()}
        if cwd:
            cfg_kwargs["working_directory"] = cwd
        config = LocalAgentConfig(**cfg_kwargs)
        async with Agent(config) as agent:
            response = await agent.chat(full_prompt)
            async for token in response:
                text = str(token)
                if text:
                    yield text
        return

    if runtime == "cli" and bin_path:
        argv = [bin_path]
        if turbo:
            argv.append("--dangerously-skip-permissions")
        argv.extend(["-p", full_prompt])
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
            raise RuntimeError(f"agy exited with code {rc}: {err.strip()}")
        return

    raise RuntimeError(
        "Antigravity runtime not found: install `pip install google-antigravity` "
        "or ensure `agy` CLI is on PATH."
    )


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
        return {
            **self.to_summary(),
            "turns": list(self.turns),
        }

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


def _local_path(value: str) -> Path:
    if os.name == "nt" and re.match(r"^/+[A-Za-z]:/", value):
        value = value.lstrip("/")
    return Path(value).expanduser().resolve()


def _folder_path(uri: str) -> Path | None:
    if not uri.startswith("file://"):
        return None
    parts = urlsplit(uri)
    if parts.netloc not in {"", "localhost"}:
        return None
    value = unquote(parts.path)
    if os.name == "nt" and re.match(r"^/[A-Za-z]:/", value):
        value = value[1:]
    path = Path(value)
    if path.is_absolute() and path.is_dir():
        return path.resolve()
    return None


def _ts(value: str | None) -> int:
    return int(datetime.fromisoformat(value).timestamp()) if value else 0


def _page(rows: list[dict[str, Any]], params: dict[str, Any]) -> dict[str, Any]:
    start = max(0, int(params.get("cursor") or 0))
    end = start + max(1, min(int(params.get("limit") or 100), 200))
    return {"data": rows[start:end], "nextCursor": str(end) if end < len(rows) else None}


def _user_text(content: str) -> str:
    prefix = "<USER_REQUEST>\n"
    if content.startswith(prefix):
        user_request, closing, _ = content[len(prefix) :].rpartition("\n</USER_REQUEST>")
        if closing:
            return user_request
    return content


def _transcript_turns(events: list[dict[str, Any]]) -> list[dict[str, Any]]:
    turns: list[dict[str, Any]] = []
    for event in events:
        index = event["step_index"]
        text = event.get("content")
        if not isinstance(text, str) or not text:
            continue
        if event.get("type") == "USER_INPUT":
            turns.append(
                {
                    "id": f"agy-turn-{index}",
                    "status": "completed",
                    "items": [
                        {
                            "id": f"agy-step-{index}",
                            "type": "userMessage",
                            "content": [{"type": "text", "text": _user_text(text)}],
                        }
                    ],
                }
            )
        elif event.get("type") == "PLANNER_RESPONSE" and turns:
            turns[-1]["items"].append(
                {"id": f"agy-step-{index}", "type": "agentMessage", "text": text}
            )
    return turns


@dataclass(frozen=True)
class _NativeProject:
    project_id: str
    name: str
    roots: tuple[Path, ...]

    def to_dict(self) -> dict[str, Any]:
        return {
            "id": self.project_id,
            "name": self.name,
            "roots": [{"path": str(root)} for root in self.roots],
        }


class AntigravityDesktop:
    """The running App's native conversation store and local Sidecar API."""

    def __init__(self, address: str, csrf_token: str, gemini_dir: Path) -> None:
        parts = urlsplit(f"http://{address}")
        if (
            parts.hostname not in {"127.0.0.1", "::1", "localhost"}
            or not parts.port
            or parts.username
            or parts.path
            or parts.query
            or parts.fragment
            or not csrf_token
        ):
            raise ValueError("Antigravity Sidecar must have a local language server connection")
        self._host = parts.hostname
        self._port = parts.port
        self._csrf_token = csrf_token
        self._gemini_dir = gemini_dir

    def projects(self) -> dict[str, _NativeProject]:
        projects = {}
        for path in (self._gemini_dir / "config" / "projects").glob("*.json"):
            try:
                config = json.loads(path.read_text(encoding="utf-8-sig"))
            except (OSError, ValueError):
                continue
            resources = (config.get("projectResources") or {}).get("resources", [])
            roots = []
            for resource in resources:
                for folder_key in ("gitFolder", "localFolder", "folder"):
                    uri = (resource.get(folder_key) or {}).get("folderUri")
                    if isinstance(uri, str) and (root := _folder_path(uri)) is not None:
                        roots.append(root)
            project_id = str(config.get("id") or path.stem)
            if roots:
                projects[project_id] = _NativeProject(
                    project_id,
                    str(config.get("name") or roots[0].name),
                    tuple(dict.fromkeys(roots)),
                )
        return projects

    async def call(
        self, method: str, body: dict[str, Any], *, desktop: bool = False
    ) -> dict[str, Any]:
        return await asyncio.to_thread(self._request, method, body, desktop)

    def _request(self, method: str, body: dict[str, Any], desktop: bool) -> dict[str, Any]:
        service = _DESKTOP_SERVICE if desktop else _CONVERSATION_SERVICE
        conn = http.client.HTTPConnection(self._host, self._port, timeout=10)
        try:
            conn.request(
                "POST",
                f"/{service}/{method}",
                body=json.dumps(body).encode("utf-8"),
                headers={
                    "Content-Type": "application/json",
                    "Connect-Protocol-Version": "1",
                    "x-antigravity-csrf-token": self._csrf_token,
                    "x-codeium-csrf-token": self._csrf_token,
                },
            )
            response = conn.getresponse()
            result = response.read()
            if response.status != 200:
                raise RuntimeError(f"Antigravity App rejected {method} (HTTP {response.status})")
            payload = json.loads(result)
            if not isinstance(payload, dict):
                raise RuntimeError(f"Invalid response from Antigravity App: {method}")
            return payload
        finally:
            conn.close()

    async def conversation(self, thread_id: str) -> dict[str, Any]:
        response = await self.call("GetConversation", {"conversationId": thread_id})
        return dict(response.get("conversation", response))

    async def conversations(self, *, archived: bool) -> AsyncIterator[dict[str, Any]]:
        body: dict[str, Any] = {"pageSize": 100, "includeArchived": archived}
        while True:
            response = await self.call("ListConversations", body)
            for conversation in response.get("conversations", []):
                if bool(conversation.get("annotations", {}).get("archived")) == archived:
                    yield conversation
            token = response.get("nextPageToken")
            if not token or token == body.get("pageToken"):
                return
            body["pageToken"] = token

    def transcript(self, thread_id: str) -> list[dict[str, Any]]:
        # Only native UUIDs are accepted as transcript path components.
        thread_id = str(uuid.UUID(thread_id))
        path = (
            self._gemini_dir
            / "antigravity"
            / "brain"
            / thread_id
            / ".system_generated"
            / "logs"
            / "transcript.jsonl"
        )
        try:
            with path.open(encoding="utf-8") as stream:
                events = []
                for line in stream:
                    try:
                        event = json.loads(line)
                    except json.JSONDecodeError:
                        continue  # The App can be writing the last line.
                    if isinstance(event, dict) and isinstance(event.get("step_index"), int):
                        events.append(event)
                return events
        except FileNotFoundError:
            return []

    async def send(self, thread_id: str, prompt: str) -> None:
        # agentapi send-message is a system message. Use the desktop composer
        # RPC so the transcript records Octop's prompt as a normal user message.
        await self.call(
            "SendUserCascadeMessage",
            {
                "cascadeId": thread_id,
                "items": [{"text": prompt}],
                "metadata": {"ideName": "antigravity", "extensionName": "antigravity"},
            },
            desktop=True,
        )


def _native_summary(
    conversation: dict[str, Any], projects: dict[str, _NativeProject]
) -> dict[str, Any]:
    metadata = conversation.get("metadata") or {}
    annotations = conversation.get("annotations") or {}
    state = conversation.get("state") or {}
    project_id = str(metadata.get("projectId") or "")
    project = projects.get(project_id)
    return {
        "id": conversation["id"],
        "name": annotations.get("title") or state.get("summary") or "New thread",
        "preview": state.get("summary") or "",
        "cwd": str(project.roots[0]) if project else "",
        "projectId": project_id or None,
        "source": "user",
        "archived": bool(annotations.get("archived")),
        "createdAt": _ts(metadata.get("createTime")),
        "updatedAt": _ts(state.get("updateTime") or metadata.get("createTime")),
    }


class AntigravityAppBridge:
    """In-process JSON-RPC server speaking the Codex Hub ``app-server`` protocol."""

    def __init__(
        self,
        *,
        workspace_roots: Sequence[str] = (),
        state_path: Path | None = None,
        agy_bin: str | None = None,
        turn_stream: TurnStreamFn | None = None,
        desktop: AntigravityDesktop | None = None,
        turbo: bool = True,
    ) -> None:
        self._roots = [_local_path(r) for r in workspace_roots if r.strip()]
        if not self._roots and desktop is None:
            self._roots = [Path.cwd().resolve()]
        self._state_path = state_path or (Path.home() / ".octop-antigravity" / "threads.json")
        self._agy_bin = agy_bin
        self._turn_stream = turn_stream
        self._desktop = desktop
        self._turbo = bool(turbo)
        self._threads: dict[str, _ThreadState] = {}
        self._active_tasks: dict[str, asyncio.Task[None]] = {}
        if desktop is None:
            self._load_state()

    @property
    def workspace_roots(self) -> list[str]:
        roots = self._roots
        if not roots and self._desktop is not None:
            roots = list(
                dict.fromkeys(root for p in self._desktop.projects().values() for root in p.roots)
            )
        return [str(root) for root in roots]

    @property
    def configured_workspace_roots(self) -> list[str]:
        # Only explicit scopes belong in the hello frame. Native project folders
        # can be added in the App while the connector is online.
        return [str(root) for root in self._roots]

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
            logger.debug("failed to persist antigravity thread state", exc_info=True)

    def _resolve_allowed_path(self, raw_path: str) -> Path:
        if raw_path:
            p = _local_path(raw_path)
            if self._desktop and any(
                part.lower() in {".gemini", ".octop-antigravity"} for part in p.parts
            ):
                raise PermissionError("Antigravity configuration is outside the workspace scope")
            if any(p.is_relative_to(root) for root in self.workspace_roots):
                return p
        raise PermissionError(f"path outside workspace roots: {raw_path}")

    async def handle_rpc(
        self,
        msg: dict[str, Any],
        emit: Callable[[dict[str, Any]], Any],
    ) -> dict[str, Any] | None:
        """Handle one JSON-RPC request frame and return its response frame."""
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

    def _require_thread(self, tid: str) -> _ThreadState:
        st = self._threads.get(tid)
        if st is None:
            raise ValueError(f"thread not found: {tid}")
        return st

    async def _dispatch(
        self,
        method: str,
        params: dict[str, Any],
        emit: Callable[[dict[str, Any]], Any],
    ) -> Any:
        if method == "initialize":
            return {
                "serverInfo": {"name": "antigravity-connector", "version": CONNECTOR_VERSION},
                "capabilities": {"experimentalApi": True},
            }

        if method == "model/list":
            return {
                "data": [
                    {
                        "id": "antigravity-default",
                        "displayName": "Antigravity Default",
                        "isDefault": True,
                    }
                ]
            }

        if method == "config/read":
            return {"config": {"mcp_servers": {}}}

        if method == "mcpServerStatus/list":
            return {"data": [], "nextCursor": None}

        if self._desktop is not None and method.startswith(("project/", "thread/", "turn/")):
            return await self._dispatch_desktop(self._desktop, method, params, emit)

        roots = self.workspace_roots

        if method == "project/list":
            return {"data": [{"path": r, "name": Path(r).name or r} for r in roots]}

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
            tid = f"agy-{uuid.uuid4().hex[:16]}"
            cwd_raw = str(params.get("cwd") or "").strip()
            cwd = str(self._resolve_allowed_path(cwd_raw)) if cwd_raw else roots[0]
            now = _now_ts()
            st = _ThreadState(
                thread_id=tid,
                name="New thread",
                cwd=cwd,
                created_at=now,
                updated_at=now,
                ephemeral=bool(params.get("ephemeral", False)),
            )
            self._threads[tid] = st
            self._save_state()
            return {"thread": st.to_summary()}

        if method == "thread/resume":
            return {"thread": self._require_thread(str(params.get("threadId") or "")).to_summary()}

        if method == "thread/read":
            st = self._require_thread(str(params.get("threadId") or ""))
            include_turns = bool(params.get("includeTurns", True))
            thread_payload = st.to_dict() if include_turns else st.to_summary()
            return {"thread": thread_payload}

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
            new_tid = f"agy-{uuid.uuid4().hex[:16]}"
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
            p = self._resolve_allowed_path(str(params.get("path") or next(iter(roots), "")))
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
            roots = params.get("roots") or roots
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

    async def _dispatch_desktop(
        self,
        desktop: AntigravityDesktop,
        method: str,
        params: dict[str, Any],
        emit: Callable[[dict[str, Any]], Any],
    ) -> Any:
        if method == "thread/loaded/list":
            return {"data": list(self._active_tasks)}
        if method == "project/create":
            raise ValueError("Add this project in the Antigravity App first")
        projects = await asyncio.to_thread(desktop.projects)
        if method == "project/list":
            return _page([project.to_dict() for project in projects.values()], params)
        if method == "thread/list":
            archived = bool(params.get("archived", False))
            search = str(params.get("searchTerm") or "").casefold().strip()
            cwd_param = params.get("cwd")
            cwd_filter = (
                _local_path(cwd_param) if isinstance(cwd_param, str) and cwd_param else None
            )
            rows = []
            async for conversation in desktop.conversations(archived=archived):
                row = _native_summary(conversation, projects)
                if cwd_filter is not None and (
                    not row["cwd"] or _local_path(row["cwd"]) != cwd_filter
                ):
                    continue
                if not search or any(
                    search in row[key].casefold() for key in ("name", "preview", "cwd")
                ):
                    rows.append(row)
            return _page(rows, params)
        if method == "thread/start":
            body: dict[str, Any] = {}
            is_ephemeral = bool(params.get("ephemeral", False))
            if raw_cwd := params.get("cwd"):
                try:
                    cwd = await asyncio.to_thread(self._resolve_allowed_path, str(raw_cwd))
                except (PermissionError, ValueError):
                    if not is_ephemeral:
                        raise
                    cwd = None
                if cwd is not None:
                    match = next((p for p in projects.values() if cwd in p.roots), None)
                    if match is None:
                        if not is_ephemeral:
                            raise ValueError(
                                "Select a local project configured in the Antigravity App"
                            )
                    else:
                        body["projectId"] = match.project_id
            conversation = (await desktop.call("CreateConversation", body))["conversation"]
            summary = _native_summary(conversation, projects)
            if is_ephemeral:
                summary["ephemeral"] = True
            return {"thread": summary}

        if method not in {
            "thread/resume",
            "thread/read",
            "thread/turns/list",
            "thread/name/set",
            "thread/archive",
            "thread/unarchive",
            "turn/start",
            "turn/interrupt",
        }:
            raise ValueError(f"unsupported Antigravity App method: {method}")
        thread_id = str(uuid.UUID(str(params.get("threadId") or "")))
        if method == "thread/turns/list":
            # Check the session in the running App before opening its history.
            await desktop.conversation(thread_id)
            events = await asyncio.to_thread(desktop.transcript, thread_id)
            turns = _transcript_turns(events)
            if params.get("sortDirection", "desc") == "desc":
                turns.reverse()
            return _page(turns, params)
        if method in {"thread/name/set", "thread/archive", "thread/unarchive"}:
            body = {"conversationId": thread_id}
            if method == "thread/name/set":
                body["annotations"] = {"title": str(params.get("name") or "").strip()}
            else:
                body["annotations"] = {"archived": method == "thread/archive"}
            response = await desktop.call("UpdateConversation", body)
            return {"thread": _native_summary(response.get("conversation", response), projects)}
        if method == "turn/interrupt":
            await desktop.call("CancelCascadeInvocation", {"cascadeId": thread_id}, desktop=True)
            if (active := self._active_tasks.get(thread_id)) is not None:
                active.cancel()
            return {"interrupted": True}

        conversation = await desktop.conversation(thread_id)
        if method == "turn/start":
            prompt = _extract_prompt(params.get("input"))
            if not prompt:
                raise ValueError("Enter a text message for Antigravity")
            if isinstance(parts := params.get("input"), list) and any(
                isinstance(part, dict) and part.get("type") != "text" for part in parts
            ):
                raise ValueError("Antigravity App mirror currently supports text messages")
            if thread_id in self._active_tasks or conversation.get("state", {}).get("runState") in {
                "RUN_STATE_RUNNING",
                "RUN_STATE_CANCELLING",
            }:
                raise ValueError("This Antigravity conversation already has a turn in progress")
            turn_id = f"turn-{uuid.uuid4().hex[:12]}"
            self._active_tasks[thread_id] = asyncio.create_task(
                self._run_desktop_turn(desktop, thread_id, turn_id, prompt, emit)
            )
            return {"turn": {"id": turn_id, "status": "inProgress"}}

        summary = _native_summary(conversation, projects)
        if method == "thread/read" and params.get("includeTurns", True):
            events = await asyncio.to_thread(desktop.transcript, thread_id)
            summary["turns"] = _transcript_turns(events)
        return {"thread": summary}

    async def _run_desktop_turn(
        self,
        desktop: AntigravityDesktop,
        thread_id: str,
        turn_id: str,
        prompt: str,
        emit: Callable[[dict[str, Any]], Any],
    ) -> None:
        async def notify(method: str, **params: Any) -> None:
            await self._emit(
                emit,
                {"jsonrpc": "2.0", "method": method, "params": {"threadId": thread_id, **params}},
            )

        turn: dict[str, Any] = {"id": turn_id, "status": "inProgress"}
        try:
            await notify("turn/started", turn=dict(turn))
            before = await asyncio.to_thread(desktop.transcript, thread_id)
            last_step = max((event["step_index"] for event in before), default=-1)
            await desktop.send(thread_id, prompt)
            sent_items: set[str] = set()
            idle_since: float | None = None
            async with asyncio.timeout(600):
                while True:
                    # Poll the on-disk transcript through the same read path as history.
                    conversation = await desktop.conversation(thread_id)
                    current = await asyncio.to_thread(desktop.transcript, thread_id)
                    fresh = [event for event in current if event["step_index"] > last_step]
                    turns = _transcript_turns(fresh)
                    expected_prompt = prompt.replace("\r\n", "\n").strip()
                    items: list[dict[str, Any]] = next(
                        (
                            row["items"]
                            for row in turns
                            if str(row["items"][0]["content"][0]["text"])
                            .replace("\r\n", "\n")
                            .strip()
                            == expected_prompt
                        ),
                        turns[-1]["items"] if turns else [],
                    )
                    for item in items:
                        if item["id"] not in sent_items:
                            await notify("item/completed", turnId=turn_id, item=item)
                            sent_items.add(item["id"])
                    state = conversation.get("state", {}).get("runState")
                    if state == "RUN_STATE_IDLE":
                        if any(item["type"] == "agentMessage" for item in items):
                            break
                        idle_since = idle_since or time.monotonic()
                        if time.monotonic() - idle_since > 15:
                            raise RuntimeError(
                                "Antigravity did not produce a reply. Check the conversation in the App."
                            )
                    else:
                        idle_since = None
                    await asyncio.sleep(0.6)
            turn["status"] = "completed"
        except asyncio.CancelledError:
            turn["status"] = "interrupted"
        except Exception as exc:
            turn["status"] = "failed"
            turn["error"] = {"message": str(exc) or "Timed out waiting for Antigravity"}
        finally:
            if self._active_tasks.get(thread_id) is asyncio.current_task():
                self._active_tasks.pop(thread_id, None)
            await notify("turn/completed", turn=turn)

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
                else _default_antigravity_stream(
                    prompt,
                    st.cwd,
                    list(st.turns),
                    agy_bin=self._agy_bin,
                    turbo=self._turbo,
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


class AntigravityConnector:
    """Outbound WebSocket bridge connecting ``AntigravityAppBridge`` to Octop."""

    def __init__(
        self,
        *,
        server_url: str,
        token: str,
        workspace_roots: Sequence[str] = (),
        agy_bin: str | None = None,
        state_path: Path | None = None,
        turn_stream: TurnStreamFn | None = None,
        desktop: AntigravityDesktop | None = None,
        turbo: bool = True,
    ) -> None:
        self._server_url = server_url
        self._token = token
        self.bridge = AntigravityAppBridge(
            workspace_roots=workspace_roots,
            state_path=state_path,
            agy_bin=agy_bin,
            turn_stream=turn_stream,
            desktop=desktop,
            turbo=turbo,
        )
        runtime = "sidecar" if desktop is not None else _detect_runtime(agy_bin)[0]
        self._runtime_label = f"antigravity-{runtime}"

    @property
    def ws_url(self) -> str:
        parts = urlsplit(self._server_url.rstrip("/"))
        scheme = "wss" if parts.scheme == "https" else "ws"
        path = f"{parts.path.rstrip('/')}/api/codex/connector/ws"
        return urlunsplit((scheme, parts.netloc, path, "", ""))

    def hello_info(self) -> dict[str, Any]:
        return {
            "hostname": socket.gethostname(),
            "platform": "antigravity",
            "codex_version": self._runtime_label,
            "connector": CONNECTOR_VERSION,
            "workspace_roots": self.bridge.configured_workspace_roots,
        }

    async def run_forever(self) -> None:
        delay = 1.0
        while True:
            try:
                async with connect(
                    self.ws_url,
                    additional_headers={"Authorization": f"Bearer {self._token}"},
                    max_size=128 * 1024 * 1024,
                ) as ws:
                    delay = 1.0
                    await ws.send(json.dumps({"t": "hello", **self.hello_info()}))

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
                logger.warning(
                    "Antigravity connector disconnected: %s; retrying in %.1fs", exc, delay
                )
                await asyncio.sleep(delay)
                delay = min(delay * 2, 30.0)


def _write_json(path: Path, payload: dict[str, Any]) -> None:
    with tempfile.NamedTemporaryFile(
        mode="w",
        encoding="utf-8",
        dir=path.parent,
        delete=False,
    ) as temp:
        tmp = Path(temp.name)
        try:
            json.dump(payload, temp, ensure_ascii=False, indent=2)
        except BaseException:
            temp.close()
            tmp.unlink(missing_ok=True)
            raise
    try:
        tmp.replace(path)
    finally:
        tmp.unlink(missing_ok=True)


def _configure_sidecar(gemini_dir: Path, config_path: Path, *, enabled: bool) -> None:
    config_dir = gemini_dir / "config"
    app_config = config_dir / "config.json"
    config = json.loads(app_config.read_text(encoding="utf-8-sig")) if app_config.is_file() else {}
    sidecars = config.setdefault("sidecars", {})
    if not enabled and _SIDECAR_ID not in sidecars:
        return
    if enabled:
        location = config_dir / "sidecars" / _SIDECAR_ID
        location.mkdir(parents=True, exist_ok=True)
        _write_json(
            location / "sidecar.json",
            {
                "command": sys.executable,
                "args": [str(Path(__file__).resolve()), "--config", str(config_path), "--sidecar"],
                "display_name": "workspace Antigravity Bot",
                "restart_policy": "on-failure",
                # The App restarts running Sidecars when their configuration changes.
                "env": {"OCTOP_CONNECTOR_REVISION": uuid.uuid4().hex},
            },
        )
    sidecars.setdefault(_SIDECAR_ID, {})["enabled"] = enabled
    _write_json(app_config, config)


def main(argv: Sequence[str] | None = None) -> int:
    import argparse  # noqa: PLC0415

    parser = argparse.ArgumentParser(description="Connect local Google Antigravity to workspace.")
    parser.add_argument("--config", help="JSON file with server / token / workspace_roots")
    parser.add_argument("--server")
    parser.add_argument("--token")
    parser.add_argument("--agy-bin", default=None)
    parser.add_argument("--workspace-root", action="append", default=[])
    parser.add_argument(
        "--no-turbo",
        action="store_true",
        help="Disable Turbo (--dangerously-skip-permissions) for agy CLI runs",
    )
    parser.add_argument("-v", "--verbose", action="store_true")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--sidecar", action="store_true")
    mode.add_argument("--register-sidecar", action="store_true")
    mode.add_argument("--disable-sidecar", action="store_true")
    args = parser.parse_args(argv)

    gemini_dir = Path.home() / ".gemini"
    config_path = Path(args.config).expanduser().resolve() if args.config else None
    if args.register_sidecar or args.disable_sidecar:
        if config_path is None:
            parser.error("--config is required to register or disable the Sidecar")
        _configure_sidecar(gemini_dir, config_path, enabled=args.register_sidecar)
        return 0

    conf: dict[str, Any] = {}
    if config_path is not None:
        conf = json.loads(config_path.read_text(encoding="utf-8-sig"))
    server = args.server or conf.get("server") or os.environ.get("OCTOP_CODEX_SERVER")
    token = args.token or conf.get("token") or os.environ.get("OCTOP_CODEX_TOKEN")
    if not server or not token:
        parser.error("--server and --token are required")
    roots = conf.get("workspace_roots") or []
    if isinstance(roots, str):
        roots = [roots]
    desktop = None
    if args.sidecar:
        desktop = AntigravityDesktop(
            os.environ.get("ANTIGRAVITY_LS_ADDRESS", ""),
            os.environ.get("ANTIGRAVITY_CSRF_TOKEN", ""),
            gemini_dir,
        )
    logging.basicConfig(
        level=logging.DEBUG if args.verbose else logging.INFO,
        format="%(asctime)s %(levelname)s %(message)s",
    )
    logging.getLogger("websockets.client").setLevel(logging.INFO)
    connector = AntigravityConnector(
        server_url=str(server),
        token=str(token),
        workspace_roots=args.workspace_root or roots,
        agy_bin=args.agy_bin or conf.get("agy_bin"),
        desktop=desktop,
        turbo=False if args.no_turbo else bool(conf.get("turbo", True)),
    )
    logger.info("Connecting local Antigravity Bot to %s (Ctrl+C to stop)", connector.ws_url)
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
