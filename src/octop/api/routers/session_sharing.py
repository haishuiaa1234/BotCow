"""Session-level sharing and access-request HTTP APIs."""

from __future__ import annotations

from typing import Any, Literal, cast

from fastapi import APIRouter, Depends, Query, Response
from pydantic import BaseModel, Field

from octop.api.deps import current_user, get_server
from octop.infra.codex_hub.session_access import (
    BotSessionAccess,
    granted_permission,
    machine_kind,
    machine_scope,
)
from octop.infra.errors import ErrorCode, OctopError
from octop.infra.session_sharing import SessionRef, SessionSharingService, ShareSubject

router = APIRouter()


class SubjectBody(BaseModel):
    type: Literal["user", "agent", "codex_node", "claude_node", "antigravity_node"]
    id: str = Field(min_length=1, max_length=200)


class GrantBody(BaseModel):
    subjects: list[SubjectBody] = Field(min_length=1, max_length=100)
    permission: Literal["read", "chat"] = "chat"


class RequestBody(BaseModel):
    session_kind: Literal["agent", "codex", "claude", "antigravity"]
    session_id: str = Field(min_length=1, max_length=200)
    resource_id: str = Field(default="", max_length=200)
    subject_type: Literal["user", "agent", "codex_node", "claude_node", "antigravity_node"] = "user"
    subject_id: str | None = Field(default=None, min_length=1, max_length=200)
    permission: Literal["read", "chat"] = "chat"
    reason: str | None = Field(default=None, max_length=1000)


class ApproveBody(BaseModel):
    permission: Literal["read", "chat"] | None = None


class MachineShareRequestBody(BaseModel):
    reason: str | None = Field(default=None, max_length=1000)


class IncomingBotShare(BaseModel):
    node_id: str
    node_name: str
    session_id: str
    updated_at: int
    revoked: bool
    question: str | None = Field(description="Question preview for a readable session.")


def _service(server: Any) -> SessionSharingService:
    return SessionSharingService(server.services.session_share_repo)


def _ref(
    kind: Literal["agent", "codex", "claude", "antigravity"],
    session_id: str,
    resource_id: str = "",
) -> SessionRef:
    return SessionRef(kind=kind, session_id=session_id, resource_id=resource_id)


def _subject_payload(server: Any, subject_type: str, subject_id: str) -> dict[str, Any]:
    label = subject_id
    online: bool | None = None
    owner_username: str | None = None
    responsibility: tuple[str, int | None] | None = None
    if subject_type == "user":
        row = server.services.user_repo.get(int(subject_id)) if subject_id.isdigit() else None
        if row is not None:
            label = row.display_name or row.username
    elif subject_type == "agent":
        row = server.services.agent_repo.get(subject_id)
        if row is not None:
            label = row.name
            responsibility = ("agent", row.user_id)
            checker = getattr(server.app_runtime.agent_registry, "is_agent_active", None)
            online = bool(checker(subject_id)) if callable(checker) else None
    elif subject_type in {"codex_node", "claude_node", "antigravity_node"}:
        row = server.services.codex_hub_repo.get_node(subject_id)
        if row is not None:
            label = row.name
            responsibility = ("codex", row.owner_user_id)
            owner = server.services.user_repo.get(row.owner_user_id)
            owner_username = owner.username if owner else None
            relay = getattr(server, "codex_relay", None)
            checker = getattr(relay, "is_online", None)
            online = bool(checker(subject_id)) if callable(checker) else None
    out: dict[str, Any] = {"type": subject_type, "id": subject_id, "label": label}
    if online is not None:
        out["online"] = online
    if owner_username is not None:
        out["owner_username"] = owner_username
    if responsibility is not None:
        kind, fallback = responsibility
        responsible_id = server.services.repos.responsible_repo.get(kind, subject_id) or fallback
        responsible = (
            server.services.user_repo.get(responsible_id) if responsible_id is not None else None
        )
        if responsible is not None:
            out["responsible_name"] = responsible.display_name or responsible.username
    return out


def _share_payload(server: Any, row: Any) -> dict[str, Any]:
    return {
        "share_id": row.share_id,
        "subject": _subject_payload(server, row.subject_type, row.subject_id),
        "permission": granted_permission(row),
        "status": row.status,
        "requested_by": row.requested_by,
        "reviewed_by": row.reviewed_by,
        "created_at": row.created_at,
        "updated_at": row.updated_at,
    }


