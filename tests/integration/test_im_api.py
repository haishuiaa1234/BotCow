"""Workspace messaging: OpenIM logins, contacts and group creation."""

from __future__ import annotations

import asyncio
import base64
import json
from dataclasses import replace
from types import SimpleNamespace
from typing import Any

import httpx
import pytest
from langchain_core.messages import AIMessage, HumanMessage
from octop_harness.context_usage import estimate_tokens
from octop_harness.teams.processor import ReplyEvent
from octop_harness.teams.util import PeerCall
from pytest import MonkeyPatch

from octop.config import OpenIMConfig
from octop.infra.history.projection import message_inputs
from octop.infra.openim.bots import bot_user_id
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
        self.members: dict[str, set[str]] = {}
        self.ex: dict[tuple[str, str], str] = {}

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
                # OpenIM's IsLegalUserID: letters, digits and "_" only.
                if not u["nickname"] or not all(c.isalnum() or c == "_" for c in u["userID"]):
                    return httpx.Response(200, json={"errCode": 1001, "errMsg": "ArgsError"})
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
            gid = body["groupInfo"].get("groupID") or f"g{len(self.groups) + 1}"
            if gid in self.members:
                return httpx.Response(200, json={"errCode": 1201, "errMsg": "group exists"})
            group = {**body["groupInfo"], "groupID": gid}
            self.groups.append({**body, "groupInfo": group})
            self.members[group["groupID"]] = set(members)
            return self._ok({"groupInfo": group})
        if path == "/group/get_group_members_info":
            present = self.members.get(body["groupID"], set())
            gid = body["groupID"]
            members = [
                {"userID": u, "nickname": self.users.get(u, u), "ex": self.ex.get((gid, u), "")}
                for u in body["userIDs"]
                if u in present
            ]
            return self._ok({"members": members})
        if path == "/group/set_group_member_info":
            for m in body["members"]:
                assert m["userID"] in self.members[m["groupID"]]
                self.ex[(m["groupID"], m["userID"])] = m["ex"]
            return self._ok(None)
        if path == "/group/invite_user_to_group":
            current = self.members[body["groupID"]]
            assert not current & set(body["invitedUserIDs"]), "already a member"
            assert all(u in self.users for u in body["invitedUserIDs"])
            current.update(body["invitedUserIDs"])
            return self._ok(None)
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
    codex = ["codex_hub", "codex_requirement"]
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
        json={
            "hospital_project_id": "J147",
            "title": "Export CSV",
            "description": "Add CSV export",
        },
        headers=alice,
    )
    assert r.status_code == 200, r.text
    number = r.json()["number"]

    body = {"member_user_ids": [ids["bob"]], "requirement": {"node_id": node_id, "thread_id": "t1"}}
    # Someone who cannot see the machine cannot open a group about it.
    r = await client.post("/api/im/groups", json=body, headers=outsider)
    assert r.status_code == 403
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


async def _chat_thread(
    client: httpx.AsyncClient, srv: OctopServer, owner: dict[str, str], *, name: str = "private-bot"
) -> tuple[str, str]:
    """An expert chat thread with two messages of published history."""
    r = await client.post("/api/agents/from-expert/default", headers=owner, json={"name": name})
    assert r.status_code == 201, r.text
    agent_id = r.json()["agent_id"]
    r = await client.post(f"/api/agents/{agent_id}/threads", headers=owner)
    assert r.status_code == 201, r.text
    thread_id = r.json()["thread_id"]
    assert srv.services is not None
    repo = srv.services.thread_message_repo
    repo.replace_all(
        thread_id,
        message_inputs(
            [
                HumanMessage(content="How do we export CSV?", id="h1"),
                AIMessage(content="Add an export button.", id="a1"),
            ]
        ),
    )
    repo.mark_projection(thread_id, "ready")
    return agent_id, thread_id


async def test_chat_discussion_members_read_the_private_conversation(
    env_with_provider: Env,
) -> None:
    client, srv, admin = env_with_provider
    fake = _enable(srv)
    alice = await create_user(client, admin, username="alice")
    bob = await create_user(client, admin, username="bob")
    carol = await create_user(client, admin, username="carol")
    erin = await create_user(client, admin, username="erin")
    ids = await _ids(client, alice)
    agent_id, thread_id = await _chat_thread(client, srv, alice)

    # Bob cannot open the private expert or its thread directly.
    r = await client.get(f"/api/agents/{agent_id}/threads/{thread_id}/history", headers=bob)
    assert r.status_code in (403, 404)
    lookup = {"kind": "chat", "thread_id": thread_id}
    r = await client.get("/api/im/discussions/lookup", params=lookup, headers=alice)
    assert r.status_code == 200 and r.json() is None

    body = {
        "kind": "chat",
        "agent_id": agent_id,
        "thread_id": thread_id,
        "member_user_ids": [ids["bob"]],
    }
    # Only the conversation owner can open it up.
    r = await client.post(
        "/api/im/discussions", json={**body, "member_user_ids": [ids["carol"]]}, headers=bob
    )
    assert r.status_code == 403
    r = await client.post("/api/im/discussions", json=body, headers=alice)
    assert r.status_code == 200, r.text
    disc = r.json()
    assert (disc["kind"], disc["thread_id"], disc["is_owner"]) == ("chat", thread_id, True)
    assert disc["conversation_id"] == f"sg_{disc['group_id']}"
    ex = json.loads(fake.groups[0]["groupInfo"]["ex"])
    assert ex["discussion_id"] == disc["discussion_id"]
    assert fake.messages[-1]["groupID"] == disc["group_id"]

    # Bob, now a member, finds it and reads the conversation read-only.
    r = await client.get("/api/im/discussions/lookup", params=lookup, headers=bob)
    assert r.json()["discussion_id"] == disc["discussion_id"]
    assert r.json()["is_owner"] is False
    r = await client.get(f"/api/im/discussions/by-group/{disc['group_id']}", headers=bob)
    assert r.json()["thread_id"] == thread_id
    transcript = f"/api/im/discussions/{disc['discussion_id']}/transcript"
    r = await client.get(transcript, headers=bob)
    assert r.status_code == 200, r.text
    out = r.json()
    assert (out["kind"], out["loading"], out["has_more"]) == ("chat", False, False)
    texts = json.dumps(out["messages"], ensure_ascii=False)
    assert "How do we export CSV?" in texts
    assert "Add an export button." in texts
    # Each message carries its time (epoch ms) for the transcript view.
    assert all(isinstance(m.get("timestamp"), int) for m in out["messages"])

    # Outsiders see nothing.
    r = await client.get(transcript, headers=erin)
    assert r.status_code == 404
    r = await client.get("/api/im/discussions/lookup", params=lookup, headers=erin)
    assert r.json() is None

    # A member pulls in Carol: same group, Bob is not invited twice.
    r = await client.post(
        "/api/im/discussions",
        json={**body, "member_user_ids": [ids["carol"], ids["bob"]]},
        headers=bob,
    )
    assert r.status_code == 200, r.text
    assert r.json()["group_id"] == disc["group_id"]
    assert len(fake.groups) == 1
    r = await client.get(transcript, headers=carol)
    assert r.status_code == 200

    # Erin, not a member, cannot add people (or reach the conversation that way).
    r = await client.post(
        "/api/im/discussions", json={**body, "member_user_ids": [ids["carol"]]}, headers=erin
    )
    assert r.status_code == 403


async def test_chat_transcript_waits_for_history(env_with_provider: Env) -> None:
    client, srv, admin = env_with_provider
    _enable(srv)
    alice = await create_user(client, admin, username="alice")
    await create_user(client, admin, username="bob")
    ids = await _ids(client, alice)
    agent_id, thread_id = await _chat_thread(client, srv, alice)
    assert srv.services is not None
    srv.services.thread_message_repo.mark_projection(thread_id, "running")
    r = await client.post(
        "/api/im/discussions",
        json={
            "kind": "chat",
            "agent_id": agent_id,
            "thread_id": thread_id,
            "member_user_ids": [ids["bob"]],
        },
        headers=alice,
    )
    discussion_id = r.json()["discussion_id"]
    r = await client.get(f"/api/im/discussions/{discussion_id}/transcript", headers=alice)
    assert r.json()["loading"] is True
    assert r.json()["messages"] == []


async def test_codex_discussion_needs_operate_access(env: Env) -> None:
    client, srv, admin = env
    _enable(srv)
    codex = ["codex_hub", "codex_discussion"]
    alice = await create_user(client, admin, username="alice", permissions=codex)
    carol = await create_user(client, admin, username="carol", permissions=codex)
    await create_user(client, admin, username="bob")
    ids = await _ids(client, alice)
    r = await client.post("/api/codex/teams", json={"name": "Core"}, headers=alice)
    tid = r.json()["team_id"]
    r = await client.post(
        f"/api/codex/teams/{tid}/members",
        json={"username": "carol", "role": "viewer"},
        headers=alice,
    )
    assert r.status_code == 200, r.text
    r = await client.post(
        f"/api/codex/teams/{tid}/nodes", json={"name": "laptop", "shared": True}, headers=alice
    )
    node_id = r.json()["node"]["node_id"]
    body = {
        "kind": "codex",
        "node_id": node_id,
        "thread_id": "t1",
        "title": "Refactor exports",
        "member_user_ids": [ids["bob"]],
    }
    # Viewers watch the machine but cannot open its sessions to others.
    r = await client.post("/api/im/discussions", json=body, headers=carol)
    assert r.status_code == 403
    r = await client.post("/api/im/discussions", json=body, headers=alice)
    assert r.status_code == 200, r.text
    assert (r.json()["kind"], r.json()["node_id"], r.json()["title"]) == (
        "codex",
        node_id,
        "Refactor exports",
    )


