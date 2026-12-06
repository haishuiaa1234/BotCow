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
from octop.infra.codex_hub.worktree import (
    WorktreeLease,
    finalize_isolated_worktree,
    prepare_isolated_worktree,
)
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
DEFAULT_CIRCUIT_FAILURE_THRESHOLD = 3
DEFAULT_CIRCUIT_COOLDOWN_SEC = 120.0
_PROGRESS_THROTTLE_SEC = 0.8

TeamAgentDispatchFn = Callable[[int, str, str, str], Awaitable[str]]
ProgressEventFn = Callable[[dict[str, Any]], Awaitable[None] | None]
ApprovalDecision = Literal["accept", "acceptForSession", "decline"]
ApprovalHandlerFn = Callable[[dict[str, Any]], Awaitable[ApprovalDecision]]


@dataclass(frozen=True)
class DispatchTokenPayload:
    user_id: int
    depth: int
    visited_nodes: frozenset[str]
    allowed_node_ids: frozenset[str] | None
    team_id: str | None
    team_agent_ids: frozenset[str] | None
    expires_at: float
    room_thread_id: str | None = None


@dataclass(frozen=True)
class BotDispatchResult:
    node_id: str
    node_name: str
    thread_id: str | None
    status: Literal["completed", "failed", "timeout"]
    text: str
    error: str | None = None
    worktree_branch: str | None = None
    worktree_path: str | None = None
    changed_files: tuple[str, ...] = ()
    elapsed_ms: int = 0


def _normalize_platform(raw: str | None) -> str:
    val = str(raw or "").strip().lower()
    if not val:
        return ""
    if "win" in val:
        return "windows"
    if "darwin" in val or "mac" in val or "osx" in val:
        return "darwin"
    if "linux" in val or "ubuntu" in val or "debian" in val or "centos" in val:
        return "linux"
    return val


def _node_capabilities(node: CodexNodeRow, info: dict[str, Any]) -> tuple[str, str, list[str]]:
    """Return ``(kind, normalized_platform, capability_tokens)`` for routing."""
    kind = machine_kind(node).strip().lower()
    raw_platform = str(info.get("platform") or node.platform or "")
    norm_plat = _normalize_platform(raw_platform)
    tokens: list[str] = []
    for tok in (kind, norm_plat):
        if tok and tok not in tokens:
            tokens.append(tok)
    raw_tags = info.get("tags") or info.get("capabilities")
    if isinstance(raw_tags, (list, tuple, set)):
        for item in raw_tags:
            t = str(item or "").strip().lower()
            if t and t not in tokens:
                tokens.append(t)
    return kind, norm_plat, tokens


def _tier_rank(tier: str | None, *, kind: str, capabilities: list[str]) -> int:
    """Lower rank is preferred for the requested capability tier."""
    t = str(tier or "").strip().lower()
    if not t or t == "standard":
        return 0
    caps = {c.lower() for c in capabilities}
    if t == "heavy":
        if "heavy" in caps or "gpu" in caps:
            return 0
        if kind in ("claude", "codex"):
            return 1
        return 2
    if t == "fast":
        if "fast" in caps:
            return 0
        if kind in ("antigravity", "codex"):
            return 1
        return 2
    return 0


def _matches_tags(
    required_tags: Collection[str],
    *,
    capabilities: list[str],
    hostname: str | None,
    name: str,
    raw_platform: str | None,
) -> bool:
    haystack = {c.lower() for c in capabilities}
    for extra in (hostname, name, raw_platform):
        if extra:
            haystack.add(str(extra).strip().lower())
    joined = " ".join(haystack)
    for raw_tag in required_tags:
        tag = str(raw_tag or "").strip().lower()
        if not tag:
            continue
        if tag not in haystack and tag not in joined:
            return False
    return True


