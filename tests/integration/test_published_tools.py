from __future__ import annotations

import asyncio
import json
import sys
from base64 import b64encode
from io import BytesIO
from pathlib import Path
from subprocess import CompletedProcess, TimeoutExpired
from types import SimpleNamespace
from typing import Any
from unittest.mock import AsyncMock, call
from zipfile import ZipFile

import httpx
import pytest
import websockets
from aiohttp import web
from aiohttp.test_utils import TestServer

from octop.infra import published_tools
from octop.infra.codex_hub.connector import CodexConnector
from octop.infra.server import OctopServer
from tests.support.app import octop_client, write_octop_config
from tests.support.auth import bearer, create_user, resolve_user_id
from tests.support.fakes import fake_bin_path

Env = tuple[httpx.AsyncClient, OctopServer, dict[str, str]]
TOOLS = "/api/published-tools"
EXECUTORS = "/api/tool-executors"
DEVELOPMENTS = "/api/tool-developments"


def _package(expected: str = '{"issues": []}') -> dict[str, tuple[str, bytes]]:
    return _zip_upload(
        {
            "tool.py": "print('{\"issues\": []}')",
            "sample.xlsx": b"sample workbook",
            "expected.json": expected,
        }
    )


def _zip_upload(entries: dict[str, str | bytes]) -> dict[str, tuple[str, bytes]]:
    content = BytesIO()
    with ZipFile(content, "w") as archive:
        for name, data in entries.items():
            archive.writestr(name, data)
    return {"package": ("tool.zip", content.getvalue())}


@pytest.mark.asyncio
async def test_develop_and_publish_tool_from_codex(
    env: Env, monkeypatch: pytest.MonkeyPatch
) -> None:
    client, server, admin = env
    permissions = ["tool_publish", "codex_hub"]
    author = await create_user(client, admin, username="tool-author", permissions=permissions)
    colleague = await create_user(client, admin, username="tool-peer", permissions=permissions)
    team = (await client.post("/api/codex/teams", headers=author, json={"name": "Tools"})).json()
    machine = await client.post(
        f"/api/codex/teams/{team['team_id']}/nodes",
        headers=author,
        json={"name": "Lab computer", "shared": False},
    )
    assert machine.status_code == 200
    node_id = machine.json()["node"]["node_id"]
    assert server.services is not None
    server.services.codex_hub_repo.touch_node(
        node_id, hostname="lab-pc", platform="Windows", codex_version=None
    )

    def codex_rpc(_node: str, method: str, _params: dict[str, Any]) -> dict[str, Any]:
        if method == "project/create":
            return {"project": {"id": "codex-project"}}
        if method == "thread/start":
            return {"thread": {"id": "codex-session"}}
        return {}

    connector_call = AsyncMock(side_effect=codex_rpc)
    monkeypatch.setattr(server.codex_relay, "call", connector_call)
    catalog = await client.get(f"{DEVELOPMENTS}/catalog", headers=author)
    assert catalog.json()["samples"][1]["order"] == "DEMO-S002"
    config = {
        "node_id": node_id,
        "directory": r"D:\tool-author",
        "name": "Quality review",
        "kind": "lab",
        "data_sources": ["quality"],
        "template_id": "lab",
        "sample_id": "review",
    }
    denied = await client.post(DEVELOPMENTS, headers=colleague, json=config)
    assert denied.status_code in {403, 404}
    created = await client.post(DEVELOPMENTS, headers=author, json=config)
    assert created.status_code == 201, created.text
    info = created.json()
    development_id = info["development_id"]
    assert info["thread_id"] == "codex-session" and info["tool_id"] is None
    assert info["thread_started"] is True
    assert info["cwd"] == r"D:\tool-author\Quality review"
    assert info["fixture"] == {"quality": {"status": "review"}}
    assert connector_call.await_args_list == [
        call(node_id, "fs/createDirectory", {"path": info["cwd"], "recursive": True}),
        call(
            node_id,
            "project/create",
            {
                "name": config["name"],
                "roots": [{"path": info["cwd"]}],
                "idempotencyKey": f"octop-tool-{development_id}",
            },
        ),
        call(
            node_id,
            "thread/start",
            {
                "cwd": info["cwd"],
                "ephemeral": False,
                "sandbox": "danger-full-access",
                "approvalPolicy": "never",
                "projectId": "codex-project",
            },
        ),
        call(node_id, "thread/name/set", {"threadId": "codex-session", "name": config["name"]}),
    ]
    duplicate = await client.post(DEVELOPMENTS, headers=author, json=config)
    assert duplicate.json()["development_id"] == development_id
    assert duplicate.json()["thread_id"] == "codex-session"
    assert duplicate.json()["thread_started"] is False
    assert connector_call.await_args_list[-1].args[1] == "fs/createDirectory"
    assert connector_call.await_count == 5
    assert (await client.get(DEVELOPMENTS, headers=colleague)).json() == []

    session = f"{DEVELOPMENTS}/{development_id}/session"
    assert (
        await client.put(session, headers=colleague, json={"thread_id": "other"})
    ).status_code == 404
    assert (
        await client.put(session, headers=author, json={"thread_id": "other"})
    ).status_code == 409
    bound = await client.put(session, headers=author, json={"thread_id": "codex-session"})
    assert bound.json()["thread_id"] == "codex-session"

    def run_preset(_script: bytes, sample: bytes, filename: str | None) -> dict[str, str]:
        assert filename == "sample.json"
        assert json.loads(sample) == {"quality": {"status": "review"}}
        return {"status": "review"}

    monkeypatch.setattr(published_tools, "run_script", run_preset)
    publish = {
        "name": "Quality review",
        "development_id": development_id,
        "applicable_scope": "Lab batches",
        "systems": "Lab system",
    }
    missing_expectation = await client.post(
        f"{TOOLS}/verify", headers=author, data=publish, files=_zip_upload({"tool.py": "pass"})
    )
    assert missing_expectation.status_code == 400
    mismatch = await client.post(TOOLS, headers=author, data=publish, files=_package())
    assert mismatch.status_code == 422
    package = _package('{"status": "review"}')
    verified = await client.post(f"{TOOLS}/verify", headers=author, data=publish, files=package)
    assert verified.json() == {"status": "review"}
    published = await client.post(TOOLS, headers=author, data=publish, files=package)
    assert published.status_code == 201, published.text
    tool = published.json()
    assert tool["data_sources"] == ["quality"]
    assert tool["applicable_scope"] == "Lab batches"
    assert tool["systems"] == "Lab system"
    tracked = (await client.get(DEVELOPMENTS, headers=author)).json()
    assert [(row["thread_id"], row["tool_id"]) for row in tracked] == [
        ("codex-session", tool["tool_id"])
    ]