async def test_codex_collaboration_does_not_share_private_history(env: Env) -> None:
    client, srv, admin = env
    im = _enable(srv)
    alice = await create_user(
        client, admin, username="alice", permissions=["codex_hub", "codex_discussion"]
    )
    bob = await create_user(client, admin, username="bob")
    ids = await _ids(client, alice)
    team = await client.post("/api/codex/teams", json={"name": "Core"}, headers=alice)
    node = await client.post(
        f"/api/codex/teams/{team.json()['team_id']}/nodes",
        json={"name": "laptop"},
        headers=alice,
    )
    created = await client.post(
        "/api/im/discussions",
        json={
            "kind": "codex_collaboration",
            "node_id": node.json()["node"]["node_id"],
            "thread_id": "private-thread",
            "title": "private title",
            "member_user_ids": [ids["bob"]],
        },
        headers=alice,
    )
    assert created.status_code == 200, created.text
    group = created.json()
    assert group["kind"] == "codex_collaboration"
    assert "private title" not in group["title"]
    assert "private title" not in str(im.messages)
    lookup = await client.get(f"/api/im/discussions/by-group/{group['group_id']}", headers=bob)
    assert lookup.json()["discussion_id"] == group["discussion_id"]
    transcript = await client.get(
        f"/api/im/discussions/{group['discussion_id']}/transcript", headers=bob
    )
    assert transcript.status_code == 404


@pytest.mark.parametrize("mode", ["recent", "summary", "summary_failure"])
async def test_collaboration_dispatch_shares_context_only_with_tagged_recipients(
    env: Env, monkeypatch: MonkeyPatch, mode: str
) -> None:
    client, srv, admin = env
    im = _enable(srv)
    alice = await create_user(
        client, admin, username="alice", permissions=["codex_hub", "codex_discussion"]
    )
    bob = await create_user(client, admin, username="bob")
    carol = await create_user(client, admin, username="carol")
    ids = await _ids(client, alice)
    node_id = await _codex_node(client, alice)
    created = await client.post(
        "/api/im/discussions",
        json={
            "kind": "codex_collaboration",
            "node_id": node_id,
            "thread_id": "private-thread",
            "member_user_ids": [ids["bob"], ids["carol"]],
            "node_ids": [node_id],
        },
        headers=alice,
    )
    assert created.status_code == 200, created.text
    group = created.json()
    report = b"item,total\nexport,42\n"
    share_url = "/api/session-share/codex/private-thread"
    share_params = {"resource_id": node_id}
    assert (await client.get(share_url, params=share_params, headers=bob)).json()[
        "permission"
    ] is None
    release = asyncio.Event()
    calls = await _attach_fake_codex(srv, node_id, report=report, release=release)
    relay = srv.codex_relay
    original = relay.call

    async def call(target: str, method: str, params: Any, **kwargs: Any) -> Any:
        if method == "thread/turns/list":
            assert target == node_id and params["threadId"] == "private-thread"
            assert params["itemsView"] == "full"
            return {
                "data": [
                    {
                        "status": "completed",
                        "items": [
                            {
                                "type": "userMessage",
                                "content": "private question",
                            },
                            {"type": "agentMessage", "text": "private answer"},
                            {"type": "commandExecution", "aggregatedOutput": "tool secret"},
                        ],
                    },
                    {
                        "status": "inProgress",
                        "items": [{"type": "agentMessage", "text": "unfinished"}],
                    },
                ]
            }
        return await original(target, method, params, **kwargs)

    monkeypatch.setattr(relay, "call", call)
    prompts: list[str] = []

    class SummaryModel:
        async def ainvoke_text(self, text: str, **kwargs: Any) -> str:
            prompts.append(text)
            if mode == "summary_failure":
                raise TimeoutError
            return "Decision: preserve the export format."

    assert srv.app_runtime is not None
    monkeypatch.setattr(srv.app_runtime.agent_registry.host_models, "get", lambda _: SummaryModel())
    path = f"/api/im/discussions/{group['discussion_id']}/dispatch"
    body = {
        "text": "Review this",
        "message_id": "group-message-123",
        "user_ids": [ids["bob"]],
        "bot_user_ids": [f"octop_codex_{node_id}"],
        "include_source_context": True,
        "summarize_source_context": mode != "recent",
    }
    denied = await client.post(path, json={**body, "user_ids": [ids["carol"]]}, headers=bob)
    assert denied.status_code == 403
    assert not im.messages and not prompts
    if mode == "recent":
        granted = await client.post(
            share_url + "/grants",
            params=share_params,
            headers=alice,
            json={"subjects": [{"type": "user", "id": str(ids["bob"])}], "permission": "read"},
        )
        assert granted.status_code == 200, granted.text
    response = await client.post(path, json=body, headers=alice)
    assert (await client.get(share_url, params=share_params, headers=bob)).json()[
        "permission"
    ] == "chat"
    assert (await client.get(share_url, params=share_params, headers=carol)).json()[
        "permission"
    ] is None
    [notification] = (await client.get("/api/session-share/incoming", headers=bob)).json()
    assert notification["question"] == body["text"]
    state = (await client.get(share_url, params=share_params, headers=alice)).json()
    assert {(s["subject"]["type"], s["subject"]["id"]) for s in state["shares"]} == {
        ("user", str(ids["bob"])),
        ("codex_node", node_id),
    }
    assert {s["permission"] for s in state["shares"]} == {"chat"}
    if mode != "recent":
        assert len(prompts) == 1 and "private answer" in prompts[0]
        assert "tool secret" not in prompts[0] and "unfinished" not in prompts[0]
    else:
        assert not prompts
    if mode == "summary_failure":
        assert response.status_code == 502
        assert response.json()["error"]["code"] == "IM_CONTEXT_SUMMARY_FAILED"
        assert not im.messages and not calls
        return
    assert response.status_code == 202, response.text
    tasks_url = f"/api/im/discussions/{group['discussion_id']}/tasks"
    try:
        for _ in range(150):
            rows = (await client.get(tasks_url, headers=bob)).json()["tasks"]
            if rows and rows[0]["status"] == "command":
                break
            await asyncio.sleep(0.02)
        [active] = rows
        assert active["status"] == "command"
        assert active["created_at"] > 0 and active["completed_at"] is None
        assert (active["steps_done"], active["steps_total"]) == (1, 2)
        assert active["execution"] is None
        assert "private step" not in str(active)
        duplicate = await client.post(
            path, json={**body, "user_ids": [], "include_source_context": False}, headers=alice
        )
        assert duplicate.status_code == 202
        assert (await client.get(tasks_url, headers=bob)).json()["total"] == 1
    finally:
        release.set()
    await _wait_for(lambda: len(im.messages) == 2)
    direct = [m for m in im.messages if m["recvID"]]
    assert len(direct) == 1 and direct[0]["recvID"] == f"octop_{ids['bob']}"
    assert direct[0]["sessionType"] == 1
    expected = "preserve the export format" if mode == "summary" else "private answer"
    assert expected in str(direct) and "tool secret" not in str(direct)
    assert all("private question" not in str(m) for m in im.messages if m["groupID"])
    turn = next(c for c in calls if c["method"] == "turn/start")
    prompt = turn["params"]["input"][0]["text"]
    assert expected in prompt
    if mode == "summary":
        assert "private question" not in prompt and "private answer" not in prompt
    assert "tool secret" not in prompt and "unfinished" not in prompt
    assert next(c for c in calls if c["method"] == "thread/start")["params"] == {"ephemeral": True}
    assert "thread_id" not in json.loads(im.ex[(group["group_id"], f"octop_codex_{node_id}")])
    meta = json.loads(im.messages[-1]["ex"])
    assert "codex_execution" not in meta
    [file] = meta["group_artifacts"]
    assert file["name"] == "Export report.csv"
    artifact_url = f"/api/im/groups/{group['group_id']}/artifacts/{file['id']}"
    tasks_url = f"/api/im/discussions/{group['discussion_id']}/tasks"
    for _ in range(100):
        page = await client.get(tasks_url, headers=bob)
        assert page.status_code == 200, page.text
        if page.json()["tasks"] and page.json()["tasks"][0]["status"] == "completed":
            break
        await asyncio.sleep(0.02)
    [task] = page.json()["tasks"]
    assert page.json()["completed"] == 1
    assert task["status"] == "completed"
    assert task["created_at"] == active["created_at"] <= task["completed_at"]
    assert meta["collaboration_task"] == task["task_id"]
    exact = f"{tasks_url}/{task['task_id']}"
    assert (await client.get(exact, headers=bob)).json()["result"] == "Fixed the export."
    assert (await client.get(exact, headers=admin)).status_code == 403
    assert (await client.get(f"{tasks_url}/missing", headers=bob)).status_code == 404
    assert task["instruction"] == body["text"]
    assert task["result"] == "Fixed the export."
    assert (task["steps_done"], task["steps_total"]) == (1, 2)
    assert "private answer" not in page.text
    assert (await client.get(tasks_url, headers=admin)).status_code == 403
    preview = await client.get(artifact_url, headers=bob)
    assert preview.status_code == 200 and preview.content == report
    assert (await client.get(artifact_url, headers=admin)).status_code == 403
    im.members[group["group_id"]].remove(f"octop_{ids['bob']}")
    assert (await client.get(artifact_url, headers=bob)).status_code == 404
    assert (
        await client.post(share_url + "/close", params=share_params, headers=alice)
    ).status_code == 200
    assert (await client.get(exact, headers=bob)).status_code == 403
    assert (await client.get(artifact_url, headers=bob)).status_code == 403
    assert (await client.get(share_url, params=share_params, headers=bob)).json()[
        "status"
    ] == "revoked"
    assert [m["content"]["content"] for m in im.messages if m["groupID"]] == [
        "@alice Fixed the export."
    ]


