"""Private expert turns attached to a Codex transcript in the Octop workbench."""

from __future__ import annotations

import asyncio
import logging
import re
from typing import Any, Literal
from uuid import uuid4

from octop.i18n import tr
from octop.infra.codex_hub.session_access import BotSessionAccess, share_mentioned
from octop.infra.db.repos._base import now_ts
from octop.infra.db.services import SharedServices
from octop.infra.errors import ErrorCode, OctopError
from octop.infra.openim.bots import CONTEXT_LINES, BotKind, GroupBotService, parse_bot
from octop.infra.openim.discussions import DiscussionService
from octop.infra.session_sharing import ShareSubject
from octop.infra.users.identity import User

logger = logging.getLogger(__name__)
_run_owner = uuid4().hex
_jobs: set[asyncio.Task[None]] = set()
Scope = tuple[int, str, str]


def turn_status(row: dict[str, Any]) -> str:
    """A turn left running by another process will never finish."""
    if row["status"] == "running" and row["run_owner"] != _run_owner:
        return "interrupted"
    return str(row["status"])


def _recipient(card_id: str) -> tuple[BotKind, str]:
    # Preserve existing expert keys. Machine cards use their OpenIM candidate ID.
    target = parse_bot(card_id)
    return target if target and target[0] == "codex" else ("agent", card_id)


def _expert_context(
    history: list[dict[str, Any]], question: str, locale: str, session_key: str | None
) -> list[str]:
    """Prioritize one recent reply per named expert, then fill by completion time."""
    completed = sorted(
        (
            row
            for row in history
            if row["status"] == "completed"
            and row["answer"]
            and (not session_key or row["session_key"] != session_key)
        ),
        key=lambda row: (row["completed_at"] or row["created_at"] or 0, row["id"]),
        reverse=True,
    )
    named: dict[str, dict[str, Any]] = {}
    recent: list[dict[str, Any]] = []
    for row in completed:
        name = row["name"]
        if (
            row["agent_id"] not in named
            and name
            and re.search(
                rf"(?<![a-z0-9_]){re.escape(name)}(?![a-z0-9_])", question, re.IGNORECASE | re.ASCII
            )
        ):
            named[row["agent_id"]] = row
        elif len(recent) < CONTEXT_LINES:
            recent.append(row)
    return [
        tr(
            "im.expert_exchange",
            locale,
            name=row["name"],
            question=row["question"],
            answer=row["answer"],
        )
        for row in [*named.values(), *recent][:CONTEXT_LINES]
    ]


