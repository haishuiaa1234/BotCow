"""Route authorized WeCom text messages into Codex Hub conversations."""

from __future__ import annotations

import asyncio
import base64
import json
import re
import uuid
import weakref
from collections.abc import AsyncIterator
from pathlib import Path
from typing import Any

from octop_gateway.models import (
    FileContent,
    ImageContent,
    InboundMessage,
    MessageEvent,
    MessageEventType,
)

from octop.i18n import tr
from octop.infra.codex_hub.relay import CodexRelay
from octop.infra.codex_hub.session_access import BotSessionAccess, machine_kind
from octop.infra.crypto.fernet import decrypt_str
from octop.infra.db.repos.codex_channels import CodexChannelRow
from octop.infra.db.services import RepoBundle
from octop.infra.errors import ErrorCode, OctopError
from octop.infra.users.identity import User
from octop.infra.users.permissions import user_has_permission

_TURN_TIMEOUT = 240.0
SECRET_PURPOSE = "codex-wecom-channel"


def connection_config(repos: RepoBundle, row: CodexChannelRow) -> dict[str, Any]:
    data = json.loads(row.config_json)
    return {
        "bot_id": data["bot_id"],
        "secret": decrypt_str(repos.secret_repo, SECRET_PURPOSE, data["secret"].encode("ascii")),
        "show_tool_hints": True,
    }


def source_key(
    message: InboundMessage, scope: str, users: set[str], groups: set[str]
) -> str | None:
    sender = message.channel_subject.subject_id if message.channel_subject else ""
    if not sender or sender == "unknown" or (users and sender not in users):
        return None
    chat_type = message.metadata.get("chat_type")
    if chat_type == "group":
        group = message.metadata.get("chat_id")
        if not isinstance(group, str) or not group or (groups and group not in groups):
            return None
        parts = ["group", group] if scope == "group" else ["group", group, sender]
    elif chat_type == "single" and not (scope == "fixed" and groups):
        parts = ["user", sender]
    else:
        return None
    return json.dumps(["fixed"] if scope == "fixed" else parts, separators=(",", ":"))


def owner_can_operate(repos: RepoBundle, owner_id: int, node_id: str) -> bool:
    node = repos.codex_hub_repo.get_node(node_id)
    owner = repos.user_repo.get(owner_id)
    if node is None or owner is None or owner.disabled:
        return False
    user = User(
        owner.id, owner.username, owner.role, owner.display_name, permissions=owner.permissions
    )
    return (
        machine_kind(node) == "codex"
        and user_has_permission(user, "codex_hub")
        and user_has_permission(user, "channels")
        and BotSessionAccess(repos, node, owner.id).all_sessions
    )


def _object(value: Any) -> dict[str, Any]:
    return value if isinstance(value, dict) else {}


