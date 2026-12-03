"""Imported Toolbox endpoints keep credentials and publications scoped to their owner."""

import json

import httpx
import pytest

from octop.infra.crypto.fernet import decrypt_str
from octop.infra.mcp_toolbox.service import TOOLBOX_SECRET
from octop.infra.server import OctopServer
from tests.support.auth import create_user


@pytest.mark.asyncio
async def test_toolbox_owner_credentials_publication_and_token(
    env: tuple[httpx.AsyncClient, OctopServer, dict[str, str]],
) -> None:
    client, server, admin = env
    alice = await create_user(client, admin, username="alice", permissions=["tool_publish"])
    bob = await create_user(client, admin, username="bob", permissions=["tool_publish"])
    viewer = await create_user(client, admin, username="viewer", permissions=[])
    prefix = "/api/mcp-toolbox"
    assert (await client.get(prefix + "/instances")).status_code == 401
    assert (await client.get(prefix + "/instances", headers=viewer)).status_code == 403
    instance = await client.post(prefix + "/instances", headers=alice, json={"name": "Reports"})
    assert instance.status_code == 201, instance.text
    instance_id = instance.json()["instance_id"]
    dsn = "postgresql://reader:test-password@db.example/reports"
    body = {
        "instance_id": instance_id,
        "name": "Report DB",
        "database_type": "postgres",
        "dsn": dsn,
    }
    assert (await client.post(prefix + "/sources", headers=bob, json=body)).status_code == 404
    source = await client.post(prefix + "/sources", headers=alice, json=body)
    assert source.status_code == 201, source.text
    assert "dsn" not in source.json()
    assert "test-password" not in source.text
    source_id = source.json()["source_id"]
    encrypted = server.services.secret_repo.get(f"mcp_toolbox/source/{source_id}")
    assert encrypted and dsn.encode() not in encrypted
    assert decrypt_str(server.services.secret_repo, TOOLBOX_SECRET, encrypted) == dsn
    tool_body = {
        "source_id": source_id,
        "name": "report_lookup",
        "sql": "SELECT :id AS id",
        "parameters": {"id": {"type": "integer"}},
    }
    tool = await client.post(prefix + "/tools", headers=alice, json=tool_body)
    assert tool.status_code == 201, tool.text
    tool_id = tool.json()["tool_id"]
    assert (await client.get(prefix + "/tools", headers=bob)).json() == []
    assert (await client.post(prefix + f"/tools/{tool_id}/publish", headers=bob)).status_code == 404
    published = await client.post(prefix + f"/tools/{tool_id}/publish", headers=alice)
    assert published.status_code == 201, published.text
    assert published.headers["cache-control"] == "no-store"
    publication = published.json()
    endpoint = f"/api/v1/mcp-toolbox/{publication['publication_id']}/mcp"
    request = {"jsonrpc": "2.0", "id": 1, "method": "tools/list"}
    assert (await client.post(endpoint, json=request)).status_code == 401
    assert (
        await client.post(endpoint, headers={"Authorization": "Bearer invalid"}, json=request)
    ).status_code == 401
    response = await client.post(
        endpoint, headers={"Authorization": "Bearer " + publication["token"]}, json=request
    )
    assert response.status_code == 200, response.text
    tools = response.json()["result"]["tools"]
    assert [row["name"] for row in tools] == ["report_lookup"]
    assert tools[0]["inputSchema"]["properties"] == {"id": {"type": "integer"}}
    stored = server.services.repos.mcp_toolbox_repo.get_publication_context(
        publication["publication_id"]
    )
    assert stored and stored["token_hash"] != publication["token"]
    assert "token_hash" not in json.dumps(
        (await client.get(prefix + "/publications", headers=alice)).json()
    )


@pytest.mark.asyncio
async def test_external_toolbox_endpoints_must_be_approved(
    env: tuple[httpx.AsyncClient, OctopServer, dict[str, str]],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client, _, admin = env
    monkeypatch.delenv("OCTOP_MCP_TOOLBOX_EXTERNAL_URLS", raising=False)
    response = await client.post(
        "/api/mcp-toolbox/instances",
        headers=admin,
        json={"name": "External", "mode": "external", "endpoint": "http://unapproved.example/mcp"},
    )
    assert response.status_code == 403
