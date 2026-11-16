"""Workspace messaging: OpenIM logins, contacts and group creation."""

from __future__ import annotations

import json
from dataclasses import replace
from typing import Any

import httpx

from octop.config import OpenIMConfig
from octop.infra.openim.client import OpenIMClient
from octop.infra.openim.service import OpenIMService
from octop.infra.server import OctopServer
from tests.support.auth import create_user

Env = tuple[httpx.AsyncClient, OctopServer, dict[str, str]]


class FakeOpenIM:
    """Just enough of the OpenIM v3.8 REST API to drive the service."""

    def __init__(self) -> None:
        self.users: dict[str, str] = {}
        self.groups: list[dict[str, Any]] = []
        self.messages: list[dict[str, Any]] = []

    def handler(self, request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content or b"{}")
        path = request.url.path
        if path == "/auth/get_admin_token":
            assert body == {"secret": "s3cret", "userID": "imAdmin"}
            return self._ok({"token": "admin-token", "expireTimeSeconds": 86400})
        assert request.headers["token"] == "admin-token"
        assert request.headers["operationID"]
        if path == "/user/account_check":
            results = [
                {"userID": u, "accountStatus": 1 if u in self.users else 0}
                for u in body["checkUserIDs"]
            ]
            return self._ok({"results": results})
        if path == "/user/user_register":
            for u in body["users"]:
                if u["userID"] in self.users:
                    return httpx.Response(200, json={"errCode": 1102, "errMsg": "registered"})
                self.users[u["userID"]] = u["nickname"]
            return self._ok(None)
        if path == "/auth/get_user_token":
            assert body["platformID"] == 5
            return self._ok({"token": f"tok-{body['userID']}", "expireTimeSeconds": 1})
        if path == "/group/create_group":
            members = [body["ownerUserID"], *body["memberUserIDs"]]
            assert all(m in self.users for m in members)
            group = {**body["groupInfo"], "groupID": f"g{len(self.groups) + 1}"}
            self.groups.append({**body, "groupInfo": group})
            return self._ok({"groupInfo": group})
        if path == "/msg/send_msg":
            self.messages.append(body)
            return self._ok({"serverMsgID": "m1"})
        return httpx.Response(404)

    @staticmethod
    def _ok(data: Any) -> httpx.Response:
        return httpx.Response(200, json={"errCode": 0, "errMsg": "", "data": data})


def _enable(srv: OctopServer) -> FakeOpenIM:
    fake = FakeOpenIM()
    cfg = OpenIMConfig(
        api_url="http://openim.internal:10002",
        ws_url="ws://openim.internal:10001",
        client_api_url="https://im.example.com/api",
        client_ws_url="wss://im.example.com/ws",
        secret="s3cret",
    )
    assert srv.config is not None and srv.services is not None
    srv.config = replace(srv.config, openim=cfg)
    client = OpenIMClient(
        cfg.api_url, cfg.secret, cfg.admin_user_id, transport=httpx.MockTransport(fake.handler)
    )
    srv._openim = OpenIMService(cfg, srv.services, client)
    return fake


async def _ids(client: httpx.AsyncClient, auth: dict[str, str]) -> dict[str, int]:
    r = await client.get("/api/im/contacts", headers=auth)
    assert r.status_code == 200, r.text
    return {c["username"]: c["user_id"] for c in r.json()}


async def test_not_configured(env: Env) -> None:
    client, _srv, admin = env
    r = await client.get("/api/im/status", headers=admin)
    assert r.json() == {"enabled": False}
    r = await client.post("/api/im/session", headers=admin)
    assert r.status_code == 503
    assert r.json()["error"]["code"] == "IM_NOT_CONFIGURED"


async def test_session_registers_once_and_uses_browser_addresses(env: Env) -> None:
    client, srv, admin = env
    fake = _enable(srv)
    alice = await create_user(client, admin, username="alice")
    assert (await client.get("/api/im/status", headers=alice)).json() == {"enabled": True}

    for _ in range(2):
        r = await client.post("/api/im/session", headers=alice)
        assert r.status_code == 200, r.text
    out = r.json()
    assert out["user_id"].startswith("octop_")
    assert out["token"] == f"tok-{out['user_id']}"
    assert (out["platform_id"], out["api_addr"], out["ws_addr"]) == (
        5,
        "https://im.example.com/api",
        "wss://im.example.com/ws",
    )
    assert fake.users == {out["user_id"]: "alice"}


