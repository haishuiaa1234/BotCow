"""Thread citation reads must survive both hub and connector path checks."""

from __future__ import annotations

import sys
from pathlib import Path
from typing import Any
from unittest.mock import AsyncMock

import pytest

from octop.infra.codex_hub import connector as connector_module
from octop.infra.codex_hub.connector import CodexConnector, _normalize_message_paths
from octop.infra.codex_hub.ops import guard_paths
from octop.infra.codex_hub.policy import NodeAccess
from octop.infra.codex_hub.relay import BrowserClient, CodexRelay


@pytest.fixture(autouse=True)
def no_host_codex_lookup(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(connector_module, "resolve_codex_bin", lambda _bin: sys.executable)


@pytest.mark.asyncio
@pytest.mark.parametrize("owner", [False, True])
async def test_cited_report_outside_roots(tmp_path: Path, owner: bool) -> None:
    root = tmp_path / "workspace"
    report = tmp_path / "验收GENESIS" / "GENESIS环化DNB及上机调整验收报告_V1.0_20261103.pdf"
    relay = CodexRelay()
    await relay.attach_node("n1", AsyncMock(), {"workspace_roots": [str(root)]})
    relay.call = AsyncMock(
        return_value={"thread": {"turns": [{"items": [{"text": f"[报告]({report})"}]}]}}
    )
    client = BrowserClient("n1", 1, "reader", NodeAccess.VIEW, owner, AsyncMock())
    connector = CodexConnector(
        server_url="http://localhost",
        token="test",
        codex_bin=sys.executable,
        workspace_roots=[str(root)],
    )
    params: dict[str, Any] = {"path": str(report), "octopThreadId": "t1"}
    await guard_paths(relay, client, "fs/readFile", params)
    assert params["octopCitedPath"] == params["path"]
    msg = {"method": "fs/readFile", "params": params}
    _normalize_message_paths(msg)
    assert connector._check_cwd(msg) is None
    assert set(params) == {"path"}  # App-server never sees Octop's private fields.

    # Neither a sibling file nor a directory inherits the grant.
    for path in (str(report) + ".bak", str(report.parent)):
        params = {"path": path, "octopThreadId": "t1", "octopCitedPath": path}
        if owner:
            await guard_paths(relay, client, "fs/readFile", params)
            assert "octopCitedPath" not in params
            assert connector._check_cwd({"method": "fs/readFile", "params": params})
        else:
            with pytest.raises(PermissionError):
                await guard_paths(relay, client, "fs/readFile", params)


@pytest.mark.parametrize(
    "method", ["fs/readFile", "fs/getMetadata", "fs/writeFile", "fs/readDirectory"]
)
def test_connector_grant_is_exact_and_read_only(tmp_path: Path, method: str) -> None:
    connector = CodexConnector(
        server_url="http://localhost",
        token="test",
        codex_bin=sys.executable,
        workspace_roots=[str(tmp_path / "workspace")],
    )
    path = str(tmp_path / "report.pdf")
    msg = {"method": method, "params": {"path": path, "octopCitedPath": path}}
    assert (connector._check_cwd(msg) is None) == (method in {"fs/readFile", "fs/getMetadata"})
    assert msg["params"] == {"path": path}
    assert connector._check_cwd(
        {"method": method, "params": {"path": path + ".bak", "octopCitedPath": path}}
    )


@pytest.mark.asyncio
@pytest.mark.parametrize("owner", [False, True])
async def test_browser_cannot_forge_citation_grant(tmp_path: Path, owner: bool) -> None:
    relay = CodexRelay()
    await relay.attach_node("n1", AsyncMock(), {"workspace_roots": [str(tmp_path)]})
    relay.mentions.allows = AsyncMock(return_value=True)
    relay.workspaces.roots = AsyncMock(return_value=[str(tmp_path)])
    client = BrowserClient("n1", 1, "reader", NodeAccess.VIEW, owner, AsyncMock())
    path = str(tmp_path.parent / ".ssh" / "id_rsa")
    params = {"path": path, "octopThreadId": "t1", "octopCitedPath": path}
    if owner:
        await guard_paths(relay, client, "fs/readFile", params)
    else:
        with pytest.raises(PermissionError):
            await guard_paths(relay, client, "fs/readFile", params)
    assert "octopCitedPath" not in params
    relay.mentions.allows.assert_not_called()


def test_connector_strips_grant_without_roots() -> None:
    connector = CodexConnector(
        server_url="http://localhost", token="test", codex_bin=sys.executable
    )
    msg = {
        "method": "fs/readFile",
        "params": {"path": "report.pdf", "octopCitedPath": "report.pdf"},
    }
    assert connector._check_cwd(msg) is None
    assert msg["params"] == {"path": "report.pdf"}
    reply = {"id": 1, "result": {"decision": "accept"}}
    assert connector._check_cwd(reply) is None
    assert "params" not in reply