@pytest.mark.asyncio
async def test_publish_share_run_and_revoke_tool(env: Env, monkeypatch: pytest.MonkeyPatch) -> None:
    client, _server, admin = env
    author = await create_user(client, admin, username="publisher", permissions=["tool_publish"])
    colleague = await create_user(client, admin, username="colleague", permissions=["tool_center"])
    outsider = await create_user(client, admin, username="outsider", permissions=[])
    reader_id = await resolve_user_id(client, admin, "colleague")

    def fake_run(script: bytes, data: bytes, filename: str | None) -> dict[str, list[object]]:
        assert b"issues" in script
        assert data in {b"sample workbook", b"uploaded workbook"}
        assert filename in {"sample.xlsx", "weekly.xlsx"}
        return {"issues": []}

    monkeypatch.setattr(published_tools, "run_script", fake_run)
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
async def test_tool_supports_arbitrary_file_text_json_and_empty_input(
    env: Env, monkeypatch: pytest.MonkeyPatch
) -> None:
    client, _server, admin = env
    encoded = b64encode(b"column\n42\n").decode("ascii")
    file_result = {"files": [{"name": "result.csv", "content_base64": encoded}]}
    outputs_for_inputs = {
        ("input.csv", b"column\n42\n"): b"CSV processed\n",
        ("input.txt", b"hello"): b"Text processed\n",
        (
            "input.pdf",
            b"%PDF-sample",
        ): f'{{"files":[{{"name":"result.csv","content_base64":"{encoded}"}}]}}'.encode(),
        ("input.json", b'{"count":3}'): b"[1,2,3]\n",
        ("input", b""): b"",
    }
    running: dict[str, bytes] = {}

    def docker(args: list[str], **_: object) -> CompletedProcess[bytes]:
        command = args[1]
        output = b""
        if command == "image":
            assert args[2] == "inspect"
        elif command == "run":
            container = args[args.index("--name") + 1]
            mount = args[args.index("--mount") + 1]
            host_path = Path(
                mount.removeprefix("type=bind,source=").removesuffix(",target=/work,readonly")
            )
            name = args[-1].removeprefix("/work/")
            running[container] = outputs_for_inputs[name, (host_path / name).read_bytes()]
        elif command == "wait":
            output = b"0\n"
        elif command == "logs":
            output = running[args[-1]]
        elif command == "rm":
            del running[args[-1]]
        else:
            pytest.fail(f"unexpected Docker command {command}")
        return CompletedProcess(args, 0, output, b"")

    monkeypatch.setattr(
        published_tools, "shutil", SimpleNamespace(which=lambda _: fake_bin_path("docker"))
    )
    monkeypatch.setattr(
        published_tools, "subprocess", SimpleNamespace(run=docker, TimeoutExpired=TimeoutExpired)
    )
    package = _zip_upload(
        {"tool.py": "pass", "sample.csv": b"column\n42\n", "expected.txt": "CSV processed\n"}
    )
    trial = await client.post(f"{TOOLS}/verify", headers=admin, files=package)
    assert trial.status_code == 200, trial.text
    assert trial.json() == "CSV processed"
    published = await client.post(
        TOOLS, headers=admin, data={"name": "Convert attachments"}, files=package
    )
    assert published.status_code == 201, published.text
    path = f"{TOOLS}/{published.json()['tool_id']}"
    for filename, data, expected in (
        ("file.txt", b"hello", "Text processed"),
        ("upload.PDF", b"%PDF-sample", file_result),
        ("input.json", b'{"count":3}', [1, 2, 3]),
    ):
        run = await client.post(f"{path}/run", headers=admin, files={"file": (filename, data)})
        assert run.status_code == 200, run.text
        assert run.json() == {"version": 1, "result": expected}

    no_sample = _zip_upload({"tool.py": "pass"})
    updated = await client.put(f"{path}/package", headers=admin, files=no_sample)
    assert updated.status_code == 200, updated.text
    issued = await client.post(f"{path}/token", headers=admin)
    external = await client.post(
        f"/api/v1/tool-api/{published.json()['tool_id']}/run",
        headers=bearer(issued.json()["token"]),
    )
    assert external.status_code == 200, external.text
    assert external.json() == {"version": 2, "result": None}
    assert not running


