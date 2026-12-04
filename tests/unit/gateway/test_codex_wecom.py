import json
from typing import Any

import pytest
from octop_gateway.models import (
    ChannelSubject,
    FileContent,
    ImageContent,
    InboundMessage,
    TextContent,
)

from octop.infra.codex_hub.relay import CodexRelay
from octop.infra.codex_hub.wecom import CodexWeComTurns, source_key
from octop.infra.db.migrate import run_migrations
from octop.infra.db.pool import SqlitePool
from octop.infra.db.services import RepoBundle


def test_source_keys_keep_private_and_group_context_separate():
    message = InboundMessage(
        channel_id="cxw",
        channel_type="wecom",
        channel_subject=ChannelSubject("alice"),
        metadata={"chat_type": "single"},
        content=[TextContent(text="hello")],
    )
    assert source_key(message, "group", set(), set()) == '["user","alice"]'
    assert source_key(message, "group", {"alice"}, set()) == '["user","alice"]'
    message.metadata = {"chat_type": "group", "chat_id": "team"}
    assert source_key(message, "group", {"alice"}, {"team"}) == '["group","team"]'
    assert source_key(message, "user", {"alice"}, {"team"}) == '["group","team","alice"]'
    assert source_key(message, "fixed", {"alice"}, {"team"}) == '["fixed"]'
    assert source_key(message, "group", {"bob"}, {"team"}) is None
    assert source_key(message, "group", {"alice"}, set()) == '["group","team"]'
    assert source_key(message, "group", {"alice"}, {"other"}) is None
    message.metadata.pop("chat_id")
    assert source_key(message, "group", {"alice"}, {"team"}) is None


@pytest.mark.asyncio
async def test_wecom_runs_only_owned_turns_and_keeps_durable_bindings(tmp_path):
    db = SqlitePool(tmp_path / "octop.db")
    run_migrations(db)
    repos = RepoBundle.from_pool(db)
    owner = repos.user_repo.create(username="owner", password_hash="test", role="admin")
    repos.codex_hub_repo.create_team(
        team_id="team", name="Team", description=None, owner_user_id=owner
    )
    repos.codex_hub_repo.create_node(
        node_id="node",
        team_id="team",
        owner_user_id=owner,
        name="Codex",
        token_hash="test",
        shared=False,
    )
    repos.codex_channel_repo.create(
        channel_id="cxw",
        owner_user_id=owner,
        node_id="node",
        name="WeCom",
        session_scope="group",
        config_json=json.dumps({"allowed_users": ["alice", "bob"], "allowed_groups": ["team"]}),
    )
    relay = CodexRelay()
    calls: list[dict[str, Any]] = []
    thread_count = 0

    async def send(frame: dict[str, Any]) -> None:
        nonlocal thread_count
        rpc = frame["m"]
        calls.append(rpc)
        params = rpc["params"]
        if rpc["method"] == "thread/start":
            thread_count += 1
            result = {"thread": {"id": f"thread-{thread_count}"}}
        elif rpc["method"] == "thread/resume":
            result = {"thread": {"id": params["threadId"]}}
        else:
            assert rpc["method"] == "turn/start"
            assert set(params) == {"threadId", "input"}  # No local policy override.
            thread = params["threadId"]
            turn = {"id": "owned", "status": "completed"}
            await relay.on_node_message(
                link,
                {
                    "method": "turn/started",
                    "params": {"threadId": thread, "turn": turn},
                },
            )
            await relay.on_node_message(
                link,
                {
                    "method": "item/agentMessage/delta",
                    "params": {"threadId": thread, "turnId": "other", "delta": "not this reply"},
                },
            )
            await relay.on_node_message(
                link,
                {
                    "id": "approval-1",
                    "method": "item/commandExecution/requestApproval",
                    "params": {"threadId": thread, "turnId": "owned", "command": "test-only"},
                },
            )
            await relay.on_node_message(
                link,
                {
                    "method": "item/agentMessage/delta",
                    "params": {"threadId": thread, "turnId": "owned", "delta": "Hello"},
                },
            )
            await relay.on_node_message(
                link,
                {
                    "method": "turn/completed",
                    "params": {"threadId": thread, "turn": turn},
                },
            )
            result = {"turn": turn}
        await relay.on_node_message(link, {"id": rpc["id"], "result": result})

    link = await relay.attach_node("node", send, {})
    turns = CodexWeComTurns(relay, repos)

    async def chat(user: str, group: str | None = None):
        message = InboundMessage(
            channel_id="cxw",
            channel_type="wecom",
            channel_subject=ChannelSubject(user),
            metadata={"chat_type": "group", "chat_id": group} if group else {"chat_type": "single"},
            content=[TextContent(text="hello")],
        )
        return [event async for event in turns.process("cxw", message)]

    events = await chat("alice")
    assert [event.type for event in events] == ["tool_start", "delta"]
    assert isinstance(events[-1].content[0], TextContent)
    assert events[-1].content[0].text == "Hello"
    assert len(relay.pending_requests("node")) == 1
    await chat("alice")
    assert calls[-2]["method"] == "thread/resume"
    assert calls[-2]["params"]["threadId"] == "thread-1"
    await chat("alice", "team")
    await chat("bob", "team")
    assert calls[-2]["params"]["threadId"] == "thread-2"
    assert thread_count == 2
    calls_before = len(calls)
    await chat("unknown", "team")
    assert len(calls) == calls_before
    await relay.detach_node(link)
    assert (await chat("alice"))[0].type == "error"