@pytest.mark.parametrize("mode", ["small", "large"])
async def test_collaboration_dispatch_compacts_oversized_group_context(
    env: Env, monkeypatch: MonkeyPatch, mode: str
) -> None:
    client, srv, admin = env
    _enable(srv)
    alice = await create_user(
        client, admin, username="alice", permissions=["codex_hub", "codex_discussion"]
    )
    await create_user(client, admin, username="bob")
    ids = await _ids(client, alice)
    node_id = await _codex_node(client, alice)
    created = await client.post(
        "/api/im/discussions",
        json={
            "kind": "codex_collaboration",
            "node_id": node_id,
            "thread_id": "context-thread",
            "member_user_ids": [ids["bob"]],
            "node_ids": [node_id],
        },
        headers=alice,
    )
    assert created.status_code == 200, created.text
    group = created.json()
    calls = await _attach_fake_codex(srv, node_id)

    class UnexpectedSummaryModel:
        async def ainvoke_text(self, *_args: Any, **_kwargs: Any) -> str:
            raise AssertionError("automatic context digest must not call a model")

    assert srv.app_runtime is not None
    monkeypatch.setattr(
        srv.app_runtime.agent_registry.host_models,
        "get",
        lambda _: UnexpectedSummaryModel(),
    )

    old = "old private detail " + ("x" * 480)
    tail = [f"tail-{i}: preserve this latest decision" for i in range(8)]
    context = (
        ["recent: keep this raw"]
        if mode == "small"
        else [
            *(f"history-{i}: {old}" for i in range(20)),
            *tail,
        ]
    )
    response = await client.post(
        f"/api/im/discussions/{group['discussion_id']}/dispatch",
        json={
            "text": "Review the current decision",
            "user_ids": [ids["bob"]],
            "bot_user_ids": [f"octop_codex_{node_id}"],
            "context": context,
            "include_source_context": False,
        },
        headers=alice,
    )
    assert response.status_code == 202, response.text
    if mode == "small":
        await _wait_for(lambda: any(c["method"] == "turn/start" for c in calls))
        prompt = next(c for c in calls if c["method"] == "turn/start")["params"]["input"][0]["text"]
        assert "recent: keep this raw" in prompt
        return
    await _wait_for(lambda: any(c["method"] == "turn/start" for c in calls))
    prompt = next(c for c in calls if c["method"] == "turn/start")["params"]["input"][0]["text"]
    assert "[Context digest v1]" in prompt
    assert "tail-7: preserve this latest decision" in prompt
    assert prompt.count("history-") < 20


async def test_collaboration_progress_keeps_offline_failure_and_durable_execution(env: Env) -> None:
    client, srv, admin = env
    fake = _enable(srv)
    user = await create_user(
        client, admin, username="owner", permissions=["codex_hub", "codex_discussion"]
    )
    node = await _codex_node(client, user)
    room = await client.post(
        "/api/im/discussions",
        headers=user,
        json={
            "kind": "codex_collaboration",
            "node_id": node,
            "thread_id": "source",
            "node_ids": [node],
        },
    )
    assert room.status_code == 200, room.text
    base = "/api/im/discussions/" + room.json()["discussion_id"]
    body = {"text": "Check export", "bot_user_ids": [f"octop_codex_{node}"]}
    assert (await client.post(base + "/dispatch", headers=user, json=body)).status_code == 202
    await _wait_for(lambda: len(fake.messages) == 1)
    await _attach_fake_codex(srv, node)
    assert (await client.post(base + "/dispatch", headers=user, json=body)).status_code == 202
    for _ in range(150):
        counts = (await client.get(base + "/tasks?limit=0", headers=user)).json()
        if counts["completed"] == 1:
            break
        await asyncio.sleep(0.02)
    assert counts == {"total": 2, "completed": 1, "tasks": []}
    rows = (await client.get(base + "/tasks", headers=user)).json()["tasks"]
    assert [row["status"] for row in rows] == ["completed", "failed"]
    assert rows[0]["execution"]["node"] == node and rows[0]["execution"]["thread"] == "ct1"
    assert rows[1]["execution"] is None and rows[1]["result"]


async def test_codex_discussion_uses_the_requirement_ticket(env: Env) -> None:
    client, srv, admin = env
    fake = _enable(srv)
    alice = await create_user(
        client,
        admin,
        username="alice",
        permissions=["codex_hub", "codex_discussion", "codex_requirement"],
    )
    await create_user(client, admin, username="bob")
    ids = await _ids(client, alice)
    r = await client.post("/api/codex/teams", json={"name": "Core"}, headers=alice)
    tid = r.json()["team_id"]
    r = await client.post(
        f"/api/codex/teams/{tid}/nodes", json={"name": "laptop", "shared": True}, headers=alice
    )
    node_id = r.json()["node"]["node_id"]
    r = await client.post(
        f"/api/codex/nodes/{node_id}/threads/t1/requirement",
        json={
            "hospital_project_id": "J147",
            "title": "Export CSV",
            "description": "Add CSV export",
        },
        headers=alice,
    )
    number = r.json()["number"]

    r = await client.post(
        "/api/im/discussions",
        json={
            "kind": "codex",
            "node_id": node_id,
            "thread_id": "t1",
            "title": "session name",
            "member_user_ids": [ids["bob"]],
        },
        headers={**alice, "Accept-Language": "zh"},
    )
    assert r.status_code == 200, r.text
    assert r.json()["title"] == f"{number} Export CSV"
    info = fake.groups[0]["groupInfo"]
    assert info["groupName"] == f"{number} Export CSV"
    assert info["introduction"] == "Add CSV export"
    assert json.loads(info["ex"])["number"] == number
    kickoff = fake.messages[-1]["content"]["content"]
    assert kickoff == (
        f"需求 {number}：Export CSV\n\nAdd CSV export\n\n在本群点「查看原对话」可只读查看完整对话。"
    )


# ── experts and Codex machines as group members ─────────────────────────────


async def _codex_node(client: httpx.AsyncClient, owner: dict[str, str]) -> str:
    r = await client.post("/api/codex/teams", json={"name": "Core"}, headers=owner)
    tid = r.json()["team_id"]
    r = await client.post(
        f"/api/codex/teams/{tid}/nodes", json={"name": "laptop", "shared": True}, headers=owner
    )
    node_id: str = r.json()["node"]["node_id"]
    return node_id


async def _attach_fake_codex(
    srv: OctopServer,
    node_id: str,
    *,
    report: bytes | None = None,
    release: asyncio.Event | None = None,
    answer: str = "Fixed the export.",
    roots: list[str] | None = None,
    mcp_server: str | None = None,
) -> list[dict[str, Any]]:
    """A connected machine whose every turn answers the same."""
    calls: list[dict[str, Any]] = []
    relay = srv.codex_relay
    tasks: set[asyncio.Task[None]] = set()

    async def send(frame: dict[str, Any]) -> None:
        m = frame["m"]
        calls.append(m)
        method = m["method"]
        result: Any = {}
        notes: list[dict[str, Any]] = []
        if method == "config/read":
            result = {"config": {"mcp_servers": {mcp_server: {}} if mcp_server else {}}}
        elif method == "mcpServerStatus/list":
            result = {
                "data": [{"name": mcp_server, "runtimeStatus": "disabled"}] if mcp_server else []
            }
        elif method == "thread/start":
            result = {"thread": {"id": "ct1", "ephemeral": bool(m["params"].get("ephemeral"))}}
            if report is not None:
                result["thread"]["cwd"] = "D:/work/project"
        elif method == "turn/start":
            result = {"turn": {"id": "turn1"}}
            item = {"type": "agentMessage", "id": "i1", "text": answer}
            notes = [
                {"method": "item/completed", "params": {"threadId": "ct1", "item": item}},
                {
                    "method": "turn/completed",
                    "params": {"threadId": "ct1", "turn": {"id": "turn1", "status": "completed"}},
                },
            ]
            if report is not None:
                notes.insert(
                    0,
                    {
                        "method": "item/completed",
                        "params": {
                            "threadId": "ct1",
                            "item": {
                                "type": "fileChange",
                                "changes": [
                                    {"path": "Export report.csv"},
                                    {"path": "../secret.csv"},
                                ],
                            },
                        },
                    },
                )
        elif method == "fs/getMetadata" and report is not None:
            assert m["params"]["path"] == "d:/work/project/Export report.csv"
            result = {"isFile": True, "isSymlink": False}
        elif method == "fs/readFile" and report is not None:
            assert m["params"]["path"] == "d:/work/project/Export report.csv"
            result = {"dataBase64": base64.b64encode(report).decode()}

        async def reply() -> None:
            await relay.on_node_message(link, {"id": m["id"], "result": result})
            if method == "turn/start" and release:
                await relay.on_node_message(
                    link,
                    {
                        "method": "turn/plan/updated",
                        "params": {
                            "threadId": "ct1",
                            "plan": [
                                {"step": "private step", "status": "completed"},
                                {"step": "verify", "status": "inProgress"},
                            ],
                        },
                    },
                )
                await relay.on_node_message(
                    link,
                    {
                        "method": "item/started",
                        "params": {"threadId": "ct1", "item": {"type": "commandExecution"}},
                    },
                )
                await release.wait()
            for n in notes:
                await relay.on_node_message(link, n)

        task = asyncio.get_running_loop().create_task(reply())
        tasks.add(task)
        task.add_done_callback(tasks.discard)

    link = await relay.attach_node(node_id, send, {"workspace_roots": roots or []})
    return calls


async def _wait_for(pred: Any) -> None:
    for _ in range(300):
        if pred():
            return
        await asyncio.sleep(0.01)
    raise AssertionError("timed out")


