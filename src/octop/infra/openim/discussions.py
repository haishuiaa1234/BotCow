"""Group chats bound to one conversation: an expert chat thread or a Codex session.

The first time someone pulls colleagues into a conversation, a group is
created and recorded in ``im_discussions``; later invites add people to it.
Legacy discussion groups share the original transcript. Codex collaboration
groups only share messages posted to the group.
"""

from __future__ import annotations

import asyncio
import json
from typing import Any, Literal
from weakref import WeakValueDictionary

from octop.i18n import tr
from octop.infra.codex_hub.mentions import read_thread
from octop.infra.codex_hub.relay import CodexRelay
from octop.infra.codex_hub.requirement_draft import thread_messages
from octop.infra.codex_hub.requirements import RequirementService
from octop.infra.codex_hub.session_access import BotSessionAccess
from octop.infra.codex_hub.share import snapshot_thread
from octop.infra.db.repos.im_discussions import ImDiscussionRow
from octop.infra.db.services import SharedServices
from octop.infra.errors import ErrorCode, OctopError
from octop.infra.gateway.threads import ThreadRegistry
from octop.infra.openim.client import OpenIMClient
from octop.infra.openim.service import (
    GROUP_NAME_LIMIT,
    INTRO_LIMIT,
    KICKOFF_CONTENT_LIMIT,
    OpenIMService,
    clip,
    im_user_id,
)
from octop.infra.openim.task_progress import live_tasks
from octop.infra.users.identity import User
from octop.infra.utils.ulid import new_short_id

COLLABORATION_KINDS = {
    "codex_collaboration",
    "chat_collaboration",
    "task_collaboration",
    "direct_collaboration",
}

Kind = Literal["chat", "chat_collaboration", "codex", "codex_collaboration", "direct_collaboration"]
_room_locks: WeakValueDictionary[tuple[OpenIMClient, str, str], asyncio.Lock] = (
    WeakValueDictionary()
)
SOURCE_TURNS = 6
SOURCE_CHARS = 8000