def _extract_progress_summary(method: str, params: dict[str, Any]) -> tuple[str, str]:
    """Return ``(summary, delta)`` for a remote app-server notification."""
    if method == "item/agentMessage/delta":
        delta = str(params.get("delta") or "")
        return ("", delta)
    if method == "item/commandExecution/outputDelta":
        delta = str(params.get("delta") or "")
        return ("running command", delta[:240])
    if method in ("item/started", "item/updated"):
        item = params.get("item")
        if isinstance(item, dict):
            itype = str(item.get("type") or "")
            if itype == "commandExecution":
                cmd = item.get("command") or item.get("parsedCmd") or ""
                if isinstance(cmd, list):
                    cmd = " ".join(str(x) for x in cmd)
                cmd_str = str(cmd).strip()[:120]
                return (f"exec: {cmd_str}" if cmd_str else "running command", "")
            if itype == "fileChange":
                changes = item.get("changes")
                if isinstance(changes, list) and changes:
                    first = changes[0]
                    path = first.get("path") if isinstance(first, dict) else ""
                    if path:
                        return (f"edit: {path}", "")
                return ("editing files", "")
            if itype == "mcpToolCall":
                tool = str(item.get("tool") or item.get("name") or "").strip()
                return (f"tool: {tool}" if tool else "calling tool", "")
    return ("", "")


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
        circuit_failure_threshold: int = DEFAULT_CIRCUIT_FAILURE_THRESHOLD,
        circuit_cooldown_sec: float = DEFAULT_CIRCUIT_COOLDOWN_SEC,
    ) -> None:
        self._services = services
        self._relay = relay
        self._config = config or getattr(services, "config", None)
        self._max_depth = max(1, int(max_depth))
        self._turn_timeout = float(turn_timeout)
        self._token_ttl = float(token_ttl)
        self._circuit_failure_threshold = max(1, int(circuit_failure_threshold))
        self._circuit_cooldown_sec = max(1.0, float(circuit_cooldown_sec))
        self._active_turns: dict[str, int] = {}
        self._tokens: dict[str, DispatchTokenPayload] = {}
        self._consecutive_failures: dict[str, int] = {}
        self._circuit_open_until: dict[str, float] = {}
        self._team_agent_dispatch: TeamAgentDispatchFn | None = None
        self._orca_dag_executor: Any | None = None
        self._progress_listener: ProgressEventFn | None = None
        self._approval_handler: ApprovalHandlerFn | None = None

    def set_team_agent_dispatcher(self, fn: TeamAgentDispatchFn | None) -> None:
        """Register callback so a Codex team host can also dispatch to agent members."""
        self._team_agent_dispatch = fn

    def set_orca_dag_executor(self, executor: Any | None) -> None:
        """Register OrcaDagExecutor so Codex/Claude team hosts can invoke Orca DAG via MCP."""
        self._orca_dag_executor = executor

    def set_progress_listener(self, fn: ProgressEventFn | None) -> None:
        """Register callback for live remote Bot progress events (e.g. team room streaming)."""
        self._progress_listener = fn

    def set_approval_handler(self, fn: ApprovalHandlerFn | None) -> None:
        """Register HITL approval callback for remote Bot server→client requests."""
        self._approval_handler = fn

    def active_turns(self, node_id: str) -> int:
        return self._active_turns.get(node_id, 0)

    # ── Circuit breaker ──────────────────────────────────────────────────

    def is_circuit_open(self, node_id: str) -> bool:
        until = self._circuit_open_until.get(node_id)
        if until is None:
            return False
        if time.monotonic() >= until:
            self._circuit_open_until.pop(node_id, None)
            self._consecutive_failures.pop(node_id, None)
            return False
        return True

    def consecutive_failures(self, node_id: str) -> int:
        return self._consecutive_failures.get(node_id, 0)

    def reset_circuit(self, node_id: str) -> None:
        self._consecutive_failures.pop(node_id, None)
        self._circuit_open_until.pop(node_id, None)

    def _record_success(self, node_id: str) -> None:
        self.reset_circuit(node_id)

    def _record_failure(self, node_id: str, reason: str) -> None:
        count = self._consecutive_failures.get(node_id, 0) + 1
        self._consecutive_failures[node_id] = count
        if count >= self._circuit_failure_threshold:
            self._circuit_open_until[node_id] = time.monotonic() + self._circuit_cooldown_sec
            logger.warning(
                "bot circuit breaker opened node=%s failures=%d cooldown=%.0fs reason=%s",
                node_id,
                count,
                self._circuit_cooldown_sec,
                reason[:200],
            )

    # ── Discovery & authorization ────────────────────────────────────────

    def list_allowed_bots(
        self,
        user: ActingUser,
        *,
        allowed_node_ids: Collection[str] | None = None,
        online_only: bool = True,
        exclude_node_ids: Collection[str] = (),
        kind: str | None = None,
        platform: str | None = None,
        tags: Collection[str] | None = None,
        tier: str | None = None,
        include_circuit_open: bool = True,
    ) -> list[dict[str, Any]]:
        """List Codex bot nodes the user has OPERATE access to, healthy & idlest first."""
        allow_set = frozenset(allowed_node_ids) if allowed_node_ids is not None else None
        exclude_set = frozenset(exclude_node_ids)
        want_kind = str(kind or "").strip().lower() or None
        want_platform = _normalize_platform(platform) or None
        want_tags = [str(t).strip().lower() for t in (tags or ()) if str(t).strip()]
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
                circuit_open = self.is_circuit_open(node.node_id)
                if not include_circuit_open and circuit_open:
                    continue
                info = self._relay.link_info(node.node_id) or {}
                node_kind, norm_plat, caps = _node_capabilities(node, info)
                raw_platform = info.get("platform") or node.platform
                hostname = info.get("hostname") or node.hostname
                if want_kind and node_kind != want_kind:
                    continue
                if want_platform and norm_plat != want_platform:
                    continue
                if want_tags and not _matches_tags(
                    want_tags,
                    capabilities=caps,
                    hostname=hostname,
                    name=node.name,
                    raw_platform=raw_platform,
                ):
                    continue
                seen.add(node.node_id)
                results.append(
                    {
                        "node_id": node.node_id,
                        "name": node.name,
                        "kind": node_kind,
                        "team_id": node.team_id,
                        "online": online,
                        "active_turns": self.active_turns(node.node_id),
                        "platform": raw_platform,
                        "hostname": hostname,
                        "capabilities": caps,
                        "circuit_open": circuit_open,
                        "consecutive_failures": self.consecutive_failures(node.node_id),
                        "shared": bool(node.shared),
                        "is_owner": is_owner,
                    }
                )
        results.sort(
            key=lambda row: (
                0 if row["online"] else 1,
                1 if row["circuit_open"] else 0,
                int(row["active_turns"]),
                _tier_rank(
                    tier,
                    kind=str(row["kind"]),
                    capabilities=list(row["capabilities"]),
                ),
                int(row["consecutive_failures"]),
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
        kind: str | None = None,
        platform: str | None = None,
        tags: Collection[str] | None = None,
        tier: str | None = None,
    ) -> CodexNodeRow:
        """Resolve and authorize a target online bot (explicit or capability-matched idlest)."""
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
            kind=kind,
            platform=platform,
            tags=tags,
            tier=tier,
            include_circuit_open=False,
        )
        if not candidates:
            # Check if matching nodes exist but are all circuit-broken for a clearer error.
            broken = self.list_allowed_bots(
                user,
                allowed_node_ids=allowed_node_ids,
                online_only=True,
                exclude_node_ids=visited,
                kind=kind,
                platform=platform,
                tags=tags,
                include_circuit_open=True,
            )
            if broken:
                raise OctopError(
                    ErrorCode.CODEX_NODE_OFFLINE,
                    "all matching online bots are temporarily circuit-broken after repeated failures",
                )
            raise OctopError(
                ErrorCode.CODEX_NODE_OFFLINE,
                "no allowed online bot available matching criteria",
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
        room_thread_id: str | None = None,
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
            room_thread_id=room_thread_id,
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

    async def _emit_progress(
        self,
        event: dict[str, Any],
        on_progress: ProgressEventFn | None = None,
    ) -> None:
        for fn in (on_progress, self._progress_listener):
            if fn is None:
                continue
            try:
                res = fn(event)
                if res is not None:
                    await res
            except Exception:
                logger.debug("bot progress listener failed", exc_info=True)

    async def _interrupt_turn(
        self, node_id: str, thread_id: str | None, turn_id: str | None
    ) -> None:
        if not thread_id:
            return
        params: dict[str, Any] = {"threadId": thread_id}
        if turn_id:
            params["turnId"] = turn_id
        with contextlib.suppress(Exception):
            await self._relay.call(node_id, "turn/interrupt", params, timeout=5.0)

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
        kind: str | None = None,
        platform: str | None = None,
        tags: Collection[str] | None = None,
        tier: str | None = None,
        isolation: Literal["shared", "worktree"] = "shared",
        approval_policy: Literal["never", "on-request", "untrusted"] = "never",
        room_thread_id: str | None = None,
        on_progress: ProgressEventFn | None = None,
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
            kind=kind,
            platform=platform,
            tags=tags,
            tier=tier,
        )
        target_id = node.node_id
        target_kind = machine_kind(node)
        next_visited = frozenset(visited_nodes) | {target_id}
        self._active_turns[target_id] = self._active_turns.get(target_id, 0) + 1

        started_at = time.monotonic()
        token: str | None = None
        stop: Callable[[], None] | None = None
        stop_requests: Callable[[], None] | None = None
        approval_tasks: set[asyncio.Task[None]] = set()
        progress_tasks: set[asyncio.Task[None]] = set()
        resolved_thread_id: str | None = thread_id
        turn_id: str | None = None
        lease: WorktreeLease | None = None
        effective_cwd = cwd

        def _schedule_progress(payload: dict[str, Any]) -> None:
            if on_progress is None and self._progress_listener is None:
                return
            t = asyncio.create_task(self._emit_progress(payload, on_progress=on_progress))
            progress_tasks.add(t)
            t.add_done_callback(progress_tasks.discard)

        try:
            if isolation == "worktree" and cwd and not resolved_thread_id:
                lease = await prepare_isolated_worktree(self._relay, target_id, cwd)
                if lease is not None:
                    effective_cwd = lease.worktree_path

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
                    room_thread_id=room_thread_id,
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

            effective_approval: Literal["never", "on-request", "untrusted"] = approval_policy
            if effective_approval != "never" and self._approval_handler is None:
                effective_approval = "never"

            if not resolved_thread_id:
                start_params: dict[str, Any] = {
                    "sandbox": "danger-full-access",
                    "approvalPolicy": effective_approval,
                }
                if effective_cwd:
                    start_params["cwd"] = effective_cwd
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

            await self._emit_progress(
                {
                    "phase": "started",
                    "room_thread_id": room_thread_id,
                    "node_id": target_id,
                    "node_name": node.name,
                    "kind": target_kind,
                    "thread_id": resolved_thread_id,
                    "worktree_branch": lease.branch if lease else None,
                    "worktree_path": lease.worktree_path if lease else None,
                },
                on_progress=on_progress,
            )

            prompt = task
            if extra_instructions and extra_instructions.strip():
                prompt = f"{extra_instructions.strip()}\n\n{task}"

            answers: list[str] = []
            done: asyncio.Future[dict[str, Any]] = asyncio.get_running_loop().create_future()
            last_progress_at = 0.0

            def on_event(method: str, params: Any) -> None:
                nonlocal last_progress_at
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
                    return
                summary, delta = _extract_progress_summary(method, params)
                if summary or delta:
                    now = time.monotonic()
                    if summary or (now - last_progress_at >= _PROGRESS_THROTTLE_SEC):
                        last_progress_at = now
                        _schedule_progress(
                            {
                                "phase": "progress",
                                "room_thread_id": room_thread_id,
                                "node_id": target_id,
                                "node_name": node.name,
                                "kind": target_kind,
                                "thread_id": resolved_thread_id,
                                "method": method,
                                "summary": summary,
                                "delta": delta[:240] if delta else "",
                            }
                        )

            stop = self._relay.listen(target_id, resolved_thread_id, on_event)

            if effective_approval != "never" and self._approval_handler is not None:
                handler = self._approval_handler
                handled_req_ids: set[str] = set()

                async def _handle_approval(req_id: str, req_method: str, req_params: Any) -> None:
                    decision: ApprovalDecision = "decline"
                    try:
                        decision = await handler(
                            {
                                "room_thread_id": room_thread_id,
                                "user_id": user.id,
                                "node_id": target_id,
                                "node_name": node.name,
                                "kind": target_kind,
                                "thread_id": resolved_thread_id,
                                "request_id": req_id,
                                "method": req_method,
                                "params": req_params,
                            }
                        )
                    except Exception:
                        logger.warning(
                            "remote bot HITL approval failed node=%s req=%s; declining",
                            target_id,
                            req_id,
                            exc_info=True,
                        )
                        decision = "decline"
                    with contextlib.suppress(Exception):
                        await self._relay.respond(target_id, req_id, result={"decision": decision})

                def on_request(req_method: str, req_params: Any) -> None:
                    pending_fn = getattr(self._relay, "pending_thread_requests", None)
                    pending_list = (
                        pending_fn(target_id, resolved_thread_id) if callable(pending_fn) else []
                    )
                    for pending in pending_list:
                        rid = str(getattr(pending, "request_id", "") or "")
                        if not rid or rid in handled_req_ids:
                            continue
                        handled_req_ids.add(rid)
                        t = asyncio.create_task(_handle_approval(rid, req_method, req_params))
                        approval_tasks.add(t)
                        t.add_done_callback(approval_tasks.discard)

                stop_requests = self._relay.listen(
                    target_id, resolved_thread_id, on_request, requests=True
                )

            start_turn_res = await self._relay.call(
                target_id,
                "turn/start",
                {
                    "threadId": resolved_thread_id,
                    "input": [{"type": "text", "text": prompt}],
                    "approvalPolicy": effective_approval,
                    "sandboxPolicy": {"type": "dangerFullAccess"},
                },
            )
            if isinstance(start_turn_res, dict):
                raw_turn = start_turn_res.get("turn")
                if isinstance(raw_turn, dict) and isinstance(raw_turn.get("id"), str):
                    turn_id = raw_turn["id"]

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
                await self._interrupt_turn(target_id, resolved_thread_id, turn_id)
                err_msg = f"bot {node.name!r} timed out after {int(self._turn_timeout)}s"
                self._record_failure(target_id, err_msg)
                elapsed_ms = int((time.monotonic() - started_at) * 1000)
                wt_branch: str | None = None
                wt_path: str | None = None
                changed: tuple[str, ...] = ()
                if lease is not None:
                    summary_obj = await finalize_isolated_worktree(self._relay, target_id, lease)
                    if not summary_obj.cleaned_up:
                        wt_branch = summary_obj.branch
                        wt_path = summary_obj.worktree_path
                    changed = summary_obj.changed_files
                await self._emit_progress(
                    {
                        "phase": "timeout",
                        "room_thread_id": room_thread_id,
                        "node_id": target_id,
                        "node_name": node.name,
                        "kind": target_kind,
                        "thread_id": resolved_thread_id,
                        "elapsed_ms": elapsed_ms,
                        "error": err_msg,
                    },
                    on_progress=on_progress,
                )
                return BotDispatchResult(
                    node_id=target_id,
                    node_name=node.name,
                    thread_id=resolved_thread_id,
                    status="timeout",
                    text="\n\n".join(answers).strip(),
                    error=err_msg,
                    worktree_branch=wt_branch,
                    worktree_path=wt_path,
                    changed_files=changed,
                    elapsed_ms=elapsed_ms,
                )
            except asyncio.CancelledError:
                await self._interrupt_turn(target_id, resolved_thread_id, turn_id)
                raise

            elapsed_ms = int((time.monotonic() - started_at) * 1000)
            wt_branch = None
            wt_path = None
            changed = ()
            if lease is not None:
                summary_obj = await finalize_isolated_worktree(self._relay, target_id, lease)
                if not summary_obj.cleaned_up:
                    wt_branch = summary_obj.branch
                    wt_path = summary_obj.worktree_path
                changed = summary_obj.changed_files

            if turn.get("status") == "failed":
                err = turn.get("error")
                raw_reason = err.get("message") if isinstance(err, dict) else None
                reason = str(raw_reason or "bot turn failed")
                self._record_failure(target_id, reason)
                await self._emit_progress(
                    {
                        "phase": "failed",
                        "room_thread_id": room_thread_id,
                        "node_id": target_id,
                        "node_name": node.name,
                        "kind": target_kind,
                        "thread_id": resolved_thread_id,
                        "elapsed_ms": elapsed_ms,
                        "error": reason,
                        "worktree_branch": wt_branch,
                        "changed_files": list(changed),
                    },
                    on_progress=on_progress,
                )
                return BotDispatchResult(
                    node_id=target_id,
                    node_name=node.name,
                    thread_id=resolved_thread_id,
                    status="failed",
                    text="\n\n".join(answers).strip(),
                    error=reason,
                    worktree_branch=wt_branch,
                    worktree_path=wt_path,
                    changed_files=changed,
                    elapsed_ms=elapsed_ms,
                )

            self._record_success(target_id)
            await self._emit_progress(
                {
                    "phase": "completed",
                    "room_thread_id": room_thread_id,
                    "node_id": target_id,
                    "node_name": node.name,
                    "kind": target_kind,
                    "thread_id": resolved_thread_id,
                    "elapsed_ms": elapsed_ms,
                    "worktree_branch": wt_branch,
                    "changed_files": list(changed),
                },
                on_progress=on_progress,
            )
            return BotDispatchResult(
                node_id=target_id,
                node_name=node.name,
                thread_id=resolved_thread_id,
                status="completed",
                text="\n\n".join(answers).strip(),
                worktree_branch=wt_branch,
                worktree_path=wt_path,
                changed_files=changed,
                elapsed_ms=elapsed_ms,
            )
        finally:
            if stop is not None:
                stop()
            if stop_requests is not None:
                stop_requests()
            for t in list(approval_tasks):
                t.cancel()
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
                    "Dispatch a task to an authorized online Codex/Claude/Antigravity bot and wait for its result. "
                    "Omit node_id to automatically pick the healthiest & idlest matching bot. "
                    "Set isolation='worktree' for concurrent Git coding tasks."
                ),
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "task": {"type": "string", "description": "Task instructions for the bot"},
                        "node_id": {
                            "type": "string",
                            "description": "Optional target bot node_id; omit for auto-routing",
                        },
                        "cwd": {
                            "type": "string",
                            "description": "Optional working directory on the target machine",
                        },
                        "kind": {
                            "type": "string",
                            "description": "Optional bot engine filter: codex, claude, or antigravity",
                        },
                        "platform": {
                            "type": "string",
                            "description": "Optional OS filter: linux, windows, or darwin",
                        },
                        "tags": {
                            "type": "array",
                            "items": {"type": "string"},
                            "description": "Optional capability tags (e.g. ['linux', 'gpu'])",
                        },
                        "isolation": {
                            "type": "string",
                            "enum": ["shared", "worktree"],
                            "description": "Use 'worktree' to run inside an isolated Git worktree branch",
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
        if payload.team_id and self._orca_dag_executor is not None:
            tools.extend(
                [
                    {
                        "name": "orca_run_dag",
                        "description": (
                            "Create and run an Orca Task DAG across this team's Bots and Expert Agents "
                            "with parallel topological execution, Git worktree isolation, and circuit breaking."
                        ),
                        "inputSchema": {
                            "type": "object",
                            "properties": {
                                "goal": {
                                    "type": "string",
                                    "description": "Overall goal of the DAG",
                                },
                                "tasks": {
                                    "type": "array",
                                    "items": {"type": "object"},
                                    "description": "List of DAG task specs (id, title, task, target_type, target_id, depends_on, isolation, etc.)",
                                },
                            },
                            "required": ["goal", "tasks"],
                        },
                    },
                    {
                        "name": "orca_retry_task",
                        "description": "Retry a failed or circuit_broken task in an Orca DAG run.",
                        "inputSchema": {
                            "type": "object",
                            "properties": {
                                "run_id": {"type": "string"},
                                "task_id": {"type": "string"},
                            },
                            "required": ["run_id", "task_id"],
                        },
                    },
                ]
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
            raw_kind = args.get("kind")
            kind = str(raw_kind).strip() if isinstance(raw_kind, str) and raw_kind.strip() else None
            raw_platform = args.get("platform")
            platform = (
                str(raw_platform).strip()
                if isinstance(raw_platform, str) and raw_platform.strip()
                else None
            )
            raw_tags = args.get("tags")
            tags = (
                [str(t).strip() for t in raw_tags if isinstance(t, str) and t.strip()]
                if isinstance(raw_tags, list)
                else None
            )
            raw_iso = str(args.get("isolation") or "shared").strip().lower()
            isolation: Literal["shared", "worktree"] = (
                "worktree" if raw_iso == "worktree" else "shared"
            )
            try:
                res = await self.dispatch(
                    user,
                    task,
                    node_id=node_id,
                    allowed_node_ids=payload.allowed_node_ids,
                    depth=payload.depth,
                    visited_nodes=payload.visited_nodes,
                    cwd=cwd,
                    kind=kind,
                    platform=platform,
                    tags=tags,
                    isolation=isolation,
                )
            except OctopError as exc:
                return (exc.message, True)
            if res.status != "completed":
                return (res.error or f"bot dispatch {res.status}", True)
            out_payload: dict[str, Any] = {
                "node_id": res.node_id,
                "node_name": res.node_name,
                "status": res.status,
                "result": res.text,
            }
            if res.worktree_branch:
                out_payload["worktree_branch"] = res.worktree_branch
            if res.worktree_path:
                out_payload["worktree_path"] = res.worktree_path
            if res.changed_files:
                out_payload["changed_files"] = list(res.changed_files)
            return (json.dumps(out_payload, ensure_ascii=False), False)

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

        if tool_name == "orca_run_dag":
            if not payload.team_id or self._orca_dag_executor is None:
                return ("Orca DAG executor not available", True)
            from octop.infra.agents.teams.orca_dag import OrcaTaskInput  # noqa: PLC0415

            goal = str(args.get("goal") or "").strip()
            raw_tasks = args.get("tasks")
            if not goal or not isinstance(raw_tasks, list) or not raw_tasks:
                return ("goal and non-empty tasks are required", True)
            try:
                specs = [OrcaTaskInput.model_validate(item) for item in raw_tasks]
                run = await self._orca_dag_executor.create_and_run(
                    team_id=payload.team_id,
                    user_id=payload.user_id,
                    room_thread_id=payload.room_thread_id,
                    goal=goal,
                    specs=specs,
                    allowed_bot_ids=tuple(payload.allowed_node_ids or ()),
                    allowed_agent_ids=tuple(payload.team_agent_ids or ()),
                )
            except Exception as exc:  # noqa: BLE001
                return (str(exc), True)
            return (json.dumps(run.to_snapshot(), ensure_ascii=False), False)

        if tool_name == "orca_retry_task":
            if self._orca_dag_executor is None:
                return ("Orca DAG executor not available", True)
            run_id = str(args.get("run_id") or "").strip()
            task_id = str(args.get("task_id") or "").strip()
            if not run_id or not task_id:
                return ("run_id and task_id are required", True)
            try:
                run = await self._orca_dag_executor.retry_task(run_id, task_id)
            except Exception as exc:  # noqa: BLE001
                return (str(exc), True)
            return (json.dumps(run.to_snapshot(), ensure_ascii=False), False)

        return (f"unknown tool: {tool_name}", True)
