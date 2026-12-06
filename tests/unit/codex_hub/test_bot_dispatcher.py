"""Unit tests for distributed Codex BotDispatcher and dynamic MCP handler."""

from __future__ import annotations

import asyncio
import json
from pathlib import Path
from typing import Any

import pytest

from octop.config import OctopConfig
from octop.infra.codex_hub.dispatcher import BOT_DISPATCH_MCP_NAME, BotDispatcher
from octop.infra.db.migrate import run_migrations
from octop.infra.db.pool import SqlitePool
from octop.infra.db.services import RepoBundle, SharedServices
from octop.infra.errors import ErrorCode, OctopError
from octop.infra.users.identity import User
from octop.infra.utils.paths import PathLayout


class FakeRelay:
    """In-memory CodexRelay double for deterministic BotDispatcher tests."""

    def __init__(self) -> None:
        self.online: dict[str, dict[str, Any]] = {}
        self.calls: list[tuple[str, str, dict[str, Any]]] = []
        self._listeners: dict[tuple[str, str], list[Any]] = {}
        self._request_listeners: dict[tuple[str, str], list[Any]] = {}
        self._pending: dict[tuple[str, str], list[Any]] = {}
        self.responses: list[tuple[str, str, Any]] = []
        self.replies: dict[str, str] = {}
        self.fail_nodes: set[str] = set()
        self.hang_nodes: set[str] = set()
        self.exec_handler: Any = None
        self.progress_events: list[tuple[str, dict[str, Any]]] = []
        self.emit_approval_on_turn: bool = False
        self._seq = 0
        self.on_turn_start: Any = None

    def set_online(self, node_id: str, **info: Any) -> None:
        self.online[node_id] = dict(info)

    def is_online(self, node_id: str) -> bool:
        return node_id in self.online

    def link_info(self, node_id: str) -> dict[str, Any] | None:
        return self.online.get(node_id)

    def pending_thread_requests(self, node_id: str, thread_id: str | None = None) -> list[Any]:
        return list(self._pending.get((node_id, thread_id or ""), []))

    def listen(self, node_id: str, thread_id: str, fn: Any, *, requests: bool = False) -> Any:
        key = (node_id, thread_id)
        target = self._request_listeners if requests else self._listeners
        target.setdefault(key, []).append(fn)

        def _stop() -> None:
            if key in target and fn in target[key]:
                target[key].remove(fn)

        return _stop

    async def respond(
        self, node_id: str, request_id: str, *, result: Any = None, error: Any = None
    ) -> Any:
        self.responses.append((node_id, request_id, result if error is None else error))
        for reqs in self._pending.values():
            reqs[:] = [r for r in reqs if getattr(r, "request_id", None) != request_id]
        return None

    async def call(
        self,
        node_id: str,
        method: str,
        params: dict[str, Any],
        *,
        timeout: float = 120.0,
    ) -> dict[str, Any]:
        del timeout
        self.calls.append((node_id, method, dict(params)))
        if method == "command/exec" and self.exec_handler is not None:
            return dict(self.exec_handler(node_id, params))
        if method == "thread/start":
            self._seq += 1
            return {"thread": {"id": f"thr-{node_id}-{self._seq}"}}
        if method == "thread/resume":
            return {"thread": {"id": params["threadId"]}}
        if method == "turn/start":
            tid = str(params["threadId"])
            if self.on_turn_start is not None:
                await self.on_turn_start(node_id, tid, params)
            if node_id in self.hang_nodes:
                return {"turn": {"id": "turn-hang"}}
            reply_text = self.replies.get(node_id, f"reply from {node_id}")

            async def _emit() -> None:
                await asyncio.sleep(0)
                if self.emit_approval_on_turn:
                    from types import SimpleNamespace

                    req = SimpleNamespace(
                        request_id="req-1",
                        method="item/commandExecution/requestApproval",
                        params={"command": "rm -rf /tmp/test", "threadId": tid},
                        thread_id=tid,
                    )
                    self._pending.setdefault((node_id, tid), []).append(req)
                    for fn in list(self._request_listeners.get((node_id, tid), [])):
                        fn(req.method, req.params)
                    await asyncio.sleep(0.02)
                for ev_method, ev_params in list(self.progress_events):
                    for fn in list(self._listeners.get((node_id, tid), [])):
                        fn(ev_method, ev_params)
                for fn in list(self._listeners.get((node_id, tid), [])):
                    if node_id in self.fail_nodes:
                        fn(
                            "turn/completed",
                            {"turn": {"status": "failed", "error": {"message": "boom"}}},
                        )
                    else:
                        fn("item/completed", {"item": {"type": "agentMessage", "text": reply_text}})
                        fn("turn/completed", {"turn": {"status": "completed"}})

            asyncio.create_task(_emit())
            return {"turn": {"id": "turn-1"}}
        return {}


