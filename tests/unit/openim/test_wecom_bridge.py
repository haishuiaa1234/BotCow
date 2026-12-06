from __future__ import annotations

import json
from collections.abc import AsyncIterator
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock

import pytest
from octop_gateway.models import (
    ChannelSubject,
    FileContent,
    ImageContent,
    InboundMessage,
    MessageEvent,
    TextContent,
)
from octop_gateway.utils import extract_text

from octop.infra.gateway.wecom import CodexWeComChannel, WeComChannel
from octop.infra.openim.wecom_bridge import WeComMentionBridge
from octop.infra.users.identity import User


def _make_inbound(sender: str, text: str, *, chat_type: str = "single") -> InboundMessage:
    return InboundMessage(
        channel_type="wecom",
        channel_id="ch-1",
        channel_subject=ChannelSubject(subject_id=sender, metadata={"chat_type": chat_type}),
        content=[TextContent(text=text)],
        metadata={"chat_type": chat_type},
    )


def _make_gateway(*, codex_only: bool = False, use_private_connected: bool = False) -> MagicMock:
    ch = MagicMock(spec=CodexWeComChannel if codex_only else WeComChannel)
    if use_private_connected:
        del ch.is_connected
        ch._connected = True
        ch._ws_client = object()
    else:
        ch.is_connected = True
    manager = MagicMock()
    manager.channel_ids = ["ch-1"]
    manager.get_channel.return_value = ch
    gw = MagicMock()
    gw.channel_manager = manager
    gw.push_text = AsyncMock()
    return gw


def _make_user_repo(*, with_batch: bool = False) -> MagicMock:
    repo = MagicMock()
    users = {
        1: SimpleNamespace(id=1, username="alice", display_name="Alice", disabled=False),
        2: SimpleNamespace(id=2, username="bob", display_name="Bob", disabled=False),
        3: SimpleNamespace(id=3, username="charlie", display_name="Charlie", disabled=False),
    }
    identities = {
        2: [SimpleNamespace(kind="wecom", subject="wx_bob")],
        3: [SimpleNamespace(kind="oidc", subject="oidc_charlie")],
    }
    repo.get.side_effect = lambda uid: users.get(uid)
    repo.list_sso_identities.side_effect = lambda uid: identities.get(uid, [])
    if with_batch:
        repo.list_wecom_subjects.side_effect = lambda uids=None: (
            {2: "wx_bob"} if (uids is None or 2 in uids) else {}
        )
    else:
        del repo.list_wecom_subjects
    return repo


