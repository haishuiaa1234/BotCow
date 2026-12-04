"""Manual requirements arrive on a teammate machine with their files."""

import base64
import json
from typing import Any
from unittest.mock import AsyncMock

import httpx
import pytest

from octop.infra.codex_hub.requirements import HttpRequirementPlatform
from tests.integration.test_codex_hub_api import Env, _team_with_node


@pytest.mark.asyncio
async def test_manual_handoff_delivers_files_and_scopes_access(
    env: Env, monkeypatch: pytest.MonkeyPatch
) -> None:
    client, server, admin = env
    ctx = await _team_with_node(client, admin)
    assert server.user_manager
    await server.user_manager.set_display_name("bob", "顾佳恒")
    await server.user_manager.set_display_name("carol", "顾佳恒")
    target_response = await client.post(
        f"/api/codex/teams/{ctx['team_id']}/nodes",
        headers=ctx["bob"],
        json={"name": "Bob development", "shared": False},
    )
    assert target_response.status_code == 200, target_response.text
    target = target_response.json()["node"]["node_id"]
    data: dict[str, Any] = {
        "requirementNo": "REQ-HANDOFF",
        "revision": 1,
        "handlingMode": "manual",
        "title": "Report change",
        "description": "Latest platform content",
        "acceptanceCriteria": "All rows",
        "status": "Scoring",
        "responsibleName": "顾佳恒",
        "progress": 10,
        "files": [
            {"fileId": "doc1", "fileName": "report.docx", "role": "RequirementDocument", "size": 14}
        ],
    }

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path.endswith("/responsible") and fail_responsible:
            return httpx.Response(
                409, json={"code": "INVALID_STATE", "message": "platform refused"}
            )
        if request.url.path == "/api/v1/external/assigned-requirements":
            return httpx.Response(
                200, json={"items": [data], "total": 1, "page": 1, "pageSize": 10}
            )
        if request.url.path.endswith("/files/doc1"):
            return httpx.Response(200, content=b"document bytes")
        return httpx.Response(200, json=data)

    platform = HttpRequirementPlatform(
        "https://req.example", "secret", transport=httpx.MockTransport(handler)
    )
    monkeypatch.setattr("octop.api.routers.codex_hub.platform_from_config", lambda _: platform)
    path = f"/api/codex/nodes/{ctx['node_id']}/threads/source/requirement"
    created = await client.post(
        path,
        headers=ctx["alice"],
        json={"hospital_project_id": "J147", "title": "Original", "description": "Old content"},
    )
    assert created.status_code == 200, created.text
    methods: list[tuple[str, dict[str, Any]]] = []
    fail_directory = True
    fail_responsible = True
    fail_chat = True

    async def call(node: str, method: str, params: dict[str, Any], **kwargs: Any) -> dict[str, Any]:
        assert node == target
        methods.append((method, params))
        if method == "project/create":
            return {"project": {"id": "native-report", "roots": params["roots"]}}
        if method == "thread/start":
            return {"thread": {"id": "target-thread", "cwd": params["cwd"]}}
        if method == "turn/start" and fail_chat:
            raise ValueError("chat temporarily unavailable")
        if method == "command/exec":
            raise AssertionError("existing workspace must never run Git commands")
        if method == "fs/readDirectory" and fail_directory:
            raise ValueError("directory temporarily unavailable")
        return {}

    monkeypatch.setattr(server.codex_relay, "is_online", lambda node: node == target)
    monkeypatch.setattr(server.codex_relay, "link_info", lambda _: {"workspace_roots": ["E:/work"]})
    monkeypatch.setattr(server.codex_relay, "call", AsyncMock(side_effect=call))
    handed = await client.post(
        path + "/handoff", headers=ctx["alice"], json={"target_node_id": target}
    )
    assert handed.status_code == 502, handed.text
    assert server.services.codex_hub_repo.list_requirement_transfers() == []
    fail_responsible = False
    handed = await client.post(
        path + "/handoff", headers=ctx["alice"], json={"target_node_id": target}
    )
    assert handed.status_code == 200, handed.text
    request_id = handed.json()["request_id"]
    assert handed.json()["status"] == "pending"
    assert methods == []
    assigned_pending = await client.get("/api/codex/requirements/assigned", headers=ctx["bob"])
    assert assigned_pending.status_code == 200, assigned_pending.text
    assert assigned_pending.json()["items"][0]["handoff"]["request_id"] == request_id
    assert assigned_pending.json()["items"][0]["workspace"] is None
    decision_path = f"/api/codex/requirement-handoffs/{request_id}"
    assert (await client.get("/api/codex/requirement-handoffs", headers=ctx["bob"])).json()[0][
        "request_id"
    ] == request_id
    assert (await client.get("/api/codex/requirement-handoffs", headers=ctx["dave"])).json() == []
    assert (
        await client.post(
            decision_path + "/accept", headers=ctx["alice"], json={"parent_directory": "E:/work"}
        )
    ).status_code == 403
    assert (await client.post(decision_path + "/reject", headers=ctx["alice"])).status_code == 403
    assert (await client.post(decision_path + "/cancel", headers=ctx["bob"])).status_code == 403
    assert (
        await client.post(
            decision_path + "/accept", headers=ctx["bob"], json={"parent_directory": ""}
        )
    ).status_code == 422
    assert methods == []
    directories = await client.get(decision_path + "/directories", headers=ctx["bob"])
    assert directories.status_code == 200, directories.text
    assert directories.json()["roots"] == ["E:/work"]
    assert (
        await client.get(decision_path + "/directories", headers=ctx["alice"])
    ).status_code == 403
    forbidden = await client.post(
        decision_path + "/accept", headers=ctx["bob"], json={"parent_directory": "C:/work"}
    )
    assert forbidden.status_code == 403
    assert methods == []
    failed = await client.post(
        decision_path + "/accept", headers=ctx["bob"], json={"parent_directory": "E:/work"}
    )
    assert failed.status_code == 200, failed.text
    assert failed.json()["status"] == "failed"
    assert failed.json()["error"] == "directory"
    assert not any(method in {"thread/start", "fs/writeFile"} for method, _ in methods)
    fail_directory = False
    failed_sync = await client.post(
        decision_path + "/accept", headers=ctx["bob"], json={"parent_directory": "E:/work"}
    )
    assert failed_sync.json()["status"] == "failed"
    assert failed_sync.json()["error"] == "create_chat"
    assert any(method == "thread/archive" for method, _ in methods)
    fail_chat = False
    methods.clear()
    accepted = await client.post(
        f"/api/codex/requirement-handoffs/{request_id}/accept",
        headers=ctx["carol"],
        json={"parent_directory": "E:/work"},
    )
    assert accepted.status_code == 200, accepted.text
    assert accepted.json()["status"] == "accepted"
    assert accepted.json()["target_thread_id"] == "target-thread"
    assert not any(method == "command/exec" for method, _ in methods)
    started = next(params for method, params in methods if method == "thread/start")
    assert started["cwd"] == "E:\\work"
    assert started["projectId"] == "native-report"
    assert next(params for method, params in methods if method == "project/create")["roots"] == [
        {"path": "e:/work"}
    ]
    initial = next(params for method, params in methods if method == "turn/start")
    assert initial["threadId"] == "target-thread"
    assert "sandboxPolicy" not in initial
    assert "REQ-HANDOFF" in initial["input"][0]["text"]
    assert "不修改文件" in initial["input"][0]["text"]
    assert next(i for i, (method, _) in enumerate(methods) if method == "turn/start") > max(
        i for i, (method, _) in enumerate(methods) if method == "fs/writeFile"
    )
    writes = [params for method, params in methods if method == "fs/writeFile"]
    assert len(writes) == 2
    assert base64.b64decode(writes[-1]["dataBase64"]) == b"document bytes"
    assert "Latest platform content" in base64.b64decode(writes[0]["dataBase64"]).decode()
    target_path = f"/api/codex/nodes/{target}/threads/target-thread/requirement"
    received = await client.get(target_path, headers=ctx["bob"])
    assert received.status_code == 200, received.text
    assert received.json()["incoming_handoff"] is True
    assert received.json()["can_accept"] is False
    assert received.json()["content"].startswith("Latest platform content")
    listing = await client.get(f"/api/codex/nodes/{target}/requirements", headers=ctx["bob"])
    assert listing.status_code == 200, listing.text
    assert len(listing.json()) == 1
    assert listing.json()[0]["thread_id"] == "target-thread"
    assert listing.json()[0]["incoming_handoff"] is True
    assert listing.json()[0]["handoff"]["cwd"] == "E:\\work"
    assigned = await client.get("/api/codex/requirements/assigned", headers=ctx["bob"])
    assert assigned.status_code == 200, assigned.text
    assert assigned.json()["items"][0]["workspace"] == {
        "node_id": target,
        "thread_id": "target-thread",
        "node_name": "Bob development",
    }
    alias_assigned = await client.get("/api/codex/requirements/assigned", headers=ctx["carol"])
    assert alias_assigned.status_code == 200
    assert alias_assigned.json()["items"][0]["workspace"]["thread_id"] == "target-thread"
    detail = await client.get("/api/codex/requirements/assigned/REQ-HANDOFF", headers=ctx["bob"])
    assert detail.status_code == 200, detail.text
    assert detail.json()["workspace"]["thread_id"] == "target-thread"
    unrelated = await client.get(f"/api/codex/nodes/{target}/requirements", headers=ctx["dave"])
    assert unrelated.status_code == 200
    assert unrelated.json() == []
    assert (await client.get(target_path, headers=ctx["dave"])).status_code == 403
    assert (
        await client.get(
            f"/api/codex/nodes/{target}/threads/unrelated/requirement", headers=ctx["alice"]
        )
    ).status_code == 403
    before = len(methods)
    retry = await client.post(
        path + "/handoff", headers=ctx["alice"], json={"target_node_id": target}
    )
    assert retry.status_code == 409
    assert len(methods) == before
    # The same completed source also rejects a different destination.
    another_target = await client.post(
        f"/api/codex/teams/{ctx['team_id']}/nodes",
        headers=ctx["bob"],
        json={"name": "Another machine", "shared": False},
    )
    assert another_target.status_code == 200
    repeated = await client.post(
        path + "/handoff",
        headers=ctx["alice"],
        json={"target_node_id": another_target.json()["node"]["node_id"]},
    )
    assert repeated.status_code == 409
    assert (
        await client.post(path + "/handoff", headers=ctx["bob"], json={"target_node_id": target})
    ).status_code == 403

    # Hide stale pending requests created for a legacy handoff that had already succeeded.
    server.services.settings_repo.set(
        "codex_requirement_transfer:" + created.json()["requirement_id"], json.dumps(handed.json())
    )
    pending = await client.get("/api/codex/requirement-handoffs", headers=ctx["bob"])
    assert pending.status_code == 200
    assert pending.json() == []

    # Legacy handoffs have events and snapshots but no approval request row.
    server.services.settings_repo.delete(
        "codex_requirement_transfer:" + created.json()["requirement_id"]
    )
    legacy_retry = await client.post(
        path + "/handoff", headers=ctx["alice"], json={"target_node_id": target}
    )
    assert legacy_retry.status_code == 409
    assert len(methods) == before
