"""Two-way @mention bridge between Workspace (OpenIM) and WeCom."""

from __future__ import annotations

import asyncio
import json
import logging
import mimetypes
import re
import time
from collections.abc import AsyncIterator, Callable
from dataclasses import dataclass, field
from pathlib import Path
from typing import TYPE_CHECKING, Any, Literal

import httpx
from octop_gateway.models import (
    ChannelSubject,
    FileContent,
    ImageContent,
    InboundMessage,
    MessageEvent,
)

from octop.infra.db.repos.audit import AuditRepo
from octop.infra.db.repos.users import UserRepo
from octop.infra.openim.artifacts import MAX_ARTIFACTS, GroupArtifact, GroupArtifacts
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
_STATUS_COMMANDS = frozenset({"/status", "status", "状态", "列表", "/list"})
_SWITCH_RE = re.compile(r"^(?:切换\s*|[/#])(\d+)$")
_EXIT_ONE_RE = re.compile(r"^(?:/exit|/quit|退出)\s+(\d+)$", re.IGNORECASE)
_SLOT_REPLY_RE = re.compile(r"^[#@]?(\d+)(?:[：:\s]+)(.+)$", re.DOTALL)


def parse_im_user_id(value: str) -> int | None:
    """Extract the integer Octop user id from an OpenIM ``octop_<id>`` id."""
    if not value.startswith(_USER_PREFIX):
        return None
    suffix = value[len(_USER_PREFIX) :]
    if not suffix.isdigit():
        return None
    return int(suffix)


def _media_filename(part: ImageContent | FileContent, index: int) -> str:
    if isinstance(part, FileContent) and part.filename and part.filename.strip():
        return Path(part.filename.strip()).name
    if part.local_path:
        name = Path(part.local_path).name
        if name:
            return name
    ext = mimetypes.guess_extension(part.mime_type or "") or (
        ".png" if isinstance(part, ImageContent) else ".bin"
    )
    prefix = "wecom_image" if isinstance(part, ImageContent) else "wecom_file"
    return f"{prefix}_{index}{ext}"


async def _read_media_bytes(part: ImageContent | FileContent) -> bytes | None:
    if part.local_path:
        local = Path(part.local_path)
        if local.is_file():
            return await asyncio.to_thread(local.read_bytes)
    if part.url and part.url.startswith(("http://", "https://")):
        try:
            async with httpx.AsyncClient(timeout=20.0, follow_redirects=True) as client:
                resp = await client.get(part.url)
                resp.raise_for_status()
                return resp.content
        except Exception as exc:
            logger.warning("Failed to download WeCom media from %s: %s", part.url, exc)
    return None


@dataclass(slots=True)
class WorkspaceTarget:
    """Where a WeCom colleague's reply should be posted back in Workspace."""

    slot: int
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


@dataclass(slots=True)
class _BridgeSessionBox:
    """Holds one or more active Workspace reply targets for a WeCom user."""

    slots: dict[int, WorkspaceTarget] = field(default_factory=dict)
    active_slot: int | None = None

    def upsert(self, target: WorkspaceTarget) -> int:
        for slot, existing in self.slots.items():
            if (
                existing.target_kind == target.target_kind
                and existing.target_id == target.target_id
            ):
                target.slot = slot
                self.slots[slot] = target
                self.active_slot = slot
                return slot
        slot = 1
        while slot in self.slots:
            slot += 1
        target.slot = slot
        self.slots[slot] = target
        self.active_slot = slot
        return slot

    def active(self) -> WorkspaceTarget | None:
        if self.active_slot is not None and self.active_slot in self.slots:
            return self.slots[self.active_slot]
        if not self.slots:
            self.active_slot = None
            return None
        newest_slot = max(self.slots, key=lambda s: self.slots[s].created_at)
        self.active_slot = newest_slot
        return self.slots[newest_slot]


def _target_desc(target: WorkspaceTarget) -> str:
    return (
        f"群聊「{target.target_label}」"
        if target.target_kind == "group"
        else f"私聊「{target.target_label}」"
    )