@pytest.mark.parametrize("edit_requested", [True, False])
async def test_markdown_collaboration_from_document_to_group_reply(
    env: Env, edit_requested: bool
) -> None:
    client, srv, admin = env
    im = _enable(srv)
    alice = await create_user(
        client, admin, username="alice", permissions=["codex_hub", "codex_discussion"]
    )
    node = await _codex_node(client, alice)
    bot = f"octop_codex_{node}"
    created = await client.post(
        "/api/im/discussions",
        json={
            "kind": "codex_collaboration",
            "node_id": node,
            "thread_id": "original",
            "member_user_ids": [],
            "node_ids": [node],
        },
        headers=alice,
    )
    assert created.status_code == 200, created.text
    room = created.json()
    url = f"/api/im/groups/{room['group_id']}/documents"
    body = {"source": "message:answer", "title": "Plan.md", "text": "计划😀\r\n原文\r\n结尾"}
    assert (await client.post(url, json=body, headers=admin)).status_code == 404
    doc = (await client.post(url, json=body, headers=alice)).json()
    assert doc["text"] == "计划😀\n原文\n结尾"
    doc_url = f"{url}/{doc['id']}"
    calls = await _attach_fake_codex(
        srv,
        node,
        answer=json.dumps({"answer": "Reviewed", "replacement": "新文"})
        if edit_requested
        else "Just a question.",
        roots=["D:/project"],
    )
    endpoint = f"/api/im/discussions/{room['discussion_id']}/dispatch"
    selection = {
        "id": doc["id"],
        "version": 1,
        "start": 4 if edit_requested else 0,
        "end": 6 if edit_requested else len(doc["text"]),
        "cwd": "D:/project",
    }
    dispatch = {
        "text": "Please revise." if edit_requested else "Explain.",
        "bot_user_ids": [bot],
        "selection": selection,
    }
    wrong = await client.post(
        endpoint, json={**dispatch, "selection": {**selection, "cwd": "D:/wrong"}}, headers=alice
    )
    assert wrong.status_code == 400
    result = await client.post(endpoint, json=dispatch, headers=alice)
    assert result.status_code == 202, result.text
    await _wait_for(lambda: any(m["sendID"] == bot for m in im.messages))
    answer = next(m for m in im.messages if m["sendID"] == bot)
    tasks_url = f"/api/im/discussions/{room['discussion_id']}/tasks"
    for _ in range(100):
        page = (await client.get(tasks_url, headers=alice)).json()
        if page["completed"]:
            break
        await asyncio.sleep(0.01)
    assert page["completed"] == 1 and page["tasks"][0]["instruction"] == dispatch["text"]
    metadata = json.loads(answer["ex"])
    assert metadata["markdown_document"] == doc["id"]
    started = next(c for c in calls if c["method"] == "thread/start")["params"]
    assert started["cwd"] == "D:/project" and started["sandbox"] == "read-only"
    prompt = next(c for c in calls if c["method"] == "turn/start")["params"]["input"][0]["text"]
    assert '"selected_text": "原文"' in prompt if edit_requested else "Explain." in prompt
    assert (await client.get(doc_url, headers=alice)).json()["version"] == 1
    if not edit_requested:
        assert "markdown_proposal" not in metadata
        return
    proposal_url = f"{doc_url}/proposals/{metadata['markdown_proposal']}"
    # A parallel suggestion for v1 must not overwrite the accepted one.
    other = await client.post(
        endpoint, json={**dispatch, "selection": {**selection, "start": 0}}, headers=alice
    )
    assert other.status_code == 202
    await _wait_for(lambda: len([m for m in im.messages if m["sendID"] == bot]) == 2)
    other_id = json.loads(im.messages[-1]["ex"])["markdown_proposal"]
    assert (await client.get(proposal_url, headers=alice)).json()["original"] == "原文"
    assert (await client.post(proposal_url + "/accept", headers=admin)).status_code == 404
    revised = (await client.post(proposal_url + "/accept", headers=alice)).json()
    assert revised["text"] == "计划😀\n新文\n结尾" and revised["version"] == 2
    assert (await client.post(proposal_url + "/accept", headers=alice)).json() == revised
    assert (
        await client.post(f"{doc_url}/proposals/{other_id}/accept", headers=alice)
    ).status_code == 409
    assert (await client.get(proposal_url, headers=alice)).json()["accepted"]
    assert (await client.post(url, json=body, headers=alice)).json() == revised
    conflict = await client.put(doc_url, json={"version": 1, "text": "outdated"}, headers=alice)
    assert conflict.status_code == 409
    assert (await client.get(doc_url, headers=alice)).json() == revised


async def test_codex_machine_answers_in_the_group(env: Env) -> None:
    client, srv, admin = env
    fake = _enable(srv)
    alice = await create_user(client, admin, username="alice", permissions=["codex_hub"])
    bob = await create_user(client, admin, username="bob")
    ids = await _ids(client, alice)
    node_id = await _codex_node(client, alice)

    r = await client.get("/api/im/bots", headers=alice)
    assert r.status_code == 200, r.text
    bot_id = f"octop_codex_{node_id}"
    [machine] = r.json()["codex"]
    assert machine["node_id"] == node_id and machine["name"] == "laptop"
    assert machine["online"] is False and machine["im_user_id"] == bot_id
    assert machine["mine"] and machine["responsible_name"] == "alice"
    # Bob operates no machine, so he cannot bring this one in.
    r = await client.post("/api/im/groups", json={"node_ids": [node_id], "name": "x"}, headers=bob)
    assert r.status_code in (403, 404)

    r = await client.post(
        "/api/im/groups",
        json={"member_user_ids": [ids["bob"]], "node_ids": [node_id], "name": "Exports"},
        headers=alice,
    )
    assert r.status_code == 200, r.text
    gid = r.json()["group_id"]
    assert bot_id in fake.members[gid]
    assert fake.users[bot_id] == "Codex · laptop"
    assert json.loads(fake.ex[(gid, bot_id)]) == {"added_by": ids["alice"]}

    calls = await _attach_fake_codex(srv, node_id)
    ask = {"bot_user_id": bot_id, "text": "@Codex fix it", "context": ["bob: export broke"]}
    # Bob is in the group but cannot operate the machine: told so, nothing runs.
    r = await client.post(f"/api/im/groups/{gid}/ask", json=ask, headers=bob)
    assert r.status_code == 202, r.text
    await _wait_for(lambda: len(fake.messages) == 2)
    # It acknowledges at once, then explains.
    assert [m["sendID"] for m in fake.messages] == [bot_id, bot_id]
    assert fake.messages[0]["content"]["content"] == "@bob 收到，正在处理…"
    assert "操作权限" in fake.messages[1]["content"]["content"]
    assert not calls

    r = await client.post(f"/api/im/groups/{gid}/ask", json=ask, headers=alice)
    assert r.status_code == 202, r.text
    await _wait_for(lambda: len(fake.messages) == 4)
    assert fake.messages[3]["content"]["content"] == "@alice Fixed the export."
    assert [c["method"] for c in calls] == ["thread/start", "thread/name/set", "turn/start"]
    turn = calls[-1]["params"]
    assert turn["approvalPolicy"] == "never"
    assert "bob: export broke" in turn["input"][0]["text"]
    assert "@Codex fix it" in turn["input"][0]["text"]
    # The session is remembered for the next question.
    assert json.loads(fake.ex[(gid, bot_id)])["thread_id"] == "ct1"
    assert json.loads(fake.messages[3]["ex"])["codex_execution"]["thread"] == "ct1"


async def test_expert_answers_in_the_group_as_its_owner(env_with_provider: Env) -> None:
    client, srv, admin = env_with_provider
    fake = _enable(srv)
    alice = await create_user(client, admin, username="alice")
    bob = await create_user(client, admin, username="bob")
    ids = await _ids(client, alice)
    agent_id, _thread = await _chat_thread(client, srv, alice)
    bot_id = f"octop_agent_{agent_id}"

    r = await client.get("/api/im/bots", headers=alice)
    assert agent_id in [a["agent_id"] for a in r.json()["agents"]]
    # Only the owner can bring a private expert in.
    r = await client.post(
        "/api/im/groups", json={"agent_ids": [agent_id], "name": "x"}, headers=bob
    )
    assert r.status_code == 403

    r = await client.post(
        "/api/im/groups", json={"member_user_ids": [ids["bob"]], "name": "Exports"}, headers=alice
    )
    gid = r.json()["group_id"]
    r = await client.post(
        f"/api/im/groups/{gid}/bots", json={"agent_ids": [agent_id]}, headers=alice
    )
    assert r.status_code == 200, r.text
    assert bot_id in fake.members[gid]

    seen: list[dict[str, Any]] = []

    async def stream(aid: str, request: dict[str, Any]) -> Any:
        seen.append({"agent_id": aid, **request})
        yield {"type": "token", "content": "Use the export button. [Notes](notes.txt)"}

    assert srv.app_runtime is not None
    workspace = srv.app_runtime.agent_registry.workspace_for_agent(agent_id)
    await workspace.aupload_bytes("notes.txt", b"Private workspace notes")
    srv.app_runtime.agent_registry.stream = stream
    r = await client.post(
        f"/api/im/groups/{gid}/ask",
        json={"bot_user_id": bot_id, "text": "@private-bot how?"},
        headers=bob,
    )
    assert r.status_code == 202, r.text
    await _wait_for(lambda: sum(m["sendID"] == bot_id for m in fake.messages) == 2)
    answer = [m for m in fake.messages if m["sendID"] == bot_id][-1]
    assert answer["content"]["content"] == "@bob Use the export button. [Notes](notes.txt)"
    assert "ex" not in answer  # A colleague cannot publish an owner's file by linking it.
    # It runs as the owner.
    assert seen[0]["agent_id"] == agent_id and seen[0]["user"] == str(ids["alice"])

    # Someone outside the group cannot ask.
    carol = await create_user(client, admin, username="carol")
    r = await client.post(
        f"/api/im/groups/{gid}/ask", json={"bot_user_id": bot_id, "text": "hi"}, headers=carol
    )
    assert r.status_code == 404