async def test_topic_group_registers_members_and_posts_kickoff(env: Env) -> None:
    client, srv, admin = env
    fake = _enable(srv)
    alice = await create_user(client, admin, username="alice")
    await create_user(client, admin, username="bob")
    await create_user(client, admin, username="carol")
    ids = await _ids(client, alice)

    r = await client.post(
        "/api/im/groups",
        json={
            "member_user_ids": [ids["bob"], ids["carol"], ids["alice"]],
            "topic": "Export CSV",
            "description": "Users want CSV export",
        },
        headers={**alice, "Accept-Language": "en"},
    )
    assert r.status_code == 200, r.text
    out = r.json()
    assert out == {
        "group_id": "g1",
        "conversation_id": "sg_g1",
        "name": "Export CSV",
        "member_count": 3,
    }
    created = fake.groups[0]
    assert created["ownerUserID"] == f"octop_{ids['alice']}"
    assert sorted(created["memberUserIDs"]) == sorted(
        [f"octop_{ids['bob']}", f"octop_{ids['carol']}"]
    )
    assert created["groupInfo"]["groupType"] == 2
    assert json.loads(created["groupInfo"]["ex"])["kind"] == "topic"
    [msg] = fake.messages
    assert (msg["sendID"], msg["groupID"], msg["sessionType"], msg["contentType"]) == (
        f"octop_{ids['alice']}",
        "g1",
        3,
        101,
    )
    assert msg["content"]["content"] == "Requirement: Export CSV\n\nUsers want CSV export"


async def test_group_needs_another_member_and_known_users(env: Env) -> None:
    client, srv, admin = env
    _enable(srv)
    alice = await create_user(client, admin, username="alice")
    ids = await _ids(client, alice)
    r = await client.post(
        "/api/im/groups", json={"member_user_ids": [ids["alice"]], "name": "Me"}, headers=alice
    )
    assert r.status_code == 400
    assert r.json()["error"]["code"] == "IM_GROUP_INVALID"
    r = await client.post(
        "/api/im/groups", json={"member_user_ids": [999999], "name": "Ghost"}, headers=alice
    )
    assert r.status_code == 404


async def test_requirement_group_uses_the_codex_ticket(env: Env) -> None:
    client, srv, admin = env
    fake = _enable(srv)
    codex = ["codex_hub"]
    alice = await create_user(client, admin, username="alice", permissions=codex)
    await create_user(client, admin, username="bob", permissions=codex)
    outsider = await create_user(client, admin, username="erin", permissions=codex)
    ids = await _ids(client, alice)
    r = await client.post("/api/codex/teams", json={"name": "Core"}, headers=alice)
    tid = r.json()["team_id"]
    r = await client.post(
        f"/api/codex/teams/{tid}/nodes", json={"name": "laptop", "shared": True}, headers=alice
    )
    node_id = r.json()["node"]["node_id"]
    r = await client.post(
        f"/api/codex/nodes/{node_id}/threads/t1/requirement",
        json={"title": "Export CSV", "content": "Add CSV export"},
        headers=alice,
    )
    assert r.status_code == 200, r.text
    number = r.json()["number"]

    body = {"member_user_ids": [ids["bob"]], "requirement": {"node_id": node_id, "thread_id": "t1"}}
    # Someone who cannot see the machine cannot open a group about it.
    r = await client.post("/api/im/groups", json=body, headers=outsider)
    assert r.status_code == 404
    r = await client.post(
        "/api/im/groups",
        json={**body, "requirement": {"node_id": node_id, "thread_id": "t2"}},
        headers=alice,
    )
    assert r.json()["error"]["code"] == "CODEX_REQUIREMENT_NOT_FOUND"

    r = await client.post("/api/im/groups", json=body, headers={**alice, "Accept-Language": "zh"})
    assert r.status_code == 200, r.text
    assert r.json()["name"] == f"{number} Export CSV"
    ex = json.loads(fake.groups[0]["groupInfo"]["ex"])
    assert (ex["kind"], ex["node_id"], ex["thread_id"], ex["number"]) == (
        "codex_requirement",
        node_id,
        "t1",
        number,
    )
    assert fake.messages[-1]["content"]["content"] == f"需求 {number}：Export CSV\n\nAdd CSV export"