@pytest.mark.asyncio
async def test_external_run_is_documented(tmp_octop_home: Path) -> None:
    write_octop_config(tmp_octop_home, enable_api_docs=True)
    async with octop_client(tmp_octop_home) as (client, _server):
        assert (await client.get("/api/docs")).status_code == 200
        spec = (await client.get("/api/openapi.json")).json()
        machines = spec["paths"]["/api/machines"]["get"]
        assert machines["summary"] == "List colleagues’ registered computers"
        schema = machines["responses"]["200"]["content"]["application/json"]["schema"]
        assert schema["items"]["$ref"] == "#/components/schemas/RegisteredMachine"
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
    assert (await client.get("/api/machines", headers=viewer)).status_code == 403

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
    # Neither a bridge connection nor a Codex node implicitly enrolls a machine.
    assert (await client.get("/api/machines", headers=manager)).json() == []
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


@pytest.mark.asyncio
async def test_manual_machine_inventory(env: Env) -> None:
    client, _server, admin = env
    manager = await create_user(
        client, admin, username="pc-manager", permissions=["tool_executors"]
    )
    colleague = await create_user(client, admin, username="pc-owner", permissions=["tool_center"])
    owner_id = await resolve_user_id(client, admin, "pc-owner")
    data = {"name": "  Workstation  ", "owner_user_id": owner_id}
    machines = "/api/machines"
    assert (await client.post(machines, headers=colleague, json=data)).status_code == 403
    assert (
        await client.post(machines, headers=manager, json={**data, "owner_user_id": 999999})
    ).status_code == 404
    assert (
        await client.post(machines, headers=manager, json={**data, "name": " "})
    ).status_code == 422
    for headers in (manager, admin):
        assert (await client.post(machines, headers=headers, json=data)).status_code == 204
    manager_id = await resolve_user_id(client, admin, "pc-manager")
    assert (
        await client.post(machines, headers=admin, json={**data, "owner_user_id": manager_id})
    ).status_code == 204
    rows = (await client.get(machines, headers=manager)).json()
    assert [(row["owner_username"], row["kind"], row["name"]) for row in rows] == [
        ("pc-manager", "manual", "Workstation"),
        ("pc-owner", "manual", "Workstation"),
    ]
    assert (await client.get(machines, headers=colleague)).status_code == 403
    entry = f"{machines}/{rows[1]['target_id']}"
    assert (await client.delete(entry, headers=colleague)).status_code == 403
    assert (await client.delete(entry, headers=manager)).status_code == 204
    assert (await client.delete(entry, headers=admin)).status_code == 204
    assert (await client.get(machines, headers=admin)).json() == rows[:1]


