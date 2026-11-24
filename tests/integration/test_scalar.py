"""Integration tests for the /api/docs Scalar endpoint."""

from __future__ import annotations

from pathlib import Path

from fastapi.testclient import TestClient

from octop.api.app import build_app
from tests.support.app import octop_client, write_octop_config
from tests.support.auth import bootstrap_admin


async def test_api_docs_endpoint(tmp_octop_home: Path) -> None:
    write_octop_config(tmp_octop_home, enable_api_docs=True)
    async with octop_client(tmp_octop_home, patch_llm=False) as (_client, srv):
        app = build_app(srv)
        with TestClient(app) as c:
            r = c.get("/api/docs")
            assert r.status_code == 200
            assert "text/html" in r.headers["content-type"]
            assert "/api/openapi.json" in r.text
            spec = c.get("/api/openapi.json")
            assert spec.status_code == 200
            task = spec.json()["paths"]["/api/im/discussions/{discussion_id}/tasks/{task_id}"][
                "get"
            ]
            assert task["summary"] and task["responses"]["200"]["content"]["application/json"][
                "schema"
            ]["$ref"].endswith("/CollaborationTaskOut")
            branch = spec.json()["paths"][
                "/api/im/discussions/{discussion_id}/tasks/{task_id}/branch"
            ]["post"]
            assert branch["summary"] and branch["requestBody"]["content"]["application/json"][
                "schema"
            ]["$ref"].endswith("/TaskBranchBody")
            replies = spec.json()["paths"]["/api/im/discussions/{discussion_id}/answer-replies"][
                "post"
            ]
            assert (
                replies["summary"]
                and replies["responses"]["200"]["content"]["application/json"]["schema"]["type"]
                == "array"
            )
            experts = spec.json()["paths"][
                "/api/codex/nodes/{node_id}/threads/{thread_id}/expert-questions"
            ]
            assert experts["post"]["summary"] and experts["post"]["requestBody"]["content"][
                "application/json"
            ]["schema"]["$ref"].endswith("/ExpertQuestionBody")
            assert experts["get"]["responses"]["200"]["content"]["application/json"]["schema"][
                "items"
            ]["$ref"].endswith("/ExpertTurnOut")
            route = spec.json()["paths"]["/api/im/groups/{group_id}/documents"]["post"]
            assert route["summary"] and route["responses"]["200"]["content"]["application/json"][
                "schema"
            ]["$ref"].endswith("/Document")
            assert spec.json()["info"]["title"] == "workspace API"
            assert "Octop API" not in r.text


async def test_api_docs_disabled_by_default(tmp_octop_home: Path) -> None:
    async with octop_client(tmp_octop_home, patch_llm=False) as (client, _srv):
        await bootstrap_admin(client, tmp_octop_home)
        assert (await client.get("/api/docs")).status_code == 404
        assert (await client.get("/api/openapi.json")).status_code == 404