async def test_tagged_team_dispatches_and_shares_workspace_artifact(
    env_with_provider: Env, monkeypatch: MonkeyPatch
) -> None:
    client, srv, admin = env_with_provider
    fake = _enable(srv)
    alice = await create_user(
        client, admin, username="alice", permissions=["codex_hub", "codex_discussion"]
    )
    member_id, _ = await _chat_thread(client, srv, alice)
    second = await client.post(
        "/api/agents/from-expert/default", json={"name": "QA expert"}, headers=alice
    )
    assert second.status_code == 201, second.text
    second_id = second.json()["agent_id"]
    team = await client.post(
        "/api/teams",
        json={"name": "Review team", "member_ids": [member_id, second_id]},
        headers=alice,
    )
    assert team.status_code == 200, team.text
    team_id = team.json()["agent_id"]
    candidates = (await client.get("/api/im/bots", headers=alice)).json()["agents"]
    assert {c["agent_id"]: c["kind"] for c in candidates} == {
        member_id: "expert",
        second_id: "expert",
        team_id: "team",
    }
    node_id = await _codex_node(client, alice)
    discussion = await client.post(
        "/api/im/discussions",
        headers=alice,
        json={
            "kind": "codex_collaboration",
            "node_id": node_id,
            "thread_id": "source",
            "agent_ids": [team_id],
        },
    )
    assert discussion.status_code == 200, discussion.text
    group = discussion.json()
    assert srv.app_runtime is not None and srv.services is not None
    agents = srv.app_runtime.agent_registry
    repo = srv.services.thread_repo
    received = []

    async def stream(agent_id: str, request: dict[str, Any]) -> Any:
        received.append((agent_id, request["thread_id"], request["messages"][0].content))
        yield {"type": "token", "content": "Review assigned."}

    monkeypatch.setattr(agents, "stream", stream)
    tagged = next(c["im_user_id"] for c in candidates if c["agent_id"] == team_id)
    response = await client.post(
        f"/api/im/discussions/{group['discussion_id']}/dispatch",
        headers=alice,
        json={
            "text": "@Review team Please review",
            "bot_user_ids": [tagged],
            "context": ["alice: export broke"],
        },
    )
    assert response.status_code == 202, response.text
    await _wait_for(lambda: bool(fake.messages))
    [(actual_id, thread_id, prompt)] = received
    assert actual_id == team_id
    assert "Please review" in prompt and "alice: export broke" in prompt
    room = repo.get(thread_id)
    assert room is not None
    workspace = agents.workspace_for_agent(member_id)
    await workspace.aupload_bytes("review.md", b"# Reviewed")
    repo.append_artifacts(
        thread_id, [str(workspace.workspace_dir / "review.md")], agent_id=member_id
    )
    teams = srv.app_runtime.gateway.processor.teams
    await teams.fan_in_peer_turn(
        PeerCall(
            from_agent_id=team_id,
            to_agent_id=member_id,
            user_id=room.user_id,
            message="Review",
            source_thread_id=thread_id,
            source_session_key=room.session_key,
            job_id="job1",
        ),
        [AIMessage(content="Review finished.", id="review-result")],
    )
    await teams.on_reply(
        ReplyEvent(
            inbox_id="job1",
            status="done",
            source_agent_id=team_id,
            source_thread_id=thread_id,
            target_agent_id=member_id,
            user_id=room.user_id,
            reply_text="Team summary.",
        )
    )
    assert [msg["sendID"] for msg in fake.messages] == [tagged] * 3
    assert [msg["content"]["content"] for msg in fake.messages] == [
        "@alice Review assigned.",
        "private-bot: Review finished.",
        "Team summary.",
    ]
    [file] = json.loads(fake.messages[1]["ex"])["group_artifacts"]
    assert file["name"] == "review.md"
    artifact = await client.get(
        f"/api/im/groups/{group['group_id']}/artifacts/{file['id']}", headers=alice
    )
    assert artifact.status_code == 200 and artifact.content == b"# Reviewed"
    opened = await client.post(
        f"/api/im/groups/{group['group_id']}/documents",
        json={"source": f"file:{file['id']}", "title": file["name"], "text": "client copy"},
        headers=alice,
    )
    assert opened.status_code == 200 and opened.json()["text"] == "# Reviewed"


@pytest.mark.parametrize("expert", [True, False])
async def test_selected_answer_question_routes_and_restores_only_its_reply(
    env_with_provider: Env,
    monkeypatch: MonkeyPatch,
    expert: bool,
) -> None:
    client, srv, admin = env_with_provider
    im = _enable(srv)
    alice = await create_user(
        client, admin, username="alice", permissions=["codex_hub", "codex_discussion"]
    )
    node = await _codex_node(client, alice)
    if expert:
        agent, thread = await _chat_thread(client, srv, alice)
        room_body = {
            "kind": "chat_collaboration",
            "thread_id": thread,
            "agent_id": agent,
            "agent_ids": [agent],
        }
        target = bot_user_id("agent", agent)

        runs: list[tuple[str, str]] = []

        async def stream(aid: str, request: dict[str, Any]) -> Any:
            assert aid == agent
            runs.append((request["thread_id"], request["messages"][-1].content))
            yield {"type": "token", "content": "A" * 2300}

        monkeypatch.setattr(srv.app_runtime.agent_registry, "stream", stream)
    else:
        room_body = {
            "kind": "codex_collaboration",
            "thread_id": "source",
            "node_id": node,
            "node_ids": [node],
        }
        target = bot_user_id("codex", node)
        calls = await _attach_fake_codex(srv, node, answer="A" * 2300)
    room = await client.post("/api/im/discussions", json=room_body, headers=alice)
    assert room.status_code == 200, room.text
    path = "/api/im/discussions/" + room.json()["discussion_id"]
    assert (await client.get(path + "/transcript", headers=alice)).status_code == 404
    origin = "thread" if expert else "group"
    dispatch = {
        "text": "Can this happen?",
        "message_id": "unique-request",
        "bot_user_ids": [target],
        "answer_quote": {"origin": origin, "answer_id": "answer-1", "quote": "selected clause"},
    }
    query = {"origin": origin, "answer_ids": ["answer-1", "answer-2"]}
    assert (await client.post(path + "/answer-replies", json=query, headers=admin)).status_code in (
        403,
        404,
    )
    for _ in range(2):
        r = await client.post(path + "/dispatch", json=dispatch, headers=alice)
        assert r.status_code == 202, r.text
    for _ in range(150):
        r = await client.post(path + "/answer-replies", json=query, headers=alice)
        assert r.status_code == 200, r.text
        [row] = r.json()
        if row["status"] == "completed":
            break
        await asyncio.sleep(0.02)
    assert (row["answer_id"], row["quote"], row["instruction"], row["result"]) == (
        "answer-1",
        "selected clause",
        "Can this happen?",
        "A" * 2300,
    )
    assert len(im.messages) == 2
    assert json.loads(im.messages[-1]["ex"])["answer_question"] == row["task_id"]
    listing = (await client.get(path + "/tasks", headers=alice)).json()["tasks"][0]
    assert listing["source_answer_id"] == ("answer-1" if origin == "thread" else None)
    detail = (await client.get(path + "/tasks/" + row["task_id"], headers=alice)).json()
    assert listing["asker_name"] == detail["asker_name"] == "alice"
    assert detail["result"] == "A" * 2300
    if not expert:
        assert (
            "selected clause"
            in next(c for c in calls if c["method"] == "turn/start")["params"]["input"][0]["text"]
        )
    for unrelated in [
        {**query, "answer_ids": ["answer-2"]},
        {**query, "origin": "group" if expert else "thread"},
    ]:
        assert (
            await client.post(path + "/answer-replies", json=unrelated, headers=alice)
        ).json() == []

    follow = {
        **dispatch,
        "message_id": "next",
        "text": "What about timeouts?",
        "answer_quote": {**dispatch["answer_quote"], "parent_task_id": row["task_id"]},
    }
    invalid = {**follow, "answer_quote": {**follow["answer_quote"], "answer_id": "other"}}
    assert (await client.post(path + "/dispatch", json=invalid, headers=alice)).status_code == 400
    receipt = await client.post(path + "/dispatch", json=follow, headers=alice)
    assert receipt.status_code == 202, receipt.text
    await _wait_for(lambda: len(im.messages) == 4)
    rows = (await client.post(path + "/answer-replies", json=query, headers=alice)).json()
    assert rows[1]["parent_task_id"] == row["task_id"]
    assert rows[1]["bot_user_id"] == target
    if not expert:
        prompts = [c["params"]["input"][0]["text"] for c in calls if c["method"] == "turn/start"]
        assert "Can this happen?" in prompts[-1] and "AAAA" in prompts[-1]
        return
    assert runs[0][0] == runs[1][0] != thread
    assert "selected clause" in runs[0][1]
    sibling = {**follow, "message_id": "sibling", "text": "What about reconnects?"}
    assert (await client.post(path + "/dispatch", json=sibling, headers=alice)).status_code == 202
    await _wait_for(lambda: len(im.messages) == 6)
    assert runs[-1][0] != runs[1][0]
    assert "Can this happen?" in runs[-1][1] and "What about timeouts?" not in runs[-1][1]
    observer = await create_user(client, admin, username="observer")
    contacts = (await client.get("/api/im/contacts", headers=alice)).json()
    observer_id = next(c["user_id"] for c in contacts if c["username"] == "observer")
    assert (
        await client.post(
            "/api/im/discussions",
            json={**room_body, "member_user_ids": [observer_id]},
            headers=alice,
        )
    ).status_code == 200
    branch_url = path + "/tasks/" + row["task_id"] + "/branch"
    body = {
        "title": "Follow-up work",
        "shared_context": "Approved handoff only",
        "agent_ids": [agent],
    }
    assert (await client.post(branch_url, json=body, headers=admin)).status_code in (403, 404)
    first, second = await asyncio.gather(
        *[client.post(branch_url, json=body, headers=alice) for _ in range(2)]
    )
    assert first.status_code == second.status_code == 200, (first.text, second.text)
    group = first.json()["group_id"]
    assert group == second.json()["group_id"] != room.json()["group_id"]
    assert len(im.groups) == 2
    info = await client.get("/api/im/discussions/by-group/" + group, headers=alice)
    assert info.json()["shared_context"] == body["shared_context"]
    branch = "/api/im/discussions/" + info.json()["discussion_id"]
    assert (await client.get(branch + "/transcript", headers=alice)).status_code == 404
    assert (await client.get(branch + "/tasks", headers=observer)).status_code == 403
    assert (await client.post(branch_url, json=body, headers=observer)).status_code == 403
    response = await client.post(
        "/api/im/groups/" + group + "/ask",
        json={"text": "Start work", "bot_user_id": target, "context": []},
        headers=alice,
    )
    assert response.status_code == 202
    await _wait_for(lambda: len(im.messages) == 7)
    assert runs[-1][0] != runs[0][0]
    assert "Approved handoff only" in runs[-1][1] and "selected clause" not in runs[-1][1]
    for _ in range(150):
        promoted = (await client.post(path + "/answer-replies", json=query, headers=alice)).json()[
            0
        ]["branch"]
        if promoted["completed"]:
            break
        await asyncio.sleep(0.02)
    assert promoted["group_id"] == group and promoted["total"] == 1
    assert promoted["result"] and promoted["completed"] == 1
    hidden = (await client.post(path + "/answer-replies", json=query, headers=observer)).json()[0][
        "branch"
    ]
    assert hidden["group_id"] is None and not hidden["result"]