class WeComMentionBridge:
    """Bridges Workspace ``@mention`` notifications to WeCom and routes replies back."""

    def __init__(
        self,
        openim_provider: Callable[[], OpenIMService] | None = None,
        *,
        route_ttl_seconds: float = _ROUTE_TTL_SECONDS,
        audit_repo_provider: Callable[[], AuditRepo | None] | None = None,
        artifacts_root: Path | None = None,
    ) -> None:
        self._openim_provider = openim_provider
        self._route_ttl_seconds = route_ttl_seconds
        self._audit_repo_provider = audit_repo_provider
        self._artifacts_root = artifacts_root
        self._boxes: dict[tuple[str, str], _BridgeSessionBox] = {}

    def set_openim_provider(self, provider: Callable[[], OpenIMService]) -> None:
        self._openim_provider = provider

    def set_audit_repo_provider(self, provider: Callable[[], AuditRepo | None]) -> None:
        self._audit_repo_provider = provider

    def set_artifacts_root(self, artifacts_root: Path | None) -> None:
        self._artifacts_root = artifacts_root

    def _prune_expired(self, now: float | None = None) -> None:
        ts = time.time() if now is None else now
        empty_keys: list[tuple[str, str]] = []
        for key, box in self._boxes.items():
            expired_slots = [s for s, t in box.slots.items() if t.expires_at <= ts]
            for s in expired_slots:
                box.slots.pop(s, None)
            if box.active_slot not in box.slots:
                box.active_slot = None
                box.active()
            if not box.slots:
                empty_keys.append(key)
        for key in empty_keys:
            self._boxes.pop(key, None)

    def get_route(self, channel_id: str, wecom_userid: str) -> WorkspaceTarget | None:
        self._prune_expired()
        box = self._boxes.get((channel_id, wecom_userid))
        return box.active() if box is not None else None

    def list_routes(self, channel_id: str, wecom_userid: str) -> list[WorkspaceTarget]:
        self._prune_expired()
        box = self._boxes.get((channel_id, wecom_userid))
        if box is None:
            return []
        return [box.slots[s] for s in sorted(box.slots)]

    def clear_route(self, channel_id: str, wecom_userid: str) -> bool:
        return self._boxes.pop((channel_id, wecom_userid), None) is not None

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

        body_base: list[str] = []
        if preview:
            quoted = "\n".join(f"> {line}" if line else ">" for line in preview.splitlines())
            body_base.extend(["", quoted])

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

        def _preview_slot_for(ch_id: str, wecom_id: str) -> int:
            box = self._boxes.get((ch_id, wecom_id))
            if box is None:
                return 1
            for s, existing in box.slots.items():
                if existing.target_kind == target_kind and existing.target_id == reply_target_id:
                    return s
            s = 1
            while s in box.slots:
                s += 1
            return s

        async def _push_one(
            im_id: str, uid: int, row: Any, wecom_id: str
        ) -> tuple[
            str, int, Any, str, Literal["wecom", "wecom-codex"] | None, str | None, Exception | None
        ]:
            last_exc: Exception | None = None
            for ch_type, ch_id in channels:
                slot = _preview_slot_for(ch_id, wecom_id)
                push_text = "\n".join(
                    [
                        f"📩 **Workspace {scene} @提醒（会话 #{slot}）**",
                        f"**发起人**：{sender_name}",
                        *body_base,
                        "",
                        "---",
                        f"💬 直接回复即发回 **#{slot} {scene}**；多会话时可发 `{slot} 内容`、`切换 {slot}` 或 `列表`",
                        "🚪 回复 **退出**、**0** 或 `/exit` 即可退出当前对话桥接",
                    ]
                )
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
            box = self._boxes.setdefault((ch_id, wecom_id), _BridgeSessionBox())
            slot = box.upsert(
                WorkspaceTarget(
                    slot=0,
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
            )
            notified.append(
                {
                    "im_user_id": im_id,
                    "user_id": uid,
                    "wecom_userid": wecom_id,
                    "channel_id": ch_id,
                    "slot": slot,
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
        self._prune_expired()
        sender = message.channel_subject.subject_id if message.channel_subject else ""
        box = self._boxes.get((channel_id, sender))
        if box is None:
            return
        route = box.active()
        if route is None:
            return
        text = (message.text or "").strip()
        cmd = text.lower()
        if cmd in _EXIT_COMMANDS:
            self._boxes.pop((channel_id, sender), None)
            yield MessageEvent.text("🚪 已退出 Workspace 对话桥接，后续消息将恢复由 AI 助手处理。")
            return
        if exit_match := _EXIT_ONE_RE.match(text):
            slot_num = int(exit_match.group(1))
            removed = box.slots.pop(slot_num, None)
            if removed is None:
                yield MessageEvent.text(
                    f"未找到会话 **#{slot_num}**（发送 **列表** 查看当前会话）。"
                )
                return
            next_active = box.active()
            if next_active is None:
                self._boxes.pop((channel_id, sender), None)
                yield MessageEvent.text(
                    f"🚪 已退出 **#{slot_num} {_target_desc(removed)}**，当前已全部退出桥接，后续消息恢复由 AI 助手处理。"
                )
            else:
                yield MessageEvent.text(
                    f"🚪 已退出 **#{slot_num} {_target_desc(removed)}**，当前默认回复目标已切换为 **#{next_active.slot} {_target_desc(next_active)}**。"
                )
            return
        if cmd in _STATUS_COMMANDS:
            lines = ["📋 **当前桥接中的 Workspace 会话**："]
            for s in sorted(box.slots):
                item = box.slots[s]
                marker = "👉 " if s == box.active_slot else "　 "
                lines.append(f"{marker}**#{s}** {_target_desc(item)}")
            lines.append(
                "（发送 `切换 编号` 或 `编号 内容` 指定回复；回复 **退出** 或 **0** 退出桥接）"
            )
            yield MessageEvent.text("\n".join(lines))
            return
        if switch_match := _SWITCH_RE.match(text):
            slot_num = int(switch_match.group(1))
            target = box.slots.get(slot_num)
            if target is None:
                yield MessageEvent.text(
                    f"未找到会话 **#{slot_num}**（发送 **列表** 查看可用编号）。"
                )
                return
            box.active_slot = slot_num
            yield MessageEvent.text(
                f"✅ 已切换当前回复目标为 **#{slot_num} {_target_desc(target)}**，接下来直接发消息即可回复该会话。"
            )
            return

        forward_text = text
        if slot_match := _SLOT_REPLY_RE.match(text):
            slot_num = int(slot_match.group(1))
            candidate = box.slots.get(slot_num)
            if candidate is not None and slot_match.group(2).strip():
                route = candidate
                box.active_slot = slot_num
                forward_text = slot_match.group(2).strip()

        media_parts = [p for p in message.content if isinstance(p, (ImageContent, FileContent))]
        target_desc = _target_desc(route)
        if not forward_text and not media_parts:
            yield MessageEvent.text(
                f"当前处于 Workspace **#{route.slot} {target_desc}** 对话桥接中，请发送文本、图片或文件以回复，或回复 **退出** / **0** 退出。"
            )
            return
        if self._openim_provider is None:
            yield MessageEvent.text("Workspace IM 服务当前未配置，无法转发消息。")
            return
        try:
            openim = self._openim_provider()
            await openim.ensure_users([route.octop_user_id])
            sender_im = im_user_id(route.octop_user_id)
            saved_files: list[GroupArtifact] = []
            media_labels: list[str] = []
            if media_parts:
                saved_files, media_labels = await self._persist_inbound_media(
                    openim=openim,
                    route=route,
                    media_parts=media_parts[:MAX_ARTIFACTS],
                )
            outbound_text = forward_text
            if not outbound_text and media_labels:
                outbound_text = "\n".join(media_labels)
            elif outbound_text and media_labels and not saved_files:
                outbound_text = f"{outbound_text}\n" + "\n".join(media_labels)
            ex_kwargs: dict[str, Any] = (
                {"ex": json.dumps({"files": saved_files})} if saved_files else {}
            )
            if route.target_kind == "group":
                await openim.client.send_group_text(
                    sender_user_id=sender_im,
                    sender_nickname=route.octop_nickname,
                    group_id=route.target_id,
                    text=outbound_text,
                    **ex_kwargs,
                )
            else:
                await openim.client.send_direct_text(
                    sender_user_id=sender_im,
                    sender_nickname=route.octop_nickname,
                    recipient=route.target_id,
                    text=outbound_text,
                    **ex_kwargs,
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
            payload={
                "channel_id": channel_id,
                "wecom_userid": sender,
                "slot": route.slot,
                "attachments": len(saved_files),
            },
        )
        hint = "；发送 **列表** 可切换多人会话" if len(box.slots) > 1 else ""
        yield MessageEvent.text(
            f"✅ 已转发至 Workspace **#{route.slot} {target_desc}**（回复 **退出** 或 **0** 可退出桥接{hint}）。"
        )

    async def _persist_inbound_media(
        self,
        *,
        openim: OpenIMService,
        route: WorkspaceTarget,
        media_parts: list[ImageContent | FileContent],
    ) -> tuple[list[GroupArtifact], list[str]]:
        saved: list[GroupArtifact] = []
        labels: list[str] = []
        artifacts = (
            GroupArtifacts(openim, self._artifacts_root)
            if route.target_kind == "group" and self._artifacts_root is not None
            else None
        )
        for index, part in enumerate(media_parts, start=1):
            name = _media_filename(part, index)
            prefix = "图片" if isinstance(part, ImageContent) else "文件"
            data = await _read_media_bytes(part)
            if artifacts is not None and data is not None:
                stored = await artifacts._store(route.target_id, name, data)
                if stored is not None:
                    saved.append(stored)
                    labels.append(f"[{prefix}] {stored['name']}")
                    continue
            if part.url:
                labels.append(f"[{prefix}: {name}] {part.url}")
            else:
                labels.append(f"[{prefix}: {name}]")
        return saved, labels