def _request_payload(server: Any, row: Any) -> dict[str, Any]:
    return {
        "request_id": row.request_id,
        "share_id": row.share_id,
        "session_kind": row.session_kind,
        "resource_id": row.resource_id,
        "session_id": row.session_id,
        "owner_user_id": row.owner_user_id,
        "requester_user_id": row.requester_user_id,
        "requester": _subject_payload(server, "user", str(row.requester_user_id)),
        "subject": _subject_payload(server, row.subject_type, row.subject_id),
        "requested_permission": row.requested_permission,
        "status": row.status,
        "reason": row.reason,
        "created_at": row.created_at,
        "updated_at": row.updated_at,
    }


def _state(server: Any, user: Any, ref: SessionRef, *, owner_user_id: int) -> dict[str, Any]:
    svc = _service(server)
    access = svc.access(ref, user_id=user.id, owner_user_id=owner_user_id)
    level = access.level
    if ref.kind != "agent":
        node = server.services.codex_hub_repo.get_node(ref.resource_id)
        level = BotSessionAccess(server.services, node, user.id).level(ref.session_id)
    can_view = level in {"owner", "read", "chat"}
    grants = svc.list_shares(ref, include_inactive=level == "owner") if can_view else []
    rows = [row for row in grants if row.status == "active"]
    return {
        "session_kind": ref.kind,
        "resource_id": ref.resource_id,
        "session_id": ref.session_id,
        "permission": level if can_view else None,
        "status": "active"
        if rows
        else (
            "revoked"
            if level == "revoked" or any(r.status == "revoked" for r in grants)
            else "private"
        ),
        "can_request_again": level == "revoked",
        "request_pending": level == "revoked"
        and svc.repo.has_pending_request(
            session_kind=ref.kind,
            resource_id=ref.resource_id,
            session_id=ref.session_id,
            requester_user_id=user.id,
        ),
        "shares": [_share_payload(server, row) for row in rows],
    }


def _validate_subject(server: Any, subject: ShareSubject) -> None:
    if subject.type == "user":
        if not subject.id.isdigit() or server.services.user_repo.get(int(subject.id)) is None:
            raise OctopError(ErrorCode.NOT_FOUND, "sharing subject not found")
        return
    if subject.type == "agent":
        if server.services.agent_repo.get(subject.id) is None:
            raise OctopError(ErrorCode.NOT_FOUND, "sharing subject not found")
        return
    if server.services.codex_hub_repo.get_node(subject.id) is None:
        raise OctopError(ErrorCode.NOT_FOUND, "sharing subject not found")


def _owner_for_ref(server: Any, ref: SessionRef) -> int:
    if ref.kind == "agent":
        row = server.services.thread_repo.get(ref.session_id)
        if row is None or (ref.resource_id and row.agent_id != ref.resource_id):
            raise OctopError(ErrorCode.NOT_FOUND, "session not found")
        return int(row.user_id)
    if not ref.resource_id:
        raise OctopError(ErrorCode.NOT_FOUND, "session resource not found")
    row = server.services.codex_hub_repo.get_node(ref.resource_id)
    if row is None or machine_kind(row) != ref.kind:
        raise OctopError(ErrorCode.NOT_FOUND, "session resource not found")
    return int(row.owner_user_id)


@router.get("/session-share/subjects", summary="List session sharing subjects")
def list_subjects(
    user: Any = Depends(current_user), server: Any = Depends(get_server)
) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    for row in server.services.user_repo.list():
        out.append(_subject_payload(server, "user", str(row.id)))
    for row in server.services.agent_repo.list_all(include_disabled=False):
        out.append(_subject_payload(server, "agent", row.agent_id))
    for row in server.services.codex_hub_repo.list_all_nodes():
        out.append(_subject_payload(server, f"{machine_kind(row)}_node", row.node_id))
    return out


def _machine_responsible_id(server: Any, node: Any) -> int:
    responsible_id = server.services.repos.responsible_repo.get("codex", node.node_id)
    return int(responsible_id) if responsible_id is not None else int(node.owner_user_id)


def _can_manage_machine_shares(server: Any, node: Any, user_id: int) -> bool:
    return node.owner_user_id == user_id or _machine_responsible_id(server, node) == user_id


@router.get(
    "/session-share/machine/{node_id}/grants", summary="List all-session permissions for a Bot"
)
def machine_grants(
    node_id: str, user: Any = Depends(current_user), server: Any = Depends(get_server)
) -> list[dict[str, Any]]:
    node = server.services.codex_hub_repo.get_node(node_id)
    if node is None or not _can_manage_machine_shares(server, node, user.id):
        raise OctopError(ErrorCode.FORBIDDEN, "machine not owned by user")
    return [
        _share_payload(server, row)
        for row in _service(server).list_shares(machine_scope(node), include_inactive=False)
    ]


