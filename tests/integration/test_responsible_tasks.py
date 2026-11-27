from __future__ import annotations

import asyncio
from typing import Any

import httpx
import pytest

from octop.infra.codex_hub.expert_questions import _run_owner
from octop.infra.openim.bots import bot_user_id
from octop.infra.server import OctopServer
from tests.integration.test_im_api import _enable
from tests.support.auth import create_user, resolve_user_id

ROOT = "/api/task-center"


async def _node(client: httpx.AsyncClient, auth: dict[str, str]) -> str:
    team = (await client.post("/api/codex/teams", headers=auth, json={"name": "Ops"})).json()
    created = await client.post(
        f"/api/codex/teams/{team['team_id']}/nodes", headers=auth, json={"name": "Build host"}
    )
    return str(created.json()["node"]["node_id"])


def _card(
    server: OctopServer, asker: int, node: str, card: str, name: str, question: str
) -> tuple[int, str]:
    assert server.services
    repo = server.services.codex_hub_repo
    scope = (asker, node, "thread-1")
    [(pk, _)] = repo.reserve_expert_turns(
        scope, question, "", [(card, name, 0)], 0, question, _run_owner, 100
    )
    repo.finish_expert_turn(pk, "completed", f"answer to {question}", None)
    return pk, f"w{pk}"


@pytest.mark.asyncio
async def test_responsible_person_sees_and_assigns(
    env_with_agent: tuple[httpx.AsyncClient, OctopServer, dict[str, str], str],
) -> None:
    client, server, auth, agent = env_with_agent
    admin = await resolve_user_id(client, auth, "admin")
    bob_auth = await create_user(client, auth, username="bob", permissions=["task_center"])
    bob = await resolve_user_id(client, auth, "bob")
    node = await _node(client, auth)
    _, agent_task = _card(server, admin, node, agent, "Agent", "agent question")
    _, node_task = _card(server, admin, node, bot_user_id("codex", node), "Build host", "build?")

    url = f"{ROOT}/responsible/agent/{agent}"
    default = (await client.get(url, headers=auth)).json()
    assert default["user_id"] == admin and default["assigned"] is False
    ids = {
        t["task_id"] for t in (await client.get(ROOT + "/assigned", headers=auth)).json()["items"]
    }
    assert ids == {agent_task, node_task}

    # Only the agent owner (or an admin) may hand it over.
    denied = await client.put(url, headers=bob_auth, json={"user_id": bob})
    assert denied.status_code == 403
    assigned = await client.put(url, headers=auth, json={"user_id": bob})
    assert assigned.status_code == 200, assigned.text
    assert assigned.json() == {"user_id": bob, "name": "bob", "assigned": True}

    mine = (await client.get(ROOT + "/assigned", headers=bob_auth)).json()
    assert [(t["task_id"], t["target_kind"], t["asker_name"]) for t in mine["items"]] == [
        (agent_task, "agent", "admin")
    ]
    assert mine["items"][0]["source_restricted"] is True
    assert mine["items"][0]["question"] == ""
    detail = (await client.get(f"{ROOT}/assigned/{agent_task}", headers=bob_auth)).json()
    assert detail["error"]["code"] == "FORBIDDEN"
    others = (await client.get(ROOT + "/assigned", headers=auth)).json()["items"]
    assert [t["task_id"] for t in others] == [node_task]
    hidden = await client.get(f"{ROOT}/assigned/{node_task}", headers=bob_auth)
    assert hidden.status_code == 404


@pytest.mark.asyncio
async def test_responsible_reply_continues_askers_card(
    env_with_agent: tuple[httpx.AsyncClient, OctopServer, dict[str, str], str],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client, server, auth, agent = env_with_agent
    assert server.services and server.app_runtime
    _enable(server)
    await create_user(client, auth, username="carol", permissions=["task_center"])
    carol = await resolve_user_id(client, auth, "carol")
    node = await _node(client, auth)
    _, task = _card(server, carol, node, agent, "Agent", "first")
    prompts: list[str] = []

    async def chunks(msg: Any) -> Any:
        prompts.append(msg.content[0].text)
        yield {"type": "token", "content": "second answer"}

    monkeypatch.setattr(server.app_runtime.gateway.processor, "iter_turn_chunks", chunks)
    sent = await client.post(f"{ROOT}/assigned/{task}/reply", headers=auth, json={"text": "more"})
    assert sent.status_code == 202, sent.text

    scope = (carol, node, "thread-1")
    for _ in range(100):
        turns = server.services.codex_hub_repo.expert_turns(scope)
        if turns[-1]["status"] != "running":
            break
        await asyncio.sleep(0.05)
    assert [(t["question"], t["answer"], t["author_name"]) for t in turns] == [
        ("first", "answer to first", None),
        ("more", "second answer", "admin"),
    ]
    assert prompts and "more" in prompts[0]
    detail = (await client.get(f"{ROOT}/assigned/{task}", headers=auth)).json()
    assert [h["author_name"] for h in detail["history"]] == ["carol", "admin"]


@pytest.mark.asyncio
async def test_machine_tasks_include_others_responsibility(
    env_with_agent: tuple[httpx.AsyncClient, OctopServer, dict[str, str], str],
) -> None:
    client, server, auth, agent = env_with_agent
    admin = await resolve_user_id(client, auth, "admin")
    bob_auth = await create_user(client, auth, username="bob", permissions=["task_center"])
    bob = await resolve_user_id(client, auth, "bob")
    node = await _node(client, auth)
    other = await _node(client, auth)
    _, agent_task = _card(server, admin, node, agent, "Agent", "agent question")
    _, node_task = _card(server, admin, node, bot_user_id("codex", node), "Build host", "build?")
    _card(server, admin, other, agent, "Agent", "elsewhere")
    assigned = await client.put(
        f"{ROOT}/responsible/agent/{agent}", headers=auth, json={"user_id": bob}
    )
    assert assigned.status_code == 200, assigned.text

    page = (await client.get(f"{ROOT}/nodes/{node}/tasks", headers=auth)).json()
    assert page["total"] == 2
    assert {(t["task_id"], t["target_kind"]) for t in page["items"]} == {
        (agent_task, "agent"),
        (node_task, "codex"),
    }
    detail = (await client.get(f"{ROOT}/nodes/{node}/tasks/{agent_task}", headers=auth)).json()
    assert [h["answer"] for h in detail["history"]] == ["answer to agent question"]
    # A task from another machine is not readable through this one.
    wrong = await client.get(f"{ROOT}/nodes/{other}/tasks/{agent_task}", headers=auth)
    assert wrong.status_code == 404
    # Without access to the machine there is nothing to list.
    denied = await client.get(f"{ROOT}/nodes/{node}/tasks", headers=bob_auth)
    assert denied.status_code == 200
    assert denied.json()["items"] == []
