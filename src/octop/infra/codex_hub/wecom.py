"""Route authorized WeCom text messages into Codex Hub conversations."""

from __future__ import annotations

import asyncio
import json
import weakref
from collections.abc import AsyncIterator
from typing import Any

from octop_gateway.models import InboundMessage, MessageEvent, MessageEventType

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
        if not prompt or message.has_media:
            yield MessageEvent.text(tr("channel.codex_text_only", "zh"))
            return
        lock_key = (row.node_id, row.fixed_thread_id) if row.fixed_thread_id else (channel_id, key)
        lock = self._locks.setdefault(lock_key, asyncio.Lock())
        if lock.locked():
            yield MessageEvent.text(tr("channel.codex_busy", "zh"))
            return
        async with lock:
            try:
                async for event in self._run(row, key, prompt):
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
        self, row: CodexChannelRow, key: str, prompt: str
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
            if (
                _object(_object(_object(result).get("thread")).get("status")).get("type")
                == "active"
            ):
                yield MessageEvent.text(tr("channel.codex_busy", "zh"))
                return
        else:
            result = await self._relay.call(node, "thread/start", {})
            thread = _object(_object(result).get("thread")).get("id")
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
                {"threadId": thread, "input": [{"type": "text", "text": prompt}]},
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
