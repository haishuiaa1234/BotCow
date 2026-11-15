"""Codex Hub access policy."""

from __future__ import annotations

from octop.infra.codex_hub.policy import (
    NodeAccess,
    method_allowed,
    node_access,
    sanitize_params,
    thread_id_of,
)


def test_node_access_matrix() -> None:
    assert node_access(member_role=None, is_node_owner=True, node_shared=True) is NodeAccess.NONE
    assert node_access(member_role="viewer", is_node_owner=True, node_shared=False) is (
        NodeAccess.OPERATE
    )
    for role in ("owner", "admin", "member"):
        assert node_access(member_role=role, is_node_owner=False, node_shared=True) is (
            NodeAccess.OPERATE
        )
        assert node_access(member_role=role, is_node_owner=False, node_shared=False) is (
            NodeAccess.NONE
        )
    assert node_access(member_role="viewer", is_node_owner=False, node_shared=True) is (
        NodeAccess.VIEW
    )


def test_method_allowlist() -> None:
    assert method_allowed("thread/list", NodeAccess.VIEW)
    assert method_allowed("thread/turns/list", NodeAccess.VIEW)
    assert not method_allowed("turn/start", NodeAccess.VIEW)
    assert method_allowed("turn/start", NodeAccess.OPERATE)
    for chat in ("thread/revert", "thread/compact/start", "review/start", "turn/steer"):
        assert method_allowed(chat, NodeAccess.OPERATE)
        assert not method_allowed(chat, NodeAccess.VIEW)
    for blocked in ("account/logout", "command/exec", "config/value/write", "initialize"):
        assert not method_allowed(blocked, NodeAccess.OPERATE)
    assert not method_allowed("thread/list", NodeAccess.NONE)


def test_sanitize_params() -> None:
    params = {"threadId": "t", "sandbox": "danger-full-access", "approvalPolicy": "never"}
    assert sanitize_params(params, is_node_owner=False) == {"threadId": "t"}
    assert sanitize_params(params, is_node_owner=True) == params
    assert sanitize_params(None, is_node_owner=False) == {}


def test_thread_id_of() -> None:
    assert thread_id_of({"threadId": "a"}) == "a"
    assert thread_id_of({"thread": {"id": "b"}}) == "b"
    assert thread_id_of({"turn": {}}) is None
    assert thread_id_of("x") is None