class DiscussionService:
    def __init__(
        self,
        im: OpenIMService,
        services: SharedServices,
        threads: ThreadRegistry,
        relay: CodexRelay,
    ) -> None:
        self._im = im
        self._services = services
        self._threads = threads
        self._relay = relay
        self._repo = services.im_discussion_repo

    # ── lookup ───────────────────────────────────────────────────────────

    async def find(self, user: User, kind: Kind, thread_id: str) -> dict[str, Any] | None:
        """The conversation's discussion, if one exists and the caller may see it."""
        row = await asyncio.to_thread(self._repo.find, kind, thread_id)
        if row is None:
            return None
        if row.kind == "codex_collaboration":
            try:
                await self.require_source_access(user, row)
            except OctopError:
                return None
        elif not await self._may_open(user, row):
            return None
        return await self._dict(user, row)

    async def by_group(self, user: User, group_id: str) -> dict[str, Any] | None:
        row = await asyncio.to_thread(self._repo.by_group, group_id)
        if row is None or not await self._is_member(user, row):
            return None
        return await self._dict(user, row)

    # ── start / invite ───────────────────────────────────────────────────

    async def start(
        self,
        user: User,
        *,
        kind: Kind,
        thread_id: str,
        member_user_ids: list[int],
        agent_id: str | None = None,
        node_id: str | None = None,
        title: str = "",
        locale: str = "zh",
        bot_im_ids: list[str] | None = None,
    ) -> dict[str, Any]:
        """Create the conversation's group, or add people to the existing one."""
        others = [uid for uid in dict.fromkeys(member_user_ids) if uid != user.id]
        bot_ids = bot_im_ids or []
        if kind == "direct_collaboration":
            if (
                not thread_id.isascii()
                or not thread_id.isdecimal()
                or len(thread_id) > 18
                or others
                or len(bot_ids) != 1
            ):
                raise OctopError(
                    ErrorCode.IM_GROUP_INVALID, "Choose one executor for this private excerpt"
                )
            thread_id = f"{user.id}/{int(thread_id)}/{bot_ids[0]}"
        if not others and not bot_ids:
            raise OctopError(ErrorCode.IM_GROUP_INVALID, "pick at least one other member")
        lock = _room_locks.setdefault((self._im.client, kind, thread_id), asyncio.Lock())
        async with lock:
            return await self._open_or_invite(
                user, kind, thread_id, others, bot_ids, agent_id, node_id, title, locale
            )

    async def _open_or_invite(
        self,
        user: User,
        kind: Kind,
        thread_id: str,
        others: list[int],
        bot_ids: list[str],
        agent_id: str | None,
        node_id: str | None,
        title: str,
        locale: str,
    ) -> dict[str, Any]:
        row = await asyncio.to_thread(self._repo.find, kind, thread_id)
        if row is not None:
            if kind == "codex_collaboration":
                if row.node_id != node_id:
                    raise OctopError(ErrorCode.NOT_FOUND, "discussion not found")
                await self._authorize_start(
                    user, kind=kind, thread_id=thread_id, agent_id=agent_id, node_id=node_id
                )
            if not (await self._may_manage(user, row) or await self._is_member(user, row)):
                raise OctopError(ErrorCode.FORBIDDEN, "not part of this discussion")
            im_ids = (await self._im.ensure_users(others) if others else []) + bot_ids
            present = await self._im.client.group_member_ids(row.group_id, im_ids)
            missing = [i for i in im_ids if i not in present]
            if missing:
                await self._im.client.invite_to_group(row.group_id, missing)
            return await self._dict(user, row)

        name = await self._authorize_start(
            user, kind=kind, thread_id=thread_id, agent_id=agent_id, node_id=node_id
        )
        discussion_id = new_short_id()
        ex: dict[str, Any] = {
            "source": "octop",
            "kind": "discussion",
            "discussion_id": discussion_id,
        }
        # A Codex session with a requirement ticket is discussed under that ticket.
        req = (
            await asyncio.to_thread(
                RequirementService(self._services).get, user, node_id or "", thread_id
            )
            if kind == "codex"
            else None
        )
        if req is not None:
            name = f"{req['number']} {req['title']}"
            kickoff = tr(
                "im.requirement_kickoff",
                locale,
                number=req["number"],
                title=req["title"],
                content=clip(req["content"], KICKOFF_CONTENT_LIMIT),
            )
            kickoff += "\n\n" + tr("im.view_conversation_hint", locale)
            ex.update(requirement_id=req["requirement_id"], number=req["number"])
        name = clip(
            name if req else title or name or tr("im.untitled_conversation", locale),
            GROUP_NAME_LIMIT,
        )
        if kind in COLLABORATION_KINDS:
            name = tr(
                "im.codex_collaboration"
                if kind == "codex_collaboration"
                else "im.answer_collaboration",
                locale,
            )
            kickoff = ""
        elif req is None:
            kickoff = tr("im.discussion_kickoff", locale, title=name)
        owner_im, *member_ims = await self._im.ensure_users([user.id, *others])
        member_ims += bot_ids
        info = await self._im.client.create_group(
            owner_user_id=owner_im,
            member_user_ids=member_ims,
            name=name,
            introduction=clip(req["content"], INTRO_LIMIT) if req else "",
            ex=json.dumps(ex, ensure_ascii=False),
        )
        group_id = str(info["groupID"])
        row = await asyncio.to_thread(
            lambda: self._repo.create(
                discussion_id=discussion_id,
                kind=kind,
                agent_id=agent_id if kind in ("chat", "chat_collaboration") else None,
                node_id=node_id if kind in ("codex", "codex_collaboration") else None,
                thread_id=thread_id,
                group_id=group_id,
                owner_user_id=user.id,
                title=name,
            )
        )
        if kickoff:
            await self._im.client.send_group_text(
                sender_user_id=owner_im,
                sender_nickname=user.display_name or user.username,
                group_id=group_id,
                text=kickoff.strip(),
            )
        return await self._dict(user, row)

    async def collaboration_dispatch(
        self,
        user: User,
        discussion_id: str,
        recipients: list[str],
    ) -> ImDiscussionRow:
        """Authorize the sender and all selected recipients before dispatch."""
        row = await asyncio.to_thread(self._repo.get, discussion_id)
        if row is None or row.kind not in COLLABORATION_KINDS:
            raise OctopError(ErrorCode.NOT_FOUND, "collaboration not found")
        sender = im_user_id(user.id)
        required = set(recipients) | {sender}
        present = await self._im.client.group_member_ids(row.group_id, sorted(required))
        if not required.issubset(present):
            raise OctopError(ErrorCode.FORBIDDEN, "not part of this collaboration")
        if row.kind == "codex_collaboration":
            assert row.node_id is not None
            require_all = bool(recipients)
            if not await asyncio.to_thread(
                self._codex_source_access_sync, row.node_id, row.thread_id, user.id, require_all
            ):
                raise OctopError(
                    ErrorCode.FORBIDDEN,
                    "read-only source session" if require_all else "cannot read the source session",
                )
        return row

    async def collaboration_tasks(
        self, user: User, discussion_id: str, limit: int, offset: int
    ) -> tuple[int, int, list[dict[str, object]]]:
        await self._require_collaboration_read(user, discussion_id)
        total, completed, rows = await asyncio.to_thread(
            self._repo.list_tasks, discussion_id, limit, offset
        )
        self._apply_task_progress(rows)
        await self._branch_updates(user, rows)
        return total, completed, rows

    async def task_answer(self, user: User, discussion_id: str, task_id: str) -> dict[str, object]:
        await self._require_collaboration_read(user, discussion_id)
        row = await asyncio.to_thread(self._repo.task_answer, discussion_id, task_id)
        if row is None:
            raise OctopError(ErrorCode.NOT_FOUND, "task not found in discussion")
        self._apply_task_progress([row])
        await self._branch_updates(user, [row])
        return row

    async def direct_replies(
        self, user: User, peer_id: int, answer_ids: list[str]
    ) -> list[dict[str, object]]:
        rooms = await asyncio.to_thread(self._repo.direct_rooms, user.id, peer_id)
        rows = []
        for room in rooms:
            matches = await asyncio.to_thread(
                self._repo.answer_questions, room.discussion_id, "thread", answer_ids
            )
            if matches and await self._is_member(user, room):
                rows.extend(matches)
        self._apply_task_progress(rows)
        await self._branch_updates(user, rows)
        return rows

    async def answer_questions(
        self, user: User, discussion_id: str, origin: str, answer_ids: list[str]
    ) -> list[dict[str, object]]:
        await self._require_collaboration_read(user, discussion_id)
        rows = await asyncio.to_thread(
            self._repo.answer_questions, discussion_id, origin, answer_ids
        )
        self._apply_task_progress(rows)
        await self._branch_updates(user, rows)
        return rows

    async def _require_collaboration_read(self, user: User, discussion_id: str) -> None:
        row = await asyncio.to_thread(self._repo.get, discussion_id)
        if row is None or row.kind not in COLLABORATION_KINDS:
            raise OctopError(ErrorCode.NOT_FOUND, "collaboration not found")
        if row.kind == "codex_collaboration":
            await self.require_source_access(user, row)
        elif not await self._may_open(user, row):
            raise OctopError(ErrorCode.FORBIDDEN, "not part of this collaboration")

    async def _branch_updates(self, user: User, rows: list[dict[str, object]]) -> None:
        for row in rows:
            group = row.pop("branch_group", None)
            if not group:
                continue
            uid = im_user_id(user.id)
            row["branch"] = {}
            if uid not in await self._im.client.group_member_ids(str(group), [uid]):
                continue
            total, completed, latest = await asyncio.to_thread(
                self._repo.list_tasks, str(group), 1, 0
            )
            self._apply_task_progress(latest)
            row["branch"] = {
                "group_id": group,
                "total": total,
                "completed": completed,
                "status": latest[0]["status"] if latest else None,
                "result": latest[0]["result"] if latest else "",
            }

    @staticmethod
    def _apply_task_progress(rows: list[dict[str, object]]) -> None:
        for row in rows:
            if row["status"] != "queued":
                continue
            progress = live_tasks.get(str(row["task_id"]))
            if progress is None:
                # Active runs belong to the single server process that dispatched them.
                row["status"] = "interrupted"
            else:
                row.update(
                    status=progress.stage,
                    steps_done=progress.steps_done,
                    steps_total=progress.steps_total,
                    execution=progress.execution,
                )

    async def require_source_access(self, user: User, row: ImDiscussionRow) -> None:
        if row.kind in ("chat", "chat_collaboration"):
            thread = await asyncio.to_thread(self._threads.get_thread, row.thread_id)
            if thread is not None and (thread.user_id == user.id or user.is_admin):
                return
            if await self._is_member(user, row):
                return
            raise OctopError(ErrorCode.FORBIDDEN, "cannot read the source session")
        assert row.node_id is not None
        if not await asyncio.to_thread(
            self._codex_source_access_sync, row.node_id, row.thread_id, user.id, False
        ):
            raise OctopError(ErrorCode.FORBIDDEN, "cannot read the source session")

    async def require_group_source_access(self, user: User, group_id: str) -> None:
        row = await asyncio.to_thread(self._repo.by_group, group_id)
        if row is not None and row.kind == "codex_collaboration":
            await self.require_source_access(user, row)

    async def collaboration_source(self, user: User, row: ImDiscussionRow) -> str:
        await self.require_source_access(user, row)
        if row.kind in ("chat", "chat_collaboration"):
            return await self.recent_chat_source(row.thread_id)
        assert row.node_id is not None
        return await self.recent_codex_source(row.node_id, row.thread_id)

    async def recent_chat_source(self, thread_id: str) -> str:
        import json

        rows, _ = await asyncio.to_thread(
            self._services.thread_message_repo.page,
            thread_id,
            limit=SOURCE_TURNS * 2,
        )
        parts: list[str] = []
        for row in rows:
            role = (row.role or "").strip()
            if role not in ("user", "assistant"):
                continue
            text = ""
            try:
                payload = json.loads(row.message_json)
            except Exception:
                payload = None
            if isinstance(payload, dict):
                content = payload.get("content")
                if isinstance(content, str):
                    text = content.strip()
                elif isinstance(content, list):
                    chunks = [
                        str(block.get("text") or "").strip()
                        for block in content
                        if isinstance(block, dict) and block.get("type") == "text"
                    ]
                    text = "\n".join(c for c in chunks if c).strip()
            if not text:
                continue
            label = "User" if role == "user" else "Assistant"
            parts.append(f"{label}: {text}")
        joined = "\n\n".join(parts)
        return joined[-SOURCE_CHARS:] if len(joined) > SOURCE_CHARS else joined

    async def recent_codex_source(self, node_id: str, thread_id: str) -> str:
        try:
            page = await self._relay.call(
                node_id,
                "thread/turns/list",
                {
                    "threadId": thread_id,
                    "limit": SOURCE_TURNS + 1,
                    "sortDirection": "desc",
                    "itemsView": "full",
                },
            )
            turns = list(reversed(page.get("data") or []))
        except OctopError as exc:
            if exc.status != 502:
                raise
            _, turns = await read_thread(self._relay, node_id, thread_id)
        return _recent_source_text(turns)

    async def share_source_text(
        self, user: User, recipients: list[str], *, text: str, context: str, locale: str
    ) -> None:
        if not context:
            return
        for recipient in recipients:
            await self._im.client.send_direct_text(
                sender_user_id=im_user_id(user.id),
                sender_nickname=user.display_name or user.username,
                recipient=recipient,
                text=tr("im.collaboration_context_dm", locale, text=text, context=context),
            )

    # ── read-only transcript ─────────────────────────────────────────────

    async def require_reader(self, user: User, discussion_id: str) -> ImDiscussionRow:
        """The discussion, if the caller may read its conversation."""
        row = await asyncio.to_thread(self._repo.get, discussion_id)
        if row is None or row.kind not in ("chat", "codex") or not await self._may_open(user, row):
            raise OctopError(ErrorCode.NOT_FOUND, "discussion not found")
        return row

    async def codex_transcript(self, row: ImDiscussionRow) -> dict[str, Any]:
        """The Codex session read live from its machine (must be online)."""
        assert row.node_id is not None
        return await snapshot_thread(self._relay, row.node_id, row.thread_id)

    # ── access ───────────────────────────────────────────────────────────

    async def _authorize_start(
        self,
        user: User,
        *,
        kind: Kind,
        thread_id: str,
        agent_id: str | None,
        node_id: str | None,
    ) -> str:
        """Only the conversation's owner (chat) or an operator (Codex) opens it up.

        Returns the conversation's own title, if it has one.
        """
        if kind == "direct_collaboration":
            return ""
        if kind in ("chat", "chat_collaboration"):
            thread = await asyncio.to_thread(self._threads.get_thread, thread_id)
            if thread is None or thread.agent_id != agent_id or thread.user_id != user.id:
                raise OctopError(ErrorCode.FORBIDDEN, "only the conversation owner can do this")
            return thread.title or ""
        if not node_id:
            raise OctopError(ErrorCode.IM_GROUP_INVALID, "node_id is required")
        if not await asyncio.to_thread(
            self._codex_source_access_sync, node_id, thread_id, user.id, True
        ):
            raise OctopError(ErrorCode.FORBIDDEN, "view-only access to this machine")
        return ""

    def _codex_source_access_sync(
        self, node_id: str, thread_id: str, user_id: int, require_all: bool
    ) -> bool:
        node = self._services.codex_hub_repo.get_node(node_id)
        if node is None:
            return False
        access = BotSessionAccess(self._services, node, user_id)
        return access.all_sessions if require_all else access.can_read(thread_id)

    async def _may_manage(self, user: User, row: ImDiscussionRow) -> bool:
        return row.owner_user_id == user.id

    async def _is_member(self, user: User, row: ImDiscussionRow) -> bool:
        uid = im_user_id(user.id)
        return uid in await self._im.client.group_member_ids(row.group_id, [uid])

    async def _may_open(self, user: User, row: ImDiscussionRow) -> bool:
        return await self._may_manage(user, row) or await self._is_member(user, row)

    async def _dict(self, user: User, row: ImDiscussionRow) -> dict[str, Any]:
        return {
            "discussion_id": row.discussion_id,
            "kind": row.kind,
            "agent_id": row.agent_id,
            "node_id": row.node_id,
            "thread_id": row.discussion_id if row.kind == "direct_collaboration" else row.thread_id,
            "group_id": row.group_id,
            "conversation_id": f"sg_{row.group_id}",
            "title": row.title,
            "owner_user_id": row.owner_user_id,
            "is_owner": row.owner_user_id == user.id,
            "shared_context": await asyncio.to_thread(self._repo.branch_context, row.thread_id)
            if row.kind == "task_collaboration"
            else "",
        }


def _recent_source_text(turns: list[Any]) -> str:
    completed = [
        turn for turn in turns if isinstance(turn, dict) and turn.get("status") == "completed"
    ]
    lines = [
        f"[{role.title()}] {text}" for role, text in thread_messages(completed[-SOURCE_TURNS:])
    ]
    return "\n\n".join(lines)[-SOURCE_CHARS:]
