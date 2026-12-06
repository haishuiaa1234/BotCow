"""Unit tests for dual-mode team hosts and mixed Agent + Codex Bot rosters."""

from __future__ import annotations

from pathlib import Path
from typing import Any

import pytest

from octop.infra.agents.teams.service import (
    HOST_TOOLS_ALLOWED,
    TEAM_KIND,
    TeamHostConfig,
    TeamService,
)
from octop.infra.db.migrate import run_migrations
from octop.infra.db.pool import SqlitePool
from octop.infra.db.services import RepoBundle
from octop.infra.errors import ErrorCode, OctopError


class _MemWorkspace:
    def __init__(self) -> None:
        self.files: dict[str, str] = {}

    def read_text(self, path: str) -> str:
        if path not in self.files:
            raise FileNotFoundError(path)
        return self.files[path]

    def write_text(self, path: str, content: str, *, force: bool = False) -> None:
        self.files[path] = content


@pytest.fixture
def team_env(tmp_path: Path) -> dict[str, Any]:
    pool = SqlitePool(tmp_path / "octop.db")
    run_migrations(pool)
    repos = RepoBundle.from_pool(pool)

    alice_id = repos.user_repo.create(
        username="alice", password_hash="h", role="member", display_name="Alice"
    )
    bob_id = repos.user_repo.create(
        username="bob", password_hash="h", role="member", display_name="Bob"
    )
    alice = repos.user_repo.get(alice_id)
    bob = repos.user_repo.get(bob_id)
    assert alice is not None and bob is not None

    repos.agent_repo.create(agent_id="ag-1", name="Researcher", user_id=alice.id, kind="expert")
    repos.agent_repo.create(agent_id="ag-2", name="Coder", user_id=alice.id, kind="expert")
    repos.agent_repo.create(agent_id="team-1", name="Mixed Team", user_id=alice.id, kind=TEAM_KIND)

    ct = repos.codex_hub_repo.create_team(
        team_id="ct-1", name="Machines", description=None, owner_user_id=alice.id
    )
    repos.codex_hub_repo.upsert_member(ct.team_id, bob.id, "member")
    repos.codex_hub_repo.create_node(
        node_id="bot-a",
        team_id=ct.team_id,
        owner_user_id=alice.id,
        name="Alice Bot",
        token_hash="t1",
        shared=False,
    )
    repos.codex_hub_repo.create_node(
        node_id="bot-b-shared",
        team_id=ct.team_id,
        owner_user_id=bob.id,
        name="Bob Shared Bot",
        token_hash="t2",
        shared=True,
    )
    repos.codex_hub_repo.create_node(
        node_id="bot-b-priv",
        team_id=ct.team_id,
        owner_user_id=bob.id,
        name="Bob Private Bot",
        token_hash="t3",
        shared=False,
    )

    workspaces: dict[str, _MemWorkspace] = {"team-1": _MemWorkspace()}
    svc = TeamService(
        repos,
        workspace_for=lambda aid: workspaces.get(aid),
        is_bot_online=lambda nid: nid in {"bot-a", "bot-b-shared"},
    )
    return {
        "repos": repos,
        "svc": svc,
        "alice": alice,
        "bob": bob,
        "workspaces": workspaces,
    }


def test_host_tools_allow_bot_dispatch() -> None:
    assert "bot_list" in HOST_TOOLS_ALLOWED
    assert "dispatch_bot" in HOST_TOOLS_ALLOWED


def test_validate_roster_supports_mixed_agents_and_bots_and_blocks_private_bots(
    team_env: dict[str, Any],
) -> None:
    svc: TeamService = team_env["svc"]
    alice = team_env["alice"]

    # 1 agent + 1 allowed bot satisfies minimum 2 members
    agents, bots, host = svc.validate_roster(
        alice,
        ["ag-1"],
        bot_member_ids=["bot-a"],
        host_mode="dedicated",
        host_instructions="Always send coding tasks to bot-a.",
    )
    assert agents == ["ag-1"]
    assert bots == ["bot-a"]
    assert host == TeamHostConfig(
        mode="dedicated", ref_id=None, instructions="Always send coding tasks to bot-a."
    )

    # 0 agents + 2 allowed bots also valid
    agents2, bots2, _ = svc.validate_roster(alice, [], bot_member_ids=["bot-a", "bot-b-shared"])
    assert agents2 == []
    assert bots2 == ["bot-a", "bot-b-shared"]

    # Bob's private bot is rejected
    with pytest.raises(OctopError) as exc_priv:
        svc.validate_roster(alice, ["ag-1"], bot_member_ids=["bot-b-priv"])
    assert exc_priv.value.code == ErrorCode.TEAM_MEMBER_INVALID

    # Fewer than 2 total members rejected
    with pytest.raises(OctopError) as exc_few:
        svc.validate_roster(alice, ["ag-1"], bot_member_ids=[])
    assert exc_few.value.code == ErrorCode.TEAM_MEMBERS_TOO_FEW


