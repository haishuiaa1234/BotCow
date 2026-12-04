"""Codex Hub shared sessions: snapshot, browse, fork onto my machine, unshare."""

from __future__ import annotations

import asyncio
from typing import Any

import httpx
import pytest

from octop.infra.server import OctopServer
from tests.integration.test_codex_hub_api import (
    _connector,
    _expect_rpc,
    _grant,
    _online,
    _reply,
    _team_with_node,
)
from tests.support.http import ASGIWebSocketSession

Env = tuple[httpx.AsyncClient, OctopServer, dict[str, str]]

_THREAD = {
    "id": "t1",
    "name": "Fix login bug",
    "preview": "login fails",
    "cwd": "/repo",
    "model": "gpt-5",
    "turns": [
        {
            "id": "turn1",
            "items": [
                {
                    "id": "u1",
                    "type": "userMessage",
                    "content": [{"type": "text", "text": "Why does login fail?"}],
                },
                {"id": "a1", "type": "agentMessage", "text": "The token check is inverted."},
            ],
        }
    ],
}


async def _rpc_error(conn: ASGIWebSocketSession, rpc: dict[str, Any], message: str) -> None:
    await conn.send_json(
        {"t": "rpc", "m": {"id": rpc["id"], "error": {"code": -32600, "message": message}}}
    )


