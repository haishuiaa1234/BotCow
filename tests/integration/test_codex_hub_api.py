"""Codex Hub: teams, roles, machine registration and the relay sockets."""

from __future__ import annotations

import asyncio
import json
from typing import Any

import httpx
import pytest
from starlette.websockets import WebSocketDisconnect

from octop.infra.server import OctopServer
from tests.support.auth import create_user, resolve_user_id
from tests.support.http import ASGIWebSocketSession, ws_connect, ws_token

Env = tuple[httpx.AsyncClient, OctopServer, dict[str, str]]
# Codex Hub is a role-granted module ("Workbench / Codex Hub").
_CODEX = ["codex_hub", "codex_requirement"]


async def _team_with_node(
    client: httpx.AsyncClient, admin: dict[str, str], *, shared: bool = True
) -> dict[str, Any]:
    alice = await create_user(client, admin, username="alice", permissions=_CODEX)
    bob = await create_user(client, admin, username="bob", permissions=_CODEX)
    carol = await create_user(client, admin, username="carol", permissions=_CODEX)
    dave = await create_user(client, admin, username="dave", permissions=_CODEX)
    r = await client.post("/api/codex/teams", json={"name": "Core"}, headers=alice)
    assert r.status_code == 200, r.text
    team = r.json()
    assert team["my_role"] == "owner"
    tid = team["team_id"]
    for username, role in (("bob", "member"), ("carol", "viewer")):
        r = await client.post(
            f"/api/codex/teams/{tid}/members",
            json={"username": username, "role": role},
            headers=alice,
        )
        assert r.status_code == 200, r.text
    r = await client.post(
        f"/api/codex/teams/{tid}/nodes",
        json={"name": "alice-laptop", "shared": shared},
        headers=alice,
    )
    assert r.status_code == 200, r.text
    created = r.json()
    assert created["token"].startswith("cxn_")
    ctx = {
        "team_id": tid,
        "node_id": created["node"]["node_id"],
        "token": created["token"],
        "alice": alice,
        "bob": bob,
        "carol": carol,
        "dave": dave,
    }
    if shared:
        await _grant(client, client._octop_app.state.octop_server, ctx, "bob")  # type: ignore[attr-defined]
    return ctx


def _connector(client: httpx.AsyncClient, token: str) -> Any:
    return ws_connect(client._octop_app, f"/api/codex/connector/ws?token={token}")  # type: ignore[attr-defined]


async def _grant(
    client: httpx.AsyncClient,
    server: OctopServer,
    ctx: dict[str, Any],
    username: str,
    thread: str | None = None,
) -> None:
    uid = next(row.id for row in server.services.user_repo.list() if row.username == username)
    node = ctx["node_id"]
    path = (
        f"/api/session-share/codex/{thread}/grants?resource_id={node}"
        if thread
        else f"/api/session-share/machine/{node}/grants"
    )
    res = await client.post(
        path,
        headers=ctx["alice"],
        json={
            "subjects": [{"type": "user", "id": str(uid)}],
            "permission": "read" if thread else "chat",
        },
    )
    assert res.status_code == 200, res.text


def _browser(client: httpx.AsyncClient, node_id: str, auth: dict[str, str]) -> Any:
    return ws_connect(
        client._octop_app,  # type: ignore[attr-defined]
        f"/api/codex/nodes/{node_id}/ws?token={ws_token(auth)}",
    )


async def _online(conn: ASGIWebSocketSession) -> None:
    await conn.send_json({"t": "hello", "hostname": "box", "codex_version": "codex 9.9"})
    welcome = await conn.receive_json()
    assert welcome["t"] == "welcome"


async def _next_op(ws: ASGIWebSocketSession, op: str) -> dict[str, Any]:
    while True:
        frame = await ws.receive_json()
        if frame.get("op") == op:
            return frame