@pytest.mark.asyncio
async def test_local_service_lifecycle(env: Env) -> None:
    client, server, admin = env
    publisher = await create_user(
        client, admin, username="toolmaker", permissions=["tool_publish", "codex_hub"]
    )
    colleague = await create_user(client, admin, username="reader", permissions=["tool_publish"])
    team = (await client.post("/api/codex/teams", headers=publisher, json={"name": "Tools"})).json()
    node = (
        await client.post(
            f"/api/codex/teams/{team['team_id']}/nodes",
            headers=publisher,
            json={"name": "My computer", "shared": False},
        )
    ).json()["node"]
    node_id = node["node_id"]
    key = "report"
    calls = []

    async def health(_request: web.Request) -> web.Response:
        return web.json_response({"octop_tool": key})

    async def run(request: web.Request) -> web.Response:
        body = await request.json()
        calls.append(body)
        return web.json_response(body["content_base64"])

    local = web.Application()
    local.router.add_get("/.well-known/octop-tool", health)
    local.router.add_post("/octop-tools/report/run", run)
    relay = server.codex_relay
    connected = asyncio.Event()

    async def hub(ws: Any) -> None:
        async def send(frame: dict[str, Any]) -> None:
            await ws.send(json.dumps(frame))

        link = await relay.attach_node(node_id, send, json.loads(await ws.recv()))
        connected.set()
        try:
            async for raw in ws:
                await relay.on_node_message(link, json.loads(raw)["m"])
        finally:
            await relay.detach_node(link)

    async with TestServer(local) as http, websockets.serve(hub, "127.0.0.1", 0) as socket:
        hub_port = socket.sockets[0].getsockname()[1]
        connector = CodexConnector(
            server_url=f"http://127.0.0.1:{hub_port}", token="test", codex_bin=sys.executable
        )
        registration = {"name": "Report", "node_id": node_id, "port": http.port}
        endpoint = f"{TOOLS}/services"
        assert (
            await client.post(endpoint, headers=publisher, json=registration)
        ).status_code == 503
        async with asyncio.TaskGroup() as tasks:
            connection = tasks.create_task(connector._serve_socket())
            await asyncio.wait_for(connected.wait(), 10)
            assert (
                await client.post(endpoint, headers=colleague, json=registration)
            ).status_code == 403
            assert (await client.get(f"{TOOLS}/hosts", headers=publisher)).json() == [
                {"node_id": node_id, "name": "My computer", "ready": True}
            ]
            added = await client.post(endpoint, headers=publisher, json=registration)
            assert added.status_code == 201, added.text
            tool = added.json()
            assert tool["owner_name"] == "toolmaker" and tool["available"]
            assert tool["local_service"] and tool["host_name"] == "My computer"
            path = f"{TOOLS}/{tool['tool_id']}"
            external = f"/api/v1/tool-api/{tool['tool_id']}/run"
            assert (await client.get(TOOLS, headers=colleague)).json() == []
            settings = {
                "name": "Report",
                "description": "",
                "enabled": True,
                "shared_user_ids": [await resolve_user_id(client, admin, "reader")],
            }
            assert (await client.put(path, headers=publisher, json=settings)).status_code == 200
            listed = (await client.get(TOOLS, headers=colleague)).json()[0]
            assert listed["available"] and not listed["can_manage"]
            assert (await client.delete(path, headers=colleague)).status_code == 403
            token = bearer((await client.post(f"{path}/token", headers=publisher)).json()["token"])
            run_result = await client.post(
                f"{path}/run", headers=colleague, files={"file": ("sample.txt", b"hello")}
            )
            assert run_result.json()["result"] == b64encode(b"hello").decode()
            assert (await client.post(external, headers=token)).json()["result"] == ""
            step = {
                "kind": "tool",
                "name": "Report",
                "target_id": tool["tool_id"],
                "template": "{{input}}",
            }
            flow = await client.post(
                "/api/task-center/workflows",
                headers=admin,
                json={"name": "Local report", "steps": [step]},
            )
            assert flow.status_code == 201, flow.text
            dispatch = await client.post(
                "/api/task-center/runs",
                headers=admin,
                json={"workflow_id": flow.json()["workflow_id"], "input": "workflow"},
            )
            assert dispatch.status_code == 202, dispatch.text
            detail = (
                await client.get(
                    f"/api/task-center/runs/{dispatch.json()['run_id']}", headers=admin
                )
            ).json()
            assert detail["status"] == "completed", detail
            assert detail["steps"][0]["result"] == b64encode(b"workflow").decode()
            key = "different-service"
            assert not (await client.get(path, headers=publisher)).json()["available"]
            assert (await client.post(external, headers=token)).status_code == 422
            assert len(calls) == 3
            connection.cancel()
    assert not (await client.get(path, headers=publisher)).json()["available"]
    assert (await client.post(external, headers=token)).status_code == 503
    assert (await client.delete(path, headers=admin)).status_code == 204
    assert (await client.get(path, headers=colleague)).status_code == 404
    assert (await client.post(external, headers=token)).status_code == 401