@pytest.mark.asyncio
async def test_share_browse_fork_and_unshare(env: Env) -> None:
    client, srv, admin = env
    ctx = await _team_with_node(client, admin)
    await _grant(client, srv, ctx, "dave", "t1")
    alice_node = ctx["node_id"]
    r = await client.post(
        f"/api/codex/teams/{ctx['team_id']}/nodes", json={"name": "bob-pc"}, headers=ctx["bob"]
    )
    assert r.status_code == 200, r.text
    bob_node, bob_token = r.json()["node"]["node_id"], r.json()["token"]

    # Offline machine: nothing to snapshot.
    r = await client.post(
        "/api/codex/shares", json={"node_id": alice_node, "thread_id": "t1"}, headers=ctx["alice"]
    )
    assert r.status_code == 503

    async with _connector(client, ctx["token"]) as alice_conn:
        await _online(alice_conn)
        # Only the machine owner can share its threads.
        r = await client.post(
            "/api/codex/shares", json={"node_id": alice_node, "thread_id": "t1"}, headers=ctx["bob"]
        )
        assert r.status_code == 403

        task = asyncio.create_task(
            client.post(
                "/api/codex/shares",
                json={"node_id": alice_node, "thread_id": "t1"},
                headers=ctx["alice"],
            )
        )
        rpc = await _expect_rpc(alice_conn, "thread/read")
        assert rpc["params"] == {"threadId": "t1", "includeTurns": True}
        await _reply(alice_conn, rpc, {"thread": _THREAD})
        r = await task
        assert r.status_code == 200, r.text
        shared = r.json()
        assert shared["title"] == "Fix login bug"
        assert shared["turn_count"] == 1
        assert shared["cwd"] == "/repo" and shared["model"] == "gpt-5"
        assert shared["mine"] is True and shared["can_manage"] is True
        share_id = shared["share_id"]

        # Sharing the same thread again refreshes the snapshot in place.
        task = asyncio.create_task(
            client.post(
                "/api/codex/shares",
                json={"node_id": alice_node, "thread_id": "t1", "title": "Login fix"},
                headers=ctx["alice"],
            )
        )
        await _reply(alice_conn, await _expect_rpc(alice_conn, "thread/read"), {"thread": _THREAD})
        r = await task
        assert r.json()["share_id"] == share_id
        assert r.json()["title"] == "Login fix"

        # Paginated threads fall back to paging turns.
        task = asyncio.create_task(
            client.post(
                "/api/codex/shares",
                json={"node_id": alice_node, "thread_id": "t2"},
                headers=ctx["alice"],
            )
        )
        await _rpc_error(
            alice_conn,
            await _expect_rpc(alice_conn, "thread/read"),
            "paginated_threads is not supported yet",
        )
        rpc = await _expect_rpc(alice_conn, "thread/read")
        assert rpc["params"] == {"threadId": "t2"}
        await _reply(alice_conn, rpc, {"thread": {"id": "t2", "preview": "long one"}})
        rpc = await _expect_rpc(alice_conn, "thread/turns/list")
        await _reply(alice_conn, rpc, {"data": [{"id": "a"}], "nextCursor": "c2"})
        rpc = await _expect_rpc(alice_conn, "thread/turns/list")
        assert rpc["params"]["cursor"] == "c2"
        await _reply(alice_conn, rpc, {"data": [{"id": "b"}], "nextCursor": None})
        r = await task
        assert r.status_code == 200, r.text
        assert r.json()["title"] == "long one" and r.json()["turn_count"] == 2

    # An explicit grant makes the snapshot available outside the team,
    # including while the sharer's machine is offline.
    r = await client.get("/api/codex/shares", headers=ctx["dave"])
    assert r.status_code == 200, r.text
    listed = {s["share_id"]: s for s in r.json()}
    assert set(listed) == {share_id}
    assert listed[share_id]["mine"] is False and listed[share_id]["can_manage"] is False
    assert listed[share_id]["owner_username"] == "alice"
    assert listed[share_id]["node_name"] == "alice-laptop"
    r = await client.get(f"/api/codex/shares/{share_id}", headers=ctx["dave"])
    assert r.status_code == 200, r.text
    assert r.json()["snapshot"]["turns"][0]["items"][1]["text"] == "The token check is inverted."

    async with _connector(client, bob_token) as bob_conn:
        await _online(bob_conn)
        # Forks land on a machine the caller owns.
        r = await client.post(
            f"/api/codex/shares/{share_id}/fork", json={"node_id": alice_node}, headers=ctx["bob"]
        )
        assert r.status_code == 403

        task = asyncio.create_task(
            client.post(
                f"/api/codex/shares/{share_id}/fork",
                json={"node_id": bob_node, "cwd": "/home/bob/repo"},
                headers=ctx["bob"],
            )
        )
        rpc = await _expect_rpc(bob_conn, "config/read")
        assert rpc["params"] == {"cwd": "/home/bob/repo"}
        await _reply(bob_conn, rpc, {"config": {"developer_instructions": "Be terse."}})
        rpc = await _expect_rpc(bob_conn, "fs/readDirectory")
        await _reply(bob_conn, rpc, {"entries": []})
        rpc = await _expect_rpc(bob_conn, "project/list")
        await _reply(bob_conn, rpc, {"data": []})
        rpc = await _expect_rpc(bob_conn, "project/create")
        assert rpc["params"]["roots"] == [{"path": "/home/bob/repo"}]
        await _reply(bob_conn, rpc, {"project": {"id": "bob-project"}})
        rpc = await _expect_rpc(bob_conn, "thread/start")
        params = rpc["params"]
        assert params["cwd"] == "/home/bob/repo"
        assert params["projectId"] == "bob-project"
        instructions = params["developerInstructions"]
        assert instructions.startswith("Be terse.\n\n")
        assert '"Login fix" by alice' in instructions
        assert "Why does login fail?" in instructions
        assert "The token check is inverted." in instructions
        await _reply(bob_conn, rpc, {"thread": {"id": "f1", "cwd": "/home/bob/repo"}})
        rpc = await _expect_rpc(bob_conn, "thread/name/set")
        assert rpc["params"] == {"threadId": "f1", "name": "Fork · Login fix"}
        await _reply(bob_conn, rpc, {})
        r = await task
        assert r.status_code == 200, r.text
        assert r.json() == {
            "node_id": bob_node,
            "team_id": ctx["team_id"],
            "thread_id": "f1",
            "name": "Fork · Login fix",
            "cwd": "/home/bob/repo",
        }

    r = await client.get(
        "/api/codex/shares/lookup",
        params={"node_id": bob_node, "thread_id": "f1"},
        headers=ctx["bob"],
    )
    assert r.status_code == 200, r.text
    assert r.json()["share"] is None
    assert r.json()["fork_origin"]["share_id"] == share_id
    assert r.json()["fork_origin"]["fork_count"] == 1
    r = await client.get(
        "/api/codex/shares/lookup",
        params={"node_id": alice_node, "thread_id": "t1"},
        headers=ctx["alice"],
    )
    assert r.json()["share"]["share_id"] == share_id
    # Lookups need access to that machine.
    r = await client.get(
        "/api/codex/shares/lookup",
        params={"node_id": bob_node, "thread_id": "f1"},
        headers=ctx["dave"],
    )
    assert r.status_code == 404

    # Only the sharer (or an admin) renames or unshares.
    r = await client.patch(
        f"/api/codex/shares/{share_id}", json={"title": "Mine now"}, headers=ctx["bob"]
    )
    assert r.status_code == 403
    r = await client.patch(
        f"/api/codex/shares/{share_id}",
        json={"title": "Login fix (final)", "description": "Root cause + patch"},
        headers=ctx["alice"],
    )
    assert r.status_code == 200, r.text
    assert r.json()["description"] == "Root cause + patch"
    r = await client.delete(f"/api/codex/shares/{share_id}", headers=ctx["bob"])
    assert r.status_code == 403
    r = await client.delete(f"/api/codex/shares/{share_id}", headers=ctx["alice"])
    assert r.status_code == 200, r.text
    r = await client.get(f"/api/codex/shares/{share_id}", headers=ctx["dave"])
    assert r.status_code == 404
    assert r.json()["error"]["code"] == "CODEX_SHARE_NOT_FOUND"
    r = await client.get(
        "/api/codex/shares/lookup",
        params={"node_id": bob_node, "thread_id": "f1"},
        headers=ctx["bob"],
    )
    assert r.json()["fork_origin"] is None
    # Admins can remove anyone's share.
    assert (await client.get("/api/codex/shares", headers=admin)).json() == []
    (other,) = (await client.get("/api/codex/shares", headers=ctx["alice"])).json()
    assert other["can_manage"] is True
    r = await client.delete(f"/api/codex/shares/{other['share_id']}", headers=admin)
    assert r.status_code == 200, r.text


@pytest.mark.asyncio
async def test_shares_need_module_permission(env: Env) -> None:
    client, _srv, admin = env
    from tests.support.auth import create_user

    erin = await create_user(client, admin, username="erin", permissions=[])
    r = await client.get("/api/codex/shares", headers=erin)
    assert r.status_code == 403