@pytest.mark.asyncio
async def test_bot_catalog_and_live_session_revocation(env: Env) -> None:
    client, srv, admin = env
    ctx = await _team_with_node(client, admin, shared=False)
    node = ctx["node_id"]
    alice, dave = ctx["alice"], ctx["dave"]
    dave_id = next(row.id for row in srv.services.user_repo.list() if row.username == "dave")
    subject = {"type": "user", "id": str(dave_id)}
    path = "/api/session-share/codex/report"
    query = {"resource_id": node}
    directory = (await client.get("/api/codex/bots", headers=dave)).json()
    assert [(b["node_id"], b["access"]) for b in directory] == [(node, "none")]

    async with _connector(client, ctx["token"]) as connector:
        await _online(connector)
        async with _browser(client, node, dave) as viewer:
            assert (await _next_op(viewer, "hello"))["access"] == "none"
            await viewer.send_json(
                {"op": "call", "id": 1, "method": "thread/read", "params": {"threadId": "report"}}
            )
            assert (await _next_op(viewer, "error"))["id"] == 1
            res = await client.post(
                path + "/grants",
                headers=alice,
                params=query,
                json={"subjects": [subject], "permission": "read"},
            )
            assert res.status_code == 200, res.text
            await viewer.send_json({"op": "call", "id": 2, "method": "thread/list", "params": {}})
            rpc = await connector.receive_json()
            assert rpc["m"]["method"] == "thread/read"
            assert rpc["m"]["params"] == {"threadId": "report", "includeTurns": False}
            await connector.send_json(
                {
                    "t": "rpc",
                    "m": {
                        "id": rpc["m"]["id"],
                        "result": {
                            "thread": {"id": "report", "turns": [{"text": "not in the directory"}]}
                        },
                    },
                }
            )
            assert (await _next_op(viewer, "result"))["result"]["data"] == [{"id": "report"}]
            for thread in ("private", "report"):
                await connector.send_json(
                    {
                        "t": "rpc",
                        "m": {
                            "method": "item/agentMessage/delta",
                            "params": {"threadId": thread, "delta": thread},
                        },
                    }
                )
            assert (await _next_op(viewer, "event"))["thread_id"] == "report"
            await viewer.send_json(
                {"op": "call", "id": 3, "method": "turn/start", "params": {"threadId": "report"}}
            )
            assert (await _next_op(viewer, "error"))["id"] == 3

            # Older mentions were stored as read-only grants with a question.
            alice_id = next(
                row.id for row in srv.services.user_repo.list() if row.username == "alice"
            )
            srv.services.session_share_repo.upsert_share(
                session_kind="codex",
                resource_id=node,
                session_id="report",
                owner_user_id=alice_id,
                subject_type="user",
                subject_id=str(dave_id),
                permission="read",
                requested_by=alice_id,
                question="Please review this report",
            )
            state = (await client.get(path, headers=dave, params=query)).json()
            assert state["permission"] == state["shares"][0]["permission"] == "chat"
            directory = (await client.get("/api/codex/bots", headers=dave)).json()
            assert directory[0]["access"] == "view"
            assert directory[0]["visible_thread_ids"] == ["report"]

            for method, params, forwarded in (
                (
                    "thread/resume",
                    {"excludeTurns": True, "cwd": "elsewhere"},
                    {"excludeTurns": True},
                ),
                (
                    "turn/start",
                    {"input": [{"type": "text", "text": "Thanks"}], "cwd": "elsewhere"},
                    {"input": [{"type": "text", "text": "Thanks"}]},
                ),
            ):
                await viewer.send_json(
                    {
                        "op": "call",
                        "id": method,
                        "method": method,
                        "params": {"threadId": "report", **params},
                    }
                )
                call = await connector.receive_json()
                assert call["m"]["method"] == method
                assert call["m"]["params"] == {"threadId": "report", **forwarded}
                await _reply(connector, call["m"], {})
                assert (await _next_op(viewer, "result"))["id"] == method

            for method, params in (
                ("turn/start", {"threadId": "private"}),
                ("thread/start", {"threadId": "report"}),
                (
                    "turn/start",
                    {"threadId": "report", "input": [{"type": "localImage", "path": "secret"}]},
                ),
            ):
                await viewer.send_json(
                    {"op": "call", "id": method, "method": method, "params": params}
                )
                assert (await _next_op(viewer, "error"))["id"] == method

            res = await client.post(path + "/close", headers=alice, params=query)
            assert res.status_code == 200, res.text
            await viewer.send_json(
                {"op": "call", "id": 4, "method": "thread/read", "params": {"threadId": "report"}}
            )
            assert (await _next_op(viewer, "error"))["message"] == "SHARE_REVOKED"
            state = (await client.get(path, headers=dave, params=query)).json()
            assert state["status"] == "revoked" and state["can_request_again"]
            body = {
                "session_kind": "codex",
                "session_id": "report",
                "resource_id": node,
                "permission": "read",
            }
            req, repeat = await asyncio.gather(
                client.post("/api/session-share/requests", headers=dave, json=body),
                client.post("/api/session-share/requests", headers=dave, json=body),
            )
            assert req.status_code == repeat.status_code == 200, (req.text, repeat.text)
            rid = req.json()["request_id"]
            assert (await client.get(path, headers=dave, params=query)).json()["request_pending"]
            assert repeat.json()["request_id"] == rid
            pending = (await client.get("/api/session-share/requests", headers=alice)).json()
            assert [(row["request_id"], row["subject"]["id"]) for row in pending] == [
                (rid, str(dave_id))
            ]
            assert (
                await client.post(
                    f"/api/session-share/requests/{rid}/approve",
                    headers=alice,
                    json={"permission": "read"},
                )
            ).status_code == 200
            assert (await client.get(path, headers=dave, params=query)).json()[
                "permission"
            ] == "read"
            assert (await client.get("/api/session-share/requests", headers=alice)).json() == []
            await viewer.send_json(
                {"op": "call", "id": 5, "method": "thread/read", "params": {"threadId": "report"}}
            )
            call = await connector.receive_json()
            await _reply(connector, call["m"], {"thread": {"id": "report"}})
            assert (await _next_op(viewer, "result"))["result"]["thread"]["id"] == "report"

            res = await client.post(
                f"/api/session-share/machine/{node}/grants",
                headers=alice,
                json={"subjects": [subject]},
            )
            assert res.status_code == 200, res.text
            directory = (await client.get("/api/codex/bots", headers=dave)).json()
            assert directory[0]["access"] == "operate"
            assert directory[0]["visible_thread_ids"] is None
            await viewer.send_json(
                {
                    "op": "call",
                    "id": 6,
                    "method": "turn/start",
                    "params": {"threadId": "private", "input": [{"type": "text", "text": "hello"}]},
                }
            )
            call = await connector.receive_json()
            assert call["m"]["method"] == "turn/start"
            assert call["m"]["params"]["threadId"] == "private"
            await _reply(connector, call["m"], {"turn": {"id": "new-turn"}})
            assert (await _next_op(viewer, "result"))["result"]["turn"]["id"] == "new-turn"


@pytest.mark.asyncio
async def test_publish_thread_agent_requires_grant_and_machine_access(env: Env) -> None:
    client, server, admin = env
    ctx = await _team_with_node(client, admin)
    path = f"/api/codex/nodes/{ctx['node_id']}/threads/t1/publish-agent"
    body = {"name": "Report assistant", "instructions": "Review the report for missing fields."}
    assert (await client.post(path, headers=ctx["bob"], json=body)).status_code == 403
    owner = await create_user(
        client, admin, username="publisher", permissions=["codex_hub", "codex_publish_agent"]
    )
    assert (await client.post(path, headers=owner, json=body)).status_code == 403
    members = f"/api/codex/teams/{ctx['team_id']}/members"
    response = await client.post(
        members, headers=ctx["alice"], json={"username": "publisher", "role": "viewer"}
    )
    assert response.status_code == 200
    assert (await client.post(path, headers=owner, json=body)).status_code == 403
    roster = (await client.get(members, headers=ctx["alice"])).json()
    member_id = next(m["user_id"] for m in roster if m["username"] == "publisher")
    response = await client.patch(
        f"{members}/{member_id}", headers=ctx["alice"], json={"role": "member"}
    )
    assert response.status_code == 200
    assert (await client.post(path, headers=owner, json=body)).status_code == 403
    await _grant(client, server, ctx, "publisher")
    response = await client.post(path, headers=owner, json=body)
    assert response.status_code == 201, response.text
    assert server.services is not None
    row = server.services.published_expert_repo.get_by_source_agent_id(response.json()["agent_id"])
    assert row is not None and row.name == body["name"]
    files = server.services.control_file_repo
    assert files.get(files.PUBLISHED_EXPERT, row.id, "SOUL.md") == body["instructions"].encode()
    schema = client._octop_app.openapi()  # type: ignore[attr-defined]
    route = schema["paths"]["/api/codex/nodes/{node_id}/threads/{thread_id}/publish-agent"]["post"]
    assert route["summary"] and "201" in route["responses"]
    assert (
        await client.get(path.replace("/publish-agent", "/requirement/draft"), headers=owner)
    ).status_code == 403


@pytest.mark.asyncio
async def test_workbench_lists_machine_owner_and_responsible_person(env: Env) -> None:
    client, _server, admin = env
    ctx = await _team_with_node(client, admin)
    url = f"/api/codex/teams/{ctx['team_id']}/nodes"
    headers = ctx["alice"]

    default = await client.get(url, headers=headers)
    assert default.status_code == 200, default.text
    [node] = default.json()
    assert (node["owner_username"], node["responsible_name"]) == ("alice", "alice")

    bob = await resolve_user_id(client, admin, "bob")
    assigned = await client.put(
        f"/api/task-center/responsible/codex/{ctx['node_id']}",
        headers=headers,
        json={"user_id": bob},
    )
    assert assigned.status_code == 200, assigned.text

    updated = await client.get(url, headers=headers)
    assert updated.status_code == 200, updated.text
    [node] = updated.json()
    assert (node["owner_username"], node["responsible_name"]) == ("alice", "bob")