@pytest.mark.asyncio
async def test_notify_mentions_and_two_way_group_reply() -> None:
    openim = MagicMock()
    openim.ensure_users = AsyncMock()
    openim.client = MagicMock()
    openim.client.send_group_text = AsyncMock()
    openim.client.send_direct_text = AsyncMock()

    bridge = WeComMentionBridge(lambda: openim)
    gw = _make_gateway()
    user_repo = _make_user_repo()
    sender = User(id=1, username="alice", role="member", display_name="Alice")

    res = await bridge.notify_mentions(
        gateway=gw,
        user_repo=user_repo,
        sender=sender,
        mentioned_im_user_ids=["octop_2", "octop_3", "expert_x"],
        target_kind="group",
        target_id="grp_100",
        target_label="需求讨论",
        message_text="@Bob 请看下这个接口",
    )

    assert res["notified"] == [
        {
            "im_user_id": "octop_2",
            "user_id": 2,
            "wecom_userid": "wx_bob",
            "channel_id": "ch-1",
            "slot": 1,
        }
    ]
    assert res["skipped"] == [{"im_user_id": "octop_3", "reason": "no_wecom_identity"}]
    gw.push_text.assert_awaited_once()
    push_args = gw.push_text.await_args
    assert push_args.args[0] == "wecom"
    assert push_args.args[1] == "ch-1"
    assert push_args.args[2].subject_id == "wx_bob"
    assert "需求讨论" in push_args.args[3]
    assert "> @Bob 请看下这个接口" in push_args.args[3]

    # Inbound private reply from wx_bob routes back to OpenIM group
    inner_called = False

    async def inner(msg: InboundMessage) -> AsyncIterator[MessageEvent]:
        nonlocal inner_called
        inner_called = True
        yield MessageEvent.text("ai reply")

    wrapped = bridge.wrap_processor("ch-1", inner)

    # Group message should bypass bridge
    group_events = [e async for e in wrapped(_make_inbound("wx_bob", "hello", chat_type="group"))]
    assert inner_called is True
    assert [extract_text(e.content) for e in group_events] == ["ai reply"]

    # Private message should forward to OpenIM group
    inner_called = False
    events = [e async for e in wrapped(_make_inbound("wx_bob", "收到，我马上看"))]
    assert inner_called is False
    openim.ensure_users.assert_awaited_once_with([2])
    openim.client.send_group_text.assert_awaited_once_with(
        sender_user_id="octop_2",
        sender_nickname="Bob",
        group_id="grp_100",
        text="收到，我马上看",
    )
    assert "#1 群聊「需求讨论」" in extract_text(events[0].content)

    # /status reports active bridge target
    status_events = [e async for e in wrapped(_make_inbound("wx_bob", "/status"))]
    assert "群聊「需求讨论」" in extract_text(status_events[0].content)

    # 退出 clears route and restores AI handling
    exit_events = [e async for e in wrapped(_make_inbound("wx_bob", "退出"))]
    assert "已退出 Workspace 对话桥接" in extract_text(exit_events[0].content)
    assert bridge.get_route("ch-1", "wx_bob") is None

    after_events = [e async for e in wrapped(_make_inbound("wx_bob", "hi ai"))]
    assert inner_called is True
    assert [extract_text(e.content) for e in after_events] == ["ai reply"]


@pytest.mark.asyncio
async def test_direct_mention_reply_uses_sender_as_recipient_and_codex_fallback() -> None:
    openim = MagicMock()
    openim.ensure_users = AsyncMock()
    openim.client = MagicMock()
    openim.client.send_direct_text = AsyncMock()

    bridge = WeComMentionBridge(lambda: openim)
    gw = _make_gateway(codex_only=True, use_private_connected=True)
    user_repo = _make_user_repo()
    sender = User(id=1, username="alice", role="member", display_name="Alice")

    res = await bridge.notify_mentions(
        gateway=gw,
        user_repo=user_repo,
        sender=sender,
        mentioned_im_user_ids=["octop_2"],
        target_kind="direct",
        target_id="octop_2",
        message_text="在吗？",
    )
    assert len(res["notified"]) == 1
    assert gw.push_text.await_args.args[0] == "wecom-codex"

    async def inner(msg: InboundMessage) -> AsyncIterator[MessageEvent]:
        yield MessageEvent.text("ai")

    wrapped = bridge.wrap_processor("ch-1", inner)
    _ = [e async for e in wrapped(_make_inbound("wx_bob", "在的"))]
    openim.client.send_direct_text.assert_awaited_once_with(
        sender_user_id="octop_2",
        sender_nickname="Bob",
        recipient="octop_1",
        text="在的",
    )


@pytest.mark.asyncio
async def test_batch_resolution_audit_and_ttl_expiry() -> None:
    import asyncio

    openim = MagicMock()
    openim.ensure_users = AsyncMock()
    openim.client = MagicMock()
    openim.client.send_group_text = AsyncMock()

    audit_repo = MagicMock()
    bridge = WeComMentionBridge(
        lambda: openim,
        route_ttl_seconds=0.05,
        audit_repo_provider=lambda: audit_repo,
    )
    gw = _make_gateway()
    user_repo = _make_user_repo(with_batch=True)
    sender = User(id=1, username="alice", role="member", display_name="Alice")

    res = await bridge.notify_mentions(
        gateway=gw,
        user_repo=user_repo,
        sender=sender,
        mentioned_im_user_ids=["octop_2"],
        target_kind="group",
        target_id="grp_200",
        target_label="架构评审",
        message_text="请评审",
    )
    assert len(res["notified"]) == 1
    user_repo.list_wecom_subjects.assert_called_once_with([2])
    audit_repo.write.assert_called()

    await asyncio.sleep(0.06)
    assert bridge.get_route("ch-1", "wx_bob") is None