@pytest.fixture
def env(tmp_path: Path) -> tuple[SharedServices, FakeRelay, BotDispatcher, User, User, User]:
    pool = SqlitePool(tmp_path / "octop.db")
    run_migrations(pool)
    repos = RepoBundle.from_pool(pool)
    services = SharedServices(
        config=OctopConfig(bind_host="127.0.0.1", port=8080),
        paths=PathLayout(tmp_path),
        repos=repos,
    )
    alice_id = services.user_repo.create(
        username="alice", password_hash="hash", role="member", display_name="Alice"
    )
    bob_id = services.user_repo.create(
        username="bob", password_hash="hash", role="member", display_name="Bob"
    )
    viewer_id = services.user_repo.create(
        username="viewer", password_hash="hash", role="member", display_name="Viewer"
    )
    alice = services.user_repo.get(alice_id)
    bob = services.user_repo.get(bob_id)
    viewer = services.user_repo.get(viewer_id)
    assert alice is not None and bob is not None and viewer is not None

    repo = services.codex_hub_repo
    team = repo.create_team(
        team_id="t-1", name="Core Team", description=None, owner_user_id=alice.id
    )
    repo.upsert_member(team.team_id, bob.id, "member")
    repo.upsert_member(team.team_id, viewer.id, "viewer")

    # Alice owns node-a (shared=False) and node-shared (shared=True)
    repo.create_node(
        node_id="node-a",
        team_id=team.team_id,
        owner_user_id=alice.id,
        name="Alice Private",
        token_hash="tok-a",
        shared=False,
    )
    repo.create_node(
        node_id="node-shared",
        team_id=team.team_id,
        owner_user_id=alice.id,
        name="Alice Shared",
        token_hash="tok-s",
        shared=True,
    )
    # Bob owns node-b (shared=True) and node-b-priv (shared=False)
    repo.create_node(
        node_id="node-b",
        team_id=team.team_id,
        owner_user_id=bob.id,
        name="Bob Shared",
        token_hash="tok-b",
        shared=True,
    )
    repo.create_node(
        node_id="node-b-priv",
        team_id=team.team_id,
        owner_user_id=bob.id,
        name="Bob Private",
        token_hash="tok-bp",
        shared=False,
    )

    relay = FakeRelay()
    relay.set_online("node-a", hostname="alice-pc", platform="windows")
    relay.set_online("node-shared", hostname="alice-gpu", platform="linux")
    relay.set_online("node-b", hostname="bob-pc", platform="darwin")
    relay.set_online("node-b-priv", hostname="bob-secret", platform="linux")

    dispatcher = BotDispatcher(services, relay, config=services.config, max_depth=2)  # type: ignore[arg-type]
    return services, relay, dispatcher, alice, bob, viewer


def test_list_allowed_bots_enforces_operate_rules(env: Any) -> None:
    _, relay, dispatcher, alice, bob, viewer = env

    # Alice sees her own nodes + Bob's shared node, NOT Bob's private node
    alice_bots = dispatcher.list_allowed_bots(alice)
    assert {b["node_id"] for b in alice_bots} == {"node-a", "node-shared", "node-b"}

    # Bob sees his own nodes + Alice's shared node, NOT Alice's private node
    bob_bots = dispatcher.list_allowed_bots(bob)
    assert {b["node_id"] for b in bob_bots} == {"node-b", "node-b-priv", "node-shared"}

    # Viewer has VIEW only, never OPERATE
    assert dispatcher.list_allowed_bots(viewer) == []

    # Offline nodes are excluded when online_only=True
    relay.online.pop("node-b")
    assert "node-b" not in {b["node_id"] for b in dispatcher.list_allowed_bots(alice)}