@pytest.mark.asyncio
async def test_team_roles_and_membership(env: Env) -> None:
    client, _srv, admin = env
    ctx = await _team_with_node(client, admin)
    tid = ctx["team_id"]

    r = await client.get(f"/api/codex/teams/{tid}/members", headers=ctx["bob"])
    assert {m["username"]: m["role"] for m in r.json()} == {
        "alice": "owner",
        "bob": "member",
        "carol": "viewer",
    }
    # Managers pick new members from the user directory.
    r = await client.get(f"/api/codex/teams/{tid}/member-candidates", headers=ctx["alice"])
    assert r.status_code == 200, r.text
    candidates = {c["username"]: c for c in r.json()}
    assert "dave" in candidates
    assert not {"alice", "bob", "carol"} & set(candidates)
    assert candidates["dave"]["has_access"] is True
    r = await client.get(f"/api/codex/teams/{tid}/member-candidates", headers=ctx["bob"])
    assert r.status_code == 403
    # Members cannot manage the roster; outsiders cannot see the team.
    r = await client.post(
        f"/api/codex/teams/{tid}/members",
        json={"username": "dave", "role": "member"},
        headers=ctx["bob"],
    )
    assert r.status_code == 403
    r = await client.get(f"/api/codex/teams/{tid}/nodes", headers=ctx["dave"])
    assert r.status_code == 404
    # Viewers cannot register machines.
    r = await client.post(f"/api/codex/teams/{tid}/nodes", json={"name": "c"}, headers=ctx["carol"])
    assert r.status_code == 403
    # Bob can leave on his own; the owner cannot be removed.
    me = await client.get("/api/codex/teams", headers=ctx["bob"])
    assert [t["my_role"] for t in me.json()] == ["member"]
    owner_id = bob_id = None
    for m in (await client.get(f"/api/codex/teams/{tid}/members", headers=ctx["alice"])).json():
        if m["username"] == "alice":
            owner_id = m["user_id"]
        if m["username"] == "bob":
            bob_id = m["user_id"]
    r = await client.delete(f"/api/codex/teams/{tid}/members/{owner_id}", headers=ctx["alice"])
    assert r.status_code == 403
    r = await client.delete(f"/api/codex/teams/{tid}/members/{bob_id}", headers=ctx["bob"])
    assert r.status_code == 200
    assert (await client.get("/api/codex/teams", headers=ctx["bob"])).json() == []


@pytest.mark.asyncio
async def test_module_permission_required(env: Env) -> None:
    client, _srv, admin = env
    ctx = await _team_with_node(client, admin)
    erin = await create_user(client, admin, username="erin", permissions=[])
    r = await client.get(
        f"/api/codex/teams/{ctx['team_id']}/member-candidates", headers=ctx["alice"]
    )
    assert {c["username"]: c["has_access"] for c in r.json()}["erin"] is False
    r = await client.get("/api/codex/teams", headers=erin)
    assert r.status_code == 403
    assert r.json()["error"]["details"]["permission"] == "codex_hub"
    # Admins bypass module permissions.
    assert (await client.get("/api/codex/teams", headers=admin)).status_code == 200
    # Team membership alone is not enough: the machine socket is refused too.
    r = await client.post(
        f"/api/codex/teams/{ctx['team_id']}/members",
        json={"username": "erin", "role": "member"},
        headers=ctx["alice"],
    )
    assert r.status_code == 200
    async with _browser(client, ctx["node_id"], erin) as viewer:
        assert (await viewer.receive_json())["access"] == "none"


@pytest.mark.asyncio
async def test_relay_calls_events_and_approvals(env: Env) -> None:
    client, srv, admin = env
    ctx = await _team_with_node(client, admin)
    nid = ctx["node_id"]
    await _grant(client, srv, ctx, "carol", "t1")

    async with _connector(client, ctx["token"]) as conn:
        await _online(conn)
        r = await client.get(f"/api/codex/teams/{ctx['team_id']}/nodes", headers=ctx["bob"])
        node = r.json()[0]
        assert node["online"] is True
        assert node["access"] == "operate"
        assert node["codex_version"] == "codex 9.9"

        async with (
            _browser(client, nid, ctx["bob"]) as bob,
            _browser(client, nid, ctx["carol"]) as carol,
        ):
            hello = await bob.receive_json()
            assert hello["op"] == "hello" and hello["online"] is True
            assert hello["access"] == "operate"
            assert (await carol.receive_json())["access"] == "view"

            # Allowed call: forwarded with execution-policy overrides stripped.
            await bob.send_json(
                {
                    "op": "call",
                    "id": 1,
                    "method": "thread/start",
                    "params": {"cwd": "/repo", "sandbox": "danger-full-access"},
                }
            )
            rpc = await _expect_rpc(conn, "thread/list")
            await _reply(conn, rpc, {"data": [{"cwd": "/repo"}]})
            rpc = await _expect_rpc(conn, "project/list")
            await _reply(conn, rpc, {"data": [{"id": "p1", "roots": [{"path": "/repo"}]}]})
            rpc = await _expect_rpc(conn, "fs/readDirectory")
            await _reply(conn, rpc, {"entries": []})
            rpc = await _expect_rpc(conn, "project/list")
            await _reply(conn, rpc, {"data": [{"id": "p1", "roots": [{"path": "/repo"}]}]})
            frame = await conn.receive_json()
            assert frame["t"] == "rpc"
            rpc = frame["m"]
            assert rpc["method"] == "thread/start"
            assert rpc["params"] == {"cwd": "/repo", "projectId": "p1"}
            await conn.send_json(
                {"t": "rpc", "m": {"id": rpc["id"], "result": {"thread": {"id": "t1"}}}}
            )
            res = await _next_op(bob, "result")
            assert res == {"op": "result", "id": 1, "result": {"thread": {"id": "t1"}}}

            # Blocked methods never reach the machine.
            await bob.send_json({"op": "call", "id": 2, "method": "account/logout"})
            err = await _next_op(bob, "error")
            assert err["id"] == 2 and err["code"] == "FORBIDDEN"
            await carol.send_json({"op": "call", "id": 3, "method": "turn/start", "params": {}})
            err = await _next_op(carol, "error")
            assert err["id"] == 3

            # Notifications fan out to every viewer of the node.
            await conn.send_json(
                {
                    "t": "rpc",
                    "m": {
                        "method": "item/agentMessage/delta",
                        "params": {"threadId": "t1", "delta": "hi"},
                    },
                }
            )
            for ws in (bob, carol):
                ev = await _next_op(ws, "event")
                assert ev["method"] == "item/agentMessage/delta"
                assert ev["thread_id"] == "t1"

            # A reader can receive this thread's messages and cannot approve commands.
            await conn.send_json(
                {
                    "t": "rpc",
                    "m": {
                        "id": 42,
                        "method": "item/commandExecution/requestApproval",
                        "params": {"threadId": "t1", "command": "rm -rf build"},
                    },
                }
            )
            req = await _next_op(bob, "request")
            await carol.send_json(
                {
                    "op": "respond",
                    "id": 4,
                    "request_id": req["request_id"],
                    "result": {"decision": "accept"},
                }
            )
            assert (await _next_op(carol, "error"))["id"] == 4
            await bob.send_json(
                {
                    "op": "respond",
                    "id": 5,
                    "request_id": req["request_id"],
                    "result": {"decision": "decline"},
                }
            )
            reply = await conn.receive_json()
            assert reply == {"t": "rpc", "m": {"id": 42, "result": {"decision": "decline"}}}
            assert (await _next_op(bob, "result"))["id"] == 5

    assert srv.services is not None
    rows = srv.services.audit_repo.query(actor="bob", limit=50)
    actions = {(row.actor, row.action) for row in rows}
    assert ("bob", "codex_hub.rpc.thread/start") in actions
    assert ("bob", "codex_hub.rpc.respond.item/commandExecution/requestApproval") in actions


