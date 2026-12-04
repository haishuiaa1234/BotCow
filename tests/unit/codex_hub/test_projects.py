"""Native project registration must reuse roots and preserve directory boundaries."""

from typing import Any
from unittest.mock import AsyncMock

import pytest

from octop.infra.codex_hub.projects import ensure_project
from octop.infra.codex_hub.relay import CodexRelay
from octop.infra.errors import ErrorCode, OctopError


@pytest.mark.asyncio
async def test_reuses_matching_windows_root_on_a_later_page(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    relay = CodexRelay()
    project = {"id": "native-project", "roots": [{"path": "D:\\Code\\Report"}]}

    async def call(node: str, method: str, params: dict[str, Any]) -> dict[str, Any]:
        if method == "fs/readDirectory":
            return {"entries": []}
        assert method == "project/list"
        if params.get("cursor"):
            return {"data": [project], "nextCursor": None}
        return {"data": [{"id": "parent", "roots": ["D:/code"]}], "nextCursor": "next"}

    rpc = AsyncMock(side_effect=call)
    monkeypatch.setattr(relay, "call", rpc)
    assert await ensure_project(relay, "node", "/D:/code/report/") == project
    assert rpc.await_args_list[-1].args[2] == {"limit": 100, "cursor": "next"}


@pytest.mark.asyncio
async def test_new_project_has_a_stable_key_for_equivalent_directory_spellings(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    relay = CodexRelay()
    creates = []

    async def call(node: str, method: str, params: dict[str, Any]) -> dict[str, Any]:
        if method == "fs/readDirectory":
            return {"entries": []}
        if method == "project/list":
            return {"data": []}
        assert method == "project/create"
        creates.append(params)
        return {"project": {"id": "project", "roots": params["roots"]}}

    monkeypatch.setattr(relay, "call", call)
    for cwd in ("D:\\Code\\Report", "/d:/code/report/", "\\\\?\\D:\\Code\\Report"):
        assert (await ensure_project(relay, "node", cwd))["id"] == "project"
    assert creates[0]["name"] == "Report"
    assert creates[0]["roots"] == [{"path": "d:/Code/Report"}]
    assert creates[0]["idempotencyKey"] == creates[1]["idempotencyKey"]
    assert creates[0]["idempotencyKey"] == creates[2]["idempotencyKey"]


@pytest.mark.asyncio
async def test_reuses_unc_roots_from_desktop_codex(monkeypatch: pytest.MonkeyPatch) -> None:
    relay = CodexRelay()
    project = {"id": "unc-project", "roots": [{"path": "\\\\?\\UNC\\Server\\Share\\Report"}]}
    rpc = AsyncMock(side_effect=[{"entries": []}, {"data": [project]}])
    monkeypatch.setattr(relay, "call", rpc)
    assert await ensure_project(relay, "node", "\\\\server\\share\\report") == project
    assert rpc.await_count == 2


@pytest.mark.asyncio
@pytest.mark.parametrize("cwd", ["", "relative/path", "D:/report/../secret", "D:report"])
async def test_rejects_invalid_paths_before_any_machine_calls(cwd: str) -> None:
    with pytest.raises(ValueError):
        await ensure_project(CodexRelay(), "node", cwd)


@pytest.mark.asyncio
async def test_checks_connector_roots_and_directory_before_registering(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    relay = CodexRelay()
    monkeypatch.setattr(relay, "link_info", lambda _: {"workspace_roots": ["D:/allowed"]})
    rpc = AsyncMock(side_effect=OctopError(ErrorCode.NOT_FOUND, "directory missing"))
    monkeypatch.setattr(relay, "call", rpc)
    with pytest.raises(PermissionError):
        await ensure_project(relay, "node", "D:/elsewhere")
    rpc.assert_not_awaited()
    with pytest.raises(OctopError, match="directory missing"):
        await ensure_project(relay, "node", "D:/allowed/missing")
    assert rpc.await_count == 1
    assert rpc.await_args.args[1] == "fs/readDirectory"