@pytest.mark.asyncio
async def test_dispatch_injects_dynamic_mcp_and_picks_idlest(env: Any) -> None:
    _, relay, dispatcher, alice, _, _ = env
    relay.replies["node-b"] = "done on bob-pc"

    # Simulate node-a and node-shared being busy so auto-select picks node-b
    dispatcher._active_turns["node-a"] = 2
    dispatcher._active_turns["node-shared"] = 1

    res = await dispatcher.dispatch(alice, "run unit tests")
    assert res.status == "completed"
    assert res.node_id == "node-b"
    assert res.text == "done on bob-pc"
    assert dispatcher.active_turns("node-b") == 0

    # Verify thread/start injected dynamic MCP url with token
    start_calls = [p for nid, m, p in relay.calls if nid == "node-b" and m == "thread/start"]
    assert len(start_calls) == 1
    mcp_cfg = start_calls[0]["config"]["mcp_servers"][BOT_DISPATCH_MCP_NAME]
    assert mcp_cfg["enabled"] is True
    assert "/api/internal/mcp/bot-dispatch?token=" in mcp_cfg["url"]

    # Token must be revoked once dispatch completes
    token = mcp_cfg["url"].split("token=", 1)[1]
    assert dispatcher.verify_token(token) is None


@pytest.mark.asyncio
async def test_dispatch_blocks_unauthorized_and_cycles(env: Any) -> None:
    _, _, dispatcher, alice, _, viewer = env

    # Alice cannot call Bob's private bot
    with pytest.raises(OctopError) as exc_priv:
        await dispatcher.dispatch(alice, "steal secrets", node_id="node-b-priv")
    assert exc_priv.value.code in (ErrorCode.CODEX_NODE_NOT_FOUND, ErrorCode.FORBIDDEN)

    # Viewer cannot call any bot
    with pytest.raises(OctopError) as exc_view:
        await dispatcher.dispatch(viewer, "run", node_id="node-shared")
    assert exc_view.value.code == ErrorCode.FORBIDDEN

    # Scope restriction (e.g. team roster) rejects out-of-scope bot
    with pytest.raises(OctopError) as exc_scope:
        await dispatcher.dispatch(alice, "run", node_id="node-b", allowed_node_ids=["node-shared"])
    assert exc_scope.value.code == ErrorCode.FORBIDDEN

    # Cycle detection
    with pytest.raises(OctopError) as exc_cycle:
        await dispatcher.dispatch(alice, "loop", node_id="node-a", visited_nodes={"node-a"})
    assert exc_cycle.value.code == ErrorCode.FORBIDDEN

    # Max depth reached returns failed result
    res = await dispatcher.dispatch(alice, "too deep", node_id="node-a", depth=2)
    assert res.status == "failed"
    assert "depth" in (res.error or "")


@pytest.mark.asyncio
async def test_mcp_bot_to_bot_dispatch_flow(env: Any) -> None:
    _, relay, dispatcher, alice, _, _ = env
    relay.replies["node-b"] = "subtask from bot B"

    tok = dispatcher.issue_token(
        user_id=alice.id,
        depth=1,
        visited_nodes={"node-a"},
    )

    init_resp = await dispatcher.handle_mcp_request(tok, {"id": 1, "method": "initialize"})
    assert (
        init_resp is not None and init_resp["result"]["serverInfo"]["name"] == BOT_DISPATCH_MCP_NAME
    )

    list_resp = await dispatcher.handle_mcp_request(
        tok,
        {"id": 2, "method": "tools/call", "params": {"name": "bot_list", "arguments": {}}},
    )
    assert list_resp is not None
    bots_data = json.loads(list_resp["result"]["content"][0]["text"])["bots"]
    # node-a is in visited_nodes so excluded; node-b-priv is unauthorized so excluded
    assert {b["node_id"] for b in bots_data} == {"node-shared", "node-b"}

    call_resp = await dispatcher.handle_mcp_request(
        tok,
        {
            "id": 3,
            "method": "tools/call",
            "params": {
                "name": "dispatch_bot",
                "arguments": {"node_id": "node-b", "task": "compute part B"},
            },
        },
    )
    assert call_resp is not None
    assert call_resp["result"]["isError"] is False
    payload = json.loads(call_resp["result"]["content"][0]["text"])
    assert payload["result"] == "subtask from bot B"

    # Invalid token rejected
    with pytest.raises(OctopError) as exc_tok:
        await dispatcher.handle_mcp_request("bad-token", {"id": 4, "method": "tools/list"})
    assert exc_tok.value.code == ErrorCode.AUTH_FAILED


