"""Responsible people for agents, teams and Codex machines, and the workbench tasks they own.

Every ``@`` in the workbench becomes a task: a private card in a Codex chat
(``codex_expert_turns``) or a collaboration-group request
(``im_collaboration_tasks``). The recipient's responsible person — the creator
unless reassigned — sees these tasks in the task center and may continue them.
"""

from __future__ import annotations

import asyncio
from typing import TYPE_CHECKING, Any, Literal

from pydantic import BaseModel, Field

from octop.infra.codex_hub.expert_questions import ExpertQuestions, turn_status
from octop.infra.codex_hub.policy import NodeAccess
from octop.infra.codex_hub.service import CodexHubService
from octop.infra.codex_hub.session_access import BotSessionAccess
from octop.infra.db.services import SharedServices
from octop.infra.errors import ErrorCode, OctopError
from octop.infra.openim.bots import bot_user_id, parse_bot
from octop.infra.openim.service import clip
from octop.infra.openim.task_progress import live_tasks
from octop.infra.users.identity import User

if TYPE_CHECKING:
    from octop.infra.openim.bots import GroupBotService
    from octop.infra.openim.discussions import DiscussionService

TargetKind = Literal["agent", "team", "codex"]
OwnerKind = Literal["agent", "codex"]
Source = Literal["workbench", "collaboration"]
_WORKBENCH = "w"
_COLLABORATION = "c"
_CONTEXT_CHARS = 4000


class Responsible(BaseModel):
    user_id: int
    name: str
    assigned: bool = Field(description="False while the creator is responsible by default.")


class ResponsibleBody(BaseModel):
    user_id: int = Field(description="Enabled workspace user to make responsible.")


class AssignedTask(BaseModel):
    task_id: str = Field(description="Opaque id of this conversation in the task center.")
    source: Source = Field(
        description="workbench: a private @ card in a Codex chat; collaboration: requests in a group."
    )
    target_kind: TargetKind
    target_id: str
    target_name: str
    node_id: str | None = None
    thread_id: str | None = None
    source_restricted: bool = False
    question: str = Field(description="The first request in this conversation.")
    status: str
    turns: int
    asker_name: str | None
    created_at: int | None
    updated_at: int | None
    completed_at: int | None


class AssignedPage(BaseModel):
    total: int
    items: list[AssignedTask]


class AssignedTurn(BaseModel):
    """Same shape as a workbench expert card turn."""

    question_id: str
    anchor: str = ""
    agent_id: str
    name: str
    position: int
    turn_index: int
    question: str
    status: str
    answer: str
    created_at: int | None
    completed_at: int | None
    author_name: str | None


class AssignedTaskDetail(AssignedTask):
    history: list[AssignedTurn]


class ReplyBody(BaseModel):
    text: str = Field(min_length=1, max_length=10000)


def _collaboration_status(row: dict[str, Any]) -> str:
    status = str(row["status"])
    task = row.get("last_task_id") or row.get("task_id")
    if status == "queued":
        return "running" if task in live_tasks else "interrupted"
    return status


