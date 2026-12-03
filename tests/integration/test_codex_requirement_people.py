import httpx
import pytest

from octop.infra.codex_hub.requirements import HttpRequirementPlatform
from tests.integration.test_codex_hub_api import Env, _team_with_node


@pytest.mark.asyncio
async def test_assignments_use_authenticated_name_across_workspace_accounts(
    env: Env, monkeypatch: pytest.MonkeyPatch
) -> None:
    client, server, admin = env
    ctx = await _team_with_node(client, admin)
    assert server.user_manager
    for username in ["alice", "bob"]:
        await server.user_manager.set_display_name(username, " 顾佳恒 ")
    seen = []

    def handler(request: httpx.Request) -> httpx.Response:
        assert request.headers["authorization"] == "Bearer people-token"
        assert request.url.path == "/api/v1/external/assigned-requirements"
        assert request.url.params["name"] == "顾佳恒"
        seen.append(request.url.params["page"])
        return httpx.Response(
            200,
            json={
                "items": [
                    {
                        "requirementNo": "REQ-SSO",
                        "title": "SSO历史需求",
                        "description": "报告内容",
                        "responsibleName": "顾佳恒",
                        "hospitalProjectId": "J400",
                        "status": "Published",
                        "progress": 0,
                    }
                ],
                "total": 1,
                "page": int(request.url.params["page"]),
                "pageSize": 10,
            },
        )

    platform = HttpRequirementPlatform(
        "https://req.example", "people-token", transport=httpx.MockTransport(handler)
    )
    monkeypatch.setattr("octop.api.routers.codex_hub.platform_from_config", lambda _: platform)
    for login in ["alice", "bob"]:
        response = await client.get(
            "/api/codex/requirements/assigned?name=其他人", headers=ctx[login]
        )
        assert response.status_code == 200, response.text
        data = response.json()
        assert data["items"][0]["requirementNo"] == "REQ-SSO"
        assert data["items"][0]["status"] == "submitted"
        assert data["items"][0]["progress"] == 10
        assert data["platform_url"] == "https://req.example"
    assert seen == ["1", "1"]
    assert (await client.get("/api/codex/requirements/assigned")).status_code == 401


@pytest.mark.asyncio
async def test_assigned_requirements_are_empty_in_local_mode(env: Env) -> None:
    client, _, admin = env
    ctx = await _team_with_node(client, admin)
    response = await client.get("/api/codex/requirements/assigned?page=2", headers=ctx["alice"])
    assert response.status_code == 200
    assert response.json() == {
        "items": [],
        "total": 0,
        "page": 2,
        "pageSize": 10,
        "platform_url": None,
    }


@pytest.mark.asyncio
async def test_assigned_details_and_documents_use_caller_name_without_source_access(
    env: Env, monkeypatch: pytest.MonkeyPatch
) -> None:
    client, server, admin = env
    ctx = await _team_with_node(client, admin)
    assert server.user_manager
    await server.user_manager.set_display_name("bob", " 顾佳恒 ")
    requests: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        assert request.headers["authorization"] == "Bearer people-token"
        if request.url.params["name"] != "顾佳恒":
            return httpx.Response(404, json={"code": "NOT_FOUND", "message": "not assigned"})
        requests.append(request.url.path)
        if request.url.path.endswith("/files/doc-1"):
            return httpx.Response(
                200,
                content=b"document bytes",
                headers={
                    "Content-Disposition": "attachment; filename*=UTF-8''brief.md",
                    "Content-Type": "text/markdown",
                },
            )
        return httpx.Response(
            200,
            json={
                "requirementNo": "REQ-PLATFORM",
                "title": "Platform record",
                "description": "full text",
                "responsibleName": "顾佳恒",
                "status": "Published",
                "progress": 0,
                "acceptanceCriteria": "All rows",
                "files": [
                    {
                        "fileId": "doc-1",
                        "fileName": "brief.md",
                        "role": "RequirementDocument",
                        "size": 14,
                    }
                ],
            },
        )

    platform = HttpRequirementPlatform(
        "https://req.example", "people-token", transport=httpx.MockTransport(handler)
    )
    monkeypatch.setattr("octop.api.routers.codex_hub.platform_from_config", lambda _: platform)
    path = "/api/codex/requirements/assigned/REQ-PLATFORM"
    detail = await client.get(path + "?name=someone-else", headers=ctx["bob"])
    assert detail.status_code == 200, detail.text
    assert detail.json()["acceptanceCriteria"] == "All rows"
    assert detail.json()["workspace"] is None
    assert detail.json()["status"] == "submitted"
    downloaded = await client.get(path + "/files/doc-1", headers=ctx["bob"])
    assert downloaded.status_code == 200, downloaded.text
    assert downloaded.content == b"document bytes"
    assert "brief.md" in downloaded.headers["content-disposition"]
    assert downloaded.headers["cache-control"] == "no-store"
    assert (await client.get(path + "/files/other", headers=ctx["bob"])).status_code == 404
    assert not any(value.endswith("/files/other") for value in requests)
    assert (await client.get(path, headers=ctx["dave"])).status_code == 404
    assert (await client.get(path)).status_code == 401
