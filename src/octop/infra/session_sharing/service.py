"""Business rules for session-level sharing.

The service deliberately does not know how an Agent or Codex node is loaded;
callers validate the session owner/source before invoking these methods.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Literal

from octop.infra.db.repos.session_shares import (
    SessionShareRepo,
    SessionShareRequestRow,
    SessionShareRow,
)

AccessLevel = Literal["owner", "chat", "read", "pending", "revoked", "none"]


@dataclass(frozen=True)
class SessionRef:
    kind: Literal["agent", "codex", "claude", "antigravity"]
    session_id: str
    resource_id: str = ""


@dataclass(frozen=True)
class ShareSubject:
    type: Literal["user", "agent", "codex_node", "claude_node", "antigravity_node"]
    id: str


@dataclass(frozen=True)
class SessionAccess:
    level: AccessLevel
    share: SessionShareRow | None = None
    reason: str | None = None

    @property
    def can_view(self) -> bool:
        return self.level in {"owner", "chat", "read"}

    @property
    def can_chat(self) -> bool:
        return self.level in {"owner", "chat"}


class SessionSharingService:
    def __init__(self, repo: SessionShareRepo) -> None:
        self.repo = repo

    def access(
        self,
        session: SessionRef,
        *,
        user_id: int,
        subject: ShareSubject | None = None,
        owner_user_id: int | None = None,
        legacy_contributed: bool = False,
    ) -> SessionAccess:
        if owner_user_id is not None and owner_user_id == user_id:
            return SessionAccess("owner")
        if legacy_contributed:
            return SessionAccess("chat", reason="legacy_contributed")
        if subject is None:
            subject = ShareSubject("user", str(user_id))
        row = self.repo.get_for_subject(
            session_kind=session.kind,
            resource_id=session.resource_id,
            session_id=session.session_id,
            subject_type=subject.type,
            subject_id=subject.id,
        )
        if row is None:
            return SessionAccess("none", reason="not_shared")
        if row.status == "revoked":
            return SessionAccess("revoked", row, "share_revoked")
        if row.status == "pending":
            return SessionAccess("pending", row, "share_pending")
        if row.permission == "chat":
            return SessionAccess("chat", row)
        return SessionAccess("read", row)

    def can_view(
        self,
        session: SessionRef,
        *,
        user_id: int,
        subject: ShareSubject | None = None,
        owner_user_id: int | None = None,
        legacy_contributed: bool = False,
    ) -> bool:
        return self.access(
            session,
            user_id=user_id,
            subject=subject,
            owner_user_id=owner_user_id,
            legacy_contributed=legacy_contributed,
        ).can_view

    def can_chat(
        self,
        session: SessionRef,
        *,
        user_id: int,
        subject: ShareSubject | None = None,
        owner_user_id: int | None = None,
        legacy_contributed: bool = False,
    ) -> bool:
        return self.access(
            session,
            user_id=user_id,
            subject=subject,
            owner_user_id=owner_user_id,
            legacy_contributed=legacy_contributed,
        ).can_chat

    def share(
        self,
        session: SessionRef,
        *,
        owner_user_id: int,
        subject: ShareSubject,
        permission: Literal["read", "chat"],
        actor_user_id: int | None = None,
    ) -> SessionShareRow:
        actor = owner_user_id if actor_user_id is None else actor_user_id
        if actor != owner_user_id:
            raise PermissionError("only the session owner can share")
        if subject.type == "user" and subject.id == str(owner_user_id):
            raise ValueError("the owner does not need a share grant")
        return self.repo.upsert_share(
            session_kind=session.kind,
            resource_id=session.resource_id,
            session_id=session.session_id,
            owner_user_id=owner_user_id,
            subject_type=subject.type,
            subject_id=subject.id,
            permission=permission,
            requested_by=actor,
            status="active",
            reviewed_by=actor,
        )

    def auto_share(
        self,
        session: SessionRef,
        *,
        owner_user_id: int,
        subject: ShareSubject,
        actor_user_id: int,
    ) -> SessionShareRow:
        """Grant chat access when the owner @s a subject in this session."""
        access = self.access(
            session,
            user_id=actor_user_id,
            owner_user_id=owner_user_id,
        )
        if not access.can_chat:
            raise PermissionError("only a chat participant can share a session")
        if subject.type == "user" and subject.id == str(owner_user_id):
            raise ValueError("the owner does not need a share grant")
        return self.repo.upsert_share(
            session_kind=session.kind,
            resource_id=session.resource_id,
            session_id=session.session_id,
            owner_user_id=owner_user_id,
            subject_type=subject.type,
            subject_id=subject.id,
            permission="chat",
            requested_by=actor_user_id,
            status="active",
            reviewed_by=actor_user_id,
        )

    def request(
        self,
        session: SessionRef,
        *,
        owner_user_id: int,
        requester_user_id: int,
        subject: ShareSubject,
        permission: Literal["read", "chat"] = "chat",
        reason: str | None = None,
    ) -> SessionShareRequestRow:
        existing = self.repo.get_for_subject(
            session_kind=session.kind,
            resource_id=session.resource_id,
            session_id=session.session_id,
            subject_type=subject.type,
            subject_id=subject.id,
        )
        if existing and existing.status == "active":
            return self.repo.create_request(
                session_kind=session.kind,
                resource_id=session.resource_id,
                session_id=session.session_id,
                owner_user_id=owner_user_id,
                requester_user_id=requester_user_id,
                subject_type=subject.type,
                subject_id=subject.id,
                requested_permission=permission,
                reason=reason,
                status="auto_approved",
                share_id=existing.share_id,
            )
        return self.repo.create_request(
            session_kind=session.kind,
            resource_id=session.resource_id,
            session_id=session.session_id,
            owner_user_id=owner_user_id,
            requester_user_id=requester_user_id,
            subject_type=subject.type,
            subject_id=subject.id,
            requested_permission=permission,
            reason=reason,
            share_id=existing.share_id if existing else None,
        )

    def approve(
        self,
        request_id: str,
        *,
        owner_user_id: int,
        permission: Literal["read", "chat"] | None = None,
    ) -> tuple[SessionShareRow, SessionShareRequestRow]:
        req = self.repo.get_request(request_id)
        if req is None:
            raise LookupError("share request not found")
        if req.owner_user_id != owner_user_id:
            raise PermissionError("only the session owner can approve")
        if req.status != "pending":
            raise ValueError("share request is not pending")
        granted = permission or req.requested_permission
        share = self.repo.upsert_share(
            session_kind=req.session_kind,
            resource_id=req.resource_id,
            session_id=req.session_id,
            owner_user_id=req.owner_user_id,
            subject_type=req.subject_type,
            subject_id=req.subject_id,
            permission=granted,
            requested_by=req.requester_user_id,
            status="active",
            reviewed_by=owner_user_id,
        )
        updated = self.repo.update_request(
            request_id, status="approved", reviewed_by=owner_user_id, share_id=share.share_id
        )
        if updated is None:
            raise RuntimeError("share request disappeared during approval")
        return share, updated

    def reject(self, request_id: str, *, owner_user_id: int) -> SessionShareRequestRow:
        req = self.repo.get_request(request_id)
        if req is None:
            raise LookupError("share request not found")
        if req.owner_user_id != owner_user_id:
            raise PermissionError("only the session owner can reject")
        if req.status != "pending":
            raise ValueError("share request is not pending")
        updated = self.repo.update_request(request_id, status="rejected", reviewed_by=owner_user_id)
        if updated is None:
            raise RuntimeError("share request disappeared during rejection")
        return updated

    def revoke(self, share_id: str, *, owner_user_id: int) -> SessionShareRow:
        row = self.repo.get_by_id(share_id)
        if row is None:
            raise LookupError("share not found")
        if row.owner_user_id != owner_user_id:
            raise PermissionError("only the session owner can revoke")
        updated = self.repo.set_status(share_id, status="revoked", reviewed_by=owner_user_id)
        if updated is None:
            raise LookupError("share not found")
        return updated

    def close(self, session: SessionRef, *, owner_user_id: int) -> int:
        return self.repo.close_session(
            session_kind=session.kind,
            resource_id=session.resource_id,
            session_id=session.session_id,
            owner_user_id=owner_user_id,
        )

    def list_shares(
        self, session: SessionRef, *, include_inactive: bool = True
    ) -> list[SessionShareRow]:
        return self.repo.list_for_session(
            session_kind=session.kind,
            resource_id=session.resource_id,
            session_id=session.session_id,
            include_inactive=include_inactive,
        )

    def list_requests_for_owner(
        self, owner_user_id: int, *, limit: int = 100
    ) -> list[SessionShareRequestRow]:
        return self.repo.list_requests(owner_user_id=owner_user_id, limit=limit)

    def list_requests_for_user(
        self, requester_user_id: int, *, limit: int = 100
    ) -> list[SessionShareRequestRow]:
        return self.repo.list_requests(requester_user_id=requester_user_id, limit=limit)
