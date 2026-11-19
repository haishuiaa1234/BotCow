"""Experts and Codex machines as members of a group chat.

A bot is an OpenIM user (``octop_agent_<agent id>`` / ``octop_codex_<node id>``)
invited like a colleague. Its group-member ``ex`` records who added it (and,
for Codex, the session it answers in). When someone @-mentions it, the
dashboard asks Octop to answer: an expert runs a turn as the person who added
it, a Codex machine runs a turn for the asker (who needs operate access), and
the answer is posted to the group as the bot.
"""

from __future__ import annotations

import asyncio
import contextlib
import json
import logging
from dataclasses import dataclass
from typing import TYPE_CHECKING, Any, Literal

from octop.i18n import tr
from octop.infra.codex_hub.policy import NodeAccess
from octop.infra.codex_hub.relay import CodexRelay
from octop.infra.codex_hub.service import CodexHubService
from octop.infra.db.services import SharedServices
from octop.infra.errors import ErrorCode, OctopError
from octop.infra.gateway.process import build_harness_request
from octop.infra.gateway.threads import ThreadRegistry
from octop.infra.history.projection import TurnHistoryTracker
from octop.infra.openim.discussions import DiscussionService
from octop.infra.openim.service import OpenIMService, clip, im_user_id
from octop.infra.users.identity import User
from octop.infra.utils.llm_text import strip_thinking
from octop.infra.utils.ulid import new_short_id

if TYPE_CHECKING:
    from octop.infra.agents.manager import AgentManager

logger = logging.getLogger(__name__)

BotKind = Literal["agent", "codex"]
_PREFIX: dict[BotKind, str] = {"agent": "octop_agent_", "codex": "octop_codex_"}
CONTEXT_LINES = 30
CONTEXT_LINE_LIMIT = 500
ANSWER_LIMIT = 8000
CODEX_TURN_TIMEOUT = 1800.0


@dataclass(frozen=True)
class Bot:
    kind: BotKind
    ref: str  # agent_id or node_id
    name: str

    @property
    def im_user_id(self) -> str:
        return bot_user_id(self.kind, self.ref)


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


