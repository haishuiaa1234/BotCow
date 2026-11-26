from __future__ import annotations

from octop.infra.session_sharing.service import (
    SessionAccess,
    SessionRef,
    SessionSharingService,
    ShareSubject,
)


class FakeRepo:
    def __init__(self, row=None):
        self.row = row

    def get_for_subject(self, **kwargs):
        return self.row


def test_owner_and_legacy_contributed_are_chat() -> None:
    service = SessionSharingService(FakeRepo())
    session = SessionRef("agent", "t", "a")
    assert service.access(session, user_id=1, owner_user_id=1).level == "owner"
    assert service.access(session, user_id=2, legacy_contributed=True).level == "chat"


def test_missing_share_is_not_visible() -> None:
    service = SessionSharingService(FakeRepo())
    access = service.access(
        SessionRef("codex", "t", "n"), user_id=2, subject=ShareSubject("user", "2")
    )
    assert access == SessionAccess("none", reason="not_shared")