class CodexWeComTurns:
    def __init__(self, relay: CodexRelay, repos: RepoBundle) -> None:
        self._relay = relay
        self._repos = repos
        self._locks: weakref.WeakValueDictionary[tuple[str, str], asyncio.Lock] = (
            weakref.WeakValueDictionary()
        )

    async def process(
        self, channel_id: str, message: InboundMessage
    ) -> AsyncIterator[MessageEvent]:
        row = await asyncio.to_thread(self._repos.codex_channel_repo.get, channel_id)
        if row is None or not row.enabled:
            return
        config = json.loads(row.config_json)
        key = source_key(
            message, row.session_scope, set(config["allowed_users"]), set(config["allowed_groups"])
        )
        if key is None:
            yield MessageEvent.text(tr("channel.codex_denied", "zh"))
            return
        if not await asyncio.to_thread(
            owner_can_operate, self._repos, row.owner_user_id, row.node_id
        ):
            yield MessageEvent.text(tr("channel.codex_denied", "zh"))
            return
        prompt = message.text.strip()
        images, files = _extract_media(message)
        if not prompt and not images and not files:
            yield MessageEvent.text(tr("channel.codex_text_only", "zh"))
            return
        lock_key = (row.node_id, row.fixed_thread_id) if row.fixed_thread_id else (channel_id, key)
        lock = self._locks.setdefault(lock_key, asyncio.Lock())
        if lock.locked():
            yield MessageEvent.text(tr("channel.codex_busy", "zh"))
            return
        async with lock:
            try:
                async for event in self._run(row, key, prompt, images, files):
                    yield event
            except (OctopError, TimeoutError) as exc:
                if isinstance(exc, OctopError) and exc.code == ErrorCode.CODEX_NODE_OFFLINE:
                    label = "codex_offline"
                elif isinstance(exc, OctopError) and "active writer" in str(exc).lower():
                    label = "codex_busy"
                elif isinstance(exc, TimeoutError):
                    label = "codex_timeout"
                else:
                    label = "codex_failed"
                yield MessageEvent(type=MessageEventType.ERROR, error=tr(f"channel.{label}", "zh"))

    async def _run(
        self,
        row: CodexChannelRow,
        key: str,
        prompt: str,
        images: list[ImageContent],
        files: list[FileContent],
    ) -> AsyncIterator[MessageEvent]:
        repo = self._repos.codex_channel_repo
        node = row.node_id
        binding = await asyncio.to_thread(repo.get_session, row.channel_id, key)
        thread = row.fixed_thread_id or (
            binding.thread_id if binding and binding.node_id == node else None
        )
        if thread:
            result = await self._relay.call(
                node, "thread/resume", {"threadId": thread, "excludeTurns": True}
            )
            thread_obj = _object(_object(result).get("thread"))
            if _object(thread_obj.get("status")).get("type") == "active":
                yield MessageEvent.text(tr("channel.codex_busy", "zh"))
                return
        else:
            result = await self._relay.call(node, "thread/start", {})
            thread_obj = _object(_object(result).get("thread"))
            thread = thread_obj.get("id")
            if not isinstance(thread, str) or not thread:
                raise OctopError(ErrorCode.INTERNAL_ERROR, "missing Codex thread ID")
            await asyncio.to_thread(
                repo.upsert_session,
                channel_id=row.channel_id,
                source_key=key,
                node_id=node,
                thread_id=thread,
            )
        assert isinstance(thread, str)
        thread_cwd = thread_obj.get("cwd") if isinstance(thread_obj.get("cwd"), str) else None
        turn_input = await self._build_turn_input(
            node=node, cwd=thread_cwd, prompt=prompt, images=images, files=files
        )
        if not turn_input:
            yield MessageEvent.text(tr("channel.codex_text_only", "zh"))
            return
        events: asyncio.Queue[tuple[str, dict[str, Any]]] = asyncio.Queue()

        def on_event(method: str, params: Any) -> None:
            if method in {
                "turn/started",
                "item/agentMessage/delta",
                "item/completed",
                "turn/completed",
            }:
                events.put_nowait((method, _object(params)))

        stop = self._relay.listen(node, thread, on_event)
        stop_requests = self._relay.listen(
            node,
            thread,
            lambda _, data: events.put_nowait(("approval", _object(data))),
            requests=True,
        )
        try:
            start = await self._relay.call(
                node,
                "turn/start",
                {"threadId": thread, "input": turn_input},
            )
            turn_id = _object(_object(start).get("turn")).get("id")
            if not turn_id:
                raise OctopError(ErrorCode.INTERNAL_ERROR, "missing Codex turn ID")
            saw_start = False
            sent = False
            streamed_items: set[str] = set()
            async with asyncio.timeout(_TURN_TIMEOUT):
                while True:
                    method, data = await events.get()
                    turn = _object(data.get("turn"))
                    if (data.get("turnId") or turn.get("id")) != turn_id:
                        continue
                    if method == "turn/started":
                        saw_start = True
                    elif not saw_start:
                        if method == "turn/completed":
                            yield MessageEvent.text(tr("channel.codex_busy", "zh"))
                            return
                    elif method == "approval":
                        yield MessageEvent.tool_start(
                            "codex", tool_hint_text=tr("channel.codex_approval", "zh")
                        )
                    elif method == "item/agentMessage/delta":
                        delta = data.get("delta")
                        if isinstance(delta, str) and delta:
                            streamed_items.add(str(data.get("itemId")))
                            sent = True
                            yield MessageEvent.delta(delta)
                    elif method == "item/completed":
                        item = _object(data.get("item"))
                        if (
                            item.get("type") == "agentMessage"
                            and str(item.get("id")) not in streamed_items
                            and isinstance(answer := item.get("text"), str)
                            and answer
                        ):
                            sent = True
                            yield MessageEvent.delta(answer)
                    elif method == "turn/completed":
                        if turn.get("status") != "completed":
                            yield MessageEvent(
                                type=MessageEventType.ERROR,
                                error=tr("channel.codex_failed", "zh"),
                            )
                        elif not sent:
                            yield MessageEvent.text(tr("channel.codex_empty", "zh"))
                        await asyncio.to_thread(repo.touch_session, row.channel_id, key)
                        return
        finally:
            stop()
            stop_requests()

    async def _build_turn_input(
        self,
        *,
        node: str,
        cwd: str | None,
        prompt: str,
        images: list[ImageContent],
        files: list[FileContent],
    ) -> list[dict[str, Any]]:
        uploaded_paths = await self._upload_files(node, cwd, files)
        note = ""
        if uploaded_paths:
            lines = "\n".join(f"- {p}" for p in uploaded_paths)
            note = f"已上传附件到工作目录：\n{lines}"
        text = "\n\n".join(part for part in (prompt, note) if part)
        items: list[dict[str, Any]] = []
        if text:
            items.append({"type": "text", "text": text})
        for img in images:
            data_url = await asyncio.to_thread(_image_data_url, img)
            if data_url:
                items.append({"type": "image", "url": data_url})
        return items

    async def _upload_files(
        self, node: str, cwd: str | None, files: list[FileContent]
    ) -> list[str]:
        if not files:
            return []
        if not cwd:
            return [f.filename or "attachment" for f in files]
        sep = "\\" if "\\" in cwd and "/" not in cwd else "/"
        upload_dir = f"{cwd.rstrip(sep)}{sep}.codex-uploads"
        await self._relay.call(node, "fs/createDirectory", {"path": upload_dir, "recursive": True})
        paths: list[str] = []
        for f in files:
            if not f.local_path:
                continue
            b64 = await asyncio.to_thread(_read_file_base64, f.local_path)
            if not b64:
                continue
            safe_name = re.sub(r"[^A-Za-z0-9._-]+", "_", Path(f.filename or f.local_path).name)
            remote_path = f"{upload_dir}{sep}{uuid.uuid4().hex[:8]}-{safe_name}"
            await self._relay.call(node, "fs/writeFile", {"path": remote_path, "dataBase64": b64})
            paths.append(remote_path)
        return paths


def _extract_media(message: InboundMessage) -> tuple[list[ImageContent], list[FileContent]]:
    images: list[ImageContent] = []
    files: list[FileContent] = []
    for part in message.content:
        if isinstance(part, ImageContent):
            images.append(part)
        elif isinstance(part, FileContent):
            files.append(part)
    return images, files


def _read_file_base64(local_path: str) -> str | None:
    p = Path(local_path)
    if not p.is_file():
        return None
    return base64.b64encode(p.read_bytes()).decode("ascii")


def _image_data_url(img: ImageContent) -> str | None:
    if img.local_path:
        b64 = _read_file_base64(img.local_path)
        if b64:
            mime = img.mime_type or "image/png"
            return f"data:{mime};base64,{b64}"
    if img.url:
        return img.url
    return None