class ResponsibleTasks:
    def __init__(self, services: SharedServices) -> None:
        self._services = services
        self._repo = services.repos.responsible_repo

    # ── who is responsible ──────────────────────────────────────────────

    def _creator(self, user: User, kind: OwnerKind, target_id: str, *, manage: bool) -> int:
        if kind == "agent":
            row = self._services.agent_repo.get(target_id)
            if row is None or row.user_id is None:
                raise OctopError(ErrorCode.AGENT_NOT_FOUND, "agent not found")
            responsible = self._repo.get("agent", target_id) or row.user_id
            if not (
                user.is_admin or row.user_id == user.id or (not manage and responsible == user.id)
            ):
                raise OctopError(ErrorCode.FORBIDDEN, "agent not owned by user")
            return row.user_id
        ctx = CodexHubService(self._services).node_context(user, target_id, manage=manage)
        return ctx.node.owner_user_id

    def _person(self, user_id: int, assigned: bool) -> Responsible:
        row = self._services.user_repo.get(user_id)
        name = (row.display_name or row.username) if row else str(user_id)
        return Responsible(user_id=user_id, name=name, assigned=assigned)

    def responsible(self, user: User, kind: OwnerKind, target_id: str) -> Responsible:
        creator = self._creator(user, kind, target_id, manage=False)
        assigned = self._repo.get(kind, target_id)
        return self._person(assigned or creator, assigned is not None)

    def assign(self, user: User, kind: OwnerKind, target_id: str, user_id: int) -> Responsible:
        self._creator(user, kind, target_id, manage=True)
        person = self._services.user_repo.get(user_id)
        if person is None or person.disabled:
            raise OctopError(ErrorCode.NOT_FOUND, "user not found")
        self._repo.set(kind, target_id, user_id)
        return self._person(user_id, True)

    # ── tasks they own ──────────────────────────────────────────────────

    def _targets(
        self, user: User
    ) -> tuple[dict[str, tuple[TargetKind, str]], dict[str, tuple[TargetKind, str]]]:
        """Workbench card keys and collaboration bot ids this user is responsible for."""
        cards: dict[str, tuple[TargetKind, str]] = {}
        bots: dict[str, tuple[TargetKind, str]] = {}
        for agent_id, kind in self._repo.agents_of(user.id):
            target: tuple[TargetKind, str] = ("team" if kind == "team" else "agent", agent_id)
            cards[agent_id] = target
            bots[bot_user_id("agent", agent_id)] = target
        for node_id in self._repo.nodes_of(user.id):
            key = bot_user_id("codex", node_id)
            cards[key] = bots[key] = ("codex", node_id)
        return cards, bots

    @staticmethod
    def _task(
        source: Source, row: dict[str, Any], target: tuple[TargetKind, str], status: str
    ) -> AssignedTask:
        prefix = _WORKBENCH if source == "workbench" else _COLLABORATION
        return AssignedTask(
            task_id=f"{prefix}{row['first_id']}",
            source=source,
            target_kind=target[0],
            target_id=target[1],
            target_name=str(row["name"]),
            node_id=row.get("node_id"),
            thread_id=row.get("thread_id"),
            question=clip(str(row["question"]), 500),
            status=status,
            turns=int(row["turns"]),
            asker_name=row["asker_name"],
            created_at=row["created_at"],
            updated_at=row["updated_at"],
            completed_at=row["completed_at"],
        )

    def tasks(self, user: User, limit: int, offset: int) -> AssignedPage:
        cards, bots = self._targets(user)
        items = [
            self._task("workbench", row, cards[row["agent_id"]], turn_status(row))
            for row in self._repo.expert_cards(list(cards))
        ] + [
            self._task("collaboration", row, bots[row["agent_id"]], _collaboration_status(row))
            for row in self._repo.collaboration_cards(list(bots))
        ]
        access_by_node: dict[str, BotSessionAccess | None] = {}
        for task in items:
            if not task.node_id or not task.thread_id:
                continue
            if task.node_id not in access_by_node:
                node = self._services.codex_hub_repo.get_node(task.node_id)
                access_by_node[task.node_id] = (
                    BotSessionAccess(self._services, node, user.id) if node else None
                )
            access = access_by_node[task.node_id]
            if access is None or not access.can_read(task.thread_id):
                task.question = ""
                task.source_restricted = True
        items.sort(key=lambda t: (t.updated_at or t.created_at or 0, t.task_id), reverse=True)
        return AssignedPage(total=len(items), items=items[offset : offset + limit])

    def _target_of(self, key: str | None) -> tuple[TargetKind, str] | None:
        """Recipient of a workbench card key or collaboration bot id."""
        if not key:
            return None
        bot = parse_bot(key)
        if bot and bot[0] == "codex":
            return "codex", bot[1]
        agent_id = bot[1] if bot else key
        row = self._services.agent_repo.get(agent_id)
        if row is None:
            return None
        return ("team" if row.kind == "team" else "agent"), agent_id

    def node_tasks(self, user: User, node_id: str, limit: int, offset: int) -> AssignedPage:
        """Every workbench task asked in any chat on a Codex machine the user may view."""
        node = self._services.codex_hub_repo.get_node(node_id)
        if node is None:
            raise OctopError(ErrorCode.NOT_FOUND, "machine not found")
        access = BotSessionAccess(self._services, node, user.id)
        targets: dict[str, tuple[TargetKind, str] | None] = {}

        def target(key: str | None) -> tuple[TargetKind, str] | None:
            if key not in targets:
                targets[str(key)] = self._target_of(key)
            return targets[str(key)]

        items: list[AssignedTask] = []
        for row in self._repo.node_expert_cards(node_id):
            if not access.can_read(row["thread_id"]):
                continue
            if found := target(row["agent_id"]):
                items.append(self._task("workbench", row, found, turn_status(row)))
        for row in self._repo.node_collaboration_cards(node_id):
            if not access.can_read(row["thread_id"]):
                continue
            if found := target(row["agent_id"]):
                items.append(self._task("collaboration", row, found, _collaboration_status(row)))
        items.sort(key=lambda t: (t.updated_at or t.created_at or 0, t.task_id), reverse=True)
        return AssignedPage(total=len(items), items=items[offset : offset + limit])

    def _card(
        self, user: User, task_id: str, node_id: str | None = None
    ) -> tuple[Source, list[dict[str, Any]], AssignedTask]:
        """Load a task the user is responsible for, or (with ``node_id``) one asked
        on that Codex machine, which needs view access to it."""
        prefix, raw = task_id[:1], task_id[1:]
        if prefix not in (_WORKBENCH, _COLLABORATION) or not raw.isdigit():
            raise OctopError(ErrorCode.NOT_FOUND, "task not found")
        if node_id is None:
            cards, bots = self._targets(user)
        source: Source
        if prefix == _WORKBENCH:
            source, rows = "workbench", self._repo.expert_card(int(raw))
            key = rows[0]["agent_id"] if rows else None
            source_node = rows[0]["node_id"] if rows else None
            source_thread = rows[0]["thread_id"] if rows else None
        else:
            source, rows = "collaboration", self._repo.collaboration_card(int(raw))
            key = rows[0]["bot_id"] if rows else None
            room = (
                self._services.im_discussion_repo.get(str(rows[0]["discussion_id"]))
                if rows
                else None
            )
            source_node = room.node_id if room else None
            source_thread = room.thread_id if room else None
        if node_id is None:
            targets = cards if source == "workbench" else bots
            found = targets.get(key) if key else None
        else:
            found = self._target_of(key) if source_node == node_id else None
        if not rows or found is None or rows[0]["id"] != int(raw):
            raise OctopError(ErrorCode.NOT_FOUND, "task not found")
        if source_node and source_thread:
            node = self._services.codex_hub_repo.get_node(source_node)
            if node is None or not BotSessionAccess(self._services, node, user.id).can_read(
                source_thread
            ):
                raise OctopError(ErrorCode.FORBIDDEN, "cannot read the source session")
        first, last = rows[0], rows[-1]
        status = turn_status(last) if source == "workbench" else _collaboration_status(dict(last))
        summary = self._task(
            source,
            {
                "first_id": raw,
                "node_id": source_node,
                "thread_id": source_thread,
                "name": first["name"] if source == "workbench" else first["recipient"],
                "question": first["question"] if source == "workbench" else first["instruction"],
                "turns": len(rows),
                "asker_name": first["author_name"],
                "created_at": first["created_at"],
                "updated_at": last["created_at"],
                "completed_at": last["completed_at"],
            },
            found,
            status,
        )
        return source, rows, summary

    def detail(self, user: User, task_id: str, node_id: str | None = None) -> AssignedTaskDetail:
        source, rows, summary = self._card(user, task_id, node_id)
        if source == "workbench":
            history = [
                AssignedTurn(
                    **{k: row[k] for k in AssignedTurn.model_fields if k not in ("status",)},
                    status=turn_status(row),
                )
                for row in rows
            ]
        else:
            history = [
                AssignedTurn(
                    question_id=task_id,
                    agent_id=str(row["bot_id"]),
                    name=str(row["recipient"]),
                    position=0,
                    turn_index=i,
                    question=str(row["instruction"]),
                    status=_collaboration_status(row),
                    answer=str(row["result"]),
                    created_at=row["created_at"],
                    completed_at=row["completed_at"],
                    author_name=row["author_name"],
                )
                for i, row in enumerate(rows)
            ]
        return AssignedTaskDetail(**summary.model_dump(), history=history)

    async def reply(
        self,
        user: User,
        task_id: str,
        text: str,
        *,
        bots: GroupBotService,
        discussions: DiscussionService,
        locale: str,
    ) -> asyncio.Task[None] | None:
        """Continue the conversation as the responsible person.

        A workbench card gets the next turn in the asker's chat, so both see it.
        A collaboration request is posted to its group, which needs membership.
        """
        source, rows, summary = await asyncio.to_thread(self._card, user, task_id)
        if summary.status in ("running", "queued"):
            raise OctopError(ErrorCode.TASK_DISPATCH_CONFLICT, "task still running")
        last = rows[-1]
        if source == "workbench":
            if summary.target_kind == "codex":
                ctx = await asyncio.to_thread(
                    CodexHubService(self._services).node_context, user, summary.target_id
                )
                if ctx.access < NodeAccess.OPERATE:
                    raise OctopError(ErrorCode.FORBIDDEN, "operate access required")
            await ExpertQuestions(self._services).ask(
                (int(last["user_id"]), str(last["node_id"]), str(last["thread_id"])),
                user,
                bots,
                discussions,
                question_id=str(last["question_id"]),
                anchor=str(last["anchor"]),
                agent_ids=[str(last["agent_id"])],
                turn_index=int(last["turn_index"]) + 1,
                question=text,
                include_source=False,
                summarize=False,
                locale=locale,
                author=user.id,
            )
            return None
        discussion = await asyncio.to_thread(
            self._services.im_discussion_repo.get, str(last["discussion_id"])
        )
        if discussion is None:
            raise OctopError(ErrorCode.NOT_FOUND, "group not found")
        context = [
            clip(f"{row['instruction']}\n{row['result']}", _CONTEXT_CHARS)
            for row in rows[-3:]
            if row["result"]
        ]
        try:
            return await bots.ask(
                user,
                discussion.group_id,
                str(last["bot_id"]),
                text=text,
                context=context,
                locale=locale,
                acknowledge=False,
            )
        except OctopError as exc:
            if exc.code == ErrorCode.NOT_FOUND:
                raise OctopError(ErrorCode.FORBIDDEN, "join the collaboration group first") from exc
            raise
