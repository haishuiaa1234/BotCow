"""Distributed Codex Bot dispatcher + dynamic MCP bridge.

Allows Octop agents, team hosts, and remote Codex bots (via dynamically
injected per-thread MCP) to discover and dispatch tasks to online Codex nodes
that the acting user is permitted to operate (``NodeAccess.OPERATE``).
"""

from __future__ import annotations

import asyncio
import contextlib
import json
import logging
import secrets
import time
from collections.abc import Awaitable, Callable, Collection
from dataclasses import dataclass
from typing import TYPE_CHECKING, Any, Literal
from urllib.parse import quote

from octop.infra.codex_hub.policy import NodeAccess, node_access
from octop.infra.codex_hub.relay import CodexRelay
from octop.infra.codex_hub.service import CodexHubService
from octop.infra.codex_hub.session_access import is_rpc_bot, machine_kind
from octop.infra.errors import ErrorCode, OctopError

if TYPE_CHECKING:
    from octop.config import OctopConfig
    from octop.infra.db.repos.codex_hub import CodexNodeRow
    from octop.infra.db.repos.users import UserRow
    from octop.infra.db.services import SharedServices
    from octop.infra.users.identity import User

    ActingUser = User | UserRow
else:
    ActingUser = Any

logger = logging.getLogger(__name__)

BOT_DISPATCH_MCP_NAME = "octop_bot_dispatch"
DEFAULT_MAX_DISPATCH_DEPTH = 2
DEFAULT_TURN_TIMEOUT = 300.0
DEFAULT_TOKEN_TTL = 600.0

TeamAgentDispatchFn = Callable[[int, str, str, str], Awaitable[str]]


@dataclass(frozen=True)
class DispatchTokenPayload:
    user_id: int
    depth: int
    visited_nodes: frozenset[str]
    allowed_node_ids: frozenset[str] | None
    team_id: str | None
    team_agent_ids: frozenset[str] | None
    expires_at: float


@dataclass(frozen=True)
class BotDispatchResult:
    node_id: str
    node_name: str
    thread_id: str | None
    status: Literal["completed", "failed", "timeout"]
    text: str
    error: str | None = None


def _result_thread(res: Any) -> dict[str, Any]:
    if not isinstance(res, dict):
        return {}
    thread = res.get("thread")
    if isinstance(thread, dict):
        return thread
    return res


def _bot_dispatch_base_url(config: OctopConfig | None) -> str:
    if config is None:
        return "http://127.0.0.1:8080"
    if config.tls.enabled and config.tls.domains:
        domain = config.tls.domains[0]
        if config.port in (443, 0):
            return f"https://{domain}"
        return f"https://{domain}:{config.port}"
    host = config.bind_host if config.bind_host not in ("0.0.0.0", "::") else "127.0.0.1"
    scheme = "https" if config.tls.enabled else "http"
    return f"{scheme}://{host}:{config.port}"