async def test_colleague_excerpts_are_scoped_to_asker_contact_and_executor(env: Env) -> None:
    client, srv, admin = env
    fake = _enable(srv)
    alice = await create_user(
        client, admin, username="alice", permissions=["codex_hub", "codex_discussion"]
    )
    bob = await create_user(client, admin, username="bob")
    contacts = (await client.get("/api/im/contacts", headers=alice)).json()
    peer = next(c["user_id"] for c in contacts if c["username"] == "bob")
    node = await _codex_node(client, alice)
    await _attach_fake_codex(srv, node, answer="DNS check")
    agent, _ = await _chat_thread(client, srv, alice)
    body = {"kind": "direct_collaboration", "thread_id": str(peer), "node_ids": [node]}
    first = await client.post("/api/im/discussions", json=body, headers=alice)
    assert first.status_code == 200, first.text
    second = await client.post(
        "/api/im/discussions", json={**body, "node_ids": [], "agent_ids": [agent]}, headers=alice
    )
    assert second.status_code == 200, second.text
    assert first.json()["group_id"] != second.json()["group_id"]
    assert bot_user_id("agent", agent) not in fake.members[first.json()["group_id"]]
    route = "/api/im/discussions/" + first.json()["discussion_id"]
    assert (await client.get(route + "/transcript", headers=alice)).status_code == 404
    r = await client.post(
        route + "/dispatch",
        json={
            "message_id": "dm1-check",
            "text": "Why?",
            "bot_user_ids": [bot_user_id("codex", node)],
            "answer_quote": {"origin": "thread", "answer_id": "dm1", "quote": "Wi-Fi"},
        },
        headers=alice,
    )
    assert r.status_code == 202, r.text
    await _wait_for(lambda: len(fake.messages) == 2)
    url = f"/api/im/contacts/{peer}/answer-replies"
    query = {"origin": "thread", "answer_ids": ["dm1"]}
    rows = (await client.post(url, json=query, headers=alice)).json()
    assert len(rows) == 1 and rows[0]["quote"] == "Wi-Fi"
    assert (await client.post(url, json=query, headers=bob)).json() == []
    assert (
        await client.post(f"/api/im/contacts/{peer + 99}/answer-replies", json=query, headers=alice)
    ).json() == []


async def test_expert_proposes_an_edit_to_the_selected_document(
    env_with_provider: Env, monkeypatch: MonkeyPatch
) -> None:
    client, srv, admin = env_with_provider
    im = _enable(srv)
    owner = await create_user(
        client, admin, username="owner", permissions=["codex_hub", "codex_discussion"]
    )
    agent, _ = await _chat_thread(client, srv, owner)
    node = await _codex_node(client, owner)
    response = await client.post(
        "/api/im/discussions",
        headers=owner,
        json={
            "kind": "codex_collaboration",
            "node_id": node,
            "thread_id": "source",
            "agent_ids": [agent],
        },
    )
    assert response.status_code == 200
    room = response.json()
    url = f"/api/im/groups/{room['group_id']}/documents"
    document = (
        await client.post(
            url, headers=owner, json={"source": "message:m", "title": "Plan", "text": "ABCD"}
        )
    ).json()

    async def stream(aid: str, request: dict[str, Any]) -> Any:
        assert aid == agent
        assert '"selected_text": "BC"' in request["messages"][-1].content
        yield {"type": "token", "content": json.dumps({"answer": "ready", "replacement": "X"})}

    monkeypatch.setattr(srv.app_runtime.agent_registry, "stream", stream)
    response = await client.post(
        f"/api/im/discussions/{room['discussion_id']}/dispatch",
        headers=owner,
        json={
            "bot_user_ids": [bot_user_id("agent", agent)],
            "text": "Revise the selected text",
            "include_source_context": False,
            "selection": {"id": document["id"], "version": 1, "start": 1, "end": 3},
        },
    )
    assert response.status_code == 202
    await _wait_for(lambda: bool(im.messages))
    proposal = json.loads(im.messages[-1]["ex"])["markdown_proposal"]
    approved = await client.post(
        f"{url}/{document['id']}/proposals/{proposal}/accept", headers=owner
    )
    assert approved.status_code == 200 and approved.json()["text"] == "AXD"


async def test_owner_expert_reuses_first_turn_and_its_compressed_context(
    env_with_provider: Env, monkeypatch: MonkeyPatch
) -> None:
    client, srv, admin = env_with_provider
    im = _enable(srv)
    owner = await create_user(
        client, admin, username="owner", permissions=["codex_hub", "codex_discussion"]
    )
    agent_id, _ = await _chat_thread(client, srv, owner)
    node_id = await _codex_node(client, owner)
    second_agent, _ = await _chat_thread(client, srv, owner, name="second-expert")

    async def room(source: str, *, agents: list[str] | None = None) -> dict[str, Any]:
        group = await client.post(
            "/api/im/discussions",
            headers=owner,
            json={
                "kind": "codex_collaboration",
                "node_id": node_id,
                "thread_id": source,
                "agent_ids": agents or [agent_id],
            },
        )
        assert group.status_code == 200, group.text
        return group.json()

    reads = 0

    async def source_call(node: str, method: str, params: Any) -> Any:
        nonlocal reads
        assert node == node_id and method == "thread/turns/list"
        reads += 1
        return {
            "data": [
                {
                    "status": "completed",
                    "items": [{"type": "agentMessage", "text": "private background"}],
                }
            ]
        }

    monkeypatch.setattr(srv.codex_relay, "call", source_call)
    group = await room("source")
    thread_ids = []
    prompts = []
    prompt_sizes = []
    speakers = []
    served_window = 4096
    started = False

    async def stream(aid: str, request: dict[str, Any]) -> Any:
        assert aid in (agent_id, second_agent)
        assert request["configurable"]["octop_auto_route"]
        thread_ids.append(request["thread_id"])
        prompt = request["messages"][-1].content
        prompts.append(prompt)
        speakers.append(aid)
        prompt_sizes.append(estimate_tokens(prompt))
        if started:
            yield {"type": "token", "content": "正在处理"}
        # Model stub with room reserved for the expert instructions and tools.
        if prompt_sizes[-1] + 2800 > served_window:
            raise RuntimeError("Error code: 502 - exceed_context_size_error")
        yield {"type": "token", "content": "已核对"}

    assert srv.app_runtime is not None
    monkeypatch.setattr(srv.app_runtime.agent_registry, "stream", stream)
    path = f"/api/im/discussions/{group['discussion_id']}/dispatch"
    body = {
        "text": "当前问题",
        "bot_user_ids": [bot_user_id("agent", agent_id)],
        "include_source_context": True,
        "context": [f"{i}: " + "历史内容" * 120 for i in range(29)] + ["最新进度"],
    }
    for question in ("当前问题", "继续说明"):
        assert (
            await client.post(path, json={**body, "text": question}, headers=owner)
        ).status_code == 202
    await _wait_for(lambda: len(im.messages) == 2)
    assert all(m["content"]["content"] == "@owner 已核对" for m in im.messages)
    assert len(set(thread_ids)) == 1 and reads == 1
    assert "最新进度" in prompts[0] and "private background" in prompts[0]
    assert (
        "继续说明" in prompts[1]
        and "最新进度" not in prompts[1]
        and "private background" not in prompts[1]
    )
    assert (await room("source"))["continuing_agent_ids"] == [agent_id]
    response = await client.post(path, json={**body, "text": "大" * 6000}, headers=owner)
    assert response.status_code == 202
    await _wait_for(lambda: len(im.messages) == 3)
    assert "调大模型服务的上下文窗口" in im.messages[-1]["content"]["content"]

    # The dashboard model editor saves these fields through the provider API.
    assert srv.services is not None
    provider = srv.services.provider_repo.get_by_name("openai")
    assert provider is not None
    models = provider.get_models()
    models[0].update(context_window=65536, max_input_tokens=32768)
    configured = await client.patch(
        f"/api/admin/providers/{provider.id}", headers=admin, json={"models": models}
    )
    assert configured.status_code == 200, configured.text
    served_window = 65536
    path = f"/api/im/discussions/{(await room('large-window'))['discussion_id']}/dispatch"
    assert (await client.post(path, json=body, headers=owner)).status_code == 202
    await _wait_for(lambda: len(im.messages) == 4)
    assert im.messages[-1]["content"]["content"] == "@owner 已核对"
    assert 4096 < prompt_sizes[-1] < 9000

    # An optimistic catalog entry and a real 4K server: retry once in a
    # fresh session and publish only the recovered answer.
    served_window = 4096
    path = f"/api/im/discussions/{(await room('retry-window'))['discussion_id']}/dispatch"
    calls = len(thread_ids)
    assert (await client.post(path, json=body, headers=owner)).status_code == 202
    await _wait_for(lambda: len(im.messages) == 5)
    assert im.messages[-1]["content"]["content"] == "@owner 已核对"
    assert len(thread_ids) == calls + 2 and thread_ids[-1] != thread_ids[-2]
    assert prompt_sizes[-2] > 4096 and prompt_sizes[-1] + 2800 < 4096
    recovered = thread_ids[-1]
    assert (await client.post(path, json=body, headers=owner)).status_code == 202
    await _wait_for(lambda: len(im.messages) == 6)
    assert thread_ids[-1] == recovered and "private background" not in prompts[-1]

    started = True
    path = f"/api/im/discussions/{(await room('partially-started'))['discussion_id']}/dispatch"
    calls = len(thread_ids)
    assert (await client.post(path, json=body, headers=owner)).status_code == 202
    await _wait_for(lambda: len(im.messages) == 7)
    assert "调大模型服务的上下文窗口" in im.messages[-1]["content"]["content"]
    assert len(thread_ids) == calls + 1

    started = False
    mixed = await room("source", agents=[agent_id, second_agent])
    assert mixed["continuing_agent_ids"] == [agent_id]
    before = reads
    calls = len(prompts)
    await client.post(
        f"/api/im/discussions/{mixed['discussion_id']}/dispatch",
        headers=owner,
        json={**body, "bot_user_ids": [bot_user_id("agent", a) for a in (agent_id, second_agent)]},
    )
    await _wait_for(lambda: len(im.messages) == 9)
    assert reads == before + 1
    assert set(speakers[calls:]) == {agent_id, second_agent}
    assert all(
        ("private background" in p) == (speaker == second_agent)
        for speaker, p in zip(speakers[calls:], prompts[calls:], strict=True)
    )
    assert set((await room("source", agents=[agent_id, second_agent]))["continuing_agent_ids"]) == {
        agent_id,
        second_agent,
    }


