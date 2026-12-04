import json
from typing import Any

import httpx
import pytest

from octop.infra.codex_hub.requirements import HttpRequirementPlatform
from tests.integration.test_codex_hub_api import Env, _team_with_node


@pytest.mark.asyncio
async def test_manual_submission_uses_authenticated_responsible_and_preserves_revision(
    env: Env,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client, server, admin = env
    ctx = await _team_with_node(client, admin)
    assert server.user_manager
    await server.user_manager.set_display_name("bob", "顾佳恒")
    data: dict[str, Any] = {
        "requirementNo": "REQ-MANUAL",
        "title": "Manual report",
        "description": "Details",
        "responsibleName": "顾佳恒",
        "status": "Published",
        "progress": 10,
        "revision": 7,
        "handlingMode": "manual",
        "canSubmitManualAcceptance": True,
        "acceptanceCriteria": "All rows",
        "files": [],
        "delivery": None,
    }
    posts = []

    def handler(request: httpx.Request) -> httpx.Response:
        assert request.headers["authorization"] == "Bearer manual-token"
        if request.url.params.get("name") != "顾佳恒":
            return httpx.Response(404, json={"code": "NOT_FOUND", "message": "not assigned"})
        if request.method == "POST":
            posts.append(json.loads(request.content))
            assert request.headers["idempotency-key"].startswith("octop-manual-")
            return httpx.Response(
                200,
                json={**data, "status": "ReadyForAcceptance", "canSubmitManualAcceptance": False},
            )
        return httpx.Response(200, json=data)

    platform = HttpRequirementPlatform(
        "https://req.example", "manual-token", transport=httpx.MockTransport(handler)
    )
    monkeypatch.setattr("octop.api.routers.codex_hub.platform_from_config", lambda _: platform)
    path = "/api/codex/requirements/assigned/REQ-MANUAL"
    body = {
        "expectedRevision": 7,
        "expectedDeliveryId": None,
        "note": "处理结果",
        "url": None,
        "file": {"name": "验收.txt", "content": "aGVsbG8="},
    }
    details = await client.get(path, headers=ctx["bob"])
    assert details.json()["canSubmitManualAcceptance"]
    submitted = await client.post(
        path + "/manual-acceptance", headers=ctx["bob"], json={**body, "name": "其他人"}
    )
    assert submitted.status_code == 200, submitted.text
    assert submitted.json()["status"] == "testing"
    assert posts == [body]
    denied = await client.post(path + "/manual-acceptance", headers=ctx["alice"], json=body)
    assert denied.status_code == 404 and len(posts) == 1
    data.update(handlingMode="agent", canSubmitManualAcceptance=False)
    assert (
        await client.post(path + "/manual-acceptance", headers=ctx["bob"], json=body)
    ).status_code == 403
    assert len(posts) == 1
    assert (
        await client.post(
            path + "/manual-acceptance", headers=ctx["bob"], json={**body, "note": ""}
        )
    ).status_code == 422
    schema = client._octop_app.openapi()  # type: ignore[attr-defined]
    route = "/api/codex/requirements/assigned/{number}/manual-acceptance"
    assert schema["paths"][route]["post"]["summary"]