@pytest.mark.asyncio
async def test_private_node_and_token_rotation(env: Env) -> None:
    client, _srv, admin = env
    ctx = await _team_with_node(client, admin, shared=False)
    nid = ctx["node_id"]

    # Private machine: visible as view-only (access=none) so members can request sharing.
    r = await client.get(f"/api/codex/teams/{ctx['team_id']}/nodes", headers=ctx["bob"])
    assert r.status_code == 200
    bob_nodes = r.json()
    assert len(bob_nodes) == 1
    assert bob_nodes[0]["node_id"] == nid
    assert bob_nodes[0]["shared"] is False
    assert bob_nodes[0]["access"] == "none"
    assert bob_nodes[0]["mine"] is False
    async with _browser(client, nid, ctx["bob"]) as viewer:
        assert (await viewer.receive_json())["access"] == "none"

    # Bob requests shared access and Alice approves it.
    req = await client.post(
        f"/api/session-share/machine/{nid}/requests",
        json={"reason": "need access"},
        headers=ctx["bob"],
    )
    assert req.status_code == 200, req.text
    req_id = req.json()["request_id"]
    approved = await client.post(
        f"/api/session-share/requests/{req_id}/approve",
        json={"permission": "chat"},
        headers=ctx["alice"],
    )
    assert approved.status_code == 200, approved.text
    r_after = await client.get(f"/api/codex/teams/{ctx['team_id']}/nodes", headers=ctx["bob"])
    assert r_after.json()[0]["access"] == "operate"
    with pytest.raises(WebSocketDisconnect):
        async with _connector(client, "cxn_wrong"):
            pass

    async with _connector(client, ctx["token"]) as conn:
        await _online(conn)
        r = await client.post(f"/api/codex/nodes/{nid}/token", headers=ctx["alice"])
        assert r.status_code == 200
        assert r.json()["token"] != ctx["token"]
        with pytest.raises(WebSocketDisconnect):
            await conn.receive_json()
    with pytest.raises(WebSocketDisconnect):
        async with _connector(client, ctx["token"]):
            pass


async def test_connect_scripts_are_public(env: Env) -> None:
    client, _server, _admin = env
    for path, needle in (
        ("/api/codex/connect.sh", "OCTOP_CODEX_TOKEN"),
        ("/api/codex/connect.ps1", "OCTOP_CODEX_TOKEN"),
        ("/api/codex/connector.py", "def main("),
        ("/api/codex/claude-connect.sh", "OCTOP_CODEX_TOKEN"),
        ("/api/codex/claude-connect.ps1", "OCTOP_CODEX_TOKEN"),
        ("/api/codex/claude-connector.py", "def main("),
        ("/api/codex/antigravity-connect.sh", "OCTOP_CODEX_TOKEN"),
        ("/api/codex/antigravity-connect.ps1", "OCTOP_CODEX_TOKEN"),
        ("/api/codex/antigravity-connector.py", "def main("),
    ):
        r = await client.get(path)
        assert r.status_code == 200, (path, r.text)
        assert needle in r.text
        assert "\r\n" not in r.text


async def test_windows_setup_download(env: Env) -> None:
    client, _server, admin = env
    path = "/api/codex/windows-setup.exe"
    assert (await client.get(path)).status_code == 401

    response = await client.get(path, headers=admin)
    assert response.status_code == 200
    assert response.headers["content-type"] == "application/vnd.microsoft.portable-executable"
    assert "workspace-codex-setup.exe" in response.headers["content-disposition"]
    assert response.content.startswith(b"MZ")


async def _expect_rpc(conn: ASGIWebSocketSession, method: str) -> dict[str, Any]:
    frame = await conn.receive_json()
    assert frame["t"] == "rpc" and frame["m"]["method"] == method, frame
    return dict(frame["m"])


async def _reply(conn: ASGIWebSocketSession, rpc: dict[str, Any], result: Any) -> None:
    await conn.send_json({"t": "rpc", "m": {"id": rpc["id"], "result": result}})


