"""Two-way @mention bridge between Workspace (OpenIM) and WeCom."""

from __future__ import annotations

import asyncio
import json
import logging
import time
from collections.abc import AsyncIterator, Callable
from dataclasses import dataclass, field
from typing import TYPE_CHECKING, Any, Literal

from octop_gateway.models import ChannelSubject, InboundMessage, MessageEvent

from octop.infra.db.repos.audit import AuditRepo
from octop.infra.db.repos.users import UserRepo
from octop.infra.openim.bots import parse_bot
from octop.infra.openim.service import OpenIMService, clip, im_user_id
from octop.infra.users.identity import User

if TYPE_CHECKING:
    from octop.infra.gateway.gateway import Gateway

logger = logging.getLogger(__name__)

_USER_PREFIX = "octop_"
_MESSAGE_PREVIEW_LIMIT = 1000
_ROUTE_TTL_SECONDS = 24 * 3600
_EXIT_COMMANDS = frozenset({"/exit", "/quit", "exit", "quit", "退出", "退出桥接", "结束对话", "0"})
_STATUS_COMMANDS = frozenset({"/status", "status", "状态"})


def parse_im_user_id(value: str) -> int | None:
    """Extract the integer Octop user id from an OpenIM ``octop_<id>`` id."""
    if not value.startswith(_USER_PREFIX):
        return None
    suffix = value[len(_USER_PREFIX) :]
    if not suffix.isdigit():
        return None
    return int(suffix)


@dataclass(slots=True)
class WorkspaceTarget:
    """Where a WeCom colleague's reply should be posted back in Workspace."""

    target_kind: Literal["group", "direct"]
    target_id: str
    target_label: str
    octop_user_id: int
    octop_nickname: str
    channel_id: str
    channel_type: Literal["wecom", "wecom-codex"]
    wecom_userid: str
    created_at: float = field(default_factory=time.time)
    expires_at: float = field(default_factory=lambda: time.time() + _ROUTE_TTL_SECONDS)


