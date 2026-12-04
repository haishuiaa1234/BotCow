"""Browser-created workspaces are native projects, with matching chat membership."""

from typing import Any

import pytest

from octop.infra.errors import ErrorCode, OctopError
from tests.integration.test_codex_hub_api import Env, _browser, _next_op, _team_with_node


@pytest.mark.asyncio
async def test_registers_project_before_chat_and_preserves_access_checks(
    env: Env, monkeypatch: pytest.MonkeyPatch
) -> None:
    client, server, admin = env
    ctx = await _team_with_node(client, admin)
    calls = []
    projects = []
    fail_create = False

    async def call(node: str, method: str, params: dict[str, Any]) -> dict[str, Any]:
        calls.append((method, params))
        if method == "thread/list":
            return {"data": [{"id": "old", "cwd": "D:/code"}]}
        if method == "fs/readDirectory":
            return {"entries": []}
        if method == "project/list":
            return {"data": projects}
        if method == "project/create":
            if fail_create:
                raise OctopError(ErrorCode.INTERNAL_ERROR, "registration failed", status=502)
            project = {"id": "report-project", "roots": params["roots"]}
            projects.append(project)
            return {"project": project}
        assert method == "thread/start"
        assert params["projectId"] == "report-project"
        return {"thread": {"id": "chat", "cwd": params["cwd"], "projectId": params["projectId"]}}

    monkeypatch.setattr(server.codex_relay, "call", call)
    async with _browser(client, ctx["node_id"], ctx["bob"]) as browser:
        await _next_op(browser, "hello")
        await browser.send_json(
            {
                "op": "call",
                "id": 1,
                "method": "octop/ensureProject",
                "params": {"cwd": "D:/code/report"},
            }
        )
        assert (await _next_op(browser, "result"))["result"]["project"]["id"] == "report-project"
        assert not any(method == "thread/start" for method, _ in calls)
        await browser.send_json(
            {"op": "call", "id": 2, "method": "thread/start", "params": {"cwd": "D:/code/report"}}
        )
        assert (await _next_op(browser, "result"))["result"]["thread"][
            "projectId"
        ] == "report-project"
        assert sum(method == "project/create" for method, _ in calls) == 1
        for cwd in ("D:/elsewhere", "D:/code/.ssh"):
            before = len(calls)
            await browser.send_json(
                {"op": "call", "id": 3, "method": "octop/ensureProject", "params": {"cwd": cwd}}
            )
            assert (await _next_op(browser, "error"))["code"] == "FORBIDDEN"
            assert len(calls) == before
        fail_create = True
        await browser.send_json(
            {"op": "call", "id": 4, "method": "thread/start", "params": {"cwd": "D:/code/failing"}}
        )
        assert (await _next_op(browser, "error"))["message"] == "registration failed"
        assert sum(method == "thread/start" for method, _ in calls) == 1
    async with _browser(client, ctx["node_id"], ctx["carol"]) as viewer:
        await _next_op(viewer, "hello")
        before = len(calls)
        await viewer.send_json(
            {
                "op": "call",
                "id": 5,
                "method": "octop/ensureProject",
                "params": {"cwd": "D:/code/report"},
            }
        )
        assert (await _next_op(viewer, "error"))["code"] == "FORBIDDEN"
        assert len(calls) == before