@pytest.mark.asyncio
async def test_wecom_forwards_image_and_file_attachments(tmp_path):
    db = SqlitePool(tmp_path / "octop.db")
    run_migrations(db)
    repos = RepoBundle.from_pool(db)
    owner = repos.user_repo.create(username="owner", password_hash="test", role="admin")
    repos.codex_hub_repo.create_team(
        team_id="team", name="Team", description=None, owner_user_id=owner
    )
    repos.codex_hub_repo.create_node(
        node_id="node",
        team_id="team",
        owner_user_id=owner,
        name="Machine",
        token_hash="hash",
        shared=False,
    )
    repos.codex_channel_repo.create(
        channel_id="cxw",
        owner_user_id=owner,
        node_id="node",
        name="WeCom",
        session_scope="group",
        config_json=json.dumps({"allowed_users": [], "allowed_groups": []}),
    )
    img_path = tmp_path / "shot.png"
    img_path.write_bytes(b"\x89PNG\r\n")
    doc_path = tmp_path / "report.csv"
    doc_path.write_text("a,b\n1,2\n", encoding="utf-8")

    relay = CodexRelay()
    calls: list[dict[str, Any]] = []

    async def send(frame: dict[str, Any]) -> None:
        rpc = frame["m"]
        calls.append(rpc)
        method = rpc["method"]
        result: dict[str, Any] = {}
        if method == "thread/start":
            result = {"thread": {"id": "thread-1", "cwd": "/work"}}
        elif method == "turn/start":
            turn = {"id": "turn-1", "status": "completed"}
            await relay.on_node_message(
                link,
                {
                    "method": "turn/started",
                    "params": {"threadId": "thread-1", "turn": turn},
                },
            )
            await relay.on_node_message(
                link,
                {
                    "method": "item/completed",
                    "params": {
                        "threadId": "thread-1",
                        "turnId": "turn-1",
                        "item": {"id": "a1", "type": "agentMessage", "text": "Done"},
                    },
                },
            )
            await relay.on_node_message(
                link,
                {
                    "method": "turn/completed",
                    "params": {"threadId": "thread-1", "turn": turn},
                },
            )
            result = {"turn": turn}
        await relay.on_node_message(link, {"id": rpc["id"], "result": result})

    link = await relay.attach_node("node", send, {})
    turns = CodexWeComTurns(relay, repos)
    message = InboundMessage(
        channel_id="cxw",
        channel_type="wecom",
        channel_subject=ChannelSubject("alice"),
        metadata={"chat_type": "single"},
        content=[
            TextContent(text="check these"),
            ImageContent(local_path=str(img_path), mime_type="image/png"),
            FileContent(local_path=str(doc_path), filename="report.csv"),
        ],
    )
    events = [event async for event in turns.process("cxw", message)]
    assert any(
        isinstance(event.content[0], TextContent) and event.content[0].text == "Done"
        for event in events
        if event.content
    )
    methods = [c["method"] for c in calls]
    assert "fs/createDirectory" in methods
    assert "fs/writeFile" in methods
    turn_call = next(c for c in calls if c["method"] == "turn/start")
    turn_input = turn_call["params"]["input"]
    assert turn_input[0]["type"] == "text"
    assert "check these" in turn_input[0]["text"]
    assert "/work/.codex-uploads/" in turn_input[0]["text"]
    assert turn_input[1]["type"] == "image"
    assert turn_input[1]["url"].startswith("data:image/png;base64,")