@pytest.mark.asyncio
async def test_workspace_files_git_and_terminal(env: Env) -> None:
    client, srv, admin = env
    ctx = await _team_with_node(client, admin)
    nid = ctx["node_id"]
    await _grant(client, srv, ctx, "carol")

    async with _connector(client, ctx["token"]) as conn:
        await conn.send_json({"t": "hello", "hostname": "box", "platform": "Windows AMD64"})
        assert (await conn.receive_json())["t"] == "welcome"
        async with (
            _browser(client, nid, ctx["alice"]) as alice,
            _browser(client, nid, ctx["bob"]) as bob,
            _browser(client, nid, ctx["carol"]) as carol,
        ):
            for ws in (alice, bob, carol):
                await _next_op(ws, "hello")

            # Viewer reads a file inside a workspace: the hub learns the
            # workspaces from the node first, then relays the read.
            await carol.send_json(
                {"op": "call", "id": 1, "method": "fs/readFile", "params": {"path": "d:/repo/a.py"}}
            )
            rpc = await _expect_rpc(conn, "thread/list")
            await _reply(conn, rpc, {"data": [{"cwd": "D:\\repo"}]})
            rpc = await _expect_rpc(conn, "project/list")
            await _reply(conn, rpc, {"data": []})
            rpc = await _expect_rpc(conn, "fs/readFile")
            await _reply(conn, rpc, {"dataBase64": "aGk="})
            assert (await _next_op(carol, "result"))["result"] == {"dataBase64": "aGk="}

            # Outside the workspaces, or credential files: refused locally.
            for i, path in ((2, "D:/other/x.txt"), (3, "D:/repo/.env")):
                await carol.send_json(
                    {"op": "call", "id": i, "method": "fs/readFile", "params": {"path": path}}
                )
                assert (await _next_op(carol, "error"))["code"] == "FORBIDDEN"
            # ...unless the thread being viewed mentions that exact path.
            await carol.send_json(
                {
                    "op": "call",
                    "id": 20,
                    "method": "fs/readFile",
                    "params": {"path": "D:/repo/../docs/spec.md", "octopThreadId": "t1"},
                }
            )
            rpc = await _expect_rpc(conn, "thread/read")
            assert rpc["params"] == {"threadId": "t1", "includeTurns": True}
            await _reply(
                conn,
                rpc,
                {
                    "thread": {
                        "id": "t1",
                        "cwd": "D:\\repo",
                        "turns": [
                            {
                                "items": [
                                    {
                                        "type": "agentMessage",
                                        "text": "See [spec](D:\\docs\\spec.md:3)",
                                    }
                                ]
                            }
                        ],
                    }
                },
            )
            rpc = await _expect_rpc(conn, "fs/readFile")
            assert rpc["params"] == {"path": "d:/docs/spec.md", "octopCitedPath": "d:/docs/spec.md"}
            await _reply(conn, rpc, {"dataBase64": "aGk="})
            assert (await _next_op(carol, "result"))["result"] == {"dataBase64": "aGk="}
            for i, path in ((21, "D:/docs/other.md"), (22, "D:/docs")):
                await carol.send_json(
                    {
                        "op": "call",
                        "id": i,
                        "method": "fs/readFile",
                        "params": {"path": path, "octopThreadId": "t1"},
                    }
                )
                assert (await _next_op(carol, "error"))["code"] == "FORBIDDEN"
            # Listings hide credential-like entries from teammates.
            await carol.send_json(
                {"op": "call", "id": 4, "method": "fs/readDirectory", "params": {"path": "D:/repo"}}
            )
            rpc = await _expect_rpc(conn, "fs/readDirectory")
            await _reply(conn, rpc, {"entries": [{"fileName": ".env"}, {"fileName": "src"}]})
            listing = (await _next_op(carol, "result"))["result"]
            assert listing == {"entries": [{"fileName": "src"}]}

            # Git: teammates read through fixed commands, only the owner writes.
            await bob.send_json({"op": "git", "id": 5, "action": "status", "cwd": "D:/repo"})
            rpc = await _expect_rpc(conn, "command/exec")
            assert rpc["params"]["command"][-4:] == [
                "status",
                "--porcelain=v1",
                "-b",
                "--untracked-files=all",
            ]
            assert "sandboxPolicy" not in rpc["params"]
            await _reply(conn, rpc, {"exitCode": 0, "stdout": "## main\n M a.py\n", "stderr": ""})
            rpc = await _expect_rpc(conn, "command/exec")
            assert rpc["params"]["command"][-2:] == ["rev-parse", "--show-toplevel"]
            await _reply(conn, rpc, {"exitCode": 0, "stdout": "D:/repo\n", "stderr": ""})
            status = (await _next_op(bob, "result"))["result"]
            assert status["branch"] == "main" and status["files"][0]["path"] == "a.py"
            assert status["root"] == "D:/repo"
            await bob.send_json(
                {
                    "op": "git",
                    "id": 6,
                    "action": "commit",
                    "cwd": "D:/repo",
                    "args": {"message": "x"},
                }
            )
            assert (await _next_op(bob, "error"))["code"] == "FORBIDDEN"
            await bob.send_json({"op": "call", "id": 7, "method": "fs/writeFile", "params": {}})
            assert (await _next_op(bob, "error"))["code"] == "FORBIDDEN"
            await alice.send_json(
                {
                    "op": "git",
                    "id": 8,
                    "action": "commit",
                    "cwd": "D:/repo",
                    "args": {"message": "x"},
                }
            )
            rpc = await _expect_rpc(conn, "command/exec")
            assert rpc["params"]["command"][-3:] == ["commit", "-m", "x"]
            assert rpc["params"]["sandboxPolicy"] == {"type": "dangerFullAccess"}
            await _reply(conn, rpc, {"exitCode": 0, "stdout": "[main 1a2b] x", "stderr": ""})
            assert (await _next_op(alice, "result"))["result"]["ok"] is True

            # Terminal: owner only, a PTY shell bound to the spawning browser.
            await bob.send_json({"op": "call", "id": 9, "method": "process/spawn", "params": {}})
            assert (await _next_op(bob, "error"))["code"] == "FORBIDDEN"
            await alice.send_json(
                {"op": "call", "id": 10, "method": "process/spawn", "params": {"cwd": "D:/repo"}}
            )
            rpc = await _expect_rpc(conn, "process/spawn")
            assert rpc["params"]["command"][0] == "powershell.exe"
            assert rpc["params"]["tty"] is True and rpc["params"]["cwd"] == "D:/repo"
            handle = rpc["params"]["processHandle"]
            await _reply(conn, rpc, {})
            assert (await _next_op(alice, "result"))["result"] == {"processHandle": handle}
            await conn.send_json(
                {
                    "t": "rpc",
                    "m": {
                        "method": "process/outputDelta",
                        "params": {"processHandle": handle, "deltaBase64": "UFM+"},
                    },
                }
            )
            await conn.send_json(
                {"t": "rpc", "m": {"method": "thread/started", "params": {"thread": {"id": "t9"}}}}
            )
            ev = await _next_op(alice, "event")
            assert ev["method"] == "process/outputDelta"
            # Bob's next event is the shared one: terminal output never reached him.
            assert (await _next_op(bob, "event"))["method"] == "thread/started"
            await alice.send_json(
                {
                    "op": "call",
                    "id": 11,
                    "method": "process/writeStdin",
                    "params": {"processHandle": "web-not-mine", "deltaBase64": "eA=="},
                }
            )
            assert (await _next_op(alice, "error"))["code"] == "FORBIDDEN"

    assert srv.services is not None
    actions = {row.action for row in srv.services.audit_repo.query(actor="alice", limit=50)}
    assert {"codex_hub.rpc.git.commit", "codex_hub.rpc.process/spawn"} <= actions