async def test_collaboration_can_tag_visible_shared_experts_and_rechecks_access(
    env_with_provider: Env, monkeypatch: MonkeyPatch
) -> None:
    client, srv, admin = env_with_provider
    im = _enable(srv)
    owner = await create_user(client, admin, username="owner")
    viewer = await create_user(
        client, admin, username="viewer", permissions=["codex_hub", "codex_discussion"]
    )
    ids = await _ids(client, viewer)
    agent_id, _ = await _chat_thread(client, srv, owner)
    agent_url = f"/api/agents/{agent_id}"
    assert (
        await client.patch(agent_url, json={"shared_user_ids": [ids["viewer"]]}, headers=owner)
    ).status_code == 200
    agents = (await client.get("/api/agents", headers=viewer)).json()
    candidates = (await client.get("/api/im/bots?collaboration=true", headers=viewer)).json()
    assert (
        {bot["agent_id"] for bot in candidates["agents"]}
        == {agent["agent_id"] for agent in agents}
        == {agent_id}
    )
    assert (await client.get("/api/im/bots", headers=viewer)).json()["agents"] == []
    node_id = await _codex_node(client, viewer)
    discussion = await client.post(
        "/api/im/discussions",
        headers=viewer,
        json={
            "kind": "codex_collaboration",
            "node_id": node_id,
            "thread_id": "shared-expert-source",
            "agent_ids": [agent_id],
        },
    )
    assert discussion.status_code == 200, discussion.text
    actor_ids = []

    async def stream(message: Any) -> Any:
        assert message.tenant_id == agent_id
        assert "Look at this" in message.text and "Earlier question" in message.text
        actor_ids.append(message.channel_subject.subject_id)
        yield {"type": "token", "content": "Shared expert reply"}

    assert srv.app_runtime is not None
    monkeypatch.setattr(srv.app_runtime.gateway.processor, "iter_turn_chunks", stream)
    dispatch = f"/api/im/discussions/{discussion.json()['discussion_id']}/dispatch"
    body = {
        "text": "Look at this",
        "context": ["viewer: Earlier question"],
        "bot_user_ids": [bot_user_id("agent", agent_id)],
    }
    assert (await client.post(dispatch, json=body, headers=viewer)).status_code == 202
    await _wait_for(lambda: len(im.messages) == 1)
    assert actor_ids == [str(ids["viewer"])]
    assert im.messages[0]["content"]["content"] == "@viewer Shared expert reply"

    assert (
        await client.patch(agent_url, json={"shared_user_ids": []}, headers=owner)
    ).status_code == 200
    assert (await client.post(dispatch, json=body, headers=viewer)).status_code == 202
    await _wait_for(lambda: len(im.messages) == 2)
    assert actor_ids == [str(ids["viewer"])]
    assert im.messages[1]["content"]["content"] == "@viewer 当前账号无法使用这个专家。"


async def test_collaboration_can_tag_connected_cloud_experts(
    env: Env, monkeypatch: MonkeyPatch
) -> None:
    client, srv, admin = env
    im = _enable(srv)
    viewer = await create_user(
        client, admin, username="viewer", permissions=["codex_hub", "bridge", "codex_discussion"]
    )
    other = await create_user(client, admin, username="other", permissions=["codex_hub"])
    actor_id = (await _ids(client, viewer))["viewer"]
    assert srv.app_runtime is not None
    bridge = srv.app_runtime.bridge_manager
    assert bridge is not None
    cloud_id = "bridge:link:remote"
    link = SimpleNamespace(connection_id="link", owner_user_id=actor_id)
    monkeypatch.setattr(
        bridge, "list_visible_connections", lambda uid: [link] if uid == actor_id else []
    )
    monkeypatch.setattr(bridge, "connection_public", lambda _link: {"status": "connected"})

    async def experts(connection_id: str, *, owner_user_id: int) -> list[dict[str, Any]]:
        assert (connection_id, owner_user_id) == ("link", actor_id)
        return [{"agent_id": cloud_id, "remote_agent_id": "remote", "name": "Cloud expert"}]

    keys = []

    async def relay(**kwargs: Any) -> None:
        assert (kwargs["connection_id"], kwargs["remote_agent_id"]) == ("link", "remote")
        assert kwargs["owner_user_id"] == actor_id and kwargs["stop_after_turn"]
        assert "Look at this" in kwargs["turn_payload"]["text"]
        keys.append(kwargs["turn_payload"]["session_key"])
        assert ("initial group history" in kwargs["turn_payload"]["text"]) == (len(keys) == 1)
        await kwargs["on_frame"]({"type": "thread", "thread_id": "cloud-thread"})
        await kwargs["on_frame"]({"type": "token", "content": "Cloud expert reply"})

    async def tunnel(**kwargs: Any) -> httpx.Response:
        assert kwargs["owner_user_id"] == actor_id and kwargs["method"] == "GET"
        if kwargs["path"].endswith("/cloud-thread/history"):
            return httpx.Response(
                200, json={"artifact_refs": [{"agent_id": "remote", "path": "report.csv"}]}
            )
        assert kwargs["path"] == "/api/agents/remote/workspace/download"
        assert kwargs["query"] == "path=report.csv"
        return httpx.Response(200, content=b"cloud,result")

    monkeypatch.setattr(bridge, "list_remote_agents", experts)
    monkeypatch.setattr(bridge, "relay_user_turn", relay)
    monkeypatch.setattr(bridge, "tunnel_http", tunnel)
    route = "/api/im/bots?collaboration=true"
    [bot] = (await client.get(route, headers=viewer)).json()["agents"]
    assert (bot["agent_id"], bot["name"]) == (cloud_id, "Cloud expert")
    assert (await client.get(route, headers=other)).json()["agents"] == []
    node_id = await _codex_node(client, viewer)
    group = await client.post(
        "/api/im/discussions",
        headers=viewer,
        json={
            "kind": "codex_collaboration",
            "node_id": node_id,
            "thread_id": "cloud-source",
            "agent_ids": [cloud_id],
        },
    )
    assert group.status_code == 200, group.text
    response = await client.post(
        f"/api/im/discussions/{group.json()['discussion_id']}/dispatch",
        headers=viewer,
        json={
            "text": "Look at this",
            "bot_user_ids": [bot["im_user_id"]],
            "context": ["initial group history"],
        },
    )
    assert response.status_code == 202, response.text
    await _wait_for(lambda: bool(im.messages))
    assert im.messages[0]["content"]["content"] == "@viewer Cloud expert reply"
    [file] = json.loads(im.messages[0]["ex"])["group_artifacts"]
    artifact = await client.get(
        f"/api/im/groups/{group.json()['group_id']}/artifacts/{file['id']}", headers=viewer
    )
    assert artifact.content == b"cloud,result"
    followup = await client.post(
        f"/api/im/discussions/{group.json()['discussion_id']}/dispatch",
        headers=viewer,
        json={
            "text": "Look at this again",
            "bot_user_ids": [bot["im_user_id"]],
            "context": ["initial group history"],
            "include_source_context": True,
        },
    )
    assert followup.status_code == 202
    await _wait_for(lambda: len(im.messages) == 2)
    assert len(keys) == 2 and keys[0] == keys[1]
    assert im.messages[1]["content"]["content"] == "@viewer Cloud expert reply"


async def test_inline_experts_are_private_independent_and_resumable(
    env_with_provider: Env, monkeypatch: MonkeyPatch
) -> None:
    client, srv, admin = env_with_provider
    im = _enable(srv)
    owner = await create_user(
        client, admin, username="owner", permissions=["codex_hub", "codex_discussion"]
    )
    a, _ = await _chat_thread(client, srv, owner)
    b, _ = await _chat_thread(client, srv, owner, name="second")
    node = await _codex_node(client, owner)
    peer = await create_user(
        client, admin, username="peer", permissions=["codex_hub", "codex_discussion"]
    )
    team = (await client.get("/api/codex/teams", headers=owner)).json()[0]["team_id"]
    member = await client.post(
        f"/api/codex/teams/{team}/members",
        headers=owner,
        json={"username": "peer", "role": "member"},
    )
    assert member.status_code == 200, member.text
    path = f"/api/codex/nodes/{node}/threads/native/expert-questions"
    gate = asyncio.Event()
    calls: list[tuple[str, str, str]] = []

    async def stream(msg: Any) -> Any:
        calls.append((msg.tenant_id, msg.metadata["session_key"], msg.text))
        if msg.tenant_id == a:
            await gate.wait()
        yield {"type": "token", "content": "reply " + msg.tenant_id}

    assert srv.app_runtime is not None
    monkeypatch.setattr(srv.app_runtime.gateway.processor, "iter_turn_chunks", stream)

    async def wait_status(index: int, status: str, route: str = path) -> list[dict[str, Any]]:
        async with asyncio.timeout(10):
            while True:
                res = await client.get(route, headers=owner)
                assert res.status_code == 200, res.text
                rows = res.json()
                if len(rows) > index and rows[index]["status"] == status:
                    return rows
                await asyncio.sleep(0.02)

    body = {
        "question_id": "d6bb4e66-b275-47b9-bd1a-753b88147cfa",
        "agent_ids": [a, b],
        "question": "review",
        "anchor": "answer-1",
    }
    try:
        for _ in range(2):
            res = await client.post(path, headers=owner, json=body)
            assert res.status_code == 202, res.text
        rows = await wait_status(1, "completed")
        assert [(r["agent_id"], r["status"]) for r in rows] == [(a, "running"), (b, "completed")]
        assert {r["asker_name"] for r in rows} == {"owner"}
        assert 0 < rows[0]["created_at"] == rows[1]["created_at"] <= rows[1]["completed_at"]
        assert rows[0]["completed_at"] is None
        first_completion = rows[1]["completed_at"]
    finally:
        gate.set()
    await wait_status(0, "completed")
    assert (await client.get(path, headers=peer)).status_code == 403
    assert (await client.get(path, headers=admin)).status_code == 403
    assert (await client.get(path.replace("/native/", "/other/"), headers=owner)).json() == []
    follow = {**body, "agent_ids": [b], "turn_index": 1, "question": "explain"}
    for _ in range(2):
        assert (await client.post(path, headers=owner, json=follow)).status_code == 202
    rows = await wait_status(2, "completed")
    assert [r["question"] for r in rows] == ["review", "review", "explain"]
    assert rows[1]["completed_at"] == first_completion
    assert all(r["created_at"] <= r["completed_at"] for r in rows)
    assert first_completion <= rows[2]["created_at"]
    assert len(calls) == 3
    sessions = {aid: key for aid, key, _ in calls}
    assert sessions[a] != sessions[b]
    first, next_turn = [(key, text) for aid, key, text in calls if aid == b]
    assert first == (sessions[b], "review")
    assert next_turn[0] == sessions[b] and next_turn[1].startswith("explain")
    assert "@private-bot" in next_turn[1] and f"reply {a}" in next_turn[1]
    assert f"reply {b}" not in next_turn[1]

    # A fresh mention in the main input can reference other cards by name.
    another = {
        **body,
        "question_id": "82124179-9aa0-4cea-81fa-7c00ca4e5fb2",
        "agent_ids": [a],
        "question": "assess B",
    }
    assert (await client.post(path, headers=owner, json=another)).status_code == 202
    await wait_status(3, "completed")
    assert "@second" in calls[-1][2] and f"reply {b}" in calls[-1][2]
    other_path = path.replace("/native/", "/other/")
    assert (await client.post(other_path, headers=owner, json=another)).status_code == 202
    await wait_status(0, "completed", other_path)
    assert calls[-1][2] == "assess B"
    assert not im.messages and not im.groups