@pytest.mark.asyncio
async def test_multi_channel_fallback_and_push_failed_detail() -> None:
    openim = MagicMock()
    bridge = WeComMentionBridge(lambda: openim)
    user_repo = _make_user_repo(with_batch=True)
    sender = User(id=1, username="alice", role="member", display_name="Alice")

    ch1 = MagicMock(spec=WeComChannel)
    ch1.is_connected = True
    ch2 = MagicMock(spec=WeComChannel)
    ch2.is_connected = True
    manager = MagicMock()
    manager.channel_ids = ["ch-1", "ch-2"]
    manager.get_channel.side_effect = lambda cid: {"ch-1": ch1, "ch-2": ch2}.get(cid)
    gw = MagicMock()
    gw.channel_manager = manager

    async def push_side_effect(
        ch_type: str, ch_id: str, subject: ChannelSubject, text: str
    ) -> None:
        if ch_id == "ch-1":
            raise RuntimeError("bot visible scope denied")

    gw.push_text = AsyncMock(side_effect=push_side_effect)

    res = await bridge.notify_mentions(
        gateway=gw,
        user_repo=user_repo,
        sender=sender,
        mentioned_im_user_ids=["octop_2"],
        target_kind="group",
        target_id="grp_300",
        target_label="联调群",
        message_text="ping",
    )
    assert res["notified"] == [
        {
            "im_user_id": "octop_2",
            "user_id": 2,
            "wecom_userid": "wx_bob",
            "channel_id": "ch-2",
            "slot": 1,
        }
    ]

    # When all channels fail, detail is returned in skipped
    gw.push_text = AsyncMock(side_effect=RuntimeError("errcode 60020: not allow"))
    res_fail = await bridge.notify_mentions(
        gateway=gw,
        user_repo=user_repo,
        sender=sender,
        mentioned_im_user_ids=["octop_2"],
        target_kind="group",
        target_id="grp_300",
        target_label="联调群",
        message_text="ping",
    )
    assert res_fail["notified"] == []
    assert res_fail["skipped"] == [
        {
            "im_user_id": "octop_2",
            "reason": "push_failed",
            "detail": "errcode 60020: not allow",
        }
    ]


@pytest.mark.asyncio
async def test_prefers_sender_owned_wecom_channel() -> None:
    openim = MagicMock()
    bridge = WeComMentionBridge(lambda: openim)
    user_repo = _make_user_repo(with_batch=True)
    sender = User(id=1, username="alice", role="member", display_name="Alice")

    ch_other = MagicMock(spec=WeComChannel)
    ch_other.is_connected = True
    ch_owned_wecom = MagicMock(spec=WeComChannel)
    ch_owned_wecom.is_connected = True
    ch_owned = MagicMock(spec=CodexWeComChannel)
    ch_owned.is_connected = True
    manager = MagicMock()
    manager.channel_ids = ["ch-other", "ch-owned-wecom", "ch-owned"]
    manager.get_channel.side_effect = lambda cid: {
        "ch-other": ch_other,
        "ch-owned-wecom": ch_owned_wecom,
        "ch-owned": ch_owned,
    }.get(cid)

    repos = MagicMock()
    repos.channel_repo.list_all.return_value = [
        SimpleNamespace(channel_id="ch-other", kind="wecom", user_id=99, agent_id="agent-other"),
        SimpleNamespace(
            channel_id="ch-owned-wecom", kind="wecom", user_id=1, agent_id="agent-owned"
        ),
    ]
    repos.codex_channel_repo.list_all.return_value = [
        SimpleNamespace(channel_id="ch-owned", owner_user_id=1, node_id="node-owned", enabled=True),
    ]

    gw = MagicMock()
    gw.channel_manager = manager
    gw._repos = repos
    gw.push_text = AsyncMock()

    res = await bridge.notify_mentions(
        gateway=gw,
        user_repo=user_repo,
        sender=sender,
        mentioned_im_user_ids=["octop_2"],
        target_kind="group",
        target_id="grp_400",
        target_label="私有通道测试",
        message_text="hi",
    )
    assert res["notified"] == [
        {
            "im_user_id": "octop_2",
            "user_id": 2,
            "wecom_userid": "wx_bob",
            "channel_id": "ch-owned",
            "slot": 1,
        }
    ]
    assert gw.push_text.await_args.args[1] == "ch-owned"