class GroupBotService:
    def __init__(
        self,
        im: OpenIMService,
        services: SharedServices,
        *,
        agents: AgentManager,
        threads: ThreadRegistry,
        relay: CodexRelay,
    ) -> None:
        self._im = im
        self._services = services
        self._agents = agents
        self._threads = threads
        self._relay = relay

    # ── what can be added ────────────────────────────────────────────────

    def candidates(self, user: User) -> dict[str, list[dict[str, Any]]]:
        """The caller's own experts and the Codex machines they may operate."""
        agents = [
            {
                "agent_id": row.agent_id,
                "name": row.name,
                "im_user_id": bot_user_id("agent", row.agent_id),
            }
            for row in self._agents.list_agents(user.id)
        ]
        hub = CodexHubService(self._services)
        nodes: list[dict[str, Any]] = []
        seen: set[str] = set()
        for team in hub.list_teams(user):
            for node in hub.list_nodes(user, team["team_id"]):
                if node["access"] != NodeAccess.OPERATE.name.lower() or node["node_id"] in seen:
                    continue
                seen.add(node["node_id"])
                nodes.append(
                    {
                        "node_id": node["node_id"],
                        "name": node["name"],
                        "online": self._relay.is_online(node["node_id"]),
                        "im_user_id": bot_user_id("codex", node["node_id"]),
                    }
                )
        return {"agents": agents, "codex": nodes}

    def resolve(self, user: User, agent_ids: list[str], node_ids: list[str]) -> list[Bot]:
        """Check the caller may bring each expert / machine in."""
        bots: list[Bot] = []
        for agent_id in dict.fromkeys(agent_ids):
            row = self._agents.get_row(agent_id)
            if row is None or row.user_id != user.id:
                raise OctopError(ErrorCode.FORBIDDEN, "only your own experts can join a group")
            bots.append(Bot("agent", agent_id, row.name))
        hub = CodexHubService(self._services)
        for node_id in dict.fromkeys(node_ids):
            ctx = hub.node_context(user, node_id)
            if ctx.access < NodeAccess.OPERATE:
                raise OctopError(ErrorCode.FORBIDDEN, "view-only access to this machine")
            bots.append(Bot("codex", node_id, ctx.node.name))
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
        locale: str,
    ) -> list[asyncio.Task[None]]:
        people = [im_user_id(uid) for uid in dict.fromkeys(user_ids) if uid != user.id]
        bots = list(dict.fromkeys(bot_user_ids))
        if not (people or bots) or any(parse_bot(bot) is None for bot in bots):
            raise OctopError(ErrorCode.IM_GROUP_INVALID, "invalid collaboration recipients")
        discussions = DiscussionService(self._im, self._services, self._threads, self._relay)
        group_id, source = await discussions.collaboration_dispatch(
            user, discussion_id, people + bots, include_source=include_source
        )
        await discussions.share_source_text(user, people, text=text, context=source, locale=locale)
        return [
            await self.ask(
                user,
                group_id,
                bot,
                text=text,
                context=context,
                locale=locale,
                source_context=source,
                acknowledge=False,
            )
            for bot in bots
        ]

    async def ask(
        self,
        user: User,
        group_id: str,
        bot_id: str,
        *,
        text: str,
        context: list[str],
        locale: str,
        source_context: str = "",
        acknowledge: bool = True,
    ) -> asyncio.Task[None]:
        """Start answering in the background; the answer is posted to the group."""
        parsed = parse_bot(bot_id)
        me = im_user_id(user.id)
        members = await self._im.client.group_members(group_id, [me, bot_id]) if parsed else []
        by_id = {str(m.get("userID")): m for m in members}
        if parsed is None or me not in by_id or bot_id not in by_id:
            raise OctopError(ErrorCode.NOT_FOUND, "no such member in this group")
        kind, ref = parsed
        meta = _load_ex(by_id[bot_id].get("ex"))
        bot_name = str(by_id[bot_id].get("nickname") or bot_id)
        asker = user.display_name or user.username
        prompt = _prompt(text, context, asker=asker, locale=locale)
        if source_context:
            prompt += "\n\n" + tr("im.collaboration_context_prompt", locale, context=source_context)

        async def post(text: str, ex: str = "") -> None:
            await self._im.client.send_group_text(
                sender_user_id=bot_id,
                sender_nickname=bot_name,
                group_id=group_id,
                text=f"@{asker} {clip(text, ANSWER_LIMIT)}",
                ex=ex,
            )

        if acknowledge:
            discussion = await asyncio.to_thread(
                self._services.im_discussion_repo.by_group, group_id
            )
            if discussion is None or discussion.kind != "codex_collaboration":
                await post(tr("im.bot_working", locale))

        async def run() -> None:
            ex = ""
            try:
                if kind == "agent":
                    scope = f"{group_id}-{new_short_id()}" if source_context else group_id
                    answer = await self._answer_agent(ref, scope, meta, prompt, locale)
                else:
                    answer, execution = await self._answer_codex(
                        user, ref, group_id, meta, prompt, locale, private=bool(source_context)
                    )
                    if execution is not None:
                        ex = json.dumps({"codex_execution": execution})
            except OctopError as exc:
                answer = tr("im.bot_failed", locale, reason=exc.message)
            except Exception as exc:
                logger.exception("group bot %s failed", bot_id)
                answer = tr("im.bot_failed", locale, reason=str(exc) or type(exc).__name__)
            try:
                await post(answer, ex)
            except Exception:
                logger.exception("failed to post group bot answer group=%s", group_id)

        return asyncio.create_task(run())

    async def _answer_agent(
        self, agent_id: str, group_id: str, meta: dict[str, Any], prompt: str, locale: str
    ) -> str:
        owner = meta.get("added_by")
        row = self._agents.get_row(agent_id)
        if not isinstance(owner, int) or row is None or row.user_id != owner:
            return tr("im.bot_unavailable", locale)
        channel = ThreadRegistry.CHANNEL_DASHBOARD
        session_key = ThreadRegistry.make_key(
            agent_id=agent_id,
            channel_type=channel,
            channel_subject_id=f"im-{group_id}",
            channel_chat_type="group",
        )
        thread_id = await self._threads.get_or_create_by_key(
            session_key=session_key,
            agent_id=agent_id,
            user_id=owner,
            channel_type=channel,
            channel_chat_type="group",
        )
        await asyncio.to_thread(
            self._threads.set_title_if_null, thread_id, tr("im.bot_thread_title", locale)
        )
        request = build_harness_request(
            thread_id=thread_id,
            user_id=owner,
            agent_id=agent_id,
            session_key=session_key,
            source=channel,
            text=prompt,
        )
        tracker = TurnHistoryTracker.from_request(request)
        parts: list[str] = []
        try:
            async for chunk in self._agents.stream(agent_id, request):
                tracker.observe(chunk)
                kind = chunk.get("type")
                if kind in ("token", "delta"):
                    parts.append(str(chunk.get("content") or chunk.get("text") or ""))
                elif kind == "hitl_required":
                    return tr("im.bot_needs_input", locale)
        finally:
            if tracker.inputs:
                try:
                    await asyncio.to_thread(
                        self._services.thread_message_repo.append_if_ready,
                        thread_id,
                        tracker.inputs,
                    )
                except Exception:
                    logger.warning("failed to project group bot turn", exc_info=True)
        return strip_thinking("".join(parts)).strip() or tr("im.bot_empty", locale)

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
    ) -> tuple[str, dict[str, str] | None]:
        hub = CodexHubService(self._services)
        try:
            ctx = await asyncio.to_thread(hub.node_context, user, node_id)
        except OctopError:
            return tr("im.bot_no_access", locale), None
        if ctx.access < NodeAccess.OPERATE:
            return tr("im.bot_no_access", locale), None
        if not self._relay.is_online(node_id):
            return tr("im.bot_offline", locale), None

        thread_id = None if private else meta.get("thread_id")
        if isinstance(thread_id, str) and thread_id:
            try:
                await self._relay.call(
                    node_id, "thread/resume", {"threadId": thread_id, "excludeTurns": True}
                )
            except OctopError:
                thread_id = None
        if not thread_id:
            res = await self._relay.call(
                node_id, "thread/start", {"ephemeral": True} if private else {}
            )
            raw_thread = res.get("thread") if isinstance(res, dict) else None
            thread = raw_thread if isinstance(raw_thread, dict) else {}
            thread_id = thread.get("id")
            if not isinstance(thread_id, str) or not thread_id:
                raise OctopError(ErrorCode.INTERNAL_ERROR, "thread/start returned no id")
            if private:
                if thread.get("ephemeral") is not True:
                    return tr("im.collaboration_private_unavailable", locale), None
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

        execution = (
            None if private else {"team": ctx.node.team_id, "node": node_id, "thread": thread_id}
        )
        answers: list[str] = []
        done: asyncio.Future[dict[str, Any]] = asyncio.get_running_loop().create_future()

        def on_event(method: str, params: Any) -> None:
            if not isinstance(params, dict):
                return
            if method == "item/completed":
                item = params.get("item")
                if isinstance(item, dict) and item.get("type") == "agentMessage":
                    answers.append(str(item.get("text") or ""))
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
                },
            )
            await asyncio.to_thread(hub.audit_rpc, user, node_id, "turn/start", thread_id)
            try:
                turn = await asyncio.wait_for(done, timeout=CODEX_TURN_TIMEOUT)
            except TimeoutError:
                return tr("im.bot_timeout", locale), execution
        finally:
            stop()
        if turn.get("status") == "failed":
            err = turn.get("error")
            reason = err.get("message") if isinstance(err, dict) else None
            return tr("im.bot_failed", locale, reason=reason or "turn failed"), execution
        answer = next((a.strip() for a in reversed(answers) if a.strip()), "")
        return answer or tr("im.bot_empty", locale), execution

    async def _write_ex(self, group_id: str, bot_id: str, meta: dict[str, Any]) -> None:
        await self._im.client.set_member_ex(group_id, bot_id, json.dumps(meta))


def _nickname(bot: Bot) -> str:
    return bot.name if bot.kind == "agent" else f"Codex · {bot.name}"


def _load_ex(raw: Any) -> dict[str, Any]:
    try:
        data = json.loads(raw) if isinstance(raw, str) and raw else {}
    except ValueError:
        return {}
    return data if isinstance(data, dict) else {}


def _prompt(text: str, context: list[str], *, asker: str, locale: str) -> str:
    lines = [clip(line, CONTEXT_LINE_LIMIT) for line in context[-CONTEXT_LINES:] if line.strip()]
    return tr(
        "im.bot_prompt",
        locale,
        context="\n".join(lines) or "-",
        asker=asker,
        text=text.strip(),
    )
