from __future__ import annotations

from pathlib import Path

import pytest

from octop.infra.db.migrate import run_migrations
from octop.infra.db.pool import SqlitePool
from octop.infra.db.repos.session_shares import SessionShareRepo
from octop.infra.db.repos.users import UserRepo
from octop.infra.session_sharing.service import SessionRef, SessionSharingService, ShareSubject


@pytest.fixture
def sharing(tmp_path: Path):
    db = SqlitePool(tmp_path / "octop.db")
    run_migrations(db)
    users = UserRepo(db)
    owner = users.create(username="owner", password_hash="h", role="user")
    viewer = users.create(username="viewer", password_hash="h", role="user")
    return SessionSharingService(SessionShareRepo(db)), owner, viewer


def test_owner_can_share_read_and_chat_and_revoke(sharing) -> None:
    service, owner, viewer = sharing
    session = SessionRef("codex", "thread-1", "node-1")
    share = service.share(
        session,
        owner_user_id=owner,
        subject=ShareSubject("user", str(viewer)),
        permission="read",
    )
    assert (
        service.access(session, user_id=viewer, subject=ShareSubject("user", str(viewer))).level
        == "read"
    )
    assert not service.can_chat(session, user_id=viewer, subject=ShareSubject("user", str(viewer)))
    service.repo.upsert_share(
        session_kind="codex",
        resource_id="node-1",
        session_id="thread-1",
        owner_user_id=owner,
        subject_type="user",
        subject_id=str(viewer),
        permission="chat",
        requested_by=owner,
    )
    assert service.can_chat(session, user_id=viewer, subject=ShareSubject("user", str(viewer)))
    service.revoke(share.share_id, owner_user_id=owner)
    assert (
        service.access(session, user_id=viewer, subject=ShareSubject("user", str(viewer))).level
        == "revoked"
    )


def test_non_owner_cannot_revoke(sharing) -> None:
    service, owner, viewer = sharing
    share = service.share(
        SessionRef("agent", "thread-1", "agent-1"),
        owner_user_id=owner,
        subject=ShareSubject("user", str(viewer)),
        permission="chat",
    )
    with pytest.raises(PermissionError):
        service.revoke(share.share_id, owner_user_id=viewer)
    assert service.repo.get_by_id(share.share_id).status == "active"


def test_request_approve_and_close(sharing) -> None:
    service, owner, viewer = sharing
    session = SessionRef("agent", "thread-1", "agent-1")
    request = service.request(
        session,
        owner_user_id=owner,
        requester_user_id=viewer,
        subject=ShareSubject("user", str(viewer)),
        permission="chat",
    )
    assert request.status == "pending"
    share, approved = service.approve(request.request_id, owner_user_id=owner, permission="read")
    assert approved.status == "approved"
    assert (
        service.access(session, user_id=viewer, subject=ShareSubject("user", str(viewer))).level
        == "read"
    )
    assert service.close(session, owner_user_id=owner) == 1
    assert (
        service.access(session, user_id=viewer, subject=ShareSubject("user", str(viewer))).level
        == "revoked"
    )
    assert share.resource_id == "agent-1"


def test_auto_share_records_auto_approved_request(sharing) -> None:
    service, owner, viewer = sharing
    session = SessionRef("codex", "thread-1", "node-1")
    service.auto_share(
        session,
        owner_user_id=owner,
        subject=ShareSubject("codex_node", "node-2"),
        actor_user_id=owner,
    )
    request = service.request(
        session,
        owner_user_id=owner,
        requester_user_id=viewer,
        subject=ShareSubject("codex_node", "node-2"),
        permission="chat",
    )
    assert request.status == "auto_approved"