class ExpertQuestions:
    def __init__(
        self,
        services: SharedServices,
        *,
        source_kind: Literal["codex", "chat"] = "codex",
    ) -> None:
        self._services = services
        self._repo = services.codex_hub_repo
        self._source_kind = source_kind

    async def scope(self, user: User, node_id: str, thread_id: str) -> Scope:
        if self._source_kind == "chat":
            thread = await asyncio.to_thread(self._services.thread_repo.get, thread_id)
            if thread is None or thread.agent_id != node_id:
                raise OctopError(ErrorCode.NOT_FOUND, "thread not found")
            if thread.user_id != user.id and not user.is_admin:
                raise OctopError(ErrorCode.FORBIDDEN, "operate access required")
            return user.id, node_id, thread_id
        node = await asyncio.to_thread(self._repo.get_node, node_id)
        if (
            node is None
            or not (
                await asyncio.to_thread(BotSessionAccess, self._services, node, user.id)
            ).all_sessions
        ):
            raise OctopError(ErrorCode.FORBIDDEN, "operate access required")
        return user.id, node_id, thread_id

    async def visible_history(
        self, user: User, node_id: str, thread_id: str
    ) -> list[dict[str, Any]]:
        if self._source_kind == "chat":
            thread = await asyncio.to_thread(self._services.thread_repo.get, thread_id)
            if thread is None or thread.agent_id != node_id:
                raise OctopError(ErrorCode.NOT_FOUND, "thread not found")
            if thread.user_id != user.id and not user.is_admin:
                raise OctopError(ErrorCode.FORBIDDEN, "cannot read the source session")
            return await self.history((None, node_id, thread_id))
        node = await asyncio.to_thread(self._repo.get_node, node_id)
        if node is None or not (
            await asyncio.to_thread(BotSessionAccess, self._services, node, user.id)
        ).can_read(thread_id):
            raise OctopError(ErrorCode.FORBIDDEN, "cannot read the source session")
        return await self.history((None, node_id, thread_id))

    async def history(self, scope: tuple[int | None, str, str]) -> list[dict[str, Any]]:
        reader = (
            self._repo.chat_expert_turns
            if self._source_kind == "chat"
            else self._repo.expert_turns
        )
        rows = await asyncio.to_thread(reader, scope)
        for row in rows:
            if row["status"] == "running" and row["run_owner"] != _run_owner:
                row["status"] = "interrupted"
        return rows

    async def _resolve_recipient(
        self, user: User, bots: GroupBotService, target: tuple[BotKind, str], locale: str
    ) -> tuple[str, str | None]:
        kind, ref = target
        try:
            (bot,) = await bots.resolve(
                user,
                [ref] if kind == "agent" else [],
                [ref] if kind == "codex" else [],
                collaboration=True,
            )
        except OctopError as exc:
            if exc.code not in {
                ErrorCode.FORBIDDEN,
                ErrorCode.CODEX_NODE_NOT_FOUND,
                ErrorCode.CODEX_NODE_OFFLINE,
            }:
                raise
            if kind == "codex":
                node = await asyncio.to_thread(self._repo.get_node, ref)
                return node.name if node else ref, exc.localized_message(locale)
            return ref, tr("im.bot_expert_no_access", locale)
        return bot.name, None

    async def ask(
        self,
        scope: Scope,
        user: User,
        bots: GroupBotService,
        discussions: DiscussionService,
        *,
        question_id: str,
        anchor: str,
        agent_ids: list[str],
        turn_index: int,
        question: str,
        include_source: bool,
        summarize: bool,
        locale: str,
        author: int | None = None,
    ) -> None:
        """Dispatch one turn per recipient.

        ``scope`` names the asker's chat. ``user`` runs the turn; for a follow-up
        from a responsible person it differs from the asker and is recorded as
        ``author``.
        """
        created_at = now_ts()
        history = await self.history(scope)
        rows = [r for r in history if r["question_id"] == question_id]
        source = ""
        session_key = None
        targets = {key: _recipient(key) for key in agent_ids}
        rejected: dict[str, str] = {}
        if turn_index:
            if len(agent_ids) != 1:
                raise OctopError(ErrorCode.TASK_DISPATCH_CONFLICT, "expert turn changed")
            turns = [r for r in rows if r["agent_id"] == agent_ids[0]]
            if not turns:
                raise OctopError(ErrorCode.NOT_FOUND, "expert card not found")
            last = turns[-1]
            if last["turn_index"] == turn_index and last["question"] == question:
                return
            if last["turn_index"] + 1 != turn_index or last["status"] == "running":
                raise OctopError(ErrorCode.TASK_DISPATCH_CONFLICT, "expert turn changed")
            experts = [(last["agent_id"], last["name"], last["position"])]
            anchor = last["anchor"]
            session_key = last["session_key"]
        elif rows:
            return
        else:
            resolved = await asyncio.gather(
                *(
                    self._resolve_recipient(user, bots, target, locale)
                    for target in targets.values()
                )
            )
            experts = []
            for i, (key, (name, error)) in enumerate(zip(targets, resolved, strict=True)):
                experts.append((key, name, i))
                if error is not None:
                    rejected[key] = error
            eligible = [target for key, target in targets.items() if key not in rejected]
            if self._source_kind == "codex":
                node = await asyncio.to_thread(self._repo.get_node, scope[1])
                if node is not None and eligible:
                    await asyncio.to_thread(
                        share_mentioned,
                        self._services,
                        node,
                        scope[2],
                        user.id,
                        [
                            ShareSubject("agent" if kind == "agent" else "codex_node", ref)
                            for kind, ref in eligible
                        ],
                        question=question,
                    )
            if include_source and eligible:
                source = (
                    await discussions.recent_chat_source(scope[2])
                    if self._source_kind == "chat"
                    else await discussions.recent_codex_source(scope[1], scope[2])
                )
                if source and summarize:
                    source = await bots.summarize_context(source, locale)

        reserver = (
            self._repo.reserve_chat_expert_turns
            if self._source_kind == "chat"
            else self._repo.reserve_expert_turns
        )
        claimed = await asyncio.to_thread(
            reserver,
            scope,
            question_id,
            anchor,
            experts,
            turn_index,
            question,
            _run_owner,
            created_at,
            author,
        )
        # All recipients of this question see the same snapshot, including older cards.
        # A resumed expert already has its own card's turns in its session.
        context = _expert_context(history, question, locale, session_key)
        if turn_index and targets[agent_ids[0]][0] == "codex":
            # Each remote turn is ephemeral. Include the preceding exchange on this
            # card even when newer replies from other recipients fill the context.
            prior = _expert_context(turns, question, locale, None)
            context = list(dict.fromkeys([*prior[:1], *context]))[:CONTEXT_LINES]
        for pk, agent in claimed:
            task = asyncio.create_task(
                self._run(
                    pk,
                    user,
                    bots,
                    targets[agent],
                    question,
                    source,
                    locale,
                    session_key,
                    context,
                    rejected.get(agent),
                )
            )
            _jobs.add(task)
            task.add_done_callback(_jobs.discard)
        if turn_index and not claimed:
            existing = await self.history(scope)
            if not any(
                r["question_id"] == question_id
                and r["agent_id"] == agent_ids[0]
                and r["turn_index"] == turn_index
                and r["question"] == question
                for r in existing
            ):
                raise OctopError(ErrorCode.TASK_DISPATCH_CONFLICT, "expert turn changed")

    async def _run(
        self,
        pk: int,
        user: User,
        bots: GroupBotService,
        target: tuple[BotKind, str],
        question: str,
        source: str,
        locale: str,
        session_key: str | None,
        context: list[str],
        rejection: str | None,
    ) -> None:
        finisher = (
            self._repo.finish_chat_expert_turn
            if self._source_kind == "chat"
            else self._repo.finish_expert_turn
        )
        if rejection is not None:
            await asyncio.to_thread(finisher, pk, "failed", rejection, None)
            return
        try:
            answer = await bots.consult_recipient(
                user, target, question, source, locale, session_key, context
            )
            status, text = answer.status, answer.text
            session_key = answer.session_key or session_key
        except Exception:
            logger.exception("Private expert turn %d failed", pk)
            status, text = "failed", tr("im.private_expert_failed", locale)
        await asyncio.to_thread(finisher, pk, status, text, session_key)
