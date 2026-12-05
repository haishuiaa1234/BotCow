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
        self.replies: dict[str, str] = {}
        self._seq = 0
        self.on_turn_start: Any = None

    def set_online(self, node_id: str, **info: Any) -> None:
        self.online[node_id] = dict(info)

    def is_online(self, node_id: str) -> bool:
        return node_id in self.online

    def link_info(self, node_id: str) -> dict[str, Any] | None:
        return self.online.get(node_id)

    def listen(self, node_id: str, thread_id: str, fn: Any) -> Any:
        key = (node_id, thread_id)
        self._listeners.setdefault(key, []).append(fn)

        def _stop() -> None:
            if key in self._listeners and fn in self._listeners[key]:
                self._listeners[key].remove(fn)

        return _stop

    async def call(self, node_id: str, method: str, params: dict[str, Any]) -> dict[str, Any]:
        self.calls.append((node_id, method, dict(params)))
        if method == "thread/start":
            self._seq += 1
            return {"thread": {"id": f"thr-{node_id}-{self._seq}"}}
        if method == "thread/resume":
            return {"thread": {"id": params["threadId"]}}
        if method == "turn/start":
            tid = str(params["threadId"])
            if self.on_turn_start is not None:
                await self.on_turn_start(node_id, tid, params)
            reply_text = self.replies.get(node_id, f"reply from {node_id}")

            async def _emit() -> None:
                await asyncio.sleep(0)
                for fn in list(self._listeners.get((node_id, tid), [])):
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