@pytest.mark.asyncio
async def test_prefers_conversation_bot_bound_channel() -> None:
    from octop.infra.openim.bots import bot_user_id

    openim = MagicMock()
    bridge = WeComMentionBridge(lambda: openim)
    user_repo = _make_user_repo(with_batch=True)
    sender = User(id=1, username="alice", role="member", display_name="Alice")

    ch_owned = MagicMock(spec=CodexWeComChannel)
    ch_owned.is_connected = True
    ch_conv_agent = MagicMock(spec=WeComChannel)
    ch_conv_agent.is_connected = True
    manager = MagicMock()
    manager.channel_ids = ["ch-owned", "ch-conv-agent"]
    manager.get_channel.side_effect = lambda cid: {
        "ch-owned": ch_owned,
        "ch-conv-agent": ch_conv_agent,
    }.get(cid)

    repos = MagicMock()
    repos.channel_repo.list_all.return_value = [
        SimpleNamespace(
            channel_id="ch-conv-agent", kind="wecom", user_id=99, agent_id="agent-conv"
        ),
    ]
    repos.codex_channel_repo.list_all.return_value = [
        SimpleNamespace(channel_id="ch-owned", owner_user_id=1, node_id="node-other", enabled=True),
    ]

    gw = MagicMock()
    gw.channel_manager = manager
    gw._repos = repos
    gw.push_text = AsyncMock()

    res = await bridge.notify_mentions(
        gateway=gw,
        user_repo=user_repo,
        sender=sender,
        mentioned_im_user_ids=["octop_2"],
        target_kind="group",
        target_id="grp_500",
        target_label="指定Agent群",
        message_text="hi",
        bot_im_user_ids=[bot_user_id("agent", "agent-conv")],
    )
    assert res["notified"][0]["channel_id"] == "ch-conv-agent"


