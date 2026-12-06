"""Experts, teams and Codex machines as members of a group chat.

A bot is an OpenIM user (``octop_agent_<agent id>`` / ``octop_codex_<node id>``)
invited like a colleague. Its group-member ``ex`` records who added it (and,
for Codex, the session it answers in). When someone @-mentions it, the
dashboard asks Octop to answer: an expert runs a turn as the person who added
it, a Codex machine runs a turn for the asker (who needs operate access), and
the answer is posted to the group as the bot.
"""

from __future__ import annotations

import asyncio
import base64
import contextlib
import hashlib
import json
import logging
import posixpath
import re
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, replace
from itertools import islice
from typing import TYPE_CHECKING, Any, Literal
from urllib.parse import quote, unquote, urlencode
from weakref import WeakValueDictionary

from octop_gateway.models import ChannelSubject, InboundMessage, TextContent
from octop_harness.context_usage import estimate_tokens

from octop.i18n import tr
from octop.i18n.domains.stream import (
    CONTEXT_LENGTH,
    classify_stream_error_message,
    stream_error_message,
)
from octop.infra.agents.settings.profile import parse_config_json
from octop.infra.agents.settings.runtime_limits import agent_max_input_tokens
from octop.infra.agents.teams.service import agent_kind
from octop.infra.bridge.ids import BridgeAgentRef, parse_bridge_agent_id
from octop.infra.codex_hub.mentions import mentioned, resolve_dots
from octop.infra.codex_hub.policy import NodeAccess
from octop.infra.codex_hub.relay import CodexRelay
from octop.infra.codex_hub.requirement_draft import FILE_EXTENSIONS, thread_files
from octop.infra.codex_hub.service import CodexHubService
from octop.infra.codex_hub.session_access import (
    BotSessionAccess,
    is_rpc_bot,
    machine_kind,
    share_mentioned,
)
from octop.infra.codex_hub.workspace import is_sensitive, normalize_path, readable, usable_root
from octop.infra.db.services import SharedServices
from octop.infra.errors import ErrorCode, OctopError
from octop.infra.gateway.process import build_harness_request
from octop.infra.gateway.threads import ThreadRegistry
from octop.infra.gateway.ws import WS_CHANNEL_ID
from octop.infra.history.projection import TurnHistoryTracker
from octop.infra.openim.artifacts import MAX_ARTIFACT_BYTES, GroupArtifact, GroupArtifacts
from octop.infra.openim.client import OpenIMClient
from octop.infra.openim.discussions import COLLABORATION_KINDS, DiscussionService
from octop.infra.openim.documents import (
    Document,
    Selection,
    document_prompt,
    invalid,
    parse_suggestion,
)
from octop.infra.openim.expert_context import DEFAULT_WINDOW, expert_history
from octop.infra.openim.service import OpenIMService, clip, im_user_id
from octop.infra.openim.task_progress import (
    AnswerQuote,
    MentionProgress,
    current_progress,
    live_tasks,
)
from octop.infra.session_sharing import ShareSubject
from octop.infra.users.identity import User
from octop.infra.users.permissions import user_has_permission
from octop.infra.utils.llm_text import strip_thinking
from octop.infra.utils.ulid import new_short_id, new_ulid

if TYPE_CHECKING:
    from octop.infra.agents.manager import AgentManager
    from octop.infra.bridge.manager import BridgeManager
    from octop.infra.gateway.process.processor import GlobalProcessor

logger = logging.getLogger(__name__)
_turn_locks: WeakValueDictionary[tuple[OpenIMClient, str, str], asyncio.Lock] = (
    WeakValueDictionary()
)

BotKind = Literal["agent", "codex"]
_PREFIX: dict[BotKind, str] = {"agent": "octop_agent_", "codex": "octop_codex_"}
CONTEXT_LINES = 30
CONTEXT_LINE_LIMIT = 500
ANSWER_LIMIT = 8000
CODEX_TURN_TIMEOUT = 1800.0
SUMMARY_TIMEOUT = 20.0
SUMMARY_LIMIT = 2400
GROUP_CONTEXT_TRIGGER_RATIO = 0.6
GROUP_CONTEXT_RECENT_LINES = 8
GROUP_CONTEXT_RECENT_LINE_LIMIT = 120
GROUP_CONTEXT_SUMMARY_VERSION = 1
RESULT_FILE_EXTENSIONS = FILE_EXTENSIONS | {"svg"}
_RESULT_LINK = re.compile(r"\]\((?:<([^>]+)>|([^()\s]+))\)")
_WINDOWS_ABSOLUTE = re.compile(r"^[A-Za-z]:/")
_URL_SCHEME = re.compile(r"^[A-Za-z][A-Za-z0-9+.-]*:")
_TEAM_ROOM_SUBJECT = "im-team/"


@dataclass(frozen=True)
class Bot:
    kind: BotKind
    ref: str  # agent_id or node_id
    name: str

    @property
    def im_user_id(self) -> str:
        return bot_user_id(self.kind, self.ref)


@dataclass
class BotAnswer:
    text: str
    files: list[GroupArtifact] | None = None
    execution: dict[str, str] | None = None
    session_key: str | None = None
    status: str = "completed"