class WeComMentionBridge:
    """Bridges Workspace ``@mention`` notifications to WeCom and routes replies back."""

    def __init__(
        self,
        openim_provider: Callable[[], OpenIMService] | None = None,
        *,
        route_ttl_seconds: float = _ROUTE_TTL_SECONDS,
        audit_repo_provider: Callable[[], AuditRepo | None] | None = None,
    ) -> None:
        self._openim_provider = openim_provider
        self._route_ttl_seconds = route_ttl_seconds
        self._audit_repo_provider = audit_repo_provider
        self._routes: dict[tuple[str, str], WorkspaceTarget] = {}

    def set_openim_provider(self, provider: Callable[[], OpenIMService]) -> None:
        self._openim_provider = provider

    def set_audit_repo_provider(self, provider: Callable[[], AuditRepo | None]) -> None:
        self._audit_repo_provider = provider

    def _prune_expired(self, now: float | None = None) -> None:
        ts = time.time() if now is None else now
        expired = [k for k, v in self._routes.items() if v.expires_at <= ts]
        for key in expired:
            self._routes.pop(key, None)

    def get_route(self, channel_id: str, wecom_userid: str) -> WorkspaceTarget | None:
        self._prune_expired()
        return self._routes.get((channel_id, wecom_userid))

    def clear_route(self, channel_id: str, wecom_userid: str) -> bool:
        return self._routes.pop((channel_id, wecom_userid), None) is not None

    def _write_audit(
        self, *, actor: str, action: str, target: str, payload: dict[str, Any]
    ) -> None:
        if self._audit_repo_provider is None:
            return
        repo = self._audit_repo_provider()
        if repo is None:
            return
        try:
            repo.write(
                actor=actor,
                action=action,
                target=target,
                payload=json.dumps(payload, ensure_ascii=False),
            )
        except Exception:
            logger.debug("Audit write failed for %s", action, exc_info=True)

    def _is_channel_ready(self, channel: Any) -> bool:
        is_conn = getattr(channel, "is_connected", None)
        if isinstance(is_conn, bool):
            return is_conn
        priv_conn = getattr(channel, "_connected", None)
        if isinstance(priv_conn, bool):
            return priv_conn and getattr(channel, "_ws_client", None) is not None
        return True

    def _scoped_wecom_channel_ids(
        self,
        gateway: Gateway,
        *,
        sender_user_id: int | None,
        agent_ids: set[str],
        node_ids: set[str],
    ) -> tuple[set[str], set[str]]:
        """Return ``(conversation_bound_channel_ids, sender_owned_channel_ids)``."""
        repos = getattr(gateway, "_repos", None)
        if repos is None:
            return set(), set()
        bound: set[str] = set()
        owned: set[str] = set()
        channel_repo = getattr(repos, "channel_repo", None)
        if channel_repo is not None:
            for row in channel_repo.list_all(include_disabled=False):
                if getattr(row, "kind", None) != "wecom":
                    continue
                cid = str(row.channel_id)
                if agent_ids and getattr(row, "agent_id", None) in agent_ids:
                    bound.add(cid)
                if sender_user_id is not None and getattr(row, "user_id", None) == sender_user_id:
                    owned.add(cid)
        codex_repo = getattr(repos, "codex_channel_repo", None)
        if codex_repo is not None:
            for row in codex_repo.list_all(include_disabled=False):
                if not getattr(row, "enabled", False):
                    continue
                cid = str(row.channel_id)
                if node_ids and getattr(row, "node_id", None) in node_ids:
                    bound.add(cid)
                if (
                    sender_user_id is not None
                    and getattr(row, "owner_user_id", None) == sender_user_id
                ):
                    owned.add(cid)
        return bound, owned

    def _list_wecom_channels(
        self,
        gateway: Gateway,
        *,
        sender_user_id: int | None = None,
        agent_ids: set[str] | None = None,
        node_ids: set[str] | None = None,
    ) -> list[tuple[Literal["wecom", "wecom-codex"], str]]:
        from octop.infra.gateway.wecom import CodexWeComChannel, WeComChannel  # noqa: PLC0415

        manager = gateway.channel_manager
        if manager is None:
            return []
        bound_ids, owned_ids = self._scoped_wecom_channel_ids(
            gateway,
            sender_user_id=sender_user_id,
            agent_ids=agent_ids or set(),
            node_ids=node_ids or set(),
        )
        bound_codex: list[tuple[Literal["wecom", "wecom-codex"], str]] = []
        bound_wecom: list[tuple[Literal["wecom", "wecom-codex"], str]] = []
        owned_codex: list[tuple[Literal["wecom", "wecom-codex"], str]] = []
        owned_wecom: list[tuple[Literal["wecom", "wecom-codex"], str]] = []
        other_codex: list[tuple[Literal["wecom", "wecom-codex"], str]] = []
        other_wecom: list[tuple[Literal["wecom", "wecom-codex"], str]] = []
        for channel_id in manager.channel_ids:
            channel = manager.get_channel(channel_id)
            if channel is None or not self._is_channel_ready(channel):
                continue
            is_bound = channel_id in bound_ids
            is_owned = channel_id in owned_ids
            if isinstance(channel, CodexWeComChannel):
                item: tuple[Literal["wecom", "wecom-codex"], str] = ("wecom-codex", channel_id)
                if is_bound:
                    bound_codex.append(item)
                elif is_owned:
                    owned_codex.append(item)
                else:
                    other_codex.append(item)
            elif isinstance(channel, WeComChannel):
                item_w: tuple[Literal["wecom", "wecom-codex"], str] = ("wecom", channel_id)
                if is_bound:
                    bound_wecom.append(item_w)
                elif is_owned:
                    owned_wecom.append(item_w)
                else:
                    other_wecom.append(item_w)
        bound = bound_codex + bound_wecom
        if bound:
            return bound
        owned = owned_codex + owned_wecom
        if owned:
            return owned
        return other_codex + other_wecom

    def _resolve_targets_sync(
        self, user_repo: UserRepo, user_ids: list[int]
    ) -> tuple[dict[int, Any], dict[int, str]]:
        rows: dict[int, Any] = {}
        wecom_map: dict[int, str] = {}
        batch_fn = getattr(user_repo, "list_wecom_subjects", None)
        if callable(batch_fn):
            batch_res = batch_fn(user_ids)
            if isinstance(batch_res, dict):
                wecom_map = {int(k): str(v) for k, v in batch_res.items()}
        for uid in user_ids:
            row = user_repo.get(uid)
            if row is not None and not row.disabled:
                rows[uid] = row
                if uid not in wecom_map and not callable(batch_fn):
                    identities = user_repo.list_sso_identities(uid)
                    wecom_id = next(
                        (
                            i.subject.strip()
                            for i in identities
                            if i.kind == "wecom" and i.subject.strip()
                        ),
                        "",
                    )
                    if wecom_id:
                        wecom_map[uid] = wecom_id
        return rows, wecom_map

    async def notify_mentions(
        self,
        *,
        gateway: Gateway,
        user_repo: UserRepo,
        sender: User,
        mentioned_im_user_ids: list[str],
        target_kind: Literal["group", "direct"],
        target_id: str,
        target_label: str = "",
        message_text: str = "",
        bot_im_user_ids: list[str] | None = None,
        agent_id: str | None = None,
        node_id: str | None = None,
    ) -> dict[str, Any]:
        """Push a Workspace ``@mention`` to each mentioned user's WeCom and arm reply routing."""
        self._prune_expired()
        notified: list[dict[str, Any]] = []
        skipped: list[dict[str, str]] = []

        unique_ids = list(dict.fromkeys(i.strip() for i in mentioned_im_user_ids if i.strip()))
        if not unique_ids:
            return {"notified": notified, "skipped": skipped}

        target_agent_ids: set[str] = {agent_id.strip()} if agent_id and agent_id.strip() else set()
        target_node_ids: set[str] = {node_id.strip()} if node_id and node_id.strip() else set()
        for bid in bot_im_user_ids or []:
            parsed_bot = parse_bot(bid.strip())
            if parsed_bot is None:
                continue
            kind, ref = parsed_bot
            if kind == "codex":
                target_node_ids.add(ref)
            else:
                target_agent_ids.add(ref)

        channels = await asyncio.to_thread(
            self._list_wecom_channels,
            gateway,
            sender_user_id=sender.id,
            agent_ids=target_agent_ids,
            node_ids=target_node_ids,
        )
        if not channels:
            return {
                "notified": notified,
                "skipped": [{"im_user_id": i, "reason": "no_wecom_channel"} for i in unique_ids],
            }

        sender_name = (sender.display_name or "").strip() or sender.username
        preview = clip(message_text, _MESSAGE_PREVIEW_LIMIT) if message_text.strip() else ""
        if target_kind == "group":
            scene = f"群聊「{target_label}」" if target_label else "群聊"
            reply_target_id = target_id
            effective_label = target_label or target_id
        else:
            scene = "私聊"
            reply_target_id = im_user_id(sender.id)
            effective_label = sender_name

        body_parts = [f"📩 **Workspace {scene} @提醒**", f"**发起人**：{sender_name}"]
        if preview:
            quoted = "\n".join(f"> {line}" if line else ">" for line in preview.splitlines())
            body_parts.append("")
            body_parts.append(quoted)
        body_parts.extend(
            [
                "",
                "---",
                "💬 直接回复本消息即可同步发回 Workspace",
                "🚪 回复 **退出**、**0** 或 `/exit` 即可退出当前对话桥接",
            ]
        )
        push_text = "\n".join(body_parts)

        parsed: list[tuple[str, int]] = []
        for im_id in unique_ids:
            uid = parse_im_user_id(im_id)
            if uid is None or uid == sender.id:
                continue
            parsed.append((im_id, uid))

        if not parsed:
            return {"notified": notified, "skipped": skipped}

        rows, wecom_map = await asyncio.to_thread(
            self._resolve_targets_sync, user_repo, [uid for _, uid in parsed]
        )

        to_push: list[tuple[str, int, Any, str]] = []
        for im_id, uid in parsed:
            row = rows.get(uid)
            if row is None:
                skipped.append({"im_user_id": im_id, "reason": "user_not_found"})
                continue
            wecom_id = wecom_map.get(uid, "")
            if not wecom_id:
                skipped.append({"im_user_id": im_id, "reason": "no_wecom_identity"})
                continue
            to_push.append((im_id, uid, row, wecom_id))

        async def _push_one(
            im_id: str, uid: int, row: Any, wecom_id: str
        ) -> tuple[
            str, int, Any, str, Literal["wecom", "wecom-codex"] | None, str | None, Exception | None
        ]:
            last_exc: Exception | None = None
            for ch_type, ch_id in channels:
                try:
                    await gateway.push_text(
                        ch_type,
                        ch_id,
                        ChannelSubject(
                            subject_id=wecom_id,
                            chat_type="single",
                            metadata={"chat_type": "single", "chat_id": wecom_id},
                        ),
                        push_text,
                    )
                    return im_id, uid, row, wecom_id, ch_type, ch_id, None
                except Exception as exc:
                    last_exc = exc
                    logger.warning(
                        "WeCom @mention push failed: channel=%s wecom_userid=%s err=%s",
                        ch_id,
                        wecom_id,
                        exc,
                    )
            return im_id, uid, row, wecom_id, None, None, last_exc

        results = await asyncio.gather(*(_push_one(*item) for item in to_push))
        now = time.time()
        for im_id, uid, row, wecom_id, ch_type, ch_id, exc in results:
            if exc is not None or ch_type is None or ch_id is None:
                detail = str(exc).strip()[:200] if exc is not None else "unknown error"
                skipped.append({"im_user_id": im_id, "reason": "push_failed", "detail": detail})
                continue
            nickname = (row.display_name or "").strip() or row.username
            self._routes[(ch_id, wecom_id)] = WorkspaceTarget(
                target_kind=target_kind,
                target_id=reply_target_id,
                target_label=effective_label,
                octop_user_id=uid,
                octop_nickname=nickname,
                channel_id=ch_id,
                channel_type=ch_type,
                wecom_userid=wecom_id,
                created_at=now,
                expires_at=now + self._route_ttl_seconds,
            )
            notified.append(
                {
                    "im_user_id": im_id,
                    "user_id": uid,
                    "wecom_userid": wecom_id,
                    "channel_id": ch_id,
                }
            )

        if notified:
            await asyncio.to_thread(
                self._write_audit,
                actor=sender.username,
                action="im.wecom_mention_push",
                target=f"{target_kind}:{reply_target_id}",
                payload={"notified": notified},
            )

        return {"notified": notified, "skipped": skipped}

    def has_route(self, channel_id: str, message: InboundMessage) -> bool:
        if message.metadata.get("chat_type") != "single":
            return False
        sender = message.channel_subject.subject_id if message.channel_subject else ""
        if not sender:
            return False
        return self.get_route(channel_id, sender) is not None

    def wrap_processor(
        self,
        channel_id: str,
        inner: Callable[[InboundMessage], AsyncIterator[MessageEvent]],
    ) -> Callable[[InboundMessage], AsyncIterator[MessageEvent]]:
        """Wrap an inbound WeCom processor to route bridged private replies to Workspace."""

        async def _wrapped(message: InboundMessage) -> AsyncIterator[MessageEvent]:
            if self.has_route(channel_id, message):
                async for event in self._forward_to_workspace(channel_id, message):
                    yield event
                return
            async for event in inner(message):
                yield event

        return _wrapped

    async def _forward_to_workspace(
        self, channel_id: str, message: InboundMessage
    ) -> AsyncIterator[MessageEvent]:
        sender = message.channel_subject.subject_id if message.channel_subject else ""
        route = self.get_route(channel_id, sender)
        if route is None:
            return
        text = (message.text or "").strip()
        cmd = text.lower()
        if cmd in _EXIT_COMMANDS:
            self._routes.pop((channel_id, sender), None)
            yield MessageEvent.text("🚪 已退出 Workspace 对话桥接，后续消息将恢复由 AI 助手处理。")
            return
        target_desc = (
            f"群聊「{route.target_label}」"
            if route.target_kind == "group"
            else f"私聊「{route.target_label}」"
        )
        if cmd in _STATUS_COMMANDS:
            yield MessageEvent.text(
                f"当前正在桥接至 Workspace {target_desc}（回复 **退出**、**0** 或 `/exit` 可退出）。"
            )
            return
        if not text:
            yield MessageEvent.text(
                f"当前处于 Workspace {target_desc}对话桥接中，请发送文本消息以回复，或回复 **退出** / **0** 退出。"
            )
            return
        if self._openim_provider is None:
            yield MessageEvent.text("Workspace IM 服务当前未配置，无法转发消息。")
            return
        try:
            openim = self._openim_provider()
            await openim.ensure_users([route.octop_user_id])
            sender_im = im_user_id(route.octop_user_id)
            if route.target_kind == "group":
                await openim.client.send_group_text(
                    sender_user_id=sender_im,
                    sender_nickname=route.octop_nickname,
                    group_id=route.target_id,
                    text=text,
                )
            else:
                await openim.client.send_direct_text(
                    sender_user_id=sender_im,
                    sender_nickname=route.octop_nickname,
                    recipient=route.target_id,
                    text=text,
                )
        except Exception as exc:
            logger.warning(
                "Forwarding WeCom reply to Workspace failed: channel=%s wecom=%s err=%s",
                channel_id,
                sender,
                exc,
            )
            yield MessageEvent.text(f"转发到 Workspace 失败：{exc}")
            return

        # Sliding TTL refresh on active conversation
        now = time.time()
        route.expires_at = now + self._route_ttl_seconds
        await asyncio.to_thread(
            self._write_audit,
            actor=route.octop_nickname,
            action="im.wecom_mention_reply",
            target=f"{route.target_kind}:{route.target_id}",
            payload={"channel_id": channel_id, "wecom_userid": sender},
        )
        yield MessageEvent.text(
            f"✅ 已转发至 Workspace {target_desc}（回复 **退出** 或 **0** 可退出桥接）。"
        )