class BotDispatcher:
    """Permission-checked, idle-first dispatcher for distributed Codex bots."""

    def __init__(
        self,
        services: SharedServices,
        relay: CodexRelay,
        *,
        config: OctopConfig | None = None,
        max_depth: int = DEFAULT_MAX_DISPATCH_DEPTH,
        turn_timeout: float = DEFAULT_TURN_TIMEOUT,
        token_ttl: float = DEFAULT_TOKEN_TTL,
    ) -> None:
        self._services = services
        self._relay = relay
        self._config = config or getattr(services, "config", None)
        self._max_depth = max(1, int(max_depth))
        self._turn_timeout = float(turn_timeout)
        self._token_ttl = float(token_ttl)
        self._active_turns: dict[str, int] = {}
        self._tokens: dict[str, DispatchTokenPayload] = {}
        self._team_agent_dispatch: TeamAgentDispatchFn | None = None

    def set_team_agent_dispatcher(self, fn: TeamAgentDispatchFn | None) -> None:
        """Register callback so a Codex team host can also dispatch to agent members."""
        self._team_agent_dispatch = fn

    def active_turns(self, node_id: str) -> int:
        return self._active_turns.get(node_id, 0)

    # ── Discovery & authorization ────────────────────────────────────────

    def list_allowed_bots(
        self,
        user: ActingUser,
        *,
        allowed_node_ids: Collection[str] | None = None,
        online_only: bool = True,
        exclude_node_ids: Collection[str] = (),
    ) -> list[dict[str, Any]]:
        """List Codex bot nodes the user has OPERATE access to, idlest first."""
        allow_set = frozenset(allowed_node_ids) if allowed_node_ids is not None else None
        exclude_set = frozenset(exclude_node_ids)
        repo = self._services.codex_hub_repo
        teams = repo.list_teams_for_user(user.id)
        seen: set[str] = set()
        results: list[dict[str, Any]] = []
        for team in teams:
            member = repo.get_member(team.team_id, user.id)
            if member is None:
                continue
            for node in repo.list_nodes(team.team_id):
                if node.node_id in seen or node.node_id in exclude_set:
                    continue
                if allow_set is not None and node.node_id not in allow_set:
                    continue
                if not is_rpc_bot(node):
                    continue
                is_owner = node.owner_user_id == user.id
                access = node_access(
                    member_role=member.role,
                    is_node_owner=is_owner,
                    node_shared=node.shared,
                )
                if access < NodeAccess.OPERATE:
                    continue
                online = self._relay.is_online(node.node_id)
                if online_only and not online:
                    continue
                seen.add(node.node_id)
                info = self._relay.link_info(node.node_id) or {}
                results.append(
                    {
                        "node_id": node.node_id,
                        "name": node.name,
                        "kind": machine_kind(node),
                        "team_id": node.team_id,
                        "online": online,
                        "active_turns": self.active_turns(node.node_id),
                        "platform": info.get("platform") or node.platform,
                        "hostname": info.get("hostname") or node.hostname,
                        "shared": bool(node.shared),
                        "is_owner": is_owner,
                    }
                )
        results.sort(
            key=lambda row: (
                0 if row["online"] else 1,
                int(row["active_turns"]),
                str(row["name"]).lower(),
                str(row["node_id"]),
            )
        )
        return results

    def validate_bot_access(self, user: ActingUser, node_id: str) -> CodexNodeRow:
        """Ensure *user* has OPERATE access to *node_id* under current Codex Hub rules."""
        hub = CodexHubService(self._services)
        ctx = hub.node_context(user, node_id)  # type: ignore[arg-type]
        if ctx.access < NodeAccess.OPERATE:
            raise OctopError(
                ErrorCode.FORBIDDEN,
                f"no operate access to bot {node_id!r}",
                details={"node_id": node_id},
            )
        return ctx.node

    def select_node(
        self,
        user: ActingUser,
        *,
        node_id: str | None = None,
        allowed_node_ids: Collection[str] | None = None,
        visited_nodes: Collection[str] = (),
    ) -> CodexNodeRow:
        """Resolve and authorize a target online bot (explicit or idlest allowed)."""
        visited = frozenset(visited_nodes)
        if node_id:
            target = node_id.strip()
            if allowed_node_ids is not None and target not in allowed_node_ids:
                raise OctopError(
                    ErrorCode.FORBIDDEN,
                    f"bot {target!r} is outside allowed dispatch scope",
                    details={"node_id": target},
                )
            if target in visited:
                raise OctopError(
                    ErrorCode.FORBIDDEN,
                    f"bot dispatch cycle detected for {target!r}",
                    details={"node_id": target},
                )
            node = self.validate_bot_access(user, target)
            if not self._relay.is_online(node.node_id):
                raise OctopError(
                    ErrorCode.CODEX_NODE_OFFLINE,
                    f"bot {node.name!r} ({node.node_id}) is offline",
                    details={"node_id": node.node_id},
                )
            return node

        candidates = self.list_allowed_bots(
            user,
            allowed_node_ids=allowed_node_ids,
            online_only=True,
            exclude_node_ids=visited,
        )
        if not candidates:
            raise OctopError(
                ErrorCode.CODEX_NODE_OFFLINE,
                "no allowed online bot available",
            )
        return self.validate_bot_access(user, str(candidates[0]["node_id"]))

    # ── Short-lived dynamic MCP tokens ───────────────────────────────────

    def issue_token(
        self,
        *,
        user_id: int,
        depth: int,
        visited_nodes: Collection[str] = (),
        allowed_node_ids: Collection[str] | None = None,
        team_id: str | None = None,
        team_agent_ids: Collection[str] | None = None,
    ) -> str:
        self._prune_tokens()
        token = secrets.token_urlsafe(32)
        self._tokens[token] = DispatchTokenPayload(
            user_id=user_id,
            depth=depth,
            visited_nodes=frozenset(visited_nodes),
            allowed_node_ids=frozenset(allowed_node_ids) if allowed_node_ids is not None else None,
            team_id=team_id,
            team_agent_ids=frozenset(team_agent_ids) if team_agent_ids is not None else None,
            expires_at=time.monotonic() + self._token_ttl,
        )
        return token

    def verify_token(self, token: str) -> DispatchTokenPayload | None:
        self._prune_tokens()
        payload = self._tokens.get(token)
        if payload is None:
            return None
        if payload.expires_at <= time.monotonic():
            self._tokens.pop(token, None)
            return None
        return payload

    def revoke_token(self, token: str) -> None:
        self._tokens.pop(token, None)

    def _prune_tokens(self) -> None:
        now = time.monotonic()
        expired = [tok for tok, p in self._tokens.items() if p.expires_at <= now]
        for tok in expired:
            self._tokens.pop(tok, None)

    def mcp_url_for_token(self, token: str) -> str:
        base = _bot_dispatch_base_url(self._config).rstrip("/")
        return f"{base}/api/internal/mcp/bot-dispatch?token={quote(token, safe='')}"

    # ── Execution ────────────────────────────────────────────────────────

    async def dispatch(
        self,
        user: ActingUser,
        task: str,
        *,
        node_id: str | None = None,
        allowed_node_ids: Collection[str] | None = None,
        depth: int = 0,
        visited_nodes: Collection[str] = (),
        cwd: str | None = None,
        thread_id: str | None = None,
        thread_title: str | None = None,
        team_id: str | None = None,
        team_agent_ids: Collection[str] | None = None,
        inject_mcp: bool = True,
        extra_instructions: str | None = None,
    ) -> BotDispatchResult:
        """Execute *task* on an authorized online Codex bot and return its final text."""
        if depth >= self._max_depth:
            return BotDispatchResult(
                node_id=node_id or "",
                node_name="",
                thread_id=thread_id,
                status="failed",
                text="",
                error=f"max bot dispatch depth ({self._max_depth}) reached",
            )

        node = await asyncio.to_thread(
            self.select_node,
            user,
            node_id=node_id,
            allowed_node_ids=allowed_node_ids,
            visited_nodes=visited_nodes,
        )
        target_id = node.node_id
        next_visited = frozenset(visited_nodes) | {target_id}
        self._active_turns[target_id] = self._active_turns.get(target_id, 0) + 1

        token: str | None = None
        stop: Callable[[], None] | None = None
        resolved_thread_id: str | None = thread_id
        try:
            mcp_cfg: dict[str, Any] = {}
            should_inject = inject_mcp and (
                depth + 1 < self._max_depth or bool(team_id and team_agent_ids)
            )
            if should_inject:
                token = self.issue_token(
                    user_id=user.id,
                    depth=depth + 1,
                    visited_nodes=next_visited,
                    allowed_node_ids=allowed_node_ids,
                    team_id=team_id,
                    team_agent_ids=team_agent_ids,
                )
                mcp_cfg = {
                    "mcp_servers": {
                        BOT_DISPATCH_MCP_NAME: {
                            "url": self.mcp_url_for_token(token),
                            "enabled": True,
                        }
                    }
                }

            if resolved_thread_id:
                try:
                    await self._relay.call(
                        target_id,
                        "thread/resume",
                        {"threadId": resolved_thread_id, "excludeTurns": True},
                    )
                except OctopError:
                    resolved_thread_id = None

            if not resolved_thread_id:
                start_params: dict[str, Any] = {}
                if cwd:
                    start_params["cwd"] = cwd
                if mcp_cfg:
                    start_params["config"] = mcp_cfg
                res = await self._relay.call(target_id, "thread/start", start_params)
                thread = _result_thread(res)
                tid = thread.get("id")
                if not isinstance(tid, str) or not tid:
                    raise OctopError(ErrorCode.INTERNAL_ERROR, "thread/start returned no id")
                resolved_thread_id = tid
                if thread_title:
                    with contextlib.suppress(OctopError):
                        await self._relay.call(
                            target_id,
                            "thread/name/set",
                            {"threadId": resolved_thread_id, "name": thread_title},
                        )

            prompt = task
            if extra_instructions and extra_instructions.strip():
                prompt = f"{extra_instructions.strip()}\n\n{task}"

            answers: list[str] = []
            done: asyncio.Future[dict[str, Any]] = asyncio.get_running_loop().create_future()

            def on_event(method: str, params: Any) -> None:
                if not isinstance(params, dict):
                    return
                if method == "item/completed":
                    item = params.get("item")
                    if isinstance(item, dict) and item.get("type") == "agentMessage":
                        text = str(item.get("text") or "")
                        if text:
                            answers.append(text)
                elif method == "turn/completed" and not done.done():
                    turn = params.get("turn")
                    done.set_result(turn if isinstance(turn, dict) else {})

            stop = self._relay.listen(target_id, resolved_thread_id, on_event)
            await self._relay.call(
                target_id,
                "turn/start",
                {
                    "threadId": resolved_thread_id,
                    "input": [{"type": "text", "text": prompt}],
                    "approvalPolicy": "never",
                },
            )
            hub = CodexHubService(self._services)
            await asyncio.to_thread(
                hub.audit_rpc,
                user,  # type: ignore[arg-type]
                target_id,
                "turn/start",
                resolved_thread_id,
            )

            try:
                turn = await asyncio.wait_for(done, timeout=self._turn_timeout)
            except TimeoutError:
                return BotDispatchResult(
                    node_id=target_id,
                    node_name=node.name,
                    thread_id=resolved_thread_id,
                    status="timeout",
                    text="\n\n".join(answers).strip(),
                    error=f"bot {node.name!r} timed out after {int(self._turn_timeout)}s",
                )

            if turn.get("status") == "failed":
                err = turn.get("error")
                reason = err.get("message") if isinstance(err, dict) else None
                return BotDispatchResult(
                    node_id=target_id,
                    node_name=node.name,
                    thread_id=resolved_thread_id,
                    status="failed",
                    text="\n\n".join(answers).strip(),
                    error=str(reason or "bot turn failed"),
                )

            return BotDispatchResult(
                node_id=target_id,
                node_name=node.name,
                thread_id=resolved_thread_id,
                status="completed",
                text="\n\n".join(answers).strip(),
            )
        finally:
            if stop is not None:
                stop()
            if token is not None:
                self.revoke_token(token)
            remaining = self._active_turns.get(target_id, 1) - 1
            if remaining <= 0:
                self._active_turns.pop(target_id, None)
            else:
                self._active_turns[target_id] = remaining

    # ── JSON-RPC MCP server handler (for /api/internal/mcp/bot-dispatch) ─

    async def handle_mcp_request(self, token: str, body: dict[str, Any]) -> dict[str, Any] | None:
        """Handle a single JSON-RPC 2.0 MCP request from a remote Codex bot."""
        payload = self.verify_token(token)
        if payload is None:
            raise OctopError(ErrorCode.AUTH_FAILED, "invalid or expired bot dispatch token")

        req_id = body.get("id")
        method = str(body.get("method") or "")
        raw_params = body.get("params")
        params: dict[str, Any] = raw_params if isinstance(raw_params, dict) else {}

        if method == "notifications/initialized":
            return None
        if method == "ping":
            return {"jsonrpc": "2.0", "id": req_id, "result": {}}
        if method == "initialize":
            return {
                "jsonrpc": "2.0",
                "id": req_id,
                "result": {
                    "protocolVersion": "2024-11-05",
                    "capabilities": {"tools": {}},
                    "serverInfo": {"name": BOT_DISPATCH_MCP_NAME, "version": "1.0.0"},
                },
            }
        if method == "tools/list":
            return {
                "jsonrpc": "2.0",
                "id": req_id,
                "result": {"tools": self._mcp_tools_schema(payload)},
            }
        if method == "tools/call":
            tool_name = str(params.get("name") or "")
            args = params.get("arguments")
            if not isinstance(args, dict):
                args = {}
            text, is_error = await self._call_mcp_tool(payload, tool_name, args)
            return {
                "jsonrpc": "2.0",
                "id": req_id,
                "result": {
                    "content": [{"type": "text", "text": text}],
                    "isError": is_error,
                },
            }
        return {
            "jsonrpc": "2.0",
            "id": req_id,
            "error": {"code": -32601, "message": f"Method not found: {method}"},
        }

    def _mcp_tools_schema(self, payload: DispatchTokenPayload) -> list[dict[str, Any]]:
        tools: list[dict[str, Any]] = [
            {
                "name": "bot_list",
                "description": (
                    "List online Codex bots you are authorized to dispatch tasks to, "
                    "ordered by idlest first."
                ),
                "inputSchema": {"type": "object", "properties": {}, "required": []},
            },
            {
                "name": "dispatch_bot",
                "description": (
                    "Dispatch a task to an authorized online Codex bot and wait for its result. "
                    "Omit node_id to automatically pick the idlest available bot."
                ),
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "task": {"type": "string", "description": "Task instructions for the bot"},
                        "node_id": {
                            "type": "string",
                            "description": "Optional target bot node_id; omit for idlest node",
                        },
                        "cwd": {
                            "type": "string",
                            "description": "Optional working directory on the target machine",
                        },
                    },
                    "required": ["task"],
                },
            },
        ]
        if payload.team_id and payload.team_agent_ids and self._team_agent_dispatch is not None:
            tools.append(
                {
                    "name": "dispatch_team_agent",
                    "description": (
                        "Dispatch a task to an agent member of the current team and wait for its reply."
                    ),
                    "inputSchema": {
                        "type": "object",
                        "properties": {
                            "agent_id": {
                                "type": "string",
                                "description": "Target team agent_id",
                            },
                            "task": {
                                "type": "string",
                                "description": "Task instructions for the agent",
                            },
                        },
                        "required": ["agent_id", "task"],
                    },
                }
            )
        return tools

    async def _call_mcp_tool(
        self,
        payload: DispatchTokenPayload,
        tool_name: str,
        args: dict[str, Any],
    ) -> tuple[str, bool]:
        user = await asyncio.to_thread(self._services.user_repo.get, payload.user_id)
        if user is None:
            return ("acting user not found", True)

        if tool_name == "bot_list":
            bots = await asyncio.to_thread(
                self.list_allowed_bots,
                user,
                allowed_node_ids=payload.allowed_node_ids,
                online_only=True,
                exclude_node_ids=payload.visited_nodes,
            )
            return (json.dumps({"bots": bots}, ensure_ascii=False), False)

        if tool_name == "dispatch_bot":
            task = str(args.get("task") or "").strip()
            if not task:
                return ("task is required", True)
            raw_node = args.get("node_id")
            node_id = (
                str(raw_node).strip() if isinstance(raw_node, str) and raw_node.strip() else None
            )
            raw_cwd = args.get("cwd")
            cwd = str(raw_cwd).strip() if isinstance(raw_cwd, str) and raw_cwd.strip() else None
            try:
                res = await self.dispatch(
                    user,
                    task,
                    node_id=node_id,
                    allowed_node_ids=payload.allowed_node_ids,
                    depth=payload.depth,
                    visited_nodes=payload.visited_nodes,
                    cwd=cwd,
                )
            except OctopError as exc:
                return (exc.message, True)
            if res.status != "completed":
                return (res.error or f"bot dispatch {res.status}", True)
            return (
                json.dumps(
                    {
                        "node_id": res.node_id,
                        "node_name": res.node_name,
                        "status": res.status,
                        "result": res.text,
                    },
                    ensure_ascii=False,
                ),
                False,
            )

        if tool_name == "dispatch_team_agent":
            if (
                not payload.team_id
                or not payload.team_agent_ids
                or self._team_agent_dispatch is None
            ):
                return ("team agent dispatch not available", True)
            agent_id = str(args.get("agent_id") or "").strip()
            task = str(args.get("task") or "").strip()
            if not agent_id or not task:
                return ("agent_id and task are required", True)
            if agent_id not in payload.team_agent_ids:
                return (f"agent {agent_id!r} is not in this team", True)
            try:
                reply = await self._team_agent_dispatch(
                    payload.user_id, payload.team_id, agent_id, task
                )
            except OctopError as exc:
                return (exc.message, True)
            return (reply, False)

        return (f"unknown tool: {tool_name}", True)
