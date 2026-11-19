from __future__ import annotations

from io import BytesIO
from pathlib import Path
from zipfile import ZipFile

import httpx
import pytest

from octop.api.routers import published_tools as tool_routes
from octop.infra import published_tools
from octop.infra.server import OctopServer
from tests.support.app import octop_client, write_octop_config
from tests.support.auth import bearer, create_user, resolve_user_id

Env = tuple[httpx.AsyncClient, OctopServer, dict[str, str]]
TOOLS = "/api/published-tools"
EXECUTORS = "/api/tool-executors"


def _package(expected: str = '{"issues": []}') -> dict[str, tuple[str, bytes]]:
    content = BytesIO()
    with ZipFile(content, "w") as archive:
        archive.writestr("tool.py", "print('{\"issues\": []}')")
        archive.writestr("sample.xlsx", b"sample workbook")
        archive.writestr("expected.json", expected)
    return {"package": ("tool.zip", content.getvalue())}


@pytest.mark.asyncio
async def test_publish_share_run_and_revoke_tool(env: Env, monkeypatch: pytest.MonkeyPatch) -> None:
    client, _server, admin = env
    author = await create_user(client, admin, username="publisher", permissions=["tool_publish"])
    colleague = await create_user(client, admin, username="colleague", permissions=["tool_center"])
    outsider = await create_user(client, admin, username="outsider", permissions=[])
    reader_id = await resolve_user_id(client, admin, "colleague")

    def fake_run(script: bytes, data: bytes) -> dict[str, list[object]]:
        assert b"issues" in script
        assert data in {b"sample workbook", b"uploaded workbook"}
        return {"issues": []}

    monkeypatch.setattr(published_tools, "run_script", fake_run)
    monkeypatch.setattr(tool_routes, "run_script", fake_run)
    title = {"name": "Weekly report validation"}
    workbook = {"file": ("weekly.xlsx", b"uploaded workbook")}

    denied = await client.post(TOOLS, headers=colleague, data=title, files=_package())
    assert denied.status_code == 403
    invalid = await client.post(
        TOOLS, headers=author, data=title, files=_package('{"issues": [1]}')
    )
    assert invalid.status_code == 422
    assert (await client.get(TOOLS, headers=author)).json() == []

    created = await client.post(TOOLS, headers=author, data=title, files=_package())
    assert created.status_code == 201, created.text
    tool_id = created.json()["tool_id"]
    path = f"{TOOLS}/{tool_id}"
    external = f"/api/v1/tool-api/{tool_id}/run"
    assert (await client.get(TOOLS, headers=outsider)).status_code == 403
    assert (await client.post(f"{path}/run", headers=colleague, files=workbook)).status_code == 404
    assert (await client.post(external, headers=author, files=workbook)).status_code == 401

    settings = {
        **title,
        "description": "check owners",
        "shared_user_ids": [reader_id],
        "enabled": True,
    }
    assert (await client.put(path, headers=author, json=settings)).status_code == 200
    assert (await client.get(TOOLS, headers=colleague)).json()[0]["tool_id"] == tool_id
    shared_run = await client.post(f"{path}/run", headers=colleague, files=workbook)
    assert shared_run.status_code == 200, shared_run.text
    assert shared_run.json() == {"version": 1, "result": {"issues": []}}
    assert (await client.post(f"{path}/token", headers=colleague)).status_code == 403

    issued = await client.post(f"{path}/token", headers=author)
    assert issued.status_code == 200, issued.text
    assert issued.headers["cache-control"] == "no-store"
    integration = bearer(issued.json()["token"])
    updated = await client.put(f"{path}/package", headers=author, files=_package())
    assert updated.status_code == 200, updated.text
    run = await client.post(external, headers=integration, files=workbook)
    assert run.status_code == 200, run.text
    assert run.json() == {"version": 2, "result": {"issues": []}}
    assert (await client.delete(f"{path}/token", headers=author)).status_code == 204
    assert (await client.post(external, headers=integration, files=workbook)).status_code == 401


@pytest.mark.asyncio
async def test_external_run_is_documented(tmp_octop_home: Path) -> None:
    write_octop_config(tmp_octop_home, enable_api_docs=True)
    async with octop_client(tmp_octop_home) as (client, _server):
        assert (await client.get("/api/docs")).status_code == 200
        spec = (await client.get("/api/openapi.json")).json()
        operation = spec["paths"]["/api/v1/tool-api/{tool_id}/run"]["post"]
        assert operation["security"] == [{"PublishedToolToken": []}]
        assert "multipart/form-data" in operation["requestBody"]["content"]


@pytest.mark.asyncio
async def test_executor_bindings_respect_resource_access(env: Env) -> None:
    client, server, admin = env
    viewer = await create_user(client, admin, username="tool-viewer", permissions=["tool_center"])
    manager = await create_user(
        client, admin, username="executor-manager", permissions=["tool_executors", "codex_hub"]
    )
    assert (await client.get(EXECUTORS, headers=viewer)).status_code == 403

    assert server.services is not None
    admin_id = await resolve_user_id(client, admin, "admin")
    server.services.bridge_connection_repo.create(
        connection_id="bridge-test",
        owner_user_id=admin_id,
        peer_base_url="https://example.test",
        peer_username="peer",
        display_name="Bridge target",
    )
    team = (await client.post("/api/codex/teams", headers=admin, json={"name": "Executors"})).json()
    registered = await client.post(
        f"/api/codex/teams/{team['team_id']}/nodes",
        headers=admin,
        json={"name": "Codex target", "shared": False},
    )
    node_id = registered.json()["node"]["node_id"]
    targets = (await client.get(f"{EXECUTORS}/targets", headers=admin)).json()
    assert {target["kind"] for target in targets} == {"machine", "agent", "codex"}
    for kind, target_id in (("machine", "bridge-test"), ("codex", node_id)):
        body = {"kind": kind, "target_id": target_id}
        assert (await client.post(EXECUTORS, headers=manager, json=body)).status_code == 404
        assert (await client.post(EXECUTORS, headers=admin, json=body)).status_code == 204
        assert (await client.post(EXECUTORS, headers=admin, json=body)).status_code == 204

    attached = (await client.get(EXECUTORS, headers=admin)).json()
    assert len(attached) == 2
    assert (await client.get(EXECUTORS, headers=manager)).json() == []
    executor = f"{EXECUTORS}/{attached[0]['executor_id']}"
    assert (await client.delete(executor, headers=manager)).status_code == 204
    assert len((await client.get(EXECUTORS, headers=admin)).json()) == 2
    assert (await client.delete(executor, headers=admin)).status_code == 204
    assert len((await client.get(EXECUTORS, headers=admin)).json()) == 1