@dataclass
class GroupQuestion:
    text: str
    context: list[str]
    source: str
    asker: str
    locale: str
    retry_window: int | None = None
    private: bool = False

    def prompt(self, *, expert_window: int | None = None) -> str:
        expert_window = self.retry_window or expert_window
        lines = [line.strip() for line in self.context[-CONTEXT_LINES:] if line.strip()]
        source = self.source
        if self.private:
            # Expert replies can be longer than IM messages. Keep them whole when
            # they fit, and budget excerpts together with the native transcript.
            history, source = expert_history(
                self.text,
                lines,
                source,
                locale=self.locale,
                asker=self.asker,
                window=expert_window or DEFAULT_WINDOW,
                private=True,
            )
        elif expert_window is None:
            history = "\n".join(clip(line, CONTEXT_LINE_LIMIT) for line in lines)
        else:
            # Bound individual IM entries before ranking, keeping both ends
            # because the last sentence often contains the decision.
            half = CONTEXT_LINE_LIMIT // 2 - 1
            lines = [
                line if len(line) <= CONTEXT_LINE_LIMIT else line[:half] + "…" + line[-half:]
                for line in lines
            ]
            raw_history = "\n".join(lines)
            should_digest = estimate_tokens(raw_history + "\n" + self.text) > int(
                expert_window * GROUP_CONTEXT_TRIGGER_RATIO
            )
            digest_window = max(1, int(expert_window * 0.8)) if should_digest else expert_window
            history, source = expert_history(
                self.text,
                lines,
                source,
                locale=self.locale,
                asker=self.asker,
                window=digest_window,
            )
            if should_digest:
                context_budget = max(0, int(expert_window * 0.25) - estimate_tokens(self.text))
                recent_budget = max(
                    0,
                    context_budget - estimate_tokens(history) - estimate_tokens(source),
                )
                recent = _fit_recent_context(lines, recent_budget)
                history = (
                    f"[Context digest v{GROUP_CONTEXT_SUMMARY_VERSION}] {history or '[…]'}"
                    + (f"\n[Recent messages]\n{recent}" if recent else "")
                )
        prompt = (
            self.text.strip()
            if self.private
            else tr(
                "im.bot_prompt",
                self.locale,
                context=history or "-",
                asker=self.asker,
                text=self.text.strip(),
            )
        )
        if source:
            prompt += "\n\n" + tr(
                "im.private_expert_context" if self.private else "im.collaboration_context_prompt",
                self.locale,
                context=source,
            )
        if self.private and history:
            prompt += "\n\n" + tr("im.private_expert_replies", self.locale, context=history)
        return prompt

    def compact_retry(self, prompt: str, window: int, reason: str) -> GroupQuestion | None:
        """A provider may serve a smaller window than the catalog advertised."""
        if self.retry_window is not None or not _context_failure(reason):
            return None
        compact = replace(self, retry_window=min(DEFAULT_WINDOW, max(1, window // 4)))
        if len(compact.prompt()) < len(prompt):
            return compact
        return None


def _context_failure(reason: str) -> bool:
    return classify_stream_error_message(reason) == CONTEXT_LENGTH or reason in {
        CONTEXT_LENGTH,
        stream_error_message(CONTEXT_LENGTH, "en"),
        stream_error_message(CONTEXT_LENGTH, "zh"),
    }


def _fit_recent_context(lines: list[str], budget: int) -> str:
    selected = lines[-GROUP_CONTEXT_RECENT_LINES:]
    if not selected or budget <= 0:
        return ""
    half = GROUP_CONTEXT_RECENT_LINE_LIMIT // 2 - 1
    selected = [
        line if len(line) <= GROUP_CONTEXT_RECENT_LINE_LIMIT else line[:half] + "…" + line[-half:]
        for line in selected
    ]
    while selected and estimate_tokens("\n".join(selected)) > budget:
        if len(selected) > 1:
            selected.pop(0)
            continue
        line = selected[0]
        target = max(16, int(len(line) * budget / max(1, estimate_tokens(line))))
        if target >= len(line):
            break
        half = max(1, target // 2 - 1)
        selected[0] = line[:half] + "…" + line[-half:]
        if len(selected[0]) >= len(line):
            break
    return "\n".join(selected) if estimate_tokens("\n".join(selected)) <= budget else ""


def _failure(reason: str, locale: str) -> str:
    if _context_failure(reason):
        reason = tr("im.bot_context_limit", locale)
    return tr("im.bot_failed", locale, reason=reason)


def bot_user_id(kind: BotKind, ref: str) -> str:
    """OpenIM user ids allow only letters, digits and ``_``; other ids go hex-encoded."""
    if not (ref.isascii() and ref.isalnum()):
        ref = "_" + ref.encode().hex()
    return f"{_PREFIX[kind]}{ref}"


def parse_bot(user_id: str) -> tuple[BotKind, str] | None:
    for kind, prefix in _PREFIX.items():
        if user_id.startswith(prefix) and len(user_id) > len(prefix):
            ref = user_id[len(prefix) :]
            if ref.startswith("_"):
                try:
                    ref = bytes.fromhex(ref[1:]).decode()
                except ValueError:
                    return None
            return kind, ref
    return None


def collaboration_task_id(discussion_id: str, sender_id: int, bot_id: str, message_id: str) -> str:
    identity = json.dumps([discussion_id, sender_id, bot_id, message_id])
    return hashlib.sha256(identity.encode()).hexdigest()


class GroupBotService:
    def __init__(
        self,
        im: OpenIMService,
        services: SharedServices,
        *,
        agents: AgentManager,
        threads: ThreadRegistry,
        relay: CodexRelay,
        artifacts: GroupArtifacts,
        processor: GlobalProcessor,
        bridge: BridgeManager | None,
    ) -> None:
        self._im = im
        self._services = services
        self._agents = agents
        self._threads = threads
        self._relay = relay
        self._artifacts = artifacts
        self._processor = processor
        self._bridge = bridge

    # ── what can be added ────────────────────────────────────────────────

    def _local_candidates(self, user: User, collaboration: bool) -> dict[str, list[dict[str, Any]]]:
        rows = (
            self._agents.list_visible_agents(user)
            if collaboration
            else self._agents.list_agents(user.id)
        )
        agents = [
            {
                "agent_id": row.agent_id,
                "name": row.name,
                "kind": agent_kind(row),
                "im_user_id": bot_user_id("agent", row.agent_id),
                **self._responsible_candidate("agent", row.agent_id, row.user_id, user.id),
            }
            for row in rows
            if agent_kind(row) == "expert" or row.user_id == user.id
        ]
        if collaboration:
            candidates = [
                (node.node_id, node.name, node.owner_user_id)
                for node in self._services.codex_hub_repo.list_all_nodes()
                if is_rpc_bot(node) and self._relay.is_online(node.node_id)
            ]
        else:
            hub = CodexHubService(self._services)
            candidates = list(
                dict.fromkeys(
                    (row["node_id"], row["name"], row["owner_user_id"])
                    for team in hub.list_teams(user)
                    for row in hub.list_nodes(user, team["team_id"])
                    if row["access"] == NodeAccess.OPERATE.name.lower()
                )
            )
        nodes = [
            {
                "node_id": node_id,
                "name": name,
                "online": self._relay.is_online(node_id),
                "im_user_id": bot_user_id("codex", node_id),
                **self._responsible_candidate("codex", node_id, owner_id, user.id),
            }
            for node_id, name, owner_id in candidates
        ]
        return {"agents": agents, "codex": nodes}

    def _responsible_candidate(
        self, kind: str, target_id: str, fallback_user_id: int | None, user_id: int
    ) -> dict[str, Any]:
        responsible_id = (
            self._services.repos.responsible_repo.get(kind, target_id) or fallback_user_id
        )
        responsible = (
            self._services.user_repo.get(responsible_id) if responsible_id is not None else None
        )
        return {
            "responsible_user_id": responsible_id,
            "responsible_name": (
                (responsible.display_name or responsible.username) if responsible else None
            ),
            "mine": responsible_id == user_id,
        }

    async def candidates(
        self, user: User, *, collaboration: bool = False
    ) -> dict[str, list[dict[str, Any]]]:
        result = await asyncio.to_thread(self._local_candidates, user, collaboration)
        if collaboration:
            result["agents"].extend(await self._cloud_experts(user))
        return result

    async def _cloud_experts(
        self, user: User, connection_ids: set[str] | None = None
    ) -> list[dict[str, Any]]:
        bridge = self._bridge
        if bridge is None or not user_has_permission(user, "bridge"):
            return []
        links = await asyncio.to_thread(bridge.list_visible_connections, user.id)

        async def fetch(connection_id: str, owner_id: int) -> list[dict[str, Any]]:
            try:
                return await bridge.list_remote_agents(connection_id, owner_user_id=owner_id)
            except (OctopError, ValueError):
                # A disconnected link must not hide this workspace's experts.
                return []

        batches = await asyncio.gather(
            *(
                fetch(link.connection_id, link.owner_user_id)
                for link in links
                if (connection_ids is None or link.connection_id in connection_ids)
                and bridge.connection_public(link)["status"] == "connected"
            )
        )
        return [
            {
                "agent_id": agent["agent_id"],
                "name": str(agent.get("name") or agent["remote_agent_id"]),
                "kind": "expert",
                "im_user_id": bot_user_id("agent", agent["agent_id"]),
                "max_input_length": agent_max_input_tokens(agent),
            }
            for batch in batches
            for agent in batch
            if agent.get("kind") != "team"
        ]

    def _resolve_local(
        self, user: User, agent_ids: list[str], node_ids: list[str], collaboration: bool
    ) -> list[Bot]:
        """Check the caller may bring each expert / machine in."""
        bots: list[Bot] = []
        if collaboration and agent_ids:
            visible = {row.agent_id: row for row in self._agents.list_visible_agents(user)}
        else:
            visible = {}
        for agent_id in dict.fromkeys(agent_ids):
            row = visible.get(agent_id) if collaboration else self._agents.get_row(agent_id)
            if row is None or (
                row.user_id != user.id and (not collaboration or agent_kind(row) == "team")
            ):
                raise OctopError(ErrorCode.FORBIDDEN, "expert not available for this group")
            bots.append(Bot("agent", agent_id, row.name))
        hub = CodexHubService(self._services)
        for node_id in dict.fromkeys(node_ids):
            if collaboration:
                node = self._services.codex_hub_repo.get_node(node_id)
                if node is None or not is_rpc_bot(node):
                    raise OctopError(ErrorCode.CODEX_NODE_NOT_FOUND, "Codex not found")
                if (
                    not self._relay.is_online(node_id)
                    and not BotSessionAccess(self._services, node, user.id).all_sessions
                ):
                    raise OctopError(ErrorCode.CODEX_NODE_OFFLINE, "Codex offline")
                bots.append(Bot("codex", node_id, node.name))
                continue
            ctx = hub.node_context(user, node_id)
            if ctx.access < NodeAccess.OPERATE:
                raise OctopError(ErrorCode.FORBIDDEN, "view-only access to this machine")
            bots.append(Bot("codex", node_id, ctx.node.name))
        return bots

    async def resolve(
        self, user: User, agent_ids: list[str], node_ids: list[str], *, collaboration: bool = False
    ) -> list[Bot]:
        cloud = {
            agent_id: ref
            for agent_id in agent_ids
            if collaboration and (ref := parse_bridge_agent_id(agent_id)) is not None
        }
        bots = await asyncio.to_thread(
            self._resolve_local,
            user,
            [agent_id for agent_id in agent_ids if agent_id not in cloud],
            node_ids,
            collaboration,
        )
        if cloud:
            visible = {
                agent["agent_id"]: agent["name"]
                for agent in await self._cloud_experts(
                    user, {ref.connection_id for ref in cloud.values()}
                )
            }
            for agent_id in cloud:
                if agent_id not in visible:
                    raise OctopError(
                        ErrorCode.FORBIDDEN, "cloud expert not available for this group"
                    )
                bots.append(Bot("agent", agent_id, visible[agent_id]))
        return bots

    async def register(self, bots: list[Bot]) -> list[str]:
        """Make sure each bot exists in OpenIM; returns their OpenIM user ids."""
        ids = [b.im_user_id for b in bots]
        if not ids:
            return []
        known = await self._im.client.registered_user_ids(ids)
        new = [
            {"userID": b.im_user_id, "nickname": _nickname(b), "faceURL": ""}
            for b in bots
            if b.im_user_id not in known
        ]
        if new:
            await self._im.client.register_users(new)
        return ids

    async def bind(self, user: User, group_id: str, bots: list[Bot]) -> None:
        """Record who added each bot that has no owner yet (bots must be in the group)."""
        if not bots:
            return
        members = await self._im.client.group_members(group_id, [b.im_user_id for b in bots])
        for m in members:
            if "added_by" not in _load_ex(m.get("ex")):
                await self._write_ex(group_id, str(m["userID"]), {"added_by": user.id})

    async def add(self, user: User, group_id: str, bots: list[Bot]) -> None:
        """Invite bots to an existing group the caller is in."""
        if not bots:
            return
        me = im_user_id(user.id)
        if me not in await self._im.client.group_member_ids(group_id, [me]):
            raise OctopError(ErrorCode.FORBIDDEN, "not a member of this group")
        ids = await self.register(bots)
        present = await self._im.client.group_member_ids(group_id, ids)
        missing = [i for i in ids if i not in present]
        if missing:
            await self._im.client.invite_to_group(group_id, missing)
        await self.bind(user, group_id, bots)

    # ── answering an @-mention ───────────────────────────────────────────

    def _expert_session(
        self, discussion_id: str, user_id: int, ref: str
    ) -> tuple[str, bool] | None:
        binding = self._services.im_discussion_repo.expert_session(discussion_id, user_id, ref)
        if binding and (
            parse_bridge_agent_id(ref) or self._threads.get_bound_thread_id(binding[0])
        ):
            return binding
        return None

    def continuing_agents(self, discussion_id: str, user_id: int, bots: list[Bot]) -> list[str]:
        return [
            b.ref
            for b in bots
            if b.kind == "agent" and self._expert_session(discussion_id, user_id, b.ref)
        ]

    def _project_directory_access_sync(self, node_id: str, user_id: int) -> tuple[Any, bool]:
        node = self._services.codex_hub_repo.get_node(node_id)
        if node is None or not is_rpc_bot(node):
            return None, False
        access = BotSessionAccess(self._services, node, user_id)
        return node, access.all_sessions

    async def project_directories(self, user: User, node_id: str) -> list[str]:
        if not user_has_permission(user, "codex_hub"):
            raise OctopError(ErrorCode.FORBIDDEN, "Codex access required")
        node, all_sessions = await asyncio.to_thread(
            self._project_directory_access_sync, node_id, user.id
        )
        if node is None:
            raise OctopError(ErrorCode.CODEX_NODE_NOT_FOUND, "Codex not found")
        if not self._relay.is_online(node_id):
            raise OctopError(ErrorCode.NOT_FOUND, "Machine offline")
        if not all_sessions:
            return []
        return await self._relay.workspaces.roots(self._relay, node_id)

    async def branch_task(
        self,
        user: User,
        discussion_id: str,
        task_id: str,
        *,
        title: str,
        context: str,
        member_user_ids: list[int],
        agent_ids: list[str],
        node_ids: list[str],
    ) -> str:
        discussions = DiscussionService(self._im, self._services, self._threads, self._relay)
        await discussions.collaboration_dispatch(user, discussion_id, [])
        repo = self._services.im_discussion_repo
        task_ok, existing = await asyncio.to_thread(
            lambda: (
                repo.task_exists(discussion_id, task_id),
                repo.find("task_collaboration", task_id),
            )
        )
        if not task_ok:
            raise OctopError(ErrorCode.NOT_FOUND, "task not found")
        if existing:
            await discussions.collaboration_dispatch(user, existing.discussion_id, [])
            return existing.group_id
        bots = await self.resolve(user, agent_ids, node_ids, collaboration=True)
        people = sorted(set(member_user_ids) - {user.id})
        if not title.strip() or not (people or bots):
            raise OctopError(ErrorCode.IM_GROUP_INVALID, "Name the session and select participants")
        owner, *members = await self._im.ensure_users([user.id, *people])
        members.extend(await self.register(bots))
        audience = json.dumps(sorted(set(members)))
        reservation = await asyncio.to_thread(
            repo.reserve_branch, task_id, new_ulid(), user.id, title.strip(), context, audience
        )
        if (
            reservation["owner_user_id"] != user.id
            or reservation["audience"] != audience
            or reservation["shared_context"] != context
            or reservation["title"] != title.strip()
        ):
            raise OctopError(
                ErrorCode.IM_GROUP_INVALID, "A different handoff already exists for this task"
            )
        group = str(reservation["group_id"])
        # A retry after remote creation uses the reserved group and original audience.
        try:
            created = await self._im.client.create_group(
                owner_user_id=owner,
                member_user_ids=members,
                group_id=group,
                name=title.strip(),
                ex=json.dumps({"kind": "task_collaboration"}),
            )
        except OctopError:
            initial_members = {owner, *members}
            if initial_members != await self._im.client.group_member_ids(
                group, sorted(initial_members)
            ):
                raise
        else:
            if created.get("groupID") != group:
                raise OctopError(ErrorCode.IM_GROUP_INVALID, "Unexpected task group identifier")
        await self.bind(user, group, bots)
        await asyncio.to_thread(repo.finish_branch, task_id)
        return group

    async def dispatch_collaboration(
        self,
        user: User,
        discussion_id: str,
        *,
        text: str,
        user_ids: list[int],
        bot_user_ids: list[str],
        context: list[str],
        include_source: bool,
        summarize_source: bool,
        message_id: str | None = None,
        locale: str,
        selection: Selection | None = None,
        answer_quote: AnswerQuote | None = None,
    ) -> list[asyncio.Task[None]]:
        people = [im_user_id(uid) for uid in dict.fromkeys(user_ids) if uid != user.id]
        bots = list(dict.fromkeys(bot_user_ids))
        if not (people or bots) or any(parse_bot(bot) is None for bot in bots):
            raise OctopError(ErrorCode.IM_GROUP_INVALID, "invalid collaboration recipients")
        discussions = DiscussionService(self._im, self._services, self._threads, self._relay)
        room = await discussions.collaboration_dispatch(user, discussion_id, people + bots)
        if room.kind == "task_collaboration" and include_source:
            raise OctopError(ErrorCode.IM_GROUP_INVALID, "No source transcript in task sessions")
        if room.kind in ("chat_collaboration", "direct_collaboration") and (
            not answer_quote or include_source
        ):
            raise OctopError(ErrorCode.IM_GROUP_INVALID, "Expected an answer question")
        if answer_quote:
            if (
                len(bots) != 1
                or user_ids
                or include_source
                or context
                or selection
                or not message_id
                or not text.strip()
                or not answer_quote.quote.strip()
            ):
                raise OctopError(ErrorCode.IM_GROUP_INVALID, "Invalid answer question")
            target = parse_bot(bots[0])
            assert target is not None
            if target[0] == "agent" and not parse_bridge_agent_id(target[1]):
                agent = await asyncio.to_thread(self._agents.get_row, target[1])
                if agent is None or agent_kind(agent) == "team":
                    raise OctopError(ErrorCode.IM_GROUP_INVALID, "Expected an expert")
            if answer_quote.parent_task_id:
                history = await asyncio.to_thread(
                    self._services.im_discussion_repo.answer_history,
                    discussion_id,
                    answer_quote.origin,
                    answer_quote.answer_id,
                    answer_quote.quote,
                    bots[0],
                    answer_quote.parent_task_id,
                )
                if not history or (
                    history[-1]["status"] == "queued" and answer_quote.parent_task_id in live_tasks
                ):
                    raise OctopError(
                        ErrorCode.IM_GROUP_INVALID,
                        "No finished follow-up for this answer and executor",
                    )
                context = [
                    str(turn[field])
                    for turn in history
                    for field in ("instruction", "result")
                    if turn[field]
                ]
        document = None
        if selection is not None:
            if len(bots) != 1 or people:
                raise invalid()
            target = parse_bot(bots[0])
            if target is None:
                raise invalid()
            if target[0] == "codex":
                roots = await self.project_directories(user, target[1])
                if (roots or selection.cwd) and selection.cwd not in roots:
                    raise invalid()
            elif selection.cwd:
                raise invalid()
            elif not parse_bridge_agent_id(target[1]):
                row = await asyncio.to_thread(self._agents.get_row, target[1])
                if row is None or agent_kind(row) == "team":
                    raise invalid()
            document = await asyncio.to_thread(
                self._artifacts.documents.selected, room.group_id, selection
            )
        if room.kind == "codex_collaboration" and room.node_id:
            node = await asyncio.to_thread(self._services.codex_hub_repo.get_node, room.node_id)
            if node:
                subjects = [ShareSubject("user", str(uid)) for uid in dict.fromkeys(user_ids)]
                for bot in bots:
                    recipient = parse_bot(bot)
                    assert recipient is not None
                    kind, ref = recipient
                    subjects.append(ShareSubject("agent" if kind == "agent" else "codex_node", ref))
                await asyncio.to_thread(
                    share_mentioned,
                    self._services,
                    node,
                    room.thread_id,
                    user.id,
                    subjects,
                    question=text,
                )
        source_task: asyncio.Task[str] | None = None

        async def load() -> str:
            source = await discussions.collaboration_source(user, room)
            return (
                await self.summarize_context(source, locale)
                if source and summarize_source
                else source
            )

        async def source_once() -> str:
            nonlocal source_task
            if source_task is None:
                source_task = asyncio.create_task(load())
            return await source_task

        # People and Codex machines receive the source for this dispatch.
        # Experts decide inside their turn lock whether they need it for a first turn.
        if include_source and people:
            source = await source_once()
            await discussions.share_source_text(
                user, people, text=text, context=source, locale=locale
            )
        return [
            await self.ask(
                user,
                room.group_id,
                bot,
                text=text,
                context=context,
                locale=locale,
                load_source=source_once if include_source else None,
                acknowledge=False,
                message_id=message_id,
                answer_quote=answer_quote,
                selection=selection,
                document=document,
            )
            for bot in bots
        ]

    async def summarize_context(
        self, source: str, locale: str, *, system_key: str = "im.collaboration_summary_system"
    ) -> str:
        try:
            model = self._agents.host_models.get(None)
            raw = await asyncio.wait_for(
                model.ainvoke_text(
                    source,
                    system=tr(system_key, locale),
                    timeout_s=SUMMARY_TIMEOUT,
                ),
                timeout=SUMMARY_TIMEOUT,
            )
            summary = strip_thinking(str(raw or "")).strip()
        except Exception as exc:
            logger.warning("collaboration summary failed: %s", type(exc).__name__)
            raise OctopError(ErrorCode.IM_CONTEXT_SUMMARY_FAILED, "context summary failed") from exc
        if not summary:
            raise OctopError(ErrorCode.IM_CONTEXT_SUMMARY_FAILED, "empty context summary")
        return clip(summary, SUMMARY_LIMIT)

    async def ask(
        self,
        user: User,
        group_id: str,
        bot_id: str,
        *,
        text: str,
        context: list[str],
        locale: str,
        load_source: Callable[[], Awaitable[str]] | None = None,
        acknowledge: bool = True,
        message_id: str | None = None,
        selection: Selection | None = None,
        answer_quote: AnswerQuote | None = None,
        document: Document | None = None,
    ) -> asyncio.Task[None]:
        """Start answering in the background; the answer is posted to the group."""
        parsed = parse_bot(bot_id)
        me = im_user_id(user.id)
        members = await self._im.client.group_members(group_id, [me, bot_id]) if parsed else []
        by_id = {str(m.get("userID")): m for m in members}
        if parsed is None or me not in by_id or bot_id not in by_id:
            raise OctopError(ErrorCode.NOT_FOUND, "no such member in this group")
        kind, ref = parsed
        bot_name = str(by_id[bot_id].get("nickname") or bot_id)
        asker = user.display_name or user.username

        async def post(text: str, ex: str = "") -> None:
            await self._im.client.send_group_text(
                sender_user_id=bot_id,
                sender_nickname=bot_name,
                group_id=group_id,
                text=f"@{asker} {clip(text, ANSWER_LIMIT)}",
                ex=ex,
            )

        discussion = await asyncio.to_thread(self._services.im_discussion_repo.by_group, group_id)
        collaboration = discussion is not None and discussion.kind in COLLABORATION_KINDS
        if acknowledge and not collaboration:
            await post(tr("im.bot_working", locale))

        progress = MentionProgress()
        task_id = new_short_id() if collaboration else None
        repo = self._services.im_discussion_repo
        if task_id and discussion:
            if message_id:
                task_id = collaboration_task_id(
                    discussion.discussion_id, user.id, bot_id, message_id
                )
            created = await asyncio.to_thread(
                repo.add_task,
                task_id,
                discussion.discussion_id,
                bot_name,
                text,
                answer_origin=answer_quote.origin if answer_quote else None,
                answer_id=answer_quote.answer_id if answer_quote else "",
                quote=answer_quote.quote if answer_quote else "",
                parent_task_id=answer_quote.parent_task_id if answer_quote else None,
                asker_id=user.id if answer_quote else None,
                bot_id=bot_id,
                requester_id=user.id,
            )
            if not created:
                return asyncio.create_task(asyncio.sleep(0))
            live_tasks[task_id] = progress

        async def answer_and_post() -> BotAnswer:
            key = (self._im.client, group_id, bot_id)
            lock = _turn_locks.setdefault(key, asyncio.Lock())
            try:
                async with lock:
                    progress.stage = "running"
                    # A preceding turn may have created the Codex thread while we waited.
                    current = await self._im.client.group_members(group_id, [me, bot_id])
                    roster = {str(member.get("userID")): member for member in current}
                    if me not in roster or bot_id not in roster:
                        return BotAnswer(tr("im.bot_no_access", locale), status="failed")
                    meta = _load_ex(roster[bot_id].get("ex"))
                    cloud = parse_bridge_agent_id(ref) if kind == "agent" else None
                    expert = False
                    binding = None
                    if collaboration and discussion and kind == "agent" and not answer_quote:
                        row = None if cloud else await asyncio.to_thread(self._agents.get_row, ref)
                        expert = cloud is not None or (
                            row is not None and agent_kind(row) != "team"
                        )
                        if expert:
                            binding = await asyncio.to_thread(
                                self._expert_session,
                                discussion.discussion_id,
                                user.id,
                                ref,
                            )
                    if binding and binding[1] and discussion:
                        await DiscussionService(
                            self._im, self._services, self._threads, self._relay
                        ).require_source_access(user, discussion)
                    question_text = text
                    if answer_quote:
                        quoted = "\n".join("> " + line for line in answer_quote.quote.splitlines())
                        question_text = f"{quoted}\n\n{text}"
                        await self._im.client.send_group_text(
                            sender_user_id=me,
                            sender_nickname=asker,
                            group_id=group_id,
                            text=f"@{bot_name}\n{quoted}\n\n{text}",
                        )
                    elif document and selection:
                        question_text = document_prompt(text, document, selection)
                    source = await load_source() if load_source is not None and not binding else ""
                    question = GroupQuestion(
                        question_text,
                        [] if binding else context,
                        source,
                        asker,
                        locale,
                    )
                    resume_key = binding[0] if binding else None
                    if answer_quote and answer_quote.parent_task_id and kind == "agent":
                        resume_key = await asyncio.to_thread(
                            repo.take_answer_session, answer_quote.parent_task_id, user.id
                        )
                        if resume_key:
                            question = replace(question, context=[])
                    if (
                        discussion
                        and discussion.kind == "task_collaboration"
                        and not resume_key
                        and not answer_quote
                    ):
                        shared = await asyncio.to_thread(repo.branch_context, discussion.thread_id)
                        if shared:
                            question = replace(question, source=shared)
                    if cloud is not None:
                        if collaboration and isinstance(meta.get("added_by"), int):
                            answer = await self._answer_cloud(
                                user,
                                cloud,
                                group_id,
                                question,
                                locale,
                                session_key=resume_key,
                            )
                        else:
                            answer = BotAnswer(tr("im.bot_unavailable", locale), status="failed")
                    elif kind == "agent":
                        answer = await self._answer_agent(
                            ref,
                            group_id,
                            meta,
                            question,
                            locale,
                            asker=user,
                            collaboration=collaboration,
                            session_key=resume_key,
                        )
                    else:
                        answer = await self._answer_codex(
                            user,
                            ref,
                            group_id,
                            meta,
                            question.prompt(expert_window=DEFAULT_WINDOW),
                            locale,
                            private=bool(source)
                            or selection is not None
                            or answer_quote is not None,
                            cwd=selection.cwd if selection else None,
                            review_document=selection is not None or answer_quote is not None,
                            collaboration=collaboration,
                        )
                    if answer_quote and task_id and answer.session_key:
                        await asyncio.to_thread(
                            repo.save_answer_session, task_id, answer.session_key
                        )
                    if expert and discussion and not binding and answer.session_key:
                        await asyncio.to_thread(
                            self._services.im_discussion_repo.bind_expert_session,
                            discussion.discussion_id,
                            user.id,
                            ref,
                            answer.session_key,
                            bool(source),
                        )
            except OctopError as exc:
                answer = BotAnswer(_failure(exc.message, locale), status="failed")
            except Exception as exc:
                logger.exception("group bot %s failed", bot_id)
                answer = BotAnswer(
                    _failure(str(exc) or type(exc).__name__, locale), status="failed"
                )
            metadata: dict[str, Any] = {"collaboration_task": task_id} if task_id else {}
            if answer_quote and task_id:
                metadata["answer_question"] = task_id
            if document and selection:
                metadata["markdown_document"] = document.id
                suggestion = parse_suggestion(answer.text)
                if suggestion is not None:
                    summary, replacement = suggestion
                    try:
                        proposal = await asyncio.to_thread(
                            self._artifacts.documents.suggest,
                            group_id,
                            selection,
                            document,
                            replacement,
                        )
                        metadata["markdown_proposal"] = proposal.id
                        answer.text = summary or tr("im.markdown_proposed", locale)
                    except (OSError, OctopError, ValueError):
                        answer.text = tr("im.markdown_proposal_failed", locale)
                        answer.status = "failed"
            if answer.execution:
                metadata["codex_execution"] = answer.execution
            if answer.files:
                metadata["group_artifacts"] = answer.files
            try:
                await post(answer.text, json.dumps(metadata) if metadata else "")
            except Exception:
                logger.exception("failed to post group bot answer group=%s", group_id)
                return BotAnswer("", status="failed")
            return answer

        async def run() -> None:
            token = current_progress.set(progress if task_id else None)
            answer = BotAnswer("", status="interrupted")
            try:
                answer = await answer_and_post()
            finally:
                current_progress.reset(token)
                if task_id:
                    try:
                        await asyncio.to_thread(
                            repo.finish_task,
                            task_id,
                            answer.status,
                            answer.text,
                            progress.steps_done,
                            progress.steps_total,
                            progress.execution,
                        )
                    finally:
                        live_tasks.pop(task_id, None)

        return asyncio.create_task(run())

    async def consult_recipient(
        self,
        user: User,
        target: tuple[BotKind, str],
        text: str,
        source: str,
        locale: str,
        session_key: str | None,
        context: list[str],
    ) -> BotAnswer:
        question = GroupQuestion(
            text, context, source, user.display_name or user.username, locale, private=True
        )
        kind, recipient_id = target
        if kind == "codex":
            return await self._answer_codex(
                user,
                recipient_id,
                "",
                {},
                question.prompt(),
                locale,
                private=True,
                collaboration=True,
            )
        if ref := parse_bridge_agent_id(recipient_id):
            return await self._answer_cloud(
                user, ref, "", question, locale, session_key=session_key
            )
        return await self._answer_agent(
            recipient_id,
            "",
            {"added_by": user.id},
            question,
            locale,
            asker=user,
            collaboration=True,
            session_key=session_key,
        )

    async def _answer_agent(
        self,
        agent_id: str,
        group_id: str,
        meta: dict[str, Any],
        question: GroupQuestion,
        locale: str,
        *,
        asker: User,
        collaboration: bool,
        session_key: str | None = None,
    ) -> BotAnswer:
        inviter = meta.get("added_by")
        row = self._agents.get_row(agent_id)
        if not isinstance(inviter, int) or row is None or not row.enabled:
            return BotAnswer(tr("im.bot_unavailable", locale), status="failed")
        channel = ThreadRegistry.CHANNEL_DASHBOARD
        team = agent_kind(row) == "team"
        if (question.private and team) or (row.user_id != inviter and (team or not collaboration)):
            return BotAnswer(tr("im.bot_unavailable", locale), status="failed")
        shared = collaboration and not team and asker.id != row.user_id
        if shared and (
            not any(
                row.agent_id == agent_id
                for row in await asyncio.to_thread(self._agents.list_visible_agents, asker)
            )
        ):
            return BotAnswer(tr("im.bot_expert_no_access", locale), status="failed")
        actor_id = asker.id if collaboration and not team else inviter
        chat_type = (
            ThreadRegistry.CHAT_TYPE_DM if question.private else ThreadRegistry.CHAT_TYPE_GROUP
        )
        first_turn = session_key is None
        if session_key is None:
            if team:
                # Inbox follow-ups can outlive this stream. The room identifies the
                # destination and stays separate from other requests to the same team.
                subject = f"{_TEAM_ROOM_SUBJECT}{quote(group_id, safe='')}/{new_short_id()}"
            elif question.private:
                subject = f"codex-expert/{actor_id}/{new_short_id()}"
            elif collaboration:
                subject = f"im-expert/{quote(group_id, safe='')}/{actor_id}/{new_short_id()}"
            else:
                subject = f"im-{group_id}"
            session_key = ThreadRegistry.make_key(
                agent_id=agent_id,
                channel_type=channel,
                channel_subject_id=subject,
                channel_chat_type=chat_type,
            )
        thread_id = await self._threads.get_or_create_by_key(
            session_key=session_key,
            agent_id=agent_id,
            user_id=actor_id,
            channel_type=channel,
            channel_chat_type=chat_type,
        )
        await asyncio.to_thread(
            self._threads.set_title_if_null,
            thread_id,
            question.text[:80] if question.private else tr("im.bot_thread_title", locale),
        )
        tracker = None
        window = agent_max_input_tokens(parse_config_json(row.config_json))
        if collaboration and not team:
            model_window = await asyncio.to_thread(
                self._processor.text_turn_input_capacity, agent_id, thread_id, actor_id
            )
            if model_window is not None:
                window = min(window, model_window) if window else model_window
        prompt = question.prompt(expert_window=None if team else window or DEFAULT_WINDOW)
        if collaboration and not team:
            chunks = self._processor.iter_turn_chunks(
                InboundMessage(
                    channel_id=WS_CHANNEL_ID,
                    channel_type=channel,
                    tenant_id=agent_id,
                    channel_subject=ChannelSubject(subject_id=str(actor_id)),
                    content=[TextContent(text=prompt)],
                    metadata={
                        "session_key": session_key,
                        "thread_id": thread_id,
                        "user_is_admin": asker.is_admin,
                    },
                )
            )
        else:
            request = build_harness_request(
                thread_id=thread_id,
                user_id=actor_id,
                agent_id=agent_id,
                session_key=session_key,
                source=channel,
                text=prompt,
            )
            tracker = TurnHistoryTracker.from_request(request)
            chunks = self._agents.stream(agent_id, request)
        parts: list[str] = []
        started = False
        failure: str | None = None
        before = (
            None
            if question.private
            else await asyncio.to_thread(self._threads.get_thread, thread_id)
        )
        try:
            async for chunk in chunks:
                if tracker is not None:
                    tracker.observe(chunk)
                kind = chunk.get("type")
                if progress := current_progress.get():
                    progress.agent_event(kind)
                if kind not in ("thread", "turn.started", "error", "done", "turn.ended"):
                    started = True
                if kind in ("token", "delta"):
                    parts.append(str(chunk.get("content") or chunk.get("text") or ""))
                elif kind == "hitl_required":
                    return BotAnswer(
                        tr("im.bot_needs_input", locale),
                        session_key=session_key,
                        status="needs_input",
                    )
                elif kind == "error":
                    failure = str(chunk.get("message") or "")
        except Exception as exc:
            if not _context_failure(str(exc)):
                raise
            failure = str(exc)
        finally:
            if tracker is not None and tracker.inputs:
                try:
                    await asyncio.to_thread(
                        self._services.thread_message_repo.append_if_ready,
                        thread_id,
                        tracker.inputs,
                    )
                except Exception:
                    logger.warning("failed to project group bot turn", exc_info=True)
        if failure is not None:
            if collaboration and not team and first_turn and not started:
                retry = question.compact_retry(prompt, window or DEFAULT_WINDOW, failure)
                if retry is not None:
                    return await self._answer_agent(
                        agent_id,
                        group_id,
                        meta,
                        retry,
                        locale,
                        asker=asker,
                        collaboration=True,
                    )
            return BotAnswer(
                _failure(failure, locale),
                status="failed",
                session_key=session_key if started else None,
            )
        answer = strip_thinking("".join(parts)).strip()
        if question.private:
            return BotAnswer(answer or tr("im.bot_empty", locale), session_key=session_key)
        after = await asyncio.to_thread(self._threads.get_thread, thread_id)
        previous = set(before.artifacts) if before else set()
        files = [
            (file.agent_id or agent_id, normalize_path(file.path))
            for file in (after.artifacts if after else ())
            if (not team or file.agent_id in ("", agent_id))
            and (file not in previous or mentioned(file.path, [answer]))
        ]
        # Only the owner may share a file based solely on a link in their expert's answer.
        if asker.id == row.user_id and _RESULT_LINK.search(answer):
            workspace = await asyncio.to_thread(self._agents.workspace_for_agent, agent_id)
            if workspace is not None:
                files.extend(
                    (agent_id, path)
                    for path in _result_paths(workspace.workspace_dir.as_posix(), answer)
                )
        refs = await self._artifacts.capture(group_id, files, self._read_agent_file)
        return BotAnswer(answer or tr("im.bot_empty", locale), refs, session_key=session_key)

    async def publish_team_result(self, thread_id: str, speaker_id: str, text: str) -> None:
        """Mirror the team room's asynchronous replies into its OpenIM group."""
        room = await asyncio.to_thread(self._threads.get_thread, thread_id)
        parts = room.session_key.split(":", 3) if room else []
        if room is None or len(parts) != 4 or not parts[2].startswith(_TEAM_ROOM_SUBJECT):
            return
        group, sep, _scope = parts[2].removeprefix(_TEAM_ROOM_SUBJECT).partition("/")
        if not group or not sep:
            return
        group_id = unquote(group)
        bot_id = bot_user_id("agent", room.agent_id)
        members = await self._im.client.group_members(group_id, [bot_id])
        if not members or _load_ex(members[0].get("ex")).get("added_by") != room.user_id:
            return
        files = (
            (speaker_id, file.path)
            for file in room.artifacts
            if speaker_id != room.agent_id and file.agent_id == speaker_id
        )
        refs = await self._artifacts.capture(group_id, files, self._read_agent_file)
        speaker = await asyncio.to_thread(self._agents.get_row, speaker_id)
        prefix = f"{speaker.name}: " if speaker and speaker_id != room.agent_id else ""
        await self._im.client.send_group_text(
            sender_user_id=bot_id,
            sender_nickname=str(members[0].get("nickname") or bot_id),
            group_id=group_id,
            text=clip(prefix + text, ANSWER_LIMIT),
            ex=json.dumps({"group_artifacts": refs}) if refs else "",
        )

    async def _read_agent_file(self, agent_id: str, path: str) -> bytes | None:
        workspace = await asyncio.to_thread(self._agents.workspace_for_agent, agent_id)
        if workspace is None:
            return None
        root = workspace.workspace_dir.as_posix()
        if not readable(path, [root]):
            return None
        relative = await asyncio.to_thread(workspace.present_path, path)
        if not _visible_file(relative) or not readable(f"{root}/{relative}", [root]):
            return None
        data: bytes | None = await workspace.adownload_bytes(relative)
        return data

    async def _answer_cloud(
        self,
        user: User,
        ref: BridgeAgentRef,
        group_id: str,
        question: GroupQuestion,
        locale: str,
        *,
        session_key: str | None = None,
    ) -> BotAnswer:
        bridge = self._bridge
        experts = await self._cloud_experts(user, {ref.connection_id})
        expert = next((agent for agent in experts if agent["agent_id"] == ref.agent_id), None)
        if bridge is None or expert is None:
            return BotAnswer(tr("im.bot_expert_no_access", locale), status="failed")
        window = expert["max_input_length"] or DEFAULT_WINDOW
        prompt = question.prompt(expert_window=window)
        channel = ThreadRegistry.CHANNEL_DASHBOARD
        first_turn = session_key is None
        session_key = session_key or ThreadRegistry.make_key(
            agent_id=ref.remote_agent_id,
            channel_type=channel,
            channel_subject_id=f"im-cloud/{new_short_id()}",
            channel_chat_type=ThreadRegistry.CHAT_TYPE_DM
            if question.private
            else ThreadRegistry.CHAT_TYPE_GROUP,
        )
        parts: list[str] = []
        thread_id = ""
        failure: str | None = None
        started = False

        async def receive(frame: dict[str, Any]) -> None:
            nonlocal thread_id, failure, started
            kind = frame.get("type")
            if progress := current_progress.get():
                progress.agent_event(kind)
            if kind not in ("thread", "turn.started", "error", "done", "turn.ended"):
                started = True
            if kind == "thread":
                thread_id = str(frame.get("thread_id") or "")
            elif kind in ("token", "delta"):
                parts.append(str(frame.get("content") or frame.get("text") or ""))
            elif kind == "hitl_required":
                failure = tr("im.bot_needs_input", locale)
            elif kind == "error":
                failure = str(frame.get("message") or "")

        await bridge.relay_user_turn(
            connection_id=ref.connection_id,
            owner_user_id=user.id,
            remote_agent_id=ref.remote_agent_id,
            turn_payload={"text": prompt, "session_key": session_key},
            on_frame=receive,
            stop_after_turn=True,
        )
        if failure is not None:
            if (
                first_turn
                and not started
                and (retry := question.compact_retry(prompt, window, failure)) is not None
            ):
                return await self._answer_cloud(user, ref, group_id, retry, locale)
            if failure == tr("im.bot_needs_input", locale):
                return BotAnswer(failure, session_key=session_key, status="needs_input")
            return BotAnswer(
                _failure(failure, locale),
                status="failed",
                session_key=session_key if started else None,
            )
        refs = (
            None
            if question.private
            else await self._cloud_artifacts(bridge, user.id, ref, group_id, thread_id)
        )
        return BotAnswer(
            strip_thinking("".join(parts)).strip() or tr("im.bot_empty", locale),
            refs,
            session_key=session_key,
        )

    async def _cloud_artifacts(
        self,
        bridge: BridgeManager,
        user_id: int,
        ref: BridgeAgentRef,
        group_id: str,
        thread_id: str,
    ) -> list[GroupArtifact]:
        if not thread_id:
            return []
        base = f"/api/agents/{quote(ref.remote_agent_id, safe='')}"

        async def fetch(path: str, *, query: str = "") -> Any:
            return await bridge.tunnel_http(
                connection_id=ref.connection_id,
                owner_user_id=user_id,
                method="GET",
                path=path,
                query=query,
            )

        try:
            history = await fetch(
                f"{base}/threads/{quote(thread_id, safe='')}/history", query="limit=1"
            )
            if not history.is_success:
                return []
            data = history.json()
        except (OctopError, ValueError):
            return []
        refs = data.get("artifact_refs") if isinstance(data, dict) else None

        async def download(_agent_id: str, path: str) -> bytes | None:
            result = await fetch(f"{base}/workspace/download", query=urlencode({"path": path}))
            content: bytes | None = result.content if result.is_success else None
            return content

        files = []
        for item in refs if isinstance(refs, list) else []:
            path = item.get("path") if isinstance(item, dict) else None
            if (
                isinstance(path, str)
                and item.get("agent_id") == ref.remote_agent_id
                and not is_sensitive(path)
                and ".." not in normalize_path(path).split("/")
            ):
                files.append((ref.remote_agent_id, path))
        return await self._artifacts.capture(group_id, files, download)

    async def _answer_codex(
        self,
        user: User,
        node_id: str,
        group_id: str,
        meta: dict[str, Any],
        prompt: str,
        locale: str,
        *,
        private: bool = False,
        cwd: str | None = None,
        review_document: bool = False,
        collaboration: bool = False,
    ) -> BotAnswer:
        hub = CodexHubService(self._services)
        answer_only = False
        if collaboration:

            def _collab_node_access() -> tuple[Any, bool] | None:
                n = self._services.codex_hub_repo.get_node(node_id)
                if n is None or not is_rpc_bot(n):
                    return None
                return n, not BotSessionAccess(self._services, n, user.id).all_sessions

            resolved = await asyncio.to_thread(_collab_node_access)
            if resolved is None:
                return BotAnswer(tr("im.bot_no_access", locale), status="failed")
            node, answer_only = resolved
        else:
            try:
                ctx = await asyncio.to_thread(hub.node_context, user, node_id)
            except OctopError:
                return BotAnswer(tr("im.bot_no_access", locale), status="failed")
            if ctx.access < NodeAccess.OPERATE:
                return BotAnswer(tr("im.bot_no_access", locale), status="failed")
            node = ctx.node
        if not self._relay.is_online(node_id):
            return BotAnswer(tr("im.bot_offline", locale), status="failed")
        restricted_config: dict[str, Any] = {}
        if answer_only:
            private, cwd = True, None
            roots = (self._relay.link_info(node_id) or {}).get("workspace_roots") or []
            settings = await self._relay.call(
                node_id, "config/read", {"cwd": roots[0]} if roots else {}
            )
            configs = settings["config"].get("mcp_servers") or {}
            restricted_config = {
                "features.shell_tool": False,
                "features.unified_exec": False,
                "features.multi_agent": False,
                "features.multi_agent_v2": False,
                "features.apps": False,
                "features.plugins": False,
                "mcp_servers": {name: {"enabled": False} for name in configs},
                "project_doc_max_bytes": 0,
                "web_search": "disabled",
            }

        thread: dict[str, Any] = {}
        thread_id = None if private else meta.get("thread_id")
        if isinstance(thread_id, str) and thread_id:
            try:
                res = await self._relay.call(
                    node_id, "thread/resume", {"threadId": thread_id, "excludeTurns": True}
                )
                thread = _result_thread(res)
            except OctopError:
                thread_id = None
        node_kind = machine_kind(node)
        if not thread_id:
            restricted_sandbox = review_document or answer_only
            start_params: dict[str, Any] = {
                **({"ephemeral": True} if private else {}),
                **({"cwd": cwd} if cwd else {}),
                "approvalPolicy": "never",
                "sandbox": "read-only" if restricted_sandbox else "danger-full-access",
                **({"config": restricted_config} if answer_only else {}),
            }
            try:
                res = await self._relay.call(node_id, "thread/start", start_params)
            except OctopError:
                if node_kind == "antigravity" and "cwd" in start_params:
                    fallback_params = {k: v for k, v in start_params.items() if k != "cwd"}
                    res = await self._relay.call(node_id, "thread/start", fallback_params)
                else:
                    raise
            thread = _result_thread(res)
            thread_id = thread.get("id")
            if not isinstance(thread_id, str) or not thread_id:
                raise OctopError(ErrorCode.INTERNAL_ERROR, "thread/start returned no id")
            if private:
                # Antigravity Desktop creates an isolated conversation per CreateConversation
                # call, though older connectors omit ``ephemeral: true`` from the summary.
                if thread.get("ephemeral") is not True and node_kind != "antigravity":
                    return BotAnswer(
                        tr("im.collaboration_private_unavailable", locale), status="failed"
                    )
            else:
                with contextlib.suppress(OctopError):
                    await self._relay.call(
                        node_id,
                        "thread/name/set",
                        {"threadId": thread_id, "name": tr("im.bot_thread_title", locale)},
                    )
                await self._write_ex(
                    group_id, bot_user_id("codex", node_id), {**meta, "thread_id": thread_id}
                )

        if answer_only:
            inventory = await self._relay.call(
                node_id, "mcpServerStatus/list", {"threadId": thread_id, "limit": 100}
            )
            if inventory.get("nextCursor") or any(
                row.get("runtimeStatus") != "disabled" for row in inventory["data"]
            ):
                return BotAnswer(tr("im.bot_unavailable", locale), status="failed")

        execution = (
            None if private else {"team": node.team_id, "node": node_id, "thread": thread_id}
        )
        answers: list[str] = []
        changes: list[dict[str, Any]] = []
        done: asyncio.Future[dict[str, Any]] = asyncio.get_running_loop().create_future()

        progress = current_progress.get()
        if progress:
            progress.execution = execution

        def on_event(method: str, params: Any) -> None:
            if not isinstance(params, dict):
                return
            if progress:
                progress.codex_event(method, params)
            if method == "item/completed":
                item = params.get("item")
                if isinstance(item, dict) and item.get("type") == "agentMessage":
                    answers.append(str(item.get("text") or ""))
                elif isinstance(item, dict) and item.get("type") == "fileChange":
                    changes.append(item)
            elif method == "turn/completed" and not done.done():
                turn = params.get("turn")
                done.set_result(turn if isinstance(turn, dict) else {})

        stop = self._relay.listen(node_id, thread_id, on_event)
        try:
            await self._relay.call(
                node_id,
                "turn/start",
                {
                    "threadId": thread_id,
                    "input": [{"type": "text", "text": prompt}],
                    # Nobody watches this turn to approve commands.
                    "approvalPolicy": "never",
                    **(
                        {"sandboxPolicy": {"type": "readOnly", "networkAccess": False}}
                        if answer_only
                        else (
                            {"sandboxPolicy": {"type": "dangerFullAccess"}}
                            if not review_document
                            else {}
                        )
                    ),
                },
            )
            await asyncio.to_thread(hub.audit_rpc, user, node_id, "turn/start", thread_id)
            try:
                turn = await asyncio.wait_for(done, timeout=CODEX_TURN_TIMEOUT)
            except TimeoutError:
                return BotAnswer(tr("im.bot_timeout", locale), execution=execution, status="failed")
        finally:
            stop()
        if turn.get("status") == "failed":
            err = turn.get("error")
            reason = err.get("message") if isinstance(err, dict) else None
            return BotAnswer(
                tr("im.bot_failed", locale, reason=reason or "turn failed"),
                execution=execution,
                status="failed",
            )
        answer = next((a.strip() for a in reversed(answers) if a.strip()), "")
        if turn.get("status") != "completed":
            return BotAnswer(
                answer or tr("im.bot_empty", locale), execution=execution, status="interrupted"
            )
        if not group_id or answer_only:
            return BotAnswer(answer or tr("im.bot_empty", locale))
        paths = _result_paths(thread.get("cwd"), answer, changes)
        refs = await self._artifacts.capture(
            group_id, ((node_id, path) for path in paths), self._read_codex_file
        )
        return BotAnswer(answer or tr("im.bot_empty", locale), refs, execution)

    async def _read_codex_file(self, node_id: str, path: str) -> bytes | None:
        meta = await self._relay.call(node_id, "fs/getMetadata", {"path": path}, timeout=10)
        if not isinstance(meta, dict) or not meta.get("isFile") or meta.get("isSymlink"):
            return None
        size = meta.get("size")
        if isinstance(size, int) and size > MAX_ARTIFACT_BYTES:
            return None
        result = await self._relay.call(node_id, "fs/readFile", {"path": path}, timeout=30)
        encoded = result.get("dataBase64") if isinstance(result, dict) else None
        if not isinstance(encoded, str) or len(encoded) > (MAX_ARTIFACT_BYTES + 2) // 3 * 4:
            return None
        return base64.b64decode(encoded, validate=True)

    async def _write_ex(self, group_id: str, bot_id: str, meta: dict[str, Any]) -> None:
        await self._im.client.set_member_ex(group_id, bot_id, json.dumps(meta))


def _nickname(bot: Bot) -> str:
    return bot.name if bot.kind == "agent" else f"Codex · {bot.name}"


def _result_thread(result: Any) -> dict[str, Any]:
    thread = result.get("thread") if isinstance(result, dict) else None
    return thread if isinstance(thread, dict) else {}


def _visible_file(path: str) -> bool:
    return (
        bool(path) and ":" not in path and not any(part.startswith(".") for part in path.split("/"))
    )


def _result_paths(cwd: Any, answer: str, changes: list[dict[str, Any]] | None = None) -> list[str]:
    if not isinstance(cwd, str) or not usable_root(cwd):
        return []
    root = normalize_path(cwd)
    paths: list[str] = []
    filenames = [
        unquote(match.group(1) or match.group(2)) for match in _RESULT_LINK.finditer(answer)
    ]
    for change in changes or []:
        for file in islice(change.get("changes") or [], 30):
            raw = file.get("path") if isinstance(file, dict) else None
            if isinstance(raw, str) and raw:
                filenames.append(raw)
    for raw in filenames:
        path = raw.replace("\\", "/").removeprefix("sandbox:")
        if path.startswith("file:///"):
            path = path.removeprefix("file://")
        if _WINDOWS_ABSOLUTE.match(path):
            paths.append(resolve_dots(path))
        elif not _URL_SCHEME.match(path) and not path.startswith("//"):
            paths.append(resolve_dots(posixpath.join(root, path)))
    paths.extend(
        f["path"]
        for f in thread_files(
            {"cwd": root}, [{"items": [{"type": "agentMessage", "text": answer}]}]
        )
    )
    return [
        path
        for path in paths
        if readable(path, [root])
        and _visible_file(path[len(root) :].lstrip("/"))
        and path.rsplit(".", 1)[-1].lower() in RESULT_FILE_EXTENSIONS
    ]


def _load_ex(raw: Any) -> dict[str, Any]:
    try:
        data = json.loads(raw) if isinstance(raw, str) and raw else {}
    except ValueError:
        return {}
    return data if isinstance(data, dict) else {}
