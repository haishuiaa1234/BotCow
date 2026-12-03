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