async def test_multiple_codex_and_expert_replies_share_one_inline_question(
    env_with_provider: Env, monkeypatch: MonkeyPatch
) -> None:
    client, srv, admin = env_with_provider
    im = _enable(srv)
    owner = await create_user(
        client, admin, username="owner", permissions=["codex_hub", "codex_discussion"]
    )
    expert, _ = await _chat_thread(client, srv, owner)
    node = await _codex_node(client, owner)
    other = await create_user(
        client, admin, username="other_machine_owner", permissions=["codex_hub"]
    )
    private_agent, _ = await _chat_thread(client, srv, other, name="Private reviewer")
    remote = await _codex_node(client, other)
    offline = await _codex_node(client, other)
    assert (
        await client.patch(
            f"/api/codex/nodes/{remote}",
            headers=other,
            json={"name": "Private remote", "shared": False},
        )
    ).status_code == 200
    responsible = await create_user(client, admin, username="machine_responsible")
    responsible_id = (await _ids(client, owner))["machine_responsible"]
    srv.services.repos.responsible_repo.set("codex", remote, responsible_id)
    share_path = "/api/session-share/codex/native"
    share_query = {"resource_id": node}
    assert (await client.get(share_path, params=share_query, headers=responsible)).json()[
        "permission"
    ] is None
    gate = asyncio.Event()
    slow = await _attach_fake_codex(
        srv, remote, release=gate, answer="Remote result", mcp_server="local-tools"
    )
    fast = await _attach_fake_codex(srv, node, answer="Second result")

    async def stream(_: Any) -> Any:
        yield {"type": "token", "content": "Expert result"}

    assert srv.app_runtime
    monkeypatch.setattr(srv.app_runtime.gateway.processor, "iter_turn_chunks", stream)
    path = f"/api/codex/nodes/{node}/threads/native/expert-questions"
    recipients = [bot_user_id("codex", remote), expert, bot_user_id("codex", node)]
    body = {
        "question_id": "26aef144-e40c-42d0-9aad-cc06c326908a",
        "agent_ids": recipients,
        "anchor": "previous-answer",
        "question": "Review this",
    }

    async def wait_for_card(index: int, status: str = "completed") -> list[dict[str, Any]]:
        async with asyncio.timeout(10):
            while True:
                rows = (await client.get(path, headers=owner)).json()
                if len(rows) > index and rows[index]["status"] != "running":
                    assert rows[index]["status"] == status, rows[index]
                    return rows
                await asyncio.sleep(0.02)

    try:
        candidates = (await client.get("/api/im/bots?collaboration=true", headers=owner)).json()
        assert {row["node_id"] for row in candidates["codex"]} == {node, remote}
        assert all(row["online"] for row in candidates["codex"])
        catalog = (await client.get("/api/codex/bots", headers=owner)).json()
        assert next(row for row in catalog if row["node_id"] == remote)["access"] == "none"
        assert next(row for row in catalog if row["node_id"] == offline)["online"] is False
        for _ in range(2):
            response = await client.post(path, headers=owner, json=body)
            assert response.status_code == 202, response.text
        rows = await wait_for_card(2)
        shared = (await client.get(share_path, params=share_query, headers=responsible)).json()
        assert shared["permission"] == "chat"
        subjects = {
            (item["subject"]["type"], item["subject"]["id"]): item["subject"]
            for item in shared["shares"]
        }
        assert subjects["codex_node", remote]["responsible_name"] == "machine_responsible"
        assert subjects["agent", expert]["responsible_name"] == "owner"
        assert any(
            item["subject"]["type"] == "user" and item["subject"]["id"] == str(responsible_id)
            for item in shared["shares"]
        )
        incoming = (await client.get("/api/session-share/incoming", headers=responsible)).json()
        assert [(item["node_id"], item["session_id"]) for item in incoming] == [(node, "native")]
        assert rows[0]["status"] == "running"
        assert [r["agent_id"] for r in rows] == recipients
        assert all(
            r["question_id"] == body["question_id"] and r["anchor"] == body["anchor"] for r in rows
        )
    finally:
        gate.set()
    await wait_for_card(1)
    incoming_path = "/api/session-share/incoming"
    incoming = await client.get(incoming_path, headers=other)
    assert incoming.status_code == 200, incoming.text
    [notification] = incoming.json()
    assert (notification["node_id"], notification["session_id"]) == (node, "native")
    assert notification["question"] == body["question"]
    assert [r["answer"] for r in await wait_for_card(0)] == [
        "Remote result",
        "Expert result",
        "Second result",
    ]
    follow = {
        **body,
        "agent_ids": recipients[:1],
        "turn_index": 1,
        "question": "Explain your result",
    }
    assert (await client.post(path, headers=owner, json=follow)).status_code == 202
    assert (await wait_for_card(3))[3]["agent_id"] == recipients[0]
    closed = await client.post(
        "/api/session-share/codex/native/close", headers=owner, params={"resource_id": node}
    )
    assert closed.status_code == 200, closed.text
    [notification] = (await client.get(incoming_path, headers=other)).json()
    assert notification["revoked"] is True and notification["question"] is None
    assert len([m for m in fast if m["method"] == "turn/start"]) == 1
    remote_turns = [m["params"] for m in slow if m["method"] == "turn/start"]
    assert len(remote_turns) == 2 and "Remote result" in remote_turns[1]["input"][0]["text"]
    remote_start = next(m["params"] for m in slow if m["method"] == "thread/start")
    assert remote_start["sandbox"] == "read-only"
    assert remote_start["config"]["features.shell_tool"] is False
    assert remote_start["config"]["mcp_servers"] == {"local-tools": {"enabled": False}}
    assert all(
        turn["sandboxPolicy"] == {"type": "readOnly", "networkAccess": False}
        for turn in remote_turns
    )
    assert all(m["params"]["ephemeral"] for m in slow + fast if m["method"] == "thread/start")
    assert all(m["params"].get("threadId") != "native" for m in slow + fast)

    unavailable = {
        **body,
        "question_id": "91f4e167-3297-4b4a-9957-bb3068442a0d",
        "agent_ids": [private_agent, bot_user_id("codex", offline), expert],
    }
    response = await client.post(path, headers={**owner, "Accept-Language": "en"}, json=unavailable)
    assert response.status_code == 202, response.text
    assert (await wait_for_card(4, "failed"))[4]["agent_id"] == private_agent
    assert (await wait_for_card(5, "failed"))[5]["agent_id"] == bot_user_id("codex", offline)
    rows = (await wait_for_card(6))[4:]
    assert [row["agent_id"] for row in rows] == unavailable["agent_ids"]
    assert rows[0]["name"] != "Private reviewer" and rows[0]["answer"]
    assert "offline" in rows[1]["answer"].lower()
    assert rows[2]["answer"] == "Expert result"
    sharing = (await client.get(share_path, params=share_query, headers=owner)).json()
    assert {item["subject"]["id"] for item in sharing["shares"]}.isdisjoint(
        {private_agent, offline}
    )
    assert (
        await client.post(share_path + "/close", params=share_query, headers=owner)
    ).status_code == 200
    assert (await client.get(share_path, params=share_query, headers=responsible)).json()[
        "status"
    ] == "revoked"

    operator = await create_user(
        client, admin, username="source_operator", permissions=["codex_hub", "codex_discussion"]
    )
    operator_id = (await _ids(client, owner))["source_operator"]
    assert (
        await client.post(
            f"/api/session-share/machine/{node}/grants",
            headers=owner,
            json={"subjects": [{"type": "user", "id": str(operator_id)}]},
        )
    ).status_code == 200
    delegated = {
        **body,
        "question_id": "b81cb20d-1e70-44d9-92be-c40803ab0d86",
        "agent_ids": [bot_user_id("codex", remote)],
    }
    response = await client.post(path, headers=operator, json=delegated)
    assert response.status_code == 202, response.text
    await wait_for_card(7)
    reader_history = (await client.get(path, headers=responsible)).json()
    assert reader_history[-1]["question_id"] == delegated["question_id"]
    assert reader_history[-1]["asker_user_id"] == operator_id
    assert reader_history[-1]["answer"] == "Remote result"
    assert not im.groups and not im.messages