@router.post(
    "/session-share/machine/{node_id}/grants",
    summary="Give users read and write access to all Bot sessions",
)
def grant_machine(
    node_id: str,
    body: GrantBody,
    user: Any = Depends(current_user),
    server: Any = Depends(get_server),
) -> list[dict[str, Any]]:
    node = server.services.codex_hub_repo.get_node(node_id)
    if node is None or not _can_manage_machine_shares(server, node, user.id):
        raise OctopError(ErrorCode.FORBIDDEN, "machine not owned by user")
    if any(subject.type != "user" or subject.id == str(user.id) for subject in body.subjects):
        raise OctopError(ErrorCode.FORBIDDEN, "select another user")
    subjects = [ShareSubject(s.type, s.id) for s in body.subjects]
    for subject in subjects:
        _validate_subject(server, subject)
    for subject in subjects:
        _service(server).share(
            machine_scope(node), owner_user_id=user.id, subject=subject, permission="chat"
        )
    return machine_grants(node_id, user, server)


@router.post(
    "/session-share/machine/{node_id}/requests",
    summary="Request shared access to an unshared Bot machine",
)
def request_machine_share(
    node_id: str,
    body: MachineShareRequestBody,
    user: Any = Depends(current_user),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    node = server.services.codex_hub_repo.get_node(node_id)
    if node is None:
        raise OctopError(ErrorCode.CODEX_NODE_NOT_FOUND, "node not found")
    member = server.services.codex_hub_repo.get_member(node.team_id, user.id)
    if member is None:
        raise OctopError(ErrorCode.CODEX_NODE_NOT_FOUND, "node not found")
    owner_id = _machine_responsible_id(server, node)
    if owner_id == user.id or node.owner_user_id == user.id:
        raise OctopError(ErrorCode.FORBIDDEN, "cannot request access to your own Bot")
    row = _service(server).request(
        machine_scope(node),
        owner_user_id=owner_id,
        requester_user_id=user.id,
        subject=ShareSubject("user", str(user.id)),
        permission="chat",
        reason=body.reason,
    )
    return _request_payload(server, row)


@router.get("/session-share/requests", summary="List session sharing requests")
def list_requests(
    scope: Literal["owner", "mine"] = Query(default="owner"),
    user: Any = Depends(current_user),
    server: Any = Depends(get_server),
) -> list[dict[str, Any]]:
    svc = _service(server)
    rows = (
        svc.list_requests_for_user(user.id)
        if scope == "mine"
        else svc.repo.list_requests(owner_user_id=user.id, status="pending")
    )
    return [_request_payload(server, row) for row in rows]


@router.get("/session-share/incoming", summary="List Bot sessions shared with the current user")
def incoming_bot_shares(
    user: Any = Depends(current_user), server: Any = Depends(get_server)
) -> list[IncomingBotShare]:
    available = []
    repo = server.services.codex_hub_repo
    for node in repo.list_all_nodes():
        access = BotSessionAccess(server.services, node, user.id)
        for thread_id, rows in access.grants.items():
            if not thread_id or access.level(thread_id) not in {"read", "chat", "revoked"}:
                continue
            revoked = not access.can_read(thread_id)
            active = next((row for row in rows if row.status == "active"), None)
            question = None
            if active is not None:
                question = active.question or repo.latest_expert_question(
                    active.requested_by, node.node_id, thread_id
                )
            available.append(
                IncomingBotShare(
                    node_id=node.node_id,
                    node_name=node.name,
                    session_id=thread_id,
                    updated_at=rows[0].updated_at,
                    revoked=revoked,
                    question=question,
                )
            )
    return sorted(available, key=lambda item: item.updated_at, reverse=True)


@router.get("/session-share/{session_kind}/{session_id}", summary="Get session sharing state")
def get_state(
    session_kind: Literal["agent", "codex", "claude", "antigravity"],
    session_id: str,
    resource_id: str = "",
    user: Any = Depends(current_user),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    ref = _ref(session_kind, session_id, resource_id)
    return _state(server, user, ref, owner_user_id=_owner_for_ref(server, ref))


@router.post("/session-share/{session_kind}/{session_id}/grants", summary="Grant session access")
def grant(
    session_kind: Literal["agent", "codex", "claude", "antigravity"],
    session_id: str,
    body: GrantBody,
    resource_id: str = "",
    user: Any = Depends(current_user),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    ref = _ref(session_kind, session_id, resource_id)
    owner = _owner_for_ref(server, ref)
    if owner != user.id:
        raise OctopError(ErrorCode.FORBIDDEN, "session not owned by user")
    svc = _service(server)
    subjects = [ShareSubject(s.type, s.id) for s in body.subjects]
    for subject in subjects:
        if subject.type == "user" and subject.id == str(user.id):
            raise OctopError(ErrorCode.FORBIDDEN, "select another user")
        _validate_subject(server, subject)
    for subject in subjects:
        svc.share(ref, owner_user_id=owner, subject=subject, permission=body.permission)
    return _state(server, user, ref, owner_user_id=owner)


@router.post("/session-share/{session_kind}/{session_id}/close", summary="Close session sharing")
def close(
    session_kind: Literal["agent", "codex", "claude", "antigravity"],
    session_id: str,
    resource_id: str = "",
    user: Any = Depends(current_user),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    ref = _ref(session_kind, session_id, resource_id)
    owner = _owner_for_ref(server, ref)
    if owner != user.id and not user.is_admin:
        raise OctopError(ErrorCode.FORBIDDEN, "session not owned by user")
    _service(server).close(ref, owner_user_id=owner)
    return _state(server, user, ref, owner_user_id=owner)


@router.delete("/session-share/{share_id}", status_code=204, summary="Revoke session access")
def revoke(
    share_id: str, user: Any = Depends(current_user), server: Any = Depends(get_server)
) -> Response:
    row = server.services.session_share_repo.get_by_id(share_id)
    if row is None:
        raise OctopError(ErrorCode.NOT_FOUND, "share not found")
    if row.owner_user_id != user.id and not user.is_admin:
        raise OctopError(ErrorCode.FORBIDDEN, "share not owned by user")
    _service(server).revoke(share_id, owner_user_id=row.owner_user_id)
    return Response(status_code=204)


@router.post("/session-share/requests", summary="Request session access")
def request_share(
    body: RequestBody, user: Any = Depends(current_user), server: Any = Depends(get_server)
) -> dict[str, Any]:
    ref = _ref(body.session_kind, body.session_id, body.resource_id)
    owner = _owner_for_ref(server, ref)
    subject = ShareSubject(body.subject_type, body.subject_id or str(user.id))
    if body.subject_id is None and ref.kind != "agent":
        node = server.services.codex_hub_repo.get_node(ref.resource_id)
        access = BotSessionAccess(server.services, node, user.id)
        prior = next(
            (r for r in access.grants.get(ref.session_id, ()) if r.status == "revoked"),
            None,
        )
        if prior is not None:
            subject = ShareSubject(
                cast(Literal["user", "agent", "codex_node", "claude_node"], prior.subject_type),
                prior.subject_id,
            )
    _validate_subject(server, subject)
    if subject.type == "user":
        owned = subject.id == str(user.id)
    elif subject.type == "agent":
        owned = server.services.agent_repo.get(subject.id).user_id == user.id
    else:
        owned = server.services.codex_hub_repo.get_node(subject.id).owner_user_id == user.id
    if not owned or owner == user.id:
        raise OctopError(ErrorCode.FORBIDDEN, "sharing subject not owned by requester")
    svc = _service(server)
    existing = svc.access(ref, user_id=user.id, subject=subject, owner_user_id=owner)
    if existing.level != "revoked":
        raise OctopError(ErrorCode.FORBIDDEN, "no prior share for this subject")
    row = svc.request(
        ref,
        owner_user_id=owner,
        requester_user_id=user.id,
        subject=subject,
        permission=body.permission,
        reason=body.reason,
    )
    return _request_payload(server, row)


@router.post(
    "/session-share/requests/{request_id}/approve", summary="Approve session access request"
)
def approve_request(
    request_id: str,
    body: ApproveBody,
    user: Any = Depends(current_user),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    share, request = _service(server).approve(
        request_id, owner_user_id=user.id, permission=body.permission
    )
    return {"share": _share_payload(server, share), "request": _request_payload(server, request)}


@router.post("/session-share/requests/{request_id}/reject", summary="Reject session access request")
def reject_request(
    request_id: str, user: Any = Depends(current_user), server: Any = Depends(get_server)
) -> dict[str, Any]:
    row = _service(server).reject(request_id, owner_user_id=user.id)
    return _request_payload(server, row)