@pytest.mark.asyncio
async def test_multi_sender_concurrent_conversations_and_switching() -> None:
    openim = MagicMock()
    openim.ensure_users = AsyncMock()
    openim.client = MagicMock()
    openim.client.send_group_text = AsyncMock()
    openim.client.send_direct_text = AsyncMock()

    bridge = WeComMentionBridge(lambda: openim)
    gw = _make_gateway()
    user_repo = _make_user_repo(with_batch=True)
    alice = User(id=1, username="alice", role="member", display_name="Alice")
    charlie = User(id=3, username="charlie", role="member", display_name="Charlie")

    r1 = await bridge.notify_mentions(
        gateway=gw,
        user_repo=user_repo,
        sender=alice,
        mentioned_im_user_ids=["octop_2"],
        target_kind="group",
        target_id="grp_1",
        target_label="群A",
        message_text="请看群A",
    )
    assert r1["notified"][0]["slot"] == 1

    r2 = await bridge.notify_mentions(
        gateway=gw,
        user_repo=user_repo,
        sender=charlie,
        mentioned_im_user_ids=["octop_2"],
        target_kind="direct",
        target_id="octop_2",
        message_text="私聊找你",
    )
    assert r2["notified"][0]["slot"] == 2
    assert len(bridge.list_routes("ch-1", "wx_bob")) == 2

    async def inner(msg: InboundMessage) -> AsyncIterator[MessageEvent]:
        yield MessageEvent.text("ai")

    wrapped = bridge.wrap_processor("ch-1", inner)

    # 列表 shows both sessions with #2 active
    list_ev = [e async for e in wrapped(_make_inbound("wx_bob", "列表"))]
    list_text = extract_text(list_ev[0].content)
    assert "#1" in list_text and "群聊「群A」" in list_text
    assert "#2" in list_text and "👉 **#2**" in list_text

    # One-shot reply to #1 ("1 收到群A")
    ev1 = [e async for e in wrapped(_make_inbound("wx_bob", "1 收到群A"))]
    assert "群聊「群A」" in extract_text(ev1[0].content)
    openim.client.send_group_text.assert_awaited_once_with(
        sender_user_id="octop_2",
        sender_nickname="Bob",
        group_id="grp_1",
        text="收到群A",
    )

    # Switch to #2 and reply directly
    sw_ev = [e async for e in wrapped(_make_inbound("wx_bob", "切换 2"))]
    assert "#2" in extract_text(sw_ev[0].content)
    _ = [e async for e in wrapped(_make_inbound("wx_bob", "马上回你"))]
    openim.client.send_direct_text.assert_awaited_once_with(
        sender_user_id="octop_2",
        sender_nickname="Bob",
        recipient="octop_3",
        text="马上回你",
    )

    # Exit only #1; #2 remains active
    ex1 = [e async for e in wrapped(_make_inbound("wx_bob", "退出 1"))]
    assert "已退出 **#1" in extract_text(ex1[0].content)
    assert [r.slot for r in bridge.list_routes("ch-1", "wx_bob")] == [2]

    # Exit all
    ex_all = [e async for e in wrapped(_make_inbound("wx_bob", "0"))]
    assert "已退出 Workspace 对话桥接" in extract_text(ex_all[0].content)
    assert bridge.list_routes("ch-1", "wx_bob") == []


@pytest.mark.asyncio
async def test_forwards_wecom_image_and_file_to_group_artifacts(tmp_path: Path) -> None:
    openim = MagicMock()
    openim.ensure_users = AsyncMock()
    openim.client.send_group_text = AsyncMock()
    bridge = WeComMentionBridge(lambda: openim, artifacts_root=tmp_path / "im-artifacts")
    user_repo = _make_user_repo()
    gw = _make_gateway()
    sender = User(id=1, username="alice", role="member", display_name="Alice")

    await bridge.notify_mentions(
        gateway=gw,
        user_repo=user_repo,
        sender=sender,
        mentioned_im_user_ids=["octop_2"],
        target_kind="group",
        target_id="grp_media",
        target_label="联调群",
        message_text="请看报错截图",
    )

    img_file = tmp_path / "error_shot.png"
    img_file.write_bytes(b"\x89PNG\r\n\x1a\nfake-png")
    log_file = tmp_path / "trace.log"
    log_file.write_bytes(b"ERROR 500 timeout")

    inbound = InboundMessage(
        channel_type="wecom",
        channel_id="ch-1",
        channel_subject=ChannelSubject(subject_id="wx_bob", metadata={"chat_type": "single"}),
        content=[
            TextContent(text="附上截图和日志"),
            ImageContent(local_path=str(img_file), mime_type="image/png"),
            FileContent(local_path=str(log_file), filename="trace.log", mime_type="text/plain"),
        ],
        metadata={"chat_type": "single"},
    )

    async def inner(msg: InboundMessage) -> AsyncIterator[MessageEvent]:
        yield MessageEvent.text("ai")

    wrapped = bridge.wrap_processor("ch-1", inner)
    events = [e async for e in wrapped(inbound)]
    assert len(events) == 1
    assert "已转发至 Workspace" in extract_text(events[0].content)

    openim.client.send_group_text.assert_awaited_once()
    call_kwargs = openim.client.send_group_text.await_args.kwargs
    assert call_kwargs["group_id"] == "grp_media"
    assert call_kwargs["text"] == "附上截图和日志"
    ex = json.loads(call_kwargs["ex"])
    assert len(ex["files"]) == 2
    assert [f["name"] for f in ex["files"]] == ["error_shot.png", "trace.log"]