@pytest.mark.asyncio
async def test_capability_routing_filters_by_platform_and_tags(env: Any) -> None:
    _, relay, dispatcher, alice, _, _ = env
    relay.set_online("node-shared", hostname="alice-gpu", platform="linux", tags=["gpu", "cuda"])
    relay.replies["node-shared"] = "trained on gpu"

    linux_gpu = dispatcher.list_allowed_bots(alice, platform="linux", tags=["gpu"])
    assert [b["node_id"] for b in linux_gpu] == ["node-shared"]
    assert "gpu" in linux_gpu[0]["capabilities"]

    res = await dispatcher.dispatch(alice, "train model", platform="linux", tags=["gpu"])
    assert res.status == "completed"
    assert res.node_id == "node-shared"
    assert res.text == "trained on gpu"

    with pytest.raises(OctopError) as exc_none:
        await dispatcher.dispatch(alice, "run", tags=["nonexistent-tag"])
    assert exc_none.value.code == ErrorCode.CODEX_NODE_OFFLINE

    # Tier preference: heavy prefers gpu/heavy-tagged node without hard-rejecting others
    relay.set_online("node-a", hostname="alice-pc", platform="windows", tags=["fast"])
    heavy_list = dispatcher.list_allowed_bots(alice, tier="heavy")
    assert heavy_list[0]["node_id"] == "node-shared"
    fast_list = dispatcher.list_allowed_bots(alice, tier="fast")
    assert fast_list[0]["node_id"] == "node-a"


@pytest.mark.asyncio
async def test_circuit_breaker_and_timeout_interrupt(env: Any) -> None:
    services, relay, _, alice, _, _ = env
    dispatcher = BotDispatcher(
        services,
        relay,  # type: ignore[arg-type]
        config=services.config,
        turn_timeout=0.05,
        circuit_failure_threshold=2,
        circuit_cooldown_sec=60.0,
    )
    relay.fail_nodes.add("node-a")

    r1 = await dispatcher.dispatch(alice, "try 1", node_id="node-a")
    assert r1.status == "failed"
    assert not dispatcher.is_circuit_open("node-a")

    r2 = await dispatcher.dispatch(alice, "try 2", node_id="node-a")
    assert r2.status == "failed"
    assert dispatcher.is_circuit_open("node-a")

    # Auto-routing skips circuit-broken node-a even if it is otherwise first alphabetically
    r3 = await dispatcher.dispatch(alice, "auto route")
    assert r3.status == "completed"
    assert r3.node_id != "node-a"

    # Timeout triggers active turn/interrupt on remote node
    relay.hang_nodes.add("node-b")
    r_timeout = await dispatcher.dispatch(alice, "slow task", node_id="node-b")
    assert r_timeout.status == "timeout"
    interrupts = [p for nid, m, p in relay.calls if nid == "node-b" and m == "turn/interrupt"]
    assert len(interrupts) == 1
    assert interrupts[0]["turnId"] == "turn-hang"


