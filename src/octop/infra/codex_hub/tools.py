"""Built-in LangChain tools for dispatching tasks to authorized Codex bots."""

from __future__ import annotations

import asyncio
import json
from collections.abc import Callable, Collection
from typing import TYPE_CHECKING, Annotated, Any

from langchain_core.tools import StructuredTool
from langgraph.config import get_config
from pydantic import Field

from octop.infra.errors import OctopError

if TYPE_CHECKING:
    from octop.infra.codex_hub.dispatcher import BotDispatcher
    from octop.infra.db.repos.users import UserRepo

BotScopeResolver = Callable[[str], Collection[str] | None]


def _tool_ctx() -> tuple[str | None, int]:
    cfg = get_config().get("configurable") or {}
    agent_raw = cfg.get("agent_id")
    user_raw = cfg.get("user")
    if user_raw is None:
        raise ValueError("missing configurable.user")
    agent_id = str(agent_raw).strip() if agent_raw else None
    return agent_id, int(user_raw)


def build_bot_dispatch_tools(
    dispatcher: BotDispatcher,
    user_repo: UserRepo,
    *,
    scope_for_agent: BotScopeResolver | None = None,
) -> list[StructuredTool]:
    """Return ``[bot_list, dispatch_bot]`` tools scoped to the acting user."""

    async def _bot_list() -> str:
        agent_id, user_id = _tool_ctx()
        user = await asyncio.to_thread(user_repo.get, user_id)
        if user is None:
            return json.dumps({"error": "acting user not found"}, ensure_ascii=False)
        allowed = scope_for_agent(agent_id) if (scope_for_agent and agent_id) else None
        if allowed is not None and len(allowed) == 0:
            return json.dumps({"bots": []}, ensure_ascii=False)
        bots = await asyncio.to_thread(
            dispatcher.list_allowed_bots,
            user,
            allowed_node_ids=allowed,
            online_only=True,
        )
        return json.dumps({"bots": bots}, ensure_ascii=False)

    async def _dispatch_bot(
        task: Annotated[
            str, Field(description="Clear task instructions for the remote Codex bot.")
        ],
        node_id: Annotated[
            str | None,
            Field(
                default=None,
                description="Optional target bot node_id from bot_list. Omit to pick the idlest online bot.",
            ),
        ] = None,
        cwd: Annotated[
            str | None,
            Field(default=None, description="Optional working directory on the target machine."),
        ] = None,
    ) -> str:
        agent_id, user_id = _tool_ctx()
        user = await asyncio.to_thread(user_repo.get, user_id)
        if user is None:
            return json.dumps({"error": "acting user not found"}, ensure_ascii=False)
        allowed = scope_for_agent(agent_id) if (scope_for_agent and agent_id) else None
        if allowed is not None and len(allowed) == 0:
            return json.dumps({"error": "no bots are configured in this team"}, ensure_ascii=False)
        task_text = task.strip()
        if not task_text:
            return json.dumps({"error": "task is required"}, ensure_ascii=False)
        target = node_id.strip() if isinstance(node_id, str) and node_id.strip() else None
        workdir = cwd.strip() if isinstance(cwd, str) and cwd.strip() else None
        try:
            res = await dispatcher.dispatch(
                user,
                task_text,
                node_id=target,
                allowed_node_ids=allowed,
                cwd=workdir,
            )
        except OctopError as exc:
            return json.dumps({"error": exc.message, "code": str(exc.code)}, ensure_ascii=False)
        payload: dict[str, Any] = {
            "node_id": res.node_id,
            "node_name": res.node_name,
            "thread_id": res.thread_id,
            "status": res.status,
            "result": res.text,
        }
        if res.error:
            payload["error"] = res.error
        return json.dumps(payload, ensure_ascii=False)

    return [
        StructuredTool.from_function(
            coroutine=_bot_list,
            name="bot_list",
            description=(
                "List online distributed Codex bots you are allowed to call, "
                "sorted by idlest (fewest active turns) first."
            ),
        ),
        StructuredTool.from_function(
            coroutine=_dispatch_bot,
            name="dispatch_bot",
            description=(
                "Dispatch a task to an authorized online distributed Codex bot and wait for its result. "
                "Omit node_id to automatically route to the idlest available bot. "
                "Multiple dispatch_bot calls can be issued in parallel."
            ),
        ),
    ]