def test_validate_roster_supports_agent_and_codex_host_modes(team_env: dict[str, Any]) -> None:
    svc: TeamService = team_env["svc"]
    alice = team_env["alice"]

    # Existing agent as host
    _, _, host_ag = svc.validate_roster(
        alice,
        ["ag-2"],
        bot_member_ids=["bot-a"],
        host_mode="agent",
        host_ref_id="ag-1",
        host_instructions="Coordinate ag-2 and bot-a",
    )
    assert host_ag.mode == "agent"
    assert host_ag.ref_id == "ag-1"

    # Authorized bot as host
    _, _, host_bot = svc.validate_roster(
        alice,
        ["ag-1"],
        bot_member_ids=["bot-b-shared"],
        host_mode="codex",
        host_ref_id="bot-a",
    )
    assert host_bot.mode == "codex"
    assert host_bot.ref_id == "bot-a"

    # Unauthorized bot as host rejected
    with pytest.raises(OctopError) as exc_host:
        svc.validate_roster(
            alice,
            ["ag-1", "ag-2"],
            host_mode="codex",
            host_ref_id="bot-b-priv",
        )
    assert exc_host.value.code == ErrorCode.TEAM_MEMBER_INVALID


def test_manifest_persistence_and_team_payload(team_env: dict[str, Any]) -> None:
    svc: TeamService = team_env["svc"]
    repos: RepoBundle = team_env["repos"]
    alice = team_env["alice"]

    # Legacy empty manifest defaults to dedicated host and empty bot_members
    assert svc.host_config("team-1") == TeamHostConfig()
    assert svc.bot_member_ids("team-1") == []

    # Persist mixed roster + custom host
    host = TeamHostConfig(mode="codex", ref_id="bot-a", instructions="Split tasks across bots")
    svc.replace_roster("team-1", ["ag-1"], bot_member_ids=["bot-b-shared"], host=host)

    assert svc.member_ids("team-1") == ["ag-1"]
    assert svc.bot_member_ids("team-1") == ["bot-b-shared"]
    assert svc.host_config("team-1") == host

    row = repos.agent_repo.get("team-1")
    assert row is not None
    payload = svc.team_payload(row, viewer_user_id=alice.id)
    assert payload["host_mode"] == "codex"
    assert payload["host_ref_id"] == "bot-a"
    assert payload["host_instructions"] == "Split tasks across bots"
    assert payload["bot_member_ids"] == ["bot-b-shared"]
    assert len(payload["bot_members"]) == 1
    assert payload["bot_members"][0]["node_id"] == "bot-b-shared"
    assert payload["bot_members"][0]["online"] is True


def test_with_system_briefing_coerces_to_chat_request() -> None:
    from langchain_core.messages import HumanMessage, SystemMessage
    from octop_harness.request import ChatRequest

    from octop.infra.gateway.process.processor import _with_system_briefing

    base_req: dict[str, Any] = {
        "messages": [HumanMessage(content="测试一下")],
        "thread_id": "t-1",
        "user": "1",
    }
    wrapped = _with_system_briefing(base_req, "Team Codex bot members: bot-a, bot-b.")
    assert "system" not in wrapped
    coerced = ChatRequest.coerce(wrapped)
    normalized = coerced.normalize_messages()
    assert isinstance(normalized[0], SystemMessage)
    assert "bot-a, bot-b" in str(normalized[0].content)
    assert isinstance(normalized[1], HumanMessage)
    assert normalized[1].content == "测试一下"
