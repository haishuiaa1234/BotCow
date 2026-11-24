"""Private expert turns attached to a Codex transcript in the Octop workbench."""

from __future__ import annotations

import asyncio
import logging
from typing import Any
from uuid import uuid4

from octop.i18n import tr
from octop.infra.codex_hub.policy import NodeAccess
from octop.infra.codex_hub.service import CodexHubService
from octop.infra.db.repos._base import now_ts
from octop.infra.db.services import SharedServices
from octop.infra.errors import ErrorCode, OctopError
from octop.infra.openim.bots import GroupBotService
from octop.infra.openim.discussions import DiscussionService
from octop.infra.users.identity import User

logger = logging.getLogger(__name__)
_run_owner = uuid4().hex
_jobs: set[asyncio.Task[None]] = set()
Scope = tuple[int, str, str]


class ExpertQuestions:
    def __init__(self, services: SharedServices) -> None:
        self._hub = CodexHubService(services)
        self._repo = services.codex_hub_repo

    async def scope(self, user: User, node_id: str, thread_id: str) -> Scope:
        ctx = await asyncio.to_thread(self._hub.node_context, user, node_id)
        if ctx.access < NodeAccess.OPERATE:
            raise OctopError(ErrorCode.FORBIDDEN, "operate access required")
        return user.id, node_id, thread_id

    async def history(self, scope: Scope) -> list[dict[str, Any]]:
        rows = await asyncio.to_thread(self._repo.expert_turns, scope)
        for row in rows:
            if row["status"] == "running" and row["run_owner"] != _run_owner:
                row["status"] = "interrupted"
        return rows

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
    ) -> None:
        created_at = now_ts()
        rows = [r for r in await self.history(scope) if r["question_id"] == question_id]
        source = ""
        session_key = None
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
            resolved = await bots.resolve(
                user, list(dict.fromkeys(agent_ids)), [], collaboration=True
            )
            names = {bot.ref: bot.name for bot in resolved}
            experts = [(agent, names[agent], i) for i, agent in enumerate(dict.fromkeys(agent_ids))]
            if include_source:
                source = await discussions.recent_codex_source(scope[1], scope[2])
                if source and summarize:
                    source = await bots.summarize_context(source, locale)

        claimed = await asyncio.to_thread(
            self._repo.reserve_expert_turns,
            scope,
            question_id,
            anchor,
            experts,
            turn_index,
            question,
            _run_owner,
            created_at,
        )
        for pk, agent in claimed:
            task = asyncio.create_task(
                self._run(pk, user, bots, agent, question, source, locale, session_key)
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
        agent: str,
        question: str,
        source: str,
        locale: str,
        session_key: str | None,
    ) -> None:
        try:
            answer = await bots.consult_expert(user, agent, question, source, locale, session_key)
            status, text = answer.status, answer.text
            session_key = answer.session_key or session_key
        except Exception:
            logger.exception("Private expert turn %d failed", pk)
            status, text = "failed", tr("im.private_expert_failed", locale)
        await asyncio.to_thread(self._repo.finish_expert_turn, pk, status, text, session_key)