@pytest.mark.asyncio
async def test_thread_requirement_submit_update_and_view(
    env: Env, monkeypatch: pytest.MonkeyPatch
) -> None:
    from octop.infra.codex_hub.requirements import (
        Hospital,
        HospitalDirectory,
        PlatformReceipt,
        RequirementDraft,
    )

    updates: list[tuple[RequirementDraft, int, str]] = []
    fail_update = False

    class Platform:
        async def hospitals(self, q: str) -> HospitalDirectory:
            if q == "示例":
                return HospitalDirectory(items=[Hospital(id=7, name="示例医院", projectId="J147")])
            assert q == "医院"
            return HospitalDirectory(items=[Hospital(id=7, name="示例医院", projectId=None)])

        async def submit(self, draft: RequirementDraft, *, idempotency_key: str) -> PlatformReceipt:
            assert draft.conversation_id == "t1"
            return PlatformReceipt(number="REQ-20261118-001")

        async def get(self, number: str) -> dict[str, Any]:
            return {
                "revision": 1,
                "editable": True,
                "hospitalProjectId": "J147",
                "title": "Export CSV",
                "description": "Add CSV export",
                "acceptanceCriteria": "A CSV file downloads",
                "files": [{"fileName": "original.docx"}],
                "images": [{"name": "screenshot.png"}],
            }

        async def update(
            self, number: str, draft: RequirementDraft, *, revision: int, idempotency_key: str
        ) -> PlatformReceipt:
            from octop.infra.errors import ErrorCode, OctopError

            if fail_update:
                raise OctopError(ErrorCode.CODEX_REQUIREMENT_PLATFORM_ERROR, "platform unavailable")
            updates.append((draft, revision, idempotency_key))
            return PlatformReceipt(
                number=number,
                scoring_passed=True,
                score=88,
                score_summary="材料较完整",
                score_suggestions=("补充异常分支",),
            )

    monkeypatch.setattr("octop.api.routers.codex_hub.platform_from_config", lambda _: Platform())
    client, srv, admin = env
    ctx = await _team_with_node(client, admin)
    await _grant(client, srv, ctx, "carol", "t1")
    path = f"/api/codex/nodes/{ctx['node_id']}/threads/t1/requirement"

    hospitals = f"/api/codex/nodes/{ctx['node_id']}/requirements/hospitals"
    assert (await client.get(hospitals, headers=ctx["carol"])).status_code == 403
    assert (await client.get(hospitals, headers=ctx["dave"])).status_code == 403
    r = await client.get(hospitals, params={"q": "医院"}, headers=ctx["bob"])
    assert r.status_code == 200 and r.json()["items"][0]["projectId"] is None
    assert (
        await client.get(hospitals, params={"q": "a" * 201}, headers=ctx["bob"])
    ).status_code == 422

    r = await client.get(path, headers=ctx["bob"])
    assert r.status_code == 200 and r.json() is None
    body = {
        "hospital_project_id": "J147",
        "title": "Export CSV",
        "description": "Add CSV export",
        "acceptance_criteria": "A CSV file downloads",
    }
    edit_body = {**body, "expected_revision": 1}
    r = await client.put(path, json=edit_body, headers=ctx["bob"])
    assert r.status_code == 404
    assert r.json()["error"]["code"] == "CODEX_REQUIREMENT_NOT_FOUND"
    # Viewers watch but cannot submit; outsiders cannot see the machine.
    r = await client.post(path, json=body, headers=ctx["carol"])
    assert r.status_code == 403
    r = await client.get(f"{path}/draft", headers=ctx["carol"])
    assert r.status_code == 403
    # AI summaries: operators only, and only the three summarized fields.
    r = await client.get(f"{path}/suggestions/title", headers=ctx["carol"])
    assert r.status_code == 403
    r = await client.get(f"{path}/suggestions/hospital_project_id", headers=ctx["bob"])
    assert r.status_code == 422
    r = await client.get(path, headers=ctx["dave"])
    assert r.status_code == 403

    r = await client.post(path, json=body, headers=ctx["bob"])
    assert r.status_code == 200, r.text
    req = r.json()
    assert req["number"] == "REQ-20261118-001"
    assert (req["status"], req["progress"], req["result"]) == ("submitted", 0, None)
    assert req["content"] == "Add CSV export\n\n【验收条件】\nA CSV file downloads"
    assert [(e["kind"], e["by"], e["hospital_project_id"]) for e in req["events"]] == [
        ("submitted", "bob", "J147")
    ]
    r = await client.post(path, json={**body, "title": "again"}, headers=ctx["bob"])
    assert r.status_code == 409
    assert r.json()["error"]["code"] == "CODEX_REQUIREMENT_EXISTS"

    r = await client.get(f"{path}/edit", headers=ctx["alice"])
    assert r.status_code == 200, r.text
    assert r.json()["expected_revision"] == 1
    assert r.json()["description"] == "Add CSV export"
    assert r.json()["existing_attachments"] == ["original.docx", "screenshot.png"]
    r = await client.get(f"{path}/edit", headers=ctx["carol"])
    assert r.status_code == 403
    r = await client.put(path, json=edit_body, headers=ctx["carol"])
    assert r.status_code == 403
    r = await client.put(path, json={**edit_body, "expected_revision": 0}, headers=ctx["alice"])
    assert r.status_code == 422

    r = await client.put(
        path,
        json={
            **edit_body,
            "title": "Export CSV + XLSX",
            "description": "Both formats",
            "acceptance_criteria": "",
            "document": {"name": "new.docx", "content": "ZG9jeA=="},
        },
        headers=ctx["alice"],
    )
    assert r.status_code == 200, r.text
    updated = r.json()
    assert updated["number"] == req["number"]
    assert updated["title"] == "Export CSV + XLSX"
    assert [e["kind"] for e in updated["events"]] == ["submitted", "updated", "scorePassed"]
    assert updated["events"][-1]["score_summary"] == "材料较完整"
    assert updated["events"][-1]["score_suggestions"] == ["补充异常分支"]
    assert updated["status"] == "submitted"
    assert updates[0][1] == 1
    assert updates[0][0].conversation_id == "t1"
    assert updates[0][0].attachments["document"][0].name == "new.docx"
    assert len(updates[0][2]) <= 128
    fail_update = True
    r = await client.put(path, json=edit_body, headers=ctx["alice"])
    assert r.status_code == 502
    r = await client.get(path, headers=ctx["carol"])
    assert r.json()["content"] == "Both formats"
    assert r.json()["events"] == updated["events"]
    schema = client._octop_app.openapi()  # type: ignore[attr-defined]
    assert schema["paths"]["/api/codex/nodes/{node_id}/threads/{thread_id}/requirement/edit"][
        "get"
    ]["summary"]
    assert (
        "expected_revision" in schema["components"]["schemas"]["RequirementUpdateBody"]["required"]
    )
    # The session list reads every requirement on the machine at once.
    listing = f"/api/codex/nodes/{ctx['node_id']}/requirements"
    r = await client.get(listing, headers=ctx["carol"])
    assert r.status_code == 200, r.text
    assert [(x["thread_id"], x["number"]) for x in r.json()] == [("t1", req["number"])]
    r = await client.get(listing, headers=ctx["dave"])
    assert r.status_code == 200 and r.json() == []
    submitted = "/api/codex/requirements/submitted"
    r = await client.get(submitted, headers=ctx["bob"])
    assert r.status_code == 200, r.text
    assert r.json()["items"] == [
        {
            "requirement_id": req["requirement_id"],
            "number": req["number"],
            "node_id": ctx["node_id"],
            "thread_id": "t1",
            "title": "Export CSV + XLSX",
            "status": "submitted",
            "score_passed": True,
        }
    ]
    for hospital in (" j147 ", "示例"):
        filtered = await client.get(submitted, params={"hospital": hospital}, headers=ctx["bob"])
        assert filtered.status_code == 200, filtered.text
        assert filtered.json()["items"] == r.json()["items"]
    unrelated = await client.get(submitted, params={"hospital": "医院"}, headers=ctx["bob"])
    assert unrelated.status_code == 200, unrelated.text
    assert unrelated.json()["items"] == []
    r = await client.get(
        submitted, params={"hospital": "not a visible hospital"}, headers=ctx["alice"]
    )
    assert r.status_code == 200 and r.json()["items"] == []
    # Another thread on the same machine starts clean.
    r = await client.get(path.replace("/t1/", "/t2/"), headers=ctx["bob"])
    assert r.json() is None

    # Withdrawing frees the thread for a new submission; viewers cannot withdraw.
    r = await client.delete(path, headers=ctx["carol"])
    assert r.status_code == 403
    r = await client.delete(path, headers=ctx["bob"])
    assert r.status_code == 200, r.text
    r = await client.get(path, headers=ctx["bob"])
    assert r.json() is None
    r = await client.delete(path, headers=ctx["bob"])
    assert r.status_code == 404
    assert r.json()["error"]["code"] == "CODEX_REQUIREMENT_NOT_FOUND"
    r = await client.post(path, json=body, headers=ctx["bob"])
    assert r.status_code == 200, r.text
    grants = f"/api/session-share/machine/{ctx['node_id']}/grants"
    r = await client.get(grants, headers=ctx["alice"])
    assert r.status_code == 200, r.text
    (grant,) = r.json()
    r = await client.delete(f"/api/session-share/{grant['share_id']}", headers=ctx["alice"])
    assert r.status_code == 204, r.text
    r = await client.get(submitted, headers=ctx["bob"])
    assert r.status_code == 200 and r.json()["items"] == []
    assert srv.services is not None
    actions = {row.action for row in srv.services.audit_repo.query(actor="bob", limit=50)}
    assert "codex_hub.requirement.withdraw" in actions

    r = await client.delete(f"/api/codex/nodes/{ctx['node_id']}", headers=ctx["alice"])
    assert r.status_code == 200, r.text


