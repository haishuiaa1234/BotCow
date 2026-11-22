from __future__ import annotations

import asyncio
from typing import Any

import httpx
import pytest

from octop.infra import published_tools, task_center
from octop.infra.server import OctopServer
from tests.support.auth import create_user, resolve_user_id

ROOT = "/api/task-center"
Env = tuple[httpx.AsyncClient, OctopServer, dict[str, str]]


@pytest.mark.asyncio
async def test_business_dispatch_and_history(
    env_with_agent: tuple[httpx.AsyncClient, OctopServer, dict[str, str], str],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client, server, auth, agent = env_with_agent
    assert server.services and server.app_runtime
    owner = await resolve_user_id(client, auth, "admin")
    server.services.repos.published_tool_repo.create("checker", owner, "Checker", "", b"script")
    team = (await client.post("/api/codex/teams", headers=auth, json={"name": "Ops"})).json()
    node = (
        await client.post(
            f"/api/codex/teams/{team['team_id']}/nodes", headers=auth, json={"name": "Build host"}
        )
    ).json()["node"]["node_id"]

    calls: list[str] = []

    async def chunks(msg: Any) -> Any:
        calls.append(msg.content[0].text)
        yield {"type": "token", "content": "agent result"}

    monkeypatch.setattr(server.app_runtime.gateway.processor, "iter_turn_chunks", chunks)

    async def rpc(node_id: str, method: str, params: dict[str, Any]) -> dict[str, Any]:
        assert node_id == node
        if method == "thread/start":
            return {"thread": {"id": "fresh"}}
        assert method == "turn/start"
        calls.append(params["input"][0]["text"])
        for listener in server.codex_relay._listeners[(node_id, "fresh")]:
            listener("item/completed", {"item": {"type": "agentMessage", "text": "codex result"}})
            listener("turn/completed", {"turn": {"status": "completed"}})
        return {"turn": {"id": "turn"}}

    monkeypatch.setattr(server.codex_relay, "call", rpc)

    def invoke(_script: bytes, data: bytes, _name: str) -> str:
        calls.append(data.decode())
        return "checked"

    monkeypatch.setattr(published_tools, "run_script", invoke)
    definition = {
        "name": "Review",
        "steps": [
            {"name": kind, "kind": kind, "target_id": target, "template": "{{previous}}"}
            for kind, target in [("agent", agent), ("codex", node), ("tool", "checker")]
        ],
    }
    saved = await client.post(ROOT + "/workflows", headers=auth, json=definition)
    assert saved.status_code == 201, saved.text
    flow = saved.json()["workflow_id"]
    body = {"workflow_id": flow, "business_id": "order-1", "input": "initial"}
    # Both deliveries race the same unique business number.
    first, second = await asyncio.gather(
        *(client.post(ROOT + "/runs", headers=auth, json=body) for _ in range(2))
    )
    assert first.status_code == second.status_code == 202, first.text
    assert first.json() == second.json()
    run = ROOT + "/runs/" + first.json()["run_id"]
    detail = (await client.get(run, headers=auth)).json()
    assert detail["status"] == "completed", detail
    assert calls == ["initial", "agent result", "codex result"]
    assert detail["steps"][-1]["result"] == "checked"
    assert (await client.get(ROOT + "/runs", headers=auth)).json()["total"] == 1
    assert (
        await client.post(ROOT + "/runs", headers=auth, json={**body, "input": "changed"})
    ).status_code == 409
    assert (
        await client.put(
            ROOT + "/workflows/" + flow, headers=auth, json={**definition, "name": "Revised"}
        )
    ).status_code == 200
    assert (await client.get(run, headers=auth)).json()["name"] == "Review"
    other = await create_user(client, auth, username="reader", permissions=["task_center"])
    assert (await client.get(run, headers=other)).status_code == 404
    assert (await client.post(ROOT + "/runs", headers=other, json=body)).status_code == 404
    assert (await client.get(ROOT + "/workflows", headers=other)).json() == []
    assert (
        await client.post(ROOT + "/workflows", headers=other, json=definition)
    ).status_code == 404
    denied = await create_user(client, auth, username="denied", permissions=[])
    assert (await client.get(ROOT + "/runs", headers=denied)).status_code == 403


@pytest.mark.asyncio
async def test_failed_step_stops_successors_and_restart_is_visible(
    env: Env, monkeypatch: pytest.MonkeyPatch
) -> None:
    client, server, auth = env
    assert server.services and server.user_manager
    user = server.user_manager.get("admin")
    assert user
    server.services.repos.published_tool_repo.create("checker", user.id, "Checker", "", b"script")
    step = {"kind": "tool", "name": "Check", "target_id": "checker", "template": "{{input}}"}
    flow = (
        await client.post(
            ROOT + "/workflows", headers=auth, json={"name": "Check twice", "steps": [step, step]}
        )
    ).json()["workflow_id"]

    def fail(*args: Any) -> None:
        raise task_center.OctopError.localized(task_center.ErrorCode.TOOL_RUN_FAILED)

    monkeypatch.setattr(published_tools, "run_script", fail)
    response = await client.post(ROOT + "/runs", headers=auth, json={"workflow_id": flow})
    detail = (await client.get(ROOT + "/runs/" + response.json()["run_id"], headers=auth)).json()
    assert detail["status"] == "failed"
    assert [s["status"] for s in detail["steps"]] == ["failed", "skipped"]
    assert detail["steps"][0]["error"]
    center = task_center.TaskCenter(server)
    key, _ = center.prepare(user, task_center.Dispatch(workflow_id=flow))
    monkeypatch.setattr(server, "instance_id", "after-restart")
    assert center.run(user, key).status == "interrupted"
    assert all(s.status == "skipped" for s in center.run(user, key).steps)
