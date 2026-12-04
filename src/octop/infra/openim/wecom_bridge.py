"""Two-way @mention bridge between Workspace (OpenIM) and WeCom."""

from __future__ import annotations

import asyncio
import logging
from collections.abc import AsyncIterator, Callable
from dataclasses import dataclass
from typing import TYPE_CHECKING, Any, Literal

from octop_gateway.models import ChannelSubject, InboundMessage, MessageEvent

from octop.infra.db.repos.users import UserRepo
from octop.infra.openim.service import OpenIMService, clip, im_user_id
from octop.infra.users.identity import User

if TYPE_CHECKING:
    from octop.infra.gateway.gateway import Gateway

logger = logging.getLogger(__name__)

_USER_PREFIX = "octop_"
_MESSAGE_PREVIEW_LIMIT = 1000
_EXIT_COMMANDS = frozenset({"/exit", "/quit"})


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


class WeComMentionBridge:
    """Bridges Workspace ``@mention`` notifications to WeCom and routes replies back."""

    def __init__(self, openim_provider: Callable[[], OpenIMService] | None = None) -> None:
        self._openim_provider = openim_provider
        self._routes: dict[tuple[str, str], WorkspaceTarget] = {}

    def set_openim_provider(self, provider: Callable[[], OpenIMService]) -> None:
        self._openim_provider = provider

    def get_route(self, channel_id: str, wecom_userid: str) -> WorkspaceTarget | None:
        return self._routes.get((channel_id, wecom_userid))

    def clear_route(self, channel_id: str, wecom_userid: str) -> bool:
        return self._routes.pop((channel_id, wecom_userid), None) is not None

    def _is_channel_ready(self, channel: Any) -> bool:
        is_conn = getattr(channel, "is_connected", None)
        if isinstance(is_conn, bool):
            return is_conn
        priv_conn = getattr(channel, "_connected", None)
        if isinstance(priv_conn, bool):
            return priv_conn and getattr(channel, "_ws_client", None) is not None
        return True

    def _pick_wecom_channel(
        self, gateway: Gateway
    ) -> tuple[Literal["wecom", "wecom-codex"], str] | None:
        from octop.infra.gateway.wecom import CodexWeComChannel, WeComChannel  # noqa: PLC0415

        manager = gateway.channel_manager
        if manager is None:
            return None
        fallback: tuple[Literal["wecom", "wecom-codex"], str] | None = None
        for channel_id in manager.channel_ids:
            channel = manager.get_channel(channel_id)
            if channel is None or not self._is_channel_ready(channel):
                continue
            if isinstance(channel, CodexWeComChannel):
                if fallback is None:
                    fallback = ("wecom-codex", channel_id)
            elif isinstance(channel, WeComChannel):
                return ("wecom", channel_id)
        return fallback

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
    ) -> dict[str, Any]:
        """Push a Workspace ``@mention`` to each mentioned user's WeCom and arm reply routing."""
        notified: list[dict[str, Any]] = []
        skipped: list[dict[str, str]] = []

        unique_ids = list(dict.fromkeys(i.strip() for i in mentioned_im_user_ids if i.strip()))
        if not unique_ids:
            return {"notified": notified, "skipped": skipped}

        picked = self._pick_wecom_channel(gateway)
        if picked is None:
            return {
                "notified": notified,
                "skipped": [{"im_user_id": i, "reason": "no_wecom_channel"} for i in unique_ids],
            }
        channel_type, channel_id = picked

        sender_name = (sender.display_name or "").strip() or sender.username
        preview = clip(message_text, _MESSAGE_PREVIEW_LIMIT) if message_text.strip() else ""
        if target_kind == "group":
            header = f"[Workspace 群聊「{target_label}」]" if target_label else "[Workspace 群聊]"
            reply_target_id = target_id
        else:
            header = "[Workspace 私聊]"
            reply_target_id = im_user_id(sender.id)

        body_parts = [f"{header} {sender_name} @了你："]
        if preview:
            body_parts.append(preview)
        body_parts.append("（直接回复本消息即可同步发回 Workspace，发送 /exit 退出对话桥接）")
        push_text = "\n".join(body_parts)

        for im_id in unique_ids:
            uid = parse_im_user_id(im_id)
            if uid is None or uid == sender.id:
                continue
            row = await asyncio.to_thread(user_repo.get, uid)
            if row is None or row.disabled:
                skipped.append({"im_user_id": im_id, "reason": "user_not_found"})
                continue
            identities = await asyncio.to_thread(user_repo.list_sso_identities, uid)
            wecom_id = next(
                (i.subject.strip() for i in identities if i.kind == "wecom" and i.subject.strip()),
                None,
            )
            if not wecom_id:
                skipped.append({"im_user_id": im_id, "reason": "no_wecom_identity"})
                continue
            try:
                await gateway.push_text(
                    channel_type,
                    channel_id,
                    ChannelSubject(subject_id=wecom_id, metadata={"chat_type": "single"}),
                    push_text,
                )
            except Exception as exc:
                logger.warning(
                    "WeCom @mention push failed: channel=%s wecom_userid=%s err=%s",
                    channel_id,
                    wecom_id,
                    exc,
                )
                skipped.append({"im_user_id": im_id, "reason": "push_failed"})
                continue

            nickname = (row.display_name or "").strip() or row.username
            self._routes[(channel_id, wecom_id)] = WorkspaceTarget(
                target_kind=target_kind,
                target_id=reply_target_id,
                target_label=target_label,
                octop_user_id=uid,
                octop_nickname=nickname,
                channel_id=channel_id,
                channel_type=channel_type,
                wecom_userid=wecom_id,
            )
            notified.append({"im_user_id": im_id, "user_id": uid, "wecom_userid": wecom_id})

        return {"notified": notified, "skipped": skipped}

    def has_route(self, channel_id: str, message: InboundMessage) -> bool:
        if message.metadata.get("chat_type") != "single":
            return False
        sender = message.channel_subject.subject_id if message.channel_subject else ""
        if not sender:
            return False
        return (channel_id, sender) in self._routes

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
        route = self._routes.get((channel_id, sender))
        if route is None:
            return
        text = (message.text or "").strip()
        if text.lower() in _EXIT_COMMANDS:
            self._routes.pop((channel_id, sender), None)
            yield MessageEvent.text("已退出 Workspace 对话桥接，后续消息将恢复由 AI 助手处理。")
            return
        if not text:
            yield MessageEvent.text(
                "当前处于 Workspace 对话桥接中，请发送文本消息以回复到 Workspace，或发送 /exit 退出。"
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
        yield MessageEvent.text("已转发至 Workspace（发送 /exit 可退出对话桥接）。")