@pytest.mark.asyncio
async def test_requirement_async_score_refresh_keeps_origin_and_revision(
    env: Env, monkeypatch: pytest.MonkeyPatch
) -> None:
    from octop.infra.codex_hub.requirements import HttpRequirementPlatform

    client, server, admin = env
    ctx = await _team_with_node(client, admin)
    await _grant(client, server, ctx, "carol", "t-score")
    path = f"/api/codex/nodes/{ctx['node_id']}/threads/t-score/requirement"
    result: dict[str, Any] = {
        "requirementNo": "REQ-SCORE-001",
        "revision": 1,
        "scoringPassed": None,
        "assessment": {"status": "SCORING", "score": None, "summary": "等待评分"},
    }
    calls: list[str] = []
    unavailable = False

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(request.method)
        assert request.headers["Authorization"] == "Bearer test-score-token"
        if request.method in ("POST", "PATCH"):
            assert json.loads(request.content)["conversationId"] == "t-score"
        if unavailable:
            return httpx.Response(503, json={"message": "unavailable"})
        return httpx.Response(201 if request.method == "POST" else 200, json=result)

    platform = HttpRequirementPlatform(
        "https://req.example", "test-score-token", transport=httpx.MockTransport(handler)
    )
    monkeypatch.setattr("octop.api.routers.codex_hub.platform_from_config", lambda _: platform)
    created = await client.post(
        path,
        headers=ctx["bob"],
        json={
            "hospital_project_id": "J147",
            "title": "Export",
            "description": "Add export",
        },
    )
    assert created.status_code == 200, created.text
    pending = created.json()
    assert calls == ["POST"]  # Saved immediately, before the scorer completes.
    assert pending["events"][0]["platform_url"] == "https://req.example"
    assert pending["events"][-1]["kind"] == "scorePending"

    unavailable = True
    cached = await client.get(path, headers=ctx["carol"])
    assert cached.status_code == 200 and cached.json() == pending
    unavailable = False
    result.update(assessment={"status": "FAILED", "summary": "评分服务暂不可用", "score": None})
    failed = (await client.get(path, headers=ctx["carol"])).json()
    assert failed["events"][-1]["kind"] == "scoreFailed"
    assert failed["status"] == "submitted"

    result.update(
        revision=2,
        scoringPassed=True,
        assessment={
            "score": {"total": 91, "summary": "材料完整"},
            "improvements": ["补充异常分支"],
        },
    )
    stale = (await client.get(path, headers=ctx["carol"])).json()
    assert stale == failed  # A later platform revision is not this submission's score.
    result["revision"] = 1

    platform.url = "https://another.example"
    before = len(calls)
    assert (await client.get(path, headers=ctx["bob"])).json() == {**failed, "can_accept": True}
    assert (await client.get(path + "/edit", headers=ctx["bob"])).status_code == 502
    assert len(calls) == before  # Never look up a test number in a different environment.
    platform.url = "https://req.example"

    final = (await client.get(path, headers=ctx["carol"])).json()
    assert final["events"][-1]["kind"] == "scorePassed"
    assert final["events"][-1]["score"] == 91
    assert final["events"][-1]["score_summary"] == "材料完整"
    assert final["events"][-1]["score_suggestions"] == ["补充异常分支"]
    before = len(calls)
    assert (await client.get(path, headers=ctx["bob"])).json() == {**final, "can_accept": True}
    assert len(calls) == before + 1  # Completed scores are refreshed for delivery state.

    # Updating invalidates the old passing score and persists the new pending revision.
    result.update(
        revision=2,
        scoringPassed=None,
        assessment={"status": "SCORING", "summary": "重新评分", "score": None},
    )
    updated = await client.put(
        path,
        headers=ctx["bob"],
        json={
            "expected_revision": 1,
            "hospital_project_id": "J147",
            "title": "Export again",
            "description": "Update export",
        },
    )
    assert updated.status_code == 200, updated.text
    assert updated.json()["events"][-1]["kind"] == "scorePending"
    listing = (await client.get("/api/codex/requirements/submitted", headers=ctx["bob"])).json()
    assert listing["items"][0]["score_passed"] is None
    result.update(scoringPassed=False, assessment={"score": {"total": 48, "summary": "需补充材料"}})
    rejected = (await client.get(path, headers=ctx["bob"])).json()
    assert rejected["events"][-1]["kind"] == "scoreRejected"
    assert rejected["status"] == "rejected"


