from __future__ import annotations

import asyncio
from types import SimpleNamespace

import httpx
import pytest

from octop.infra.db.migrate import run_migrations
from tests.integration.test_codex_hub_api import Env, _connector, _online, _team_with_node


@pytest.mark.asyncio
async def test_enroll_local_codex(env: Env, monkeypatch: pytest.MonkeyPatch) -> None:
    client, server, admin = env
    ctx = await _team_with_node(client, admin)
    assert server.services is not None
    db = server.services.db
    with db.transaction() as conn:
        conn.execute("DROP TABLE codex_enrollments")
        conn.execute("UPDATE _schema_version SET version = 44")
    run_migrations(db)
    with db.read() as conn:
        assert conn.execute("SELECT version FROM _schema_version").fetchone()[0] == 46
    async with _connector(client, ctx["token"]) as ws:
        await _online(ws)

    base = f"/api/codex/teams/{ctx['team_id']}/enrollments"
    body = {"name": "first-run", "shared": False}
    assert (await client.post(base, headers=ctx["carol"], json=body)).status_code == 403
    issued = await client.post(base, headers=ctx["alice"], json=body)
    assert issued.status_code == 201, issued.text
    data = issued.json()
    assert "token" not in data
    assert issued.headers["cache-control"] == "no-store"
    refresh = f"/api/codex/nodes/{data['node_id']}/enrollment"
    status = f"{refresh}/{data['enrollment_id']}"
    assert (await client.get(status, headers=ctx["bob"])).status_code == 404
    assert (await client.get(status, headers=ctx["alice"])).json()["state"] == "pending"

    async def redeem(code: str) -> httpx.Response:
        return await client.post("/api/codex/enrollments/redeem", json={"code": code})

    assert (await redeem("cxe_invalid")).status_code == 404
    with monkeypatch.context() as clock:
        clock.setattr(
            "octop.infra.codex_hub.service.time",
            SimpleNamespace(time=lambda: data["expires_at"]),
        )
        assert (await client.get(status, headers=ctx["alice"])).json()["state"] == "expired"
        assert (await redeem(data["code"])).status_code == 404

    renewed = await client.post(refresh, headers=ctx["alice"])
    assert renewed.status_code == 201
    assert (await redeem(data["code"])).status_code == 404
    assert renewed.json()["node_id"] == data["node_id"]
    assert renewed.json()["code"] != data["code"]
    data = renewed.json()
    status = f"{refresh}/{data['enrollment_id']}"
    first, second = await asyncio.gather(redeem(data["code"]), redeem(data["code"]))
    assert sorted([first.status_code, second.status_code]) == [200, 404]
    credential = (first if first.status_code == 200 else second).json()
    assert credential["node_id"] == data["node_id"]
    assert credential["token"].startswith("cxn_")
    assert (await client.get(status, headers=ctx["alice"])).json()["state"] == "connecting"
    async with _connector(client, credential["token"]) as ws:
        await _online(ws)
        result = (await client.get(status, headers=ctx["alice"])).json()
        assert result == {"state": "online", "node_id": credential["node_id"]}
        assert (await redeem(data["code"])).status_code == 404
        assert (await client.post(refresh, headers=ctx["alice"])).status_code == 404

    reinstall = await client.post(base, headers=ctx["alice"], json=body)
    assert reinstall.status_code == 201, reinstall.text
    duplicate = reinstall.json()
    redeem_path = "/api/codex/enrollments/redeem"
    payload = {"code": duplicate["code"], "existing_token": credential["token"]}
    response = await client.post(redeem_path, json=payload)
    assert response.status_code == 200, response.text
    assert response.json() == credential
    assert (await client.post(redeem_path, json=payload)).status_code == 404
    nodes = (
        await client.get(f"/api/codex/teams/{ctx['team_id']}/nodes", headers=ctx["alice"])
    ).json()
    assert duplicate["node_id"] not in {node["node_id"] for node in nodes}
    assert credential["node_id"] in {node["node_id"] for node in nodes}

    other = await client.post(base, headers=ctx["bob"], json=body)
    assert other.status_code == 201, other.text
    response = await client.post(
        redeem_path, json={"code": other.json()["code"], "existing_token": credential["token"]}
    )
    assert response.status_code == 200, response.text
    assert response.json()["node_id"] == other.json()["node_id"]
    assert response.json()["token"] != credential["token"]