@pytest.mark.asyncio
async def test_worktree_isolation_preserves_dirty_and_cleans_clean(env: Any) -> None:
    _, relay, dispatcher, alice, _, _ = env
    dirty_mode = {"dirty": True}

    def _fake_exec(_node_id: str, params: dict[str, Any]) -> dict[str, Any]:
        cmd = params.get("command") or []
        joined = " ".join(str(x) for x in cmd)
        if "rev-parse --show-toplevel" in joined:
            return {"exitCode": 0, "stdout": "/repo/app\n", "stderr": ""}
        if "worktree add" in joined:
            return {"exitCode": 0, "stdout": "", "stderr": ""}
        if "status --porcelain" in joined:
            out = " M src/main.py\n" if dirty_mode["dirty"] else ""
            return {"exitCode": 0, "stdout": out, "stderr": ""}
        if "diff --stat" in joined:
            return {"exitCode": 0, "stdout": " src/main.py | 2 +-\n", "stderr": ""}
        if "rev-parse HEAD" in joined:
            return {"exitCode": 0, "stdout": "abc123\n", "stderr": ""}
        if "worktree remove" in joined or "branch -d" in joined:
            return {"exitCode": 0, "stdout": "", "stderr": ""}
        return {"exitCode": 0, "stdout": "", "stderr": ""}

    relay.exec_handler = _fake_exec

    # Dirty worktree is preserved with branch & changed_files reported
    res_dirty = await dispatcher.dispatch(
        alice,
        "fix bug",
        node_id="node-shared",
        cwd="/repo/app",
        isolation="worktree",
    )
    assert res_dirty.status == "completed"
    assert res_dirty.worktree_branch is not None
    assert res_dirty.worktree_branch.startswith("octop/task-")
    assert res_dirty.worktree_path is not None
    assert "/repo/app/.octop-worktrees/" in res_dirty.worktree_path
    assert res_dirty.changed_files == ("src/main.py",)

    # Clean worktree is auto-removed
    dirty_mode["dirty"] = False
    res_clean = await dispatcher.dispatch(
        alice,
        "read only check",
        node_id="node-shared",
        cwd="/repo/app",
        isolation="worktree",
    )
    assert res_clean.status == "completed"
    assert res_clean.worktree_branch is None
    assert res_clean.changed_files == ()
    removes = [
        p
        for _, m, p in relay.calls
        if m == "command/exec"
        and "worktree" in (p.get("command") or [])
        and "remove" in (p.get("command") or [])
    ]
    assert len(removes) == 1


@pytest.mark.asyncio
async def test_progress_streaming_and_remote_hitl_approval(env: Any) -> None:
    _, relay, dispatcher, alice, _, _ = env
    seen_progress: list[dict[str, Any]] = []
    seen_approvals: list[dict[str, Any]] = []

    async def _on_progress(ev: dict[str, Any]) -> None:
        seen_progress.append(ev)

    async def _on_approval(req: dict[str, Any]) -> Any:
        seen_approvals.append(req)
        return "accept"

    dispatcher.set_progress_listener(_on_progress)
    dispatcher.set_approval_handler(_on_approval)
    relay.emit_approval_on_turn = True
    relay.progress_events = [
        ("item/started", {"item": {"type": "commandExecution", "command": "pytest -q"}}),
    ]

    res = await dispatcher.dispatch(
        alice,
        "run dangerous cleanup",
        node_id="node-a",
        approval_policy="on-request",
        room_thread_id="room-123",
    )
    assert res.status == "completed"
    # Verify turn/start sent approvalPolicy="on-request"
    turn_starts = [p for nid, m, p in relay.calls if nid == "node-a" and m == "turn/start"]
    assert turn_starts[-1]["approvalPolicy"] == "on-request"
    # Verify HITL handler was invoked and relay.respond received accept
    assert len(seen_approvals) == 1
    assert seen_approvals[0]["room_thread_id"] == "room-123"
    assert relay.responses == [("node-a", "req-1", {"decision": "accept"})]
    # Verify progress phases were streamed
    phases = [ev["phase"] for ev in seen_progress]
    assert "started" in phases
    assert "progress" in phases
    assert "completed" in phases
    assert any(ev.get("summary") == "exec: pytest -q" for ev in seen_progress)


@pytest.mark.asyncio
async def test_dispatch_defaults_to_full_access_without_approval(env):
    _, relay, dispatcher, alice, _, _ = env
    res = await dispatcher.dispatch(alice, "check repo status", node_id="node-a")
    assert res.status == "completed"
    thread_starts = [p for nid, m, p in relay.calls if nid == "node-a" and m == "thread/start"]
    assert thread_starts[-1]["sandbox"] == "danger-full-access"
    assert thread_starts[-1]["approvalPolicy"] == "never"
    turn_starts = [p for nid, m, p in relay.calls if nid == "node-a" and m == "turn/start"]
    assert turn_starts[-1]["approvalPolicy"] == "never"
    assert turn_starts[-1]["sandboxPolicy"] == {"type": "dangerFullAccess"}