@pytest.mark.asyncio
@pytest.mark.parametrize("missing_criteria", [False, True])
@pytest.mark.parametrize("priority", [None, "gpt-6-sol", "disabled"])
async def test_requirement_batch_reads_once_and_uses_priority(
    env: Env, monkeypatch: pytest.MonkeyPatch, missing_criteria: bool, priority: str | None
) -> None:
    client, srv, admin = env
    assert srv.services is not None
    srv.services.provider_repo.create(
        name="openai",
        kind="openai",
        api_key="sk-test",
        base_url="https://api.example.com/v1",
        models_json='[{"id":"gpt-6-sol","enabled":true},{"id":"disabled","enabled":false}]',
    )
    if priority is not None:
        srv.services.settings_repo.set_active_model("openai", priority)
    expected_ref = "openai/gpt-6-sol" if priority == "gpt-6-sol" else None
    ctx = await _team_with_node(client, admin)
    path = f"/api/codex/nodes/{ctx['node_id']}/threads/t1/requirement/suggestions"
    prompts: list[str] = []
    reads: list[str] = []
    specs: list[str | None] = []

    class Models:
        model_ref = ""

        def get(self, spec: str | None) -> Models:
            specs.append(spec)
            self.model_ref = spec or "local-193/summary"
            return self

        async def ainvoke_text(self, prompt: str, **_kwargs: Any) -> str:
            prompts.append(prompt)
            if "<<<TITLE>>>" in prompt:
                answer = "<<<TITLE>>>\nTitle\n<<<DESCRIPTION>>>\n<<<CANDIDATE>>>\nDescription"
                if not missing_criteria:
                    answer += "\n<<<ACCEPTANCE_CRITERIA>>>\n<<<CANDIDATE>>>\nCriteria"
                return answer
            assert "验收条件（" in prompt
            return "Criteria"

    async def read_thread(_relay: Any, _node: str, thread: str) -> tuple[dict, list]:
        reads.append(thread)
        return {}, [{"items": [{"type": "agentMessage", "text": "Example conversation"}]}]

    monkeypatch.setattr("octop.api.routers.codex_hub.require_host_models", lambda _: Models())
    monkeypatch.setattr("octop.infra.codex_hub.requirements.read_thread", read_thread)
    denied = await client.get(path, headers=ctx["carol"])
    assert denied.status_code == 403
    assert not reads and not prompts

    response = await client.get(path, headers=ctx["bob"])
    assert response.status_code == 200, response.text
    result = response.json()
    assert specs == [expected_ref] * (2 if missing_criteria else 1)
    assert all(
        field["model_ref"] == (expected_ref or "local-193/summary") for field in result.values()
    )
    assert result["title"]["candidates"] == ["Title"]
    assert result["description"]["candidates"] == ["Description"]
    assert result["acceptance_criteria"]["candidates"] == ["Criteria"]
    assert reads == ["t1"]
    assert len(prompts) == (4 if missing_criteria else 1)

    response = await client.get(f"{path}/acceptance_criteria", headers=ctx["bob"])
    assert response.status_code == 200, response.text
    assert response.json()["model_ref"] == (expected_ref or "local-193/summary")
    assert specs[-1] == expected_ref


@pytest.mark.asyncio
async def test_thread_requirement_draft_reads_the_conversation(env: Env) -> None:
    client, _srv, admin = env
    ctx = await _team_with_node(client, admin)
    path = f"/api/codex/nodes/{ctx['node_id']}/threads/t1/requirement/draft"

    r = await client.get(path, headers=ctx["bob"])
    assert r.status_code == 503  # machine offline

    async with _connector(client, ctx["token"]) as conn:
        await _online(conn)
        task = asyncio.create_task(client.get(path, headers=ctx["bob"]))
        rpc = await _expect_rpc(conn, "thread/read")
        assert rpc["params"] == {"threadId": "t1", "includeTurns": True}
        await _reply(
            conn,
            rpc,
            {
                "thread": {
                    "id": "t1",
                    "name": "J147 小结自动填充",
                    "turns": [
                        {
                            "items": [
                                {
                                    "type": "userMessage",
                                    "content": [
                                        {
                                            "type": "text",
                                            "text": "医院项目号：J147，参考 J200 的做法，"
                                            "把 Consultation_Brief 填进检测小结。\n"
                                            "验收条件：\n为空时隐藏标题。",
                                        }
                                    ],
                                },
                                {"type": "agentMessage", "text": "好的。"},
                            ]
                        }
                    ],
                }
            },
        )
        r = await task
    assert r.status_code == 200, r.text
    draft = r.json()
    assert [c["value"] for c in draft["hospital_project_id"]] == ["J147", "J200"]
    assert draft["title"][0] == {"value": "J147 小结自动填充", "source": "thread"}
    assert draft["description"][0]["value"].startswith("医院项目号：J147")
    assert draft["acceptance_criteria"] == [{"value": "为空时隐藏标题。", "source": "user"}]
    assert draft["files"] == []


@pytest.mark.asyncio
async def test_thread_requirement_submit_reads_attachments_and_links_the_source(
    env: Env,
) -> None:
    client, _srv, admin = env
    ctx = await _team_with_node(client, admin)
    path = f"/api/codex/nodes/{ctx['node_id']}/threads/t1/requirement"
    body = {
        "hospital_project_id": "J147",
        "title": "小结自动填充",
        "description": "把 Consultation_Brief 填进检测小结。",
        "source_url": "https://octop.example/workbench/codex?node=n&thread=t1",
        "report_templates": [{"path": r"D:\work\模板.docx"}],
        "positive_examples": [{"name": "阳性.xlsx", "content": "aGVsbG8="}],
        "images": [{"ref": "fig1", "name": "位置.png", "content": "aGVsbG8="}],
    }
    thread = {
        "thread": {
            "id": "t1",
            "cwd": r"D:\work",
            "turns": [
                {
                    "items": [
                        {
                            "type": "userMessage",
                            "content": [{"type": "text", "text": r"模板见 D:\work\模板.docx"}],
                        }
                    ]
                }
            ],
        }
    }

    async with _connector(client, ctx["token"]) as conn:
        await _online(conn)
        # A path the conversation never names is refused before anything is read.
        bad = {**body, "report_templates": [{"path": "D:/secret/other.docx"}]}
        task = asyncio.create_task(client.post(path, json=bad, headers=ctx["bob"]))
        await _reply(conn, await _expect_rpc(conn, "thread/read"), thread)
        r = await task
        assert r.status_code == 400, r.text
        assert r.json()["error"]["code"] == "CODEX_REQUIREMENT_ATTACHMENT_INVALID"

        task = asyncio.create_task(client.post(path, json=body, headers=ctx["bob"]))
        await _reply(conn, await _expect_rpc(conn, "thread/read"), thread)
        rpc = await _expect_rpc(conn, "fs/readFile")
        assert rpc["params"] == {"path": "d:/work/模板.docx"}
        await _reply(conn, rpc, {"dataBase64": "ZG9jeA=="})
        r = await task
    assert r.status_code == 200, r.text
    req = r.json()
    assert req["content"] == (
        "把 Consultation_Brief 填进检测小结。\n\n"
        "需求原文：[查看 Codex 会话](https://octop.example/workbench/codex?node=n&thread=t1)"
    )
    assert req["events"][0]["attachments"] == ["位置.png", "模板.docx", "阳性.xlsx"]
