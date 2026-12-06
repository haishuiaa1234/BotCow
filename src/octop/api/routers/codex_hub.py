"""Codex Hub HTTP + WebSocket surface.

REST manages teams, members and registered machines ("nodes"). Two sockets
carry live traffic:

* ``WS /api/codex/connector/ws`` — dialed by ``octop codex connect`` on a
  member's machine (``Authorization: Bearer cxn_…``); relays that machine's
  ``codex app-server`` JSON-RPC.
* ``WS /api/codex/nodes/{node_id}/ws?token=<JWT>`` — dashboard session for one
  machine: allow-listed JSON-RPC calls, live events, approval answers.
"""

from __future__ import annotations

import asyncio
import contextlib
import json
import logging
from collections.abc import Callable
from pathlib import Path
from typing import Annotated, Any, Literal
from urllib.parse import quote, urlsplit, urlunsplit

from fastapi import APIRouter, Depends, Query, WebSocket, WebSocketDisconnect
from fastapi.responses import FileResponse, PlainTextResponse, Response
from pydantic import BaseModel, Field, StringConstraints

from octop.api.deps import current_user, get_server, require_permission, resolve_user_from_token
from octop.infra.codex_hub import antigravity_connector as antigravity_connector_module
from octop.infra.codex_hub import claude_connector as claude_connector_module
from octop.infra.codex_hub import connector as connector_module
from octop.infra.codex_hub import ops, share
from octop.infra.codex_hub.git import WRITE_ACTIONS as GIT_WRITE_ACTIONS
from octop.infra.codex_hub.policy import (
    SESSION_READ_METHODS,
    NodeAccess,
    method_allowed,
    sanitize_params,
    session_params,
    thread_id_of,
)
from octop.infra.codex_hub.relay import BrowserClient, CodexRelay
from octop.infra.codex_hub.requirement_handoffs import (
    HandoffDirectories,
    RequirementHandoffRequest,
    RequirementHandoffs,
)
from octop.infra.codex_hub.requirement_people import AssignedRequirementDetail, AssignedRequirements
from octop.infra.codex_hub.requirement_sync import RequirementDelivery, RequirementFile
from octop.infra.codex_hub.requirements import (
    AttachmentIn,
    HospitalDirectory,
    RequirementService,
    ResponsibleDirectory,
    platform_from_config,
)
from octop.infra.codex_hub.service import CodexHubService
from octop.infra.codex_hub.session_access import (
    BotSessionAccess,
    machine_kind,
    shared_projects,
    shared_threads,
)
from octop.infra.errors import ErrorCode, OctopError
from octop.infra.text_assist import require_host_models
from octop.infra.users.identity import User
from octop.infra.users.permissions import user_has_permission

logger = logging.getLogger(__name__)

router = APIRouter()

# Module permission (roles → "Workbench / Bot"); team roles apply on top.
_codex_user = require_permission("codex_hub")

_AUDITED_METHODS = frozenset(
    {
        "octop/ensureProject",
        "thread/start",
        "thread/fork",
        "thread/archive",
        "thread/revert",
        "thread/compact/start",
        "turn/start",
        "turn/steer",
        "turn/interrupt",
        "review/start",
        "fs/writeFile",
        "process/spawn",
    }
)
_HELLO_TIMEOUT = 15.0


# ── models ───────────────────────────────────────────────────────────────


class TeamBody(BaseModel):
    name: str = Field(..., min_length=1, max_length=64)
    description: str | None = Field(default=None, max_length=500)


class TeamOut(BaseModel):
    team_id: str
    name: str
    description: str | None
    owner_user_id: int
    my_role: str | None = Field(description="Caller's role: owner / admin / member / viewer")
    created_at: int
    updated_at: int


class MemberAddBody(BaseModel):
    username: str = Field(..., min_length=1, description="Existing workspace username")
    role: Literal["admin", "member", "viewer"] = "member"


class MemberPatchBody(BaseModel):
    role: Literal["admin", "member", "viewer"]


class MemberOut(BaseModel):
    user_id: int
    username: str
    display_name: str | None
    role: str
    created_at: int


class CandidateOut(BaseModel):
    user_id: int
    username: str
    display_name: str | None
    has_access: bool = Field(
        description="Holds the codex_hub module permission (else cannot open Bot)."
    )


class NodeBody(BaseModel):
    name: str = Field(..., min_length=1, max_length=64)
    shared: bool = Field(
        default=True,
        description="Visible to the team (members operate, viewers watch); false = owner only",
    )
    kind: Literal["codex", "claude", "antigravity"] | None = Field(
        default=None,
        description="Optional Bot runner kind selected at creation time",
    )


class NodeOut(BaseModel):
    node_id: str
    team_id: str
    name: str
    shared: bool
    owner_user_id: int
    owner_username: str | None
    hostname: str | None
    platform: str | None
    codex_version: str | None
    last_seen_at: int | None
    access: str = Field(description="Caller's access: operate / view / none")
    created_at: int
    online: bool = False
    can_resume_enrollment: bool = False
    viewers: list[str] = Field(default_factory=list)
    kind: Literal["codex", "claude", "antigravity"] = "codex"
    responsible_user_id: int | None = None
    responsible_name: str | None = None
    mine: bool = False
    session_owner: bool = False
    visible_thread_ids: list[str] | None = None


class NodeTokenOut(BaseModel):
    node: NodeOut
    token: str = Field(description="Connector token — shown once; store it on the machine")


class EnrollmentOut(BaseModel):
    enrollment_id: str
    code: str = Field(description="Short-lived one-time code for the local Workspace client")
    node_id: str
    expires_at: int


class EnrollmentRedeemIn(BaseModel):
    code: str = Field(min_length=8, max_length=256)
    existing_token: str | None = Field(
        default=None,
        pattern=r"^cxn_[A-Za-z0-9_-]{43}$",
        description="Existing local connector token, used to reinstall a machine owned by the same user in the same team.",
    )


class EnrollmentRedeemOut(BaseModel):
    node_id: str
    token: str = Field(description="Connector token; returned once to the local client")


class EnrollmentStatusOut(BaseModel):
    state: Literal["pending", "connecting", "online", "expired"]
    node_id: str


class RequirementFileIn(BaseModel):
    path: str = Field(
        default="",
        max_length=4096,
        description="A file the conversation names (read from the machine at submit time)",
    )
    name: str = Field(default="", max_length=255, description="File name; defaults to the path's")
    content: str = Field(default="", description="Uploaded file bytes as base64 (no data: prefix)")

    def to_in(self) -> AttachmentIn:
        return AttachmentIn(name=self.name, path=self.path, content=self.content)


class RequirementImageIn(RequirementFileIn):
    ref: str = Field(
        ...,
        min_length=1,
        max_length=32,
        description="Unique id the text cites as ![说明]({{image:<ref>}})",
    )

    def to_in(self) -> AttachmentIn:
        return AttachmentIn(name=self.name, path=self.path, content=self.content, ref=self.ref)


class RequirementSubmitBody(BaseModel):
    hospital_project_id: str = Field(
        ..., min_length=1, max_length=64, description="Hospital project number, e.g. J147"
    )
    responsible_id: str = Field(
        default="wecom:MengFanlan",
        min_length=1,
        max_length=200,
        description="Requirement platform responsible user ID; defaults to the WeCom account",
    )
    title: str = Field(..., min_length=1, max_length=200)
    description: str = Field(
        ..., min_length=1, max_length=10000, description="Original requirement text"
    )
    acceptance_criteria: str = Field(
        default="", max_length=5000, description="Inputs and expected report results"
    )
    source_url: str = Field(
        default="",
        max_length=2000,
        description="Link to the conversation; appended to the description as 需求原文",
    )
    images: list[RequirementImageIn] = Field(
        default_factory=list,
        description="Screenshots cited in the description / criteria, up to 30 × 5 MB "
        "(PNG / JPEG / GIF / WebP)",
    )
    document: RequirementFileIn | None = Field(
        default=None, description="Requirement document (Word / PDF), at most one, 20 MB"
    )
    report_templates: list[RequirementFileIn] = Field(
        default_factory=list, description="Report templates to modify, up to 30 × 20 MB"
    )
    positive_examples: list[RequirementFileIn] = Field(
        default_factory=list,
        description="Test inputs / positive examples / expected reports, up to 30 × 50 MB",
    )

    def attachments_in(self) -> dict[str, list[AttachmentIn]]:
        return {
            "images": [f.to_in() for f in self.images],
            "document": [self.document.to_in()] if self.document else [],
            "reportTemplates": [f.to_in() for f in self.report_templates],
            "positiveExamples": [f.to_in() for f in self.positive_examples],
        }


class RequirementUpdateBody(RequirementSubmitBody):
    expected_revision: int = Field(
        ..., ge=1, description="Revision returned by /edit; stale revisions are rejected"
    )


class RequirementEditOut(BaseModel):
    expected_revision: int = Field(description="Current platform revision, used when updating")
    editable: bool = Field(description="Whether the current platform state allows content updates")
    platform_status: str | None = Field(
        default=None, description="Current platform lifecycle status"
    )
    hospital_project_id: str = Field(description="Original hospital project; cannot be changed")
    title: str
    description: str
    acceptance_criteria: str
    existing_attachments: list[str] = Field(description="Current platform file and image names")


class DraftCandidateOut(BaseModel):
    value: str
    source: str = Field(
        description="Where it came from: ai (model summary) / labeled / mentioned / thread / "
        "firstMessage / userMessage / allUserMessages / user / assistant"
    )


class DraftFileOut(BaseModel):
    path: str = Field(description="Absolute path on the machine")
    name: str


class RequirementDraftOut(BaseModel):
    hospital_project_id: list[DraftCandidateOut]
    title: list[DraftCandidateOut]
    description: list[DraftCandidateOut]
    acceptance_criteria: list[DraftCandidateOut]
    files: list[DraftFileOut] = Field(description="Files the conversation names, newest first")


class RequirementSuggestionsOut(BaseModel):
    model_ref: str = Field(
        default="", description="Resolved provider/model used to generate these candidates"
    )
    field: Literal["title", "description", "acceptance_criteria"]
    candidates: list[str] = Field(description="AI-summarized candidates, about three")
    available: bool = Field(description="False when no host model is configured")
    error: str = Field(
        default="", description="Why model calls failed (some or all); empty otherwise"
    )


class RequirementSuggestionsBatchOut(BaseModel):
    title: RequirementSuggestionsOut
    description: RequirementSuggestionsOut
    acceptance_criteria: RequirementSuggestionsOut


class RequirementEventOut(BaseModel):
    at: int = Field(description="Unix seconds")
    kind: str = Field(
        description="submitted / updated / scorePassed / scoreRejected, or a status change"
    )
    by: str | None = None
    hospital_project_id: str | None = None
    score: float | None = Field(default=None, description="Platform scoring total")
    score_summary: str | None = Field(default=None, description="Platform scoring explanation")
    score_suggestions: list[str] | None = Field(
        default=None, description="Platform suggestions for improving the requirement"
    )
    attachments: list[str] | None = Field(default=None, description="Attached file names")
    platform_url: str | None = Field(
        default=None, description="Platform that accepted this submission"
    )
    revision: int | None = Field(default=None, description="Platform content revision")


class RequirementOut(BaseModel):
    requirement_id: str
    number: str = Field(description="Ticket number on the requirement platform")
    node_id: str
    thread_id: str
    title: str
    content: str
    files: list[RequirementFile] = Field(
        default_factory=list, description="Submitted documents and screenshots on the platform"
    )
    status: str = Field(description="submitted / accepted / developing / testing / done / rejected")
    progress: int = Field(description="0-100")
    result: str | None = Field(description="Completion result once done")
    events: list[RequirementEventOut]
    created_by: str | None
    created_at: int
    updated_at: int
    platform_status: str | None = Field(
        default=None, description="Current requirement platform status"
    )
    owner: str | None = Field(default=None, description="Requirement platform owner")
    developer: str | None = Field(default=None, description="Current workbench developer")
    can_accept: bool = Field(
        default=False, description="Whether the caller is the original submitter"
    )
    delivery: RequirementDelivery | None = Field(
        default=None, description="Delivery and acceptance package"
    )
    handling_mode: Literal["agent", "manual"] = Field(
        default="agent", description="Whether the requirement is handled by Agent or a person"
    )
    handoff: dict[str, Any] | None = Field(
        default=None, description="Latest manual handoff target, when one exists"
    )
    handoff_request: RequirementHandoffRequest | None = None
    incoming_handoff: bool = Field(
        default=False,
        description="Whether this is a requirement thread received from another machine",
    )


class QualifiedExampleFileOut(BaseModel):
    fileId: str
    fileName: str
    role: str = ""
    size: int = 0
    image: bool = False


class OkOut(BaseModel):
    ok: bool = True


class RequirementAcceptanceBody(BaseModel):
    delivery_id: str = Field(
        min_length=1, max_length=80, description="Delivery version being reviewed"
    )
    decision: Literal["passed", "rejected"]
    note: str = Field(
        default="", max_length=4000, description="Acceptance feedback; required when rejecting"
    )


class ManualAcceptanceFileBody(BaseModel):
    name: str = Field(min_length=1, max_length=255)
    content: str = Field(
        min_length=1, max_length=140_000_000, description="Original file bytes as Base64"
    )


class ManualAcceptanceBody(BaseModel):
    expectedRevision: int = Field(ge=1, description="Content revision reviewed by the responsible")
    expectedDeliveryId: str | None = Field(
        default=None,
        max_length=80,
        description="Current delivery, or null for the first submission",
    )
    note: str = Field(
        min_length=1,
        max_length=4000,
        description="Manual handling result; required even without a file",
    )
    url: str | None = Field(default=None, max_length=2048)
    file: ManualAcceptanceFileBody | None = None


class RequirementHandlingBody(BaseModel):
    mode: Literal["agent", "manual"] = Field(description="Requested requirement handling mode")


class RequirementHandoffBody(BaseModel):
    target_node_id: str = Field(
        ..., min_length=1, description="Machine whose responsible user must confirm"
    )


class RequirementHandoffAcceptBody(BaseModel):
    parent_directory: str = Field(
        min_length=1,
        max_length=1024,
        description="Existing workspace directory explicitly selected on the target machine; used directly without cloning or creating a child directory",
    )


class ShareBody(BaseModel):
    node_id: str = Field(..., description="Machine the thread lives on (must be yours)")
    thread_id: str = Field(..., min_length=1, description="Codex thread id on that machine")
    title: str | None = Field(
        default=None, max_length=120, description="Defaults to the thread name / preview"
    )
    description: str | None = Field(default=None, max_length=2000)


class SharePatchBody(BaseModel):
    title: str = Field(..., min_length=1, max_length=120)
    description: str | None = Field(default=None, max_length=2000)


class ShareOut(BaseModel):
    share_id: str
    title: str
    description: str | None
    owner_user_id: int
    owner_username: str | None
    owner_display_name: str | None
    node_id: str = Field(description="Machine the session was shared from")
    node_name: str | None = Field(description="Null once that machine is removed")
    thread_id: str
    cwd: str | None
    model: str | None
    turn_count: int
    fork_count: int
    mine: bool = Field(description="Shared by the caller")
    can_manage: bool = Field(description="Caller may rename or unshare (sharer or admin)")
    created_at: int
    updated_at: int = Field(description="Last time the snapshot was taken or edited")


class ShareDetailOut(ShareOut):
    snapshot: dict[str, Any] = Field(
        description="`{thread: {id, name, preview, cwd, model, ...}, turns: [...]}` as "
        "read from Codex when the session was shared"
    )


class ShareLookupOut(BaseModel):
    share: ShareOut | None = Field(description="This thread's own share, if it is shared")
    fork_origin: ShareOut | None = Field(
        description="The shared session this thread was forked from, if any"
    )


class ForkBody(BaseModel):
    node_id: str = Field(..., description="One of your machines; must be online")
    cwd: str | None = Field(
        default=None,
        max_length=1024,
        description="Working directory on that machine (default: the connector's first "
        "workspace root, else Codex's default)",
    )


class ForkOut(BaseModel):
    node_id: str
    team_id: str
    thread_id: str = Field(description="The new thread on your machine")
    name: str | None
    cwd: str | None


def _service(server: Any) -> CodexHubService:
    return CodexHubService(server.services)


def _relay(server: Any) -> CodexRelay:
    relay: CodexRelay = server.codex_relay
    return relay


def _node_out(server: Any, payload: dict[str, Any]) -> NodeOut:
    relay = _relay(server)
    node_id = payload["node_id"]
    return NodeOut(**payload, online=relay.is_online(node_id), viewers=relay.viewers(node_id))


@router.get(
    "/codex/bots", summary="List Bot machines and availability", response_model=list[NodeOut]
)
def list_bot_machines(
    user: User = Depends(current_user), server: Any = Depends(get_server)
) -> list[NodeOut]:
    results = []
    services = server.services
    for node in services.codex_hub_repo.list_all_nodes():
        access = BotSessionAccess(services, node, user.id)
        responsible_id = (
            services.repos.responsible_repo.get("codex", node.node_id) or node.owner_user_id
        )
        responsible = services.user_repo.get(responsible_id)
        results.append(
            NodeOut(
                node_id=node.node_id,
                team_id=node.team_id,
                name=node.name,
                shared=bool(access.thread_ids),
                owner_user_id=node.owner_user_id,
                owner_username=None,
                hostname=None,
                platform=None,
                codex_version=None,
                last_seen_at=node.last_seen_at,
                created_at=node.created_at,
                access="operate"
                if access.all_sessions
                else "view"
                if access.thread_ids
                else "none",
                kind=machine_kind(node),
                online=_relay(server).is_online(node.node_id),
                responsible_user_id=responsible_id,
                responsible_name=(responsible.display_name or responsible.username)
                if responsible
                else None,
                mine=responsible_id == user.id,
                session_owner=access.owner,
                visible_thread_ids=None if access.all_sessions else sorted(access.thread_ids),
            )
        )
    return results


# ── teams ────────────────────────────────────────────────────────────────


@router.get("/codex/teams", summary="List my Codex teams", response_model=list[TeamOut])
async def list_teams(
    user: User = Depends(_codex_user), server: Any = Depends(get_server)
) -> list[TeamOut]:
    return [TeamOut(**t) for t in _service(server).list_teams(user)]


@router.post("/codex/teams", summary="Create a Codex team", response_model=TeamOut)
async def create_team(
    body: TeamBody, user: User = Depends(_codex_user), server: Any = Depends(get_server)
) -> TeamOut:
    return TeamOut(
        **_service(server).create_team(user, name=body.name, description=body.description)
    )


@router.patch("/codex/teams/{team_id}", summary="Rename a Codex team", response_model=TeamOut)
async def update_team(
    team_id: str,
    body: TeamBody,
    user: User = Depends(_codex_user),
    server: Any = Depends(get_server),
) -> TeamOut:
    return TeamOut(
        **_service(server).update_team(user, team_id, name=body.name, description=body.description)
    )


@router.delete(
    "/codex/teams/{team_id}",
    summary="Delete a Codex team",
    description="Owner only. Registered machines are removed and disconnected.",
    response_model=OkOut,
)
async def delete_team(
    team_id: str, user: User = Depends(_codex_user), server: Any = Depends(get_server)
) -> OkOut:
    for node_id in _service(server).delete_team(user, team_id):
        await _relay(server).disconnect_node(node_id)
    return OkOut()


# ── members ──────────────────────────────────────────────────────────────


@router.get(
    "/codex/teams/{team_id}/members",
    summary="List team members",
    response_model=list[MemberOut],
)
async def list_members(
    team_id: str, user: User = Depends(_codex_user), server: Any = Depends(get_server)
) -> list[MemberOut]:
    return [MemberOut(**m) for m in _service(server).list_members(user, team_id)]


@router.get(
    "/codex/teams/{team_id}/member-candidates",
    summary="List users that can be added to the team",
    description="Owners and admins only. Active users who are not members yet.",
    response_model=list[CandidateOut],
)
async def list_member_candidates(
    team_id: str, user: User = Depends(_codex_user), server: Any = Depends(get_server)
) -> list[CandidateOut]:
    return [CandidateOut(**c) for c in _service(server).member_candidates(user, team_id)]


@router.post(
    "/codex/teams/{team_id}/members",
    summary="Add or re-role a team member",
    description="Owners and admins only; only the owner can grant admin.",
    response_model=OkOut,
)
async def add_member(
    team_id: str,
    body: MemberAddBody,
    user: User = Depends(_codex_user),
    server: Any = Depends(get_server),
) -> OkOut:
    _service(server).add_member(user, team_id, username=body.username, role=body.role)
    return OkOut()


@router.patch(
    "/codex/teams/{team_id}/members/{user_id}",
    summary="Change a member's role",
    response_model=OkOut,
)
async def update_member(
    team_id: str,
    user_id: int,
    body: MemberPatchBody,
    user: User = Depends(_codex_user),
    server: Any = Depends(get_server),
) -> OkOut:
    _service(server).update_member(user, team_id, user_id, role=body.role)
    return OkOut()


@router.delete(
    "/codex/teams/{team_id}/members/{user_id}",
    summary="Remove a member (or leave the team)",
    response_model=OkOut,
)
async def remove_member(
    team_id: str,
    user_id: int,
    user: User = Depends(_codex_user),
    server: Any = Depends(get_server),
) -> OkOut:
    _service(server).remove_member(user, team_id, user_id)
    return OkOut()


# ── nodes ────────────────────────────────────────────────────────────────


@router.get(
    "/codex/teams/{team_id}/nodes",
    summary="List machines in a team",
    response_model=list[NodeOut],
)
async def list_nodes(
    team_id: str, user: User = Depends(_codex_user), server: Any = Depends(get_server)
) -> list[NodeOut]:
    nodes = await asyncio.get_running_loop().run_in_executor(
        None, _service(server).list_nodes, user, team_id
    )
    return [_node_out(server, node) for node in nodes]


@router.post(
    "/codex/teams/{team_id}/nodes",
    summary="Register one of my machines",
    description=(
        "Returns a one-time connector token. Run `octop codex connect --server <url> "
        "--token <token>` on that machine to bring it online."
    ),
    response_model=NodeTokenOut,
)
async def create_node(
    team_id: str,
    body: NodeBody,
    user: User = Depends(_codex_user),
    server: Any = Depends(get_server),
) -> NodeTokenOut:
    node, token = _service(server).create_node(
        user, team_id, name=body.name, shared=body.shared, kind=body.kind
    )
    return NodeTokenOut(node=_node_out(server, node), token=token)


@router.post(
    "/codex/teams/{team_id}/enrollments",
    status_code=201,
    summary="Create a one-time local Workspace enrollment",
    description="Creates a ten-minute enrollment code. The persistent connector token is not returned.",
    response_model=EnrollmentOut,
)
def create_enrollment(
    team_id: str,
    body: NodeBody,
    response: Response,
    user: User = Depends(_codex_user),
    server: Any = Depends(get_server),
) -> EnrollmentOut:
    intent, code = _service(server).create_enrollment(
        user, team_id, name=body.name, shared=body.shared, kind=body.kind
    )
    response.headers["Cache-Control"] = "no-store"
    return EnrollmentOut(
        enrollment_id=intent.enrollment_id,
        code=code,
        node_id=intent.node_id,
        expires_at=intent.expires_at,
    )


@router.post(
    "/codex/nodes/{node_id}/enrollment",
    status_code=201,
    summary="Replace the code for an unconnected machine",
    response_model=EnrollmentOut,
)
def refresh_enrollment(
    node_id: str,
    response: Response,
    user: User = Depends(_codex_user),
    server: Any = Depends(get_server),
) -> EnrollmentOut:
    intent, code = _service(server).refresh_enrollment(user, node_id)
    response.headers["Cache-Control"] = "no-store"
    return EnrollmentOut(
        enrollment_id=intent.enrollment_id, code=code, node_id=node_id, expires_at=intent.expires_at
    )


@router.post(
    "/codex/enrollments/redeem",
    summary="Redeem a one-time local Workspace enrollment",
    description="Public endpoint used by the local client; the code is single-use and expires quickly.",
    response_model=EnrollmentRedeemOut,
)
def redeem_enrollment(
    body: EnrollmentRedeemIn, response: Response, server: Any = Depends(get_server)
) -> EnrollmentRedeemOut:
    result = _service(server).redeem_enrollment(body.code, body.existing_token)
    if result is None:
        raise OctopError(ErrorCode.CODEX_NODE_NOT_FOUND, "enrollment not found")
    node_id, token = result
    response.headers["Cache-Control"] = "no-store"
    return EnrollmentRedeemOut(node_id=node_id, token=token)


@router.get(
    "/codex/nodes/{node_id}/enrollment/{enrollment_id}",
    summary="Read local Workspace enrollment status",
    response_model=EnrollmentStatusOut,
)
def enrollment_status(
    node_id: str,
    enrollment_id: str,
    response: Response,
    user: User = Depends(_codex_user),
    server: Any = Depends(get_server),
) -> EnrollmentStatusOut:
    state = _service(server).enrollment_state(user, node_id, enrollment_id)
    response.headers["Cache-Control"] = "no-store"
    return EnrollmentStatusOut(
        state="online" if _relay(server).is_online(node_id) else state, node_id=node_id
    )


@router.patch("/codex/nodes/{node_id}", summary="Rename / share a machine", response_model=NodeOut)
async def update_node(
    node_id: str,
    body: NodeBody,
    user: User = Depends(_codex_user),
    server: Any = Depends(get_server),
) -> NodeOut:
    node = _service(server).update_node(user, node_id, name=body.name, shared=body.shared)
    return _node_out(server, node)


@router.post(
    "/codex/nodes/{node_id}/token",
    summary="Rotate a machine's connector token",
    description="The old token stops working and the live connection is dropped.",
    response_model=NodeTokenOut,
)
async def rotate_node_token(
    node_id: str, user: User = Depends(_codex_user), server: Any = Depends(get_server)
) -> NodeTokenOut:
    svc = _service(server)
    token = svc.rotate_token(user, node_id)
    await _relay(server).disconnect_node(node_id)
    ctx = svc.node_context(user, node_id, manage=True)
    return NodeTokenOut(node=_node_out(server, svc.node_dict(ctx.node, ctx.access)), token=token)


@router.delete("/codex/nodes/{node_id}", summary="Remove a machine", response_model=OkOut)
async def delete_node(
    node_id: str, user: User = Depends(_codex_user), server: Any = Depends(get_server)
) -> OkOut:
    _service(server).delete_node(user, node_id)
    await _relay(server).disconnect_node(node_id)
    return OkOut()


class PublishAgentBody(BaseModel):
    name: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=80)]
    instructions: Annotated[
        str, StringConstraints(strip_whitespace=True, min_length=1, max_length=32000)
    ] = Field(description="Reviewed conversation text or workspace instructions to seed SOUL.md")


class PublishedAgentOut(BaseModel):
    agent_id: str


@router.post(
    "/codex/nodes/{node_id}/threads/{thread_id}/publish-agent",
    status_code=201,
    summary="Publish a new agent from a Codex conversation",
    description="Operators with the publish-agent permission can create an owned agent and "
    "publish its reviewed instructions as an installable expert template.",
)
async def publish_thread_agent(
    node_id: str,
    thread_id: str,
    body: PublishAgentBody,
    user: User = Depends(_codex_user),
    _permission: User = Depends(require_permission("codex_publish_agent")),
    server: Any = Depends(get_server),
) -> PublishedAgentOut:
    agent_id = await _service(server).publish_agent(
        user,
        node_id,
        thread_id,
        server.app_runtime.agent_registry,
        name=body.name,
        instructions=body.instructions,
    )
    return PublishedAgentOut(agent_id=agent_id)


# ── requirements ─────────────────────────────────────────────────────────

_REQ_PATH = "/codex/nodes/{node_id}/threads/{thread_id}/requirement"


def _requirements(server: Any) -> RequirementService:
    cfg = server.config.requirement_platform if server.config else None
    return RequirementService(server.services, platform_from_config(cfg))


def _handoffs(server: Any) -> RequirementHandoffs:
    return RequirementHandoffs(server.services, _requirements(server), _relay(server))


@router.get(
    "/codex/requirement-example",
    summary="List materials for the qualified requirement example",
    description="Returns bundled material metadata from production requirement REQ-20261118-007 revision 2. Requires Bot and submit-requirement permissions; no platform token is needed.",
    response_model=list[QualifiedExampleFileOut],
)
async def qualified_requirement_example_files(
    user: User = Depends(_codex_user),
    _permission: User = Depends(require_permission("codex_requirement")),
    server: Any = Depends(get_server),
) -> list[QualifiedExampleFileOut]:
    return [
        QualifiedExampleFileOut(**file)
        for file in await _requirements(server).qualified_example_files(user)
    ]


@router.get(
    "/codex/requirement-example/files/{file_id}",
    summary="Download a material from the qualified requirement example",
    description="Validates membership in the bundled example before returning document or screenshot bytes. Requires Bot and submit-requirement permissions.",
    response_class=Response,
)
async def download_qualified_requirement_example_file(
    file_id: str,
    user: User = Depends(_codex_user),
    _permission: User = Depends(require_permission("codex_requirement")),
    server: Any = Depends(get_server),
) -> Response:
    content, filename, media_type = await _requirements(server).download_qualified_example_file(
        user, file_id
    )
    return Response(
        content,
        media_type=media_type,
        headers={
            "Content-Disposition": f"attachment; filename*=UTF-8''{quote(filename, safe='')}",
            "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff",
        },
    )


@router.get(
    "/codex/requirement-handoffs",
    summary="List requirement handoffs for the responsible user",
    response_model=list[RequirementHandoffRequest],
)
async def incoming_requirement_handoffs(
    user: User = Depends(_codex_user),
    server: Any = Depends(get_server),
) -> list[RequirementHandoffRequest]:
    return await asyncio.to_thread(_handoffs(server).incoming, user)


@router.get(
    "/codex/requirement-handoffs/{request_id}/directories",
    summary="Browse target directories for a delegated requirement",
    description="Only the current target machine responsible may browse. Paths respect configured workspace roots.",
    response_model=HandoffDirectories,
)
async def handoff_directories(
    request_id: str,
    path: str = Query("", max_length=1024),
    user: User = Depends(_codex_user),
    server: Any = Depends(get_server),
) -> HandoffDirectories:
    return await _handoffs(server).directories(user, request_id, path)


@router.post(
    "/codex/requirement-handoffs/{request_id}/accept",
    summary="Choose a workspace for a delegated requirement",
    description="The requirement is already delegated. Only the target responsible may choose the existing workspace. Creates a native Codex project and chat, copies requirement documents and sends a receipt acknowledgement. Does not clone the code checkout. Failed preparation remains retryable.",
    response_model=RequirementHandoffRequest,
)
async def accept_requirement_handoff(
    request_id: str,
    body: RequirementHandoffAcceptBody,
    user: User = Depends(_codex_user),
    server: Any = Depends(get_server),
) -> RequirementHandoffRequest:
    return await _handoffs(server).accept(user, request_id, body.parent_directory)


@router.post(
    "/codex/requirement-handoffs/{request_id}/reject",
    summary="Reject a pending handoff",
    response_model=RequirementHandoffRequest,
)
async def reject_requirement_handoff(
    request_id: str,
    user: User = Depends(_codex_user),
    server: Any = Depends(get_server),
) -> RequirementHandoffRequest:
    return await asyncio.to_thread(_handoffs(server).reject, user, request_id)


@router.post(
    "/codex/requirement-handoffs/{request_id}/cancel",
    summary="Cancel a handoff awaiting confirmation",
    response_model=RequirementHandoffRequest,
)
async def cancel_requirement_handoff(
    request_id: str,
    user: User = Depends(_codex_user),
    server: Any = Depends(get_server),
) -> RequirementHandoffRequest:
    return await asyncio.to_thread(_handoffs(server).cancel, user, request_id)


@router.get(
    "/codex/nodes/{node_id}/requirements/hospitals",
    summary="Look up hospitals for requirement submission",
    description="Operate access required. Omit q for all active hospitals. An empty items list "
    "means no matches. Returns null when using local-only submissions.",
    response_model=HospitalDirectory | None,
)
async def requirement_hospitals(
    node_id: str,
    q: str = Query("", max_length=200, description="Partial hospital name or exact project number"),
    user: User = Depends(_codex_user),
    _permission: User = Depends(require_permission("codex_requirement")),
    server: Any = Depends(get_server),
) -> HospitalDirectory | None:
    return await _requirements(server).hospitals(user, node_id, q)


@router.get(
    "/codex/nodes/{node_id}/requirements/responsibles",
    summary="List requirement responsible users",
    response_model=ResponsibleDirectory | None,
)
async def requirement_responsibles(
    node_id: str,
    user: User = Depends(_codex_user),
    _permission: User = Depends(require_permission("codex_requirement")),
    server: Any = Depends(get_server),
) -> ResponsibleDirectory | None:
    return await _requirements(server).responsibles(user, node_id)


@router.get(
    "/codex/nodes/{node_id}/requirements",
    summary="List requirements submitted from a machine's threads",
    description="View access required. Newest update first; the session list shows "
    "each thread's requirement status and progress.",
    response_model=list[RequirementOut],
)
async def list_requirements(
    node_id: str,
    user: User = Depends(_codex_user),
    server: Any = Depends(get_server),
) -> list[RequirementOut]:
    return [
        RequirementOut(**r)
        for r in RequirementService(server.services).list_for_node(user, node_id)
    ]


class SubmittedRequirementOut(BaseModel):
    requirement_id: str
    number: str
    node_id: str
    thread_id: str
    title: str
    status: str
    score_passed: bool | None = Field(description="Latest scoring outcome; null if not scored")


@router.get(
    "/codex/requirements/assigned",
    summary="List requirements assigned to the caller across login identities",
    description="Matches the authenticated caller's display name on the requirement platform. "
    "Includes historical assignments to other login accounts with the same trimmed name.",
    response_model=AssignedRequirements,
)
async def list_assigned_requirements(
    page: int = Query(1, ge=1),
    page_size: int = Query(10, ge=1, le=100),
    user: User = Depends(_codex_user),
    _permission: User = Depends(require_permission("codex_requirement")),
    server: Any = Depends(get_server),
) -> AssignedRequirements:
    return await _requirements(server).list_assigned(user, page, page_size)


@router.get(
    "/codex/requirements/assigned/{number}",
    summary="Read an assigned requirement and its documents",
    description="Uses the authenticated caller's exact display name across platform login accounts. "
    "Includes an accessible destination workspace when the requirement has been handed off.",
    response_model=AssignedRequirementDetail,
)
async def assigned_requirement_detail(
    number: str,
    user: User = Depends(_codex_user),
    _permission: User = Depends(require_permission("codex_requirement")),
    server: Any = Depends(get_server),
) -> AssignedRequirementDetail:
    return await _requirements(server).assigned_detail(user, number)


@router.post(
    "/codex/requirements/assigned/{number}/manual-acceptance",
    summary="Responsible submits a manual handling result for submitter acceptance",
    description="Derives the responsible name from the authenticated user. Only manual requirements allow this action; files are optional and Agent delivery remains automated.",
    response_model=AssignedRequirementDetail,
)
async def submit_manual_acceptance(
    number: str,
    body: ManualAcceptanceBody,
    user: User = Depends(_codex_user),
    _permission: User = Depends(require_permission("codex_requirement")),
    server: Any = Depends(get_server),
) -> AssignedRequirementDetail:
    return await _requirements(server).submit_manual_acceptance(
        user, number, body.model_dump(mode="json")
    )


@router.get(
    "/codex/requirements/assigned/{number}/files/{file_id}",
    summary="Download a document of the caller's assigned requirement",
    description="Checks the current assignment and file membership on the platform before "
    "proxying document bytes. Source-session access and machine connectivity are not required.",
    response_class=Response,
    responses={
        200: {
            "content": {
                "application/octet-stream": {"schema": {"type": "string", "format": "binary"}}
            }
        }
    },
)
async def download_assigned_requirement_document(
    number: str,
    file_id: str,
    user: User = Depends(_codex_user),
    _permission: User = Depends(require_permission("codex_requirement")),
    server: Any = Depends(get_server),
) -> Response:
    content, filename, media_type = await _requirements(server).download_assigned_document(
        user, number, file_id
    )
    return Response(
        content,
        media_type=media_type,
        headers={
            "Content-Disposition": f"attachment; filename*=UTF-8''{quote(filename, safe='')}",
            "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff",
        },
    )


class SubmittedRequirementsOut(BaseModel):
    items: list[SubmittedRequirementOut]
    platform_url: str | None = Field(description="ReqFlow web URL, when configured")


@router.get(
    "/codex/requirements/submitted",
    summary="List the caller's submitted Codex requirements",
    description="Across source sessions the caller can still view, newest update first. "
    "Includes workspace submissions only. Hospital search accepts a name or project number.",
)
async def list_submitted_requirements(
    hospital: str = Query("", max_length=200, description="Hospital name or project number"),
    user: User = Depends(_codex_user),
    server: Any = Depends(get_server),
) -> SubmittedRequirementsOut:
    cfg = server.config.requirement_platform if server.config else None
    platform_url = None
    if cfg and cfg.enabled:
        parts = urlsplit(cfg.url)
        if parts.scheme in {"http", "https"} and parts.hostname and parts.username is None:
            platform_url = urlunsplit((parts.scheme, parts.netloc, parts.path, "", ""))
    return SubmittedRequirementsOut(
        items=[
            SubmittedRequirementOut.model_validate(item)
            for item in await _requirements(server).list_submitted(user, hospital)
        ],
        platform_url=platform_url,
    )


@router.get(
    _REQ_PATH,
    summary="Get the requirement submitted from a thread",
    description="Returns null when the thread has no requirement yet. Refreshes scoring, progress "
    "and acceptance materials from the original platform and revision; returns cached data when unavailable.",
    response_model=RequirementOut | None,
)
async def get_requirement(
    node_id: str,
    thread_id: str,
    user: User = Depends(_codex_user),
    server: Any = Depends(get_server),
) -> RequirementOut | None:
    service = _requirements(server)
    req = await service.refresh_score(user, node_id, thread_id)
    if req:
        req["can_accept"] = req["created_by"] == user.username
    return RequirementOut(**req) if req else None


@router.get(
    "/codex/nodes/{node_id}/threads/{thread_id}/requirement/handoff/{file_id}",
    summary="Download a handed-off requirement document",
    response_class=Response,
)
async def download_handoff_document(
    node_id: str,
    thread_id: str,
    file_id: str,
    user: User = Depends(_codex_user),
    server: Any = Depends(get_server),
) -> Response:
    content, filename, media_type = await _requirements(server).download_handoff_document(
        user, node_id, thread_id, file_id
    )
    return Response(
        content,
        media_type=media_type,
        headers={"Content-Disposition": f"attachment; filename*=UTF-8''{quote(filename, safe='')}"},
    )


@router.get(
    _REQ_PATH + "/files/{file_id}",
    summary="Download a submitted requirement document or screenshot",
    description="Checks source-session access, original platform and current file membership before proxying file bytes.",
    response_class=Response,
    responses={
        200: {
            "content": {
                "application/octet-stream": {"schema": {"type": "string", "format": "binary"}}
            }
        }
    },
)
async def download_submitted_requirement_file(
    node_id: str,
    thread_id: str,
    file_id: str,
    user: User = Depends(_codex_user),
    server: Any = Depends(get_server),
) -> Response:
    content, filename, media_type = await _requirements(server).download_submitted_file(
        user, node_id, thread_id, file_id
    )
    return Response(
        content,
        media_type=media_type,
        headers={
            "Content-Disposition": f"attachment; filename*=UTF-8''{quote(filename, safe='')}",
            "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff",
        },
    )


@router.get(
    _REQ_PATH + "/delivery/{file_id}",
    summary="Download a delivery acceptance package",
    description="Downloads the package from the configured requirement platform after checking "
    "the caller's session access.",
    response_class=Response,
    responses={
        200: {
            "description": "Acceptance package bytes",
            "content": {
                "application/octet-stream": {"schema": {"type": "string", "format": "binary"}}
            },
        }
    },
)
async def download_delivery_file(
    node_id: str,
    thread_id: str,
    file_id: str,
    user: User = Depends(_codex_user),
    server: Any = Depends(get_server),
) -> Response:
    content, filename, media_type = await _requirements(server).download_delivery_file(
        user, node_id, thread_id, file_id
    )
    return Response(
        content,
        media_type=media_type,
        headers={
            "Content-Disposition": f"attachment; filename*=UTF-8''{quote(filename, safe='')}",
            "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff",
        },
    )


@router.post(
    _REQ_PATH + "/acceptance",
    summary="Accept or reject the current delivery",
    description="Only the original workspace submitter with operate access can record a decision. "
    "The requirement platform rejects stale delivery versions.",
    response_model=RequirementOut | None,
)
async def accept_requirement_delivery(
    node_id: str,
    thread_id: str,
    body: RequirementAcceptanceBody,
    user: User = Depends(_codex_user),
    _permission: User = Depends(require_permission("codex_requirement")),
    server: Any = Depends(get_server),
) -> RequirementOut | None:
    value = await _requirements(server).accept_delivery(
        user, node_id, thread_id, body.delivery_id, body.decision, body.note
    )
    if value:
        value["can_accept"] = value["created_by"] == user.username
    return RequirementOut(**value) if value else None


@router.post(
    _REQ_PATH + "/manual-handling",
    summary="Mark a submitted requirement for manual handling",
    description="Only the original submitter with operate access can switch a requirement from Agent to manual handling.",
    response_model=RequirementOut | None,
)
async def mark_requirement_manual_handling(
    node_id: str,
    thread_id: str,
    user: User = Depends(_codex_user),
    _permission: User = Depends(require_permission("codex_requirement")),
    server: Any = Depends(get_server),
) -> RequirementOut | None:
    value = await _requirements(server).set_handling_mode(user, node_id, thread_id, "manual")
    if value:
        value["can_accept"] = value["created_by"] == user.username
    return RequirementOut(**value) if value else None


@router.post(
    _REQ_PATH + "/score-retry",
    summary="Retry failed requirement scoring",
    description="Requires operate access and the original submitter. The platform validates the current revision and scoring job before reusing saved materials.",
    response_model=RequirementOut | None,
)
async def retry_requirement_score(
    node_id: str,
    thread_id: str,
    user: User = Depends(_codex_user),
    _permission: User = Depends(require_permission("codex_requirement")),
    server: Any = Depends(get_server),
) -> RequirementOut | None:
    value = await _requirements(server).retry_score(user, node_id, thread_id)
    if value:
        value["can_accept"] = value["created_by"] == user.username
    return RequirementOut(**value) if value else None


@router.post(
    _REQ_PATH + "/handling",
    summary="Switch between Agent and manual requirement handling",
    description="Only the original submitter with operate access can change handling mode. "
    "The original requirement platform must confirm the change before it is saved locally.",
    response_model=RequirementOut | None,
)
async def set_requirement_handling_mode(
    node_id: str,
    thread_id: str,
    body: RequirementHandlingBody,
    user: User = Depends(_codex_user),
    _permission: User = Depends(require_permission("codex_requirement")),
    server: Any = Depends(get_server),
) -> RequirementOut | None:
    value = await _requirements(server).set_handling_mode(user, node_id, thread_id, body.mode)
    if value:
        value["can_accept"] = value["created_by"] == user.username
    return RequirementOut(**value) if value else None


@router.post(
    _REQ_PATH + "/handoff",
    summary="Request a manual requirement handoff to another machine",
    description="Creates a pending request. Only the target responsible can select a workspace and accept; no target files, clone or chat are created before confirmation.",
    response_model=RequirementHandoffRequest,
)
async def handoff_requirement(
    node_id: str,
    thread_id: str,
    body: RequirementHandoffBody,
    user: User = Depends(_codex_user),
    _permission: User = Depends(require_permission("codex_requirement")),
    server: Any = Depends(get_server),
) -> RequirementHandoffRequest:
    return await _handoffs(server).create(user, node_id, thread_id, body.target_node_id)


@router.get(
    _REQ_PATH + "/edit",
    summary="Load the current platform requirement for editing",
    description="Operate access and a configured platform token required. Reads the original "
    "ticket, current revision, editability and existing attachment names from the platform.",
    response_model=RequirementEditOut,
)
async def edit_requirement(
    node_id: str,
    thread_id: str,
    user: User = Depends(_codex_user),
    _permission: User = Depends(require_permission("codex_requirement")),
    server: Any = Depends(get_server),
) -> RequirementEditOut:
    return RequirementEditOut(**await _requirements(server).edit(user, node_id, thread_id))


@router.get(
    _REQ_PATH + "/draft",
    summary="Prefill a requirement from the thread's conversation",
    description="Operate access required; the machine must be online. Fast (no model): "
    "each field lists the candidates found in the conversation, best first — several mean "
    "the user picks one — and `files` lists the attachment-like files it names. AI "
    "summaries come from `/suggestions`.",
    response_model=RequirementDraftOut,
)
async def requirement_draft(
    node_id: str,
    thread_id: str,
    user: User = Depends(_codex_user),
    _permission: User = Depends(require_permission("codex_requirement")),
    server: Any = Depends(get_server),
) -> RequirementDraftOut:
    draft = await _requirements(server).draft(user, node_id, thread_id, _relay(server))
    return RequirementDraftOut.model_validate(draft)


@router.get(
    _REQ_PATH + "/suggestions/{field}",
    summary="AI-summarize one requirement field from the thread",
    description="Operate access required; the machine must be online. The host model "
    "proposes about three candidates for the title, description or acceptance criteria, "
    "using only what the conversation says. Model failures come "
    "back as `error` with whatever candidates did arrive, not as an HTTP error.",
    response_model=RequirementSuggestionsOut,
)
async def requirement_suggestions(
    node_id: str,
    thread_id: str,
    field: Literal["title", "description", "acceptance_criteria"],
    user: User = Depends(_codex_user),
    _permission: User = Depends(require_permission("codex_requirement")),
    server: Any = Depends(get_server),
) -> RequirementSuggestionsOut:
    try:
        models = require_host_models(server)
    except OctopError:
        models = None
    out = await _requirements(server).suggestions(
        user, node_id, thread_id, field, _relay(server), models
    )
    return RequirementSuggestionsOut.model_validate(out)


@router.get(
    _REQ_PATH + "/suggestions",
    summary="AI-summarize all requirement fields",
    description="Operate access required; reads the thread once and uses one model call for "
    "title, description and acceptance criteria. Missing sections fall back to the per-field "
    "summarizer.",
    response_model=RequirementSuggestionsBatchOut,
)
async def requirement_suggestions_batch(
    node_id: str,
    thread_id: str,
    user: User = Depends(_codex_user),
    _permission: User = Depends(require_permission("codex_requirement")),
    server: Any = Depends(get_server),
) -> RequirementSuggestionsBatchOut:
    try:
        models = require_host_models(server)
    except OctopError:
        models = None
    out = await _requirements(server).suggestions_all(
        user, node_id, thread_id, _relay(server), models
    )
    return RequirementSuggestionsBatchOut.model_validate(out)


@router.post(
    _REQ_PATH,
    summary="Submit a requirement from a thread",
    description="Operate access required. One requirement per thread (409 if it exists). "
    "With `requirement_platform.token` configured the ticket is created on the requirement "
    "platform (archive mode) and its number and scoring are returned; a platform failure is "
    "502 `CODEX_REQUIREMENT_PLATFORM_ERROR` with the reason. Without a token the number is "
    "a local placeholder. Attachments named by `path` must be files the conversation names; "
    "they are read from the machine. Invalid attachments are 400 "
    "`CODEX_REQUIREMENT_ATTACHMENT_INVALID`.",
    response_model=RequirementOut,
)
async def submit_requirement(
    node_id: str,
    thread_id: str,
    body: RequirementSubmitBody,
    user: User = Depends(_codex_user),
    _permission: User = Depends(require_permission("codex_requirement")),
    server: Any = Depends(get_server),
) -> RequirementOut:
    req = await _requirements(server).submit(
        user,
        node_id,
        thread_id,
        hospital_project_id=body.hospital_project_id,
        responsible_id=body.responsible_id,
        title=body.title,
        description=body.description,
        acceptance_criteria=body.acceptance_criteria,
        source_url=body.source_url,
        attachments=body.attachments_in(),
        relay=_relay(server),
    )
    return RequirementOut(**req)


@router.put(
    _REQ_PATH,
    summary="Update a thread's requirement",
    description="Operate access and a configured platform token required. Updates the original "
    "platform ticket and schedules re-scoring. Supply expected_revision from "
    "/edit; stale revisions and claimed tickets are rejected. New attachments replace their "
    "category; categories with no new files and existing inline image references are preserved. "
    "The hospital project cannot be changed.",
    response_model=RequirementOut,
)
async def update_requirement(
    node_id: str,
    thread_id: str,
    body: RequirementUpdateBody,
    user: User = Depends(_codex_user),
    _permission: User = Depends(require_permission("codex_requirement")),
    server: Any = Depends(get_server),
) -> RequirementOut:
    req = await _requirements(server).update(
        user,
        node_id,
        thread_id,
        expected_revision=body.expected_revision,
        hospital_project_id=body.hospital_project_id,
        title=body.title,
        description=body.description,
        acceptance_criteria=body.acceptance_criteria,
        source_url=body.source_url,
        attachments=body.attachments_in(),
        relay=_relay(server),
    )
    return RequirementOut(**req)


@router.delete(
    _REQ_PATH,
    summary="Withdraw a thread's requirement",
    description="Operate access required. Removes the requirement from workspace so the thread "
    "can submit a new one after the requirement platform confirms withdrawal. 404 "
    "`CODEX_REQUIREMENT_NOT_FOUND` when the thread has none.",
    response_model=OkOut,
)
async def withdraw_requirement(
    node_id: str,
    thread_id: str,
    user: User = Depends(_codex_user),
    _permission: User = Depends(require_permission("codex_requirement")),
    server: Any = Depends(get_server),
) -> OkOut:
    await _requirements(server).withdraw_from_platform(user, node_id, thread_id)
    return OkOut()


# ── shared sessions ──────────────────────────────────────────────────────


@router.get(
    "/codex/shares",
    summary="List shared Codex sessions",
    description="Every session shared by anyone with Bot access, newest first. "
    "Snapshots are omitted; fetch one share for its full history.",
    response_model=list[ShareOut],
)
async def list_shares(
    user: User = Depends(_codex_user), server: Any = Depends(get_server)
) -> list[ShareOut]:
    rows = await asyncio.to_thread(_service(server).list_shares, user)
    return [ShareOut(**r) for r in rows]


@router.post(
    "/codex/shares",
    summary="Share one of my Codex sessions",
    description="Machine owner only; the machine must be online. Takes a snapshot of the "
    "thread's full history so others can read it while the machine is offline. Sharing "
    "the same thread again refreshes the snapshot.",
    response_model=ShareOut,
)
async def create_share(
    body: ShareBody, user: User = Depends(_codex_user), server: Any = Depends(get_server)
) -> ShareOut:
    out = await share.share_thread(
        _service(server),
        _relay(server),
        user,
        body.node_id,
        body.thread_id,
        title=body.title,
        description=body.description,
    )
    return ShareOut(**out)


@router.get(
    "/codex/shares/lookup",
    summary="Share status of a thread",
    description="Whether a thread is shared, and which shared session it was forked from.",
    response_model=ShareLookupOut,
)
async def lookup_share(
    node_id: str = Query(...),
    thread_id: str = Query(...),
    user: User = Depends(_codex_user),
    server: Any = Depends(get_server),
) -> ShareLookupOut:
    svc = _service(server)
    own = await asyncio.to_thread(svc.find_share, user, node_id, thread_id)
    origin = await asyncio.to_thread(svc.fork_origin, user, node_id, thread_id)
    return ShareLookupOut(
        share=ShareOut(**own) if own else None,
        fork_origin=ShareOut(**origin) if origin else None,
    )


@router.get(
    "/codex/shares/{share_id}",
    summary="Read a shared session",
    response_model=ShareDetailOut,
)
async def get_share(
    share_id: str, user: User = Depends(_codex_user), server: Any = Depends(get_server)
) -> ShareDetailOut:
    return ShareDetailOut(**await asyncio.to_thread(_service(server).get_share, user, share_id))


@router.patch(
    "/codex/shares/{share_id}",
    summary="Rename a shared session",
    description="Sharer or system admin.",
    response_model=ShareOut,
)
async def update_share(
    share_id: str,
    body: SharePatchBody,
    user: User = Depends(_codex_user),
    server: Any = Depends(get_server),
) -> ShareOut:
    out = await asyncio.to_thread(
        _service(server).update_share,
        user,
        share_id,
        title=body.title,
        description=body.description,
    )
    return ShareOut(**out)


@router.delete(
    "/codex/shares/{share_id}",
    summary="Stop sharing a session",
    description="Sharer or system admin. Threads already forked from it are kept.",
    response_model=OkOut,
)
async def delete_share(
    share_id: str, user: User = Depends(_codex_user), server: Any = Depends(get_server)
) -> OkOut:
    await asyncio.to_thread(_service(server).delete_share, user, share_id)
    return OkOut()


@router.post(
    "/codex/shares/{share_id}/fork",
    summary="Fork a shared session onto my machine",
    description="Starts a new Codex thread on one of your online machines that carries the "
    "shared conversation as context (developer instructions), so you can continue it there.",
    response_model=ForkOut,
)
async def fork_share(
    share_id: str,
    body: ForkBody,
    user: User = Depends(_codex_user),
    server: Any = Depends(get_server),
) -> ForkOut:
    out = await share.fork_share(
        _service(server), _relay(server), user, share_id, body.node_id, cwd=body.cwd
    )
    return ForkOut(**out)


# ── one-click connect downloads ──────────────────────────────────────────

_SCRIPTS_DIR = Path(connector_module.__file__).resolve().parent / "scripts"


@router.get(
    "/codex/windows-setup.exe",
    summary="Download the Windows Codex connector installer",
    description="Downloads the base installer. The Workbench adds the current download's connection details.",
    response_class=FileResponse,
    responses={200: {"content": {"application/vnd.microsoft.portable-executable": {}}}},
)
def windows_setup(_user: User = Depends(_codex_user)) -> FileResponse:
    return FileResponse(
        _SCRIPTS_DIR / "workspace-codex-setup.exe",
        filename="workspace-codex-setup.exe",
        media_type="application/vnd.microsoft.portable-executable",
        headers={"Cache-Control": "no-store"},
    )


class AntigravityZipIn(BaseModel):
    server: str = Field(min_length=7, max_length=512)
    credential: str = Field(pattern=r"^cx[en]_[A-Za-z0-9_-]{43}$")
    enrollment_id: str | None = Field(default=None, pattern=r"^[A-Za-z0-9_-]+$")
    full_access: bool = True


@router.post(
    "/codex/antigravity-windows-setup.zip",
    summary="Download the Windows Antigravity Bot installer bundle (.zip)",
    description=(
        "Packages a self-contained workspace-antigravity-setup.exe (with embedded setup footer) "
        "inside a .zip so users can double-click the .exe directly without extracting all files."
    ),
    response_class=Response,
    responses={200: {"content": {"application/zip": {}}}},
)
def antigravity_windows_setup_zip(
    body: AntigravityZipIn,
    _user: User = Depends(_codex_user),
) -> Response:
    import io  # noqa: PLC0415
    import zipfile  # noqa: PLC0415

    setup_payload: dict[str, Any] = {
        "server": body.server.strip().rstrip("/"),
        "credential": body.credential,
        "full_access": bool(body.full_access),
    }
    if body.enrollment_id:
        setup_payload["enrollment_id"] = body.enrollment_id

    footer_payload = (
        f"OCTOP-ANTIGRAVITY-SETUP-1\n{json.dumps(setup_payload, ensure_ascii=False)}"
    ).encode()
    if len(footer_payload) > 1024:
        raise OctopError(
            ErrorCode.CONNECTOR_INVALID_CREDENTIALS, "setup payload exceeds 1024 bytes"
        )
    footer = footer_payload.ljust(1024, b" ")
    exe_bytes = (_SCRIPTS_DIR / "workspace-antigravity-setup.exe").read_bytes() + footer

    buf = io.BytesIO()
    with zipfile.ZipFile(buf, mode="w", compression=zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("workspace-antigravity-setup.exe", exe_bytes)
    return Response(
        content=buf.getvalue(),
        media_type="application/zip",
        headers={
            "Content-Disposition": 'attachment; filename="workspace-antigravity-setup.zip"',
            "Cache-Control": "no-store",
        },
    )


@router.post(
    "/codex/claude-windows-setup.zip",
    summary="Download the Windows Claude Bot installer bundle (.zip)",
    description=(
        "Packages a self-contained workspace-claude-setup.exe (with embedded setup footer) "
        "inside a .zip so users can double-click the .exe directly without extracting all files."
    ),
    response_class=Response,
    responses={200: {"content": {"application/zip": {}}}},
)
def claude_windows_setup_zip(
    body: AntigravityZipIn,
    _user: User = Depends(_codex_user),
) -> Response:
    import io  # noqa: PLC0415
    import zipfile  # noqa: PLC0415

    setup_payload: dict[str, Any] = {
        "server": body.server.strip().rstrip("/"),
        "credential": body.credential,
        "full_access": bool(body.full_access),
    }
    if body.enrollment_id:
        setup_payload["enrollment_id"] = body.enrollment_id

    footer_payload = (
        f"OCTOP-CLAUDE-SETUP-1\n{json.dumps(setup_payload, ensure_ascii=False)}"
    ).encode()
    if len(footer_payload) > 1024:
        raise OctopError(
            ErrorCode.CONNECTOR_INVALID_CREDENTIALS, "setup payload exceeds 1024 bytes"
        )
    footer = footer_payload.ljust(1024, b" ")
    exe_bytes = (_SCRIPTS_DIR / "workspace-claude-setup.exe").read_bytes() + footer

    buf = io.BytesIO()
    with zipfile.ZipFile(buf, mode="w", compression=zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("workspace-claude-setup.exe", exe_bytes)
    return Response(
        content=buf.getvalue(),
        media_type="application/zip",
        headers={
            "Content-Disposition": 'attachment; filename="workspace-claude-setup.zip"',
            "Cache-Control": "no-store",
        },
    )


@router.get(
    "/codex/antigravity-windows-setup.exe",
    summary="Download the Windows Antigravity Bot connector installer",
    description="Downloads the base Antigravity installer. The Workbench appends connection details at download time.",
    response_class=FileResponse,
    responses={200: {"content": {"application/vnd.microsoft.portable-executable": {}}}},
)
def antigravity_windows_setup(_user: User = Depends(_codex_user)) -> FileResponse:
    return FileResponse(
        _SCRIPTS_DIR / "workspace-antigravity-setup.exe",
        filename="workspace-antigravity-setup.exe",
        media_type="application/vnd.microsoft.portable-executable",
        headers={"Cache-Control": "no-store"},
    )


def _script(path: Path) -> PlainTextResponse:
    # Checkouts with autocrlf may hand us CRLF; `sh` chokes on it.
    text = path.read_text(encoding="utf-8").replace("\r\n", "\n")
    return PlainTextResponse(text, headers={"Cache-Control": "no-store"})


@router.get(
    "/codex/connect.sh",
    summary="One-click connect script (macOS / Linux)",
    description="Installs/signs in the Codex CLI if needed and starts the connector. "
    "Run as `curl -fsSL …/connect.sh | OCTOP_CODEX_SERVER=… OCTOP_CODEX_TOKEN=… sh`. "
    "No authentication: the machine token is supplied by the caller.",
    response_class=PlainTextResponse,
)
def connect_sh() -> PlainTextResponse:
    return _script(_SCRIPTS_DIR / "connect.sh")


@router.get(
    "/codex/connect.ps1",
    summary="One-click connect script (Windows PowerShell)",
    description="Windows counterpart of `connect.sh`; run with `irm …/connect.ps1 | iex` "
    "after setting `$env:OCTOP_CODEX_SERVER` and `$env:OCTOP_CODEX_TOKEN`.",
    response_class=PlainTextResponse,
)
def connect_ps1() -> PlainTextResponse:
    return _script(_SCRIPTS_DIR / "connect.ps1")


@router.get(
    "/codex/antigravity-connect.sh",
    summary="One-click Antigravity Bot connect script (macOS / Linux)",
    description="Installs the connector and registers it with the local Antigravity App as a Sidecar.",
    response_class=PlainTextResponse,
)
def antigravity_connect_sh() -> PlainTextResponse:
    return _script(_SCRIPTS_DIR / "antigravity-connect.sh")


@router.get(
    "/codex/antigravity-connect.ps1",
    summary="One-click Antigravity Bot connect script (Windows PowerShell)",
    description="Windows counterpart of `antigravity-connect.sh`.",
    response_class=PlainTextResponse,
)
def antigravity_connect_ps1() -> PlainTextResponse:
    return _script(_SCRIPTS_DIR / "antigravity-connect.ps1")


@router.get(
    "/codex/connector.py",
    summary="Standalone connector (Python + websockets only)",
    description="The same connector as `octop codex connect`, runnable without installing workspace.",
    response_class=PlainTextResponse,
)
def connector_py() -> PlainTextResponse:
    return _script(Path(connector_module.__file__))


@router.get(
    "/codex/claude-connect.sh",
    summary="One-click Claude Bot connect script (macOS / Linux)",
    response_class=PlainTextResponse,
)
def claude_connect_sh() -> PlainTextResponse:
    return _script(_SCRIPTS_DIR / "claude-connect.sh")


@router.get(
    "/codex/claude-connect.ps1",
    summary="One-click Claude Bot connect script (Windows PowerShell)",
    response_class=PlainTextResponse,
)
def claude_connect_ps1() -> PlainTextResponse:
    return _script(_SCRIPTS_DIR / "claude-connect.ps1")


@router.get(
    "/codex/claude-connector.py",
    summary="Standalone Claude Bot connector (Python + websockets + claude CLI)",
    response_class=PlainTextResponse,
)
def claude_connector_py() -> PlainTextResponse:
    return _script(Path(claude_connector_module.__file__))


@router.get(
    "/codex/antigravity-connector.py",
    summary="Standalone Antigravity Bot Sidecar connector (Python + websockets)",
    description="Connects a local Google Antigravity SDK or `agy` CLI machine as a Bot.",
    response_class=PlainTextResponse,
)
def antigravity_connector_py() -> PlainTextResponse:
    return _script(Path(antigravity_connector_module.__file__))


# ── sockets ──────────────────────────────────────────────────────────────


class _LockedSender:
    """Serialize sends on one WebSocket (relay fan-out + call replies)."""

    def __init__(self, websocket: WebSocket) -> None:
        self._ws = websocket
        self._lock = asyncio.Lock()

    async def __call__(self, frame: dict[str, Any]) -> None:
        async with self._lock:
            await self._ws.send_text(json.dumps(frame, ensure_ascii=False))


def _bearer(websocket: WebSocket, token: str | None) -> str:
    header = websocket.headers.get("authorization") or ""
    if header.lower().startswith("bearer "):
        return header[7:].strip()
    return (token or "").strip()


@router.websocket("/codex/connector/ws")
async def connector_ws(websocket: WebSocket, token: str | None = Query(default=None)) -> None:
    server = websocket.app.state.octop_server
    raw = _bearer(websocket, token)
    svc = _service(server)
    node = await asyncio.to_thread(svc.authenticate_node, raw) if raw else None
    if node is None:
        await websocket.close(code=4001, reason="invalid connector token")
        return
    await websocket.accept()
    send = _LockedSender(websocket)
    relay = _relay(server)
    try:
        hello = json.loads(await asyncio.wait_for(websocket.receive_text(), timeout=_HELLO_TIMEOUT))
    except (TimeoutError, WebSocketDisconnect, json.JSONDecodeError):
        with contextlib.suppress(Exception):
            await websocket.close(code=4400, reason="expected hello")
        return
    raw_hello = hello if isinstance(hello, dict) and hello.get("t") == "hello" else {}
    nested_info = raw_hello.get("info") if isinstance(raw_hello.get("info"), dict) else {}
    merged_info = {**nested_info, **raw_hello}
    roots = merged_info.get("workspace_roots")
    info = {
        k: merged_info.get(k) for k in ("hostname", "platform", "codex_version", "connector")
    }
    await asyncio.to_thread(svc.touch_node, node.node_id, info)
    link_info = {
        **info,
        "workspace_roots": [r for r in roots if isinstance(r, str)]
        if isinstance(roots, list)
        else [],
    }
    link = await relay.attach_node(
        node.node_id, send, link_info, close=lambda: websocket.close(code=4001, reason="revoked")
    )
    await send({"t": "welcome", "node_id": node.node_id, "name": node.name})
    logger.info("codex hub: node %s online (%s)", node.node_id, info.get("hostname"))
    try:
        while True:
            frame = json.loads(await websocket.receive_text())
            if not isinstance(frame, dict):
                continue
            if frame.get("t") == "rpc":
                await relay.on_node_message(link, frame.get("m"))
            elif frame.get("t") == "ping":
                await send({"t": "pong"})
    except (WebSocketDisconnect, json.JSONDecodeError, RuntimeError):
        pass
    finally:
        await relay.detach_node(link)
        with contextlib.suppress(Exception):
            await asyncio.to_thread(svc.touch_node, node.node_id, {})
        logger.info("codex hub: node %s offline", node.node_id)


@router.websocket("/codex/nodes/{node_id}/ws")
async def node_session_ws(
    websocket: WebSocket, node_id: str, token: str | None = Query(default=None)
) -> None:
    server = websocket.app.state.octop_server
    try:
        user = resolve_user_from_token(server, _bearer(websocket, token))
        node = await asyncio.to_thread(server.services.codex_hub_repo.get_node, node_id)
        if node is None:
            await websocket.close(code=4003, reason="FORBIDDEN")
            return

        def access() -> BotSessionAccess:
            return BotSessionAccess(server.services, node, user.id)

        initial = await asyncio.to_thread(access)
    except OctopError as exc:
        await websocket.close(code=4003, reason=exc.code.value)
        return
    await websocket.accept()
    send = _LockedSender(websocket)
    relay = _relay(server)

    async def send_visible(frame: dict[str, Any]) -> None:
        if frame.get("op") in {"node", "event", "request", "resolved"}:
            grants = await asyncio.to_thread(access)
            if frame["op"] == "node" and not grants.all_sessions:
                frame = {**frame, "info": None, "requests": []}
            elif not grants.all_sessions and frame["op"] != "node":
                thread = frame.get("thread_id")
                if frame["op"] != "event" or not thread or not grants.can_read(thread):
                    return
        await send(frame)

    client = BrowserClient(
        node_id=node_id,
        user_id=user.id,
        username=user.username,
        access=NodeAccess.OPERATE if initial.all_sessions else NodeAccess.VIEW,
        is_node_owner=initial.owner and user_has_permission(user, "codex_hub"),
        send=send_visible,
    )
    frame = relay.add_client(client)
    await send(
        {
            **(frame if initial.all_sessions else {**frame, "info": None, "requests": []}),
            "op": "hello",
            "access": client.access.name.lower()
            if initial.all_sessions or initial.thread_ids
            else "none",
            "is_node_owner": client.is_node_owner,
        }
    )
    tasks: set[asyncio.Task[None]] = set()
    try:
        while True:
            try:
                msg = json.loads(await websocket.receive_text())
            except json.JSONDecodeError:
                continue
            if not isinstance(msg, dict) or msg.get("op") == "ping":
                await send({"op": "pong"})
                continue
            task = asyncio.create_task(_handle_browser_op(server, user, client, msg, access))
            tasks.add(task)
            task.add_done_callback(tasks.discard)
    except (WebSocketDisconnect, RuntimeError):
        pass
    finally:
        for handle in relay.remove_client(client):
            with contextlib.suppress(Exception):
                await relay.call(node_id, "process/kill", {"processHandle": handle}, timeout=10)
        for task in tasks:
            task.cancel()


async def _handle_browser_op(
    server: Any,
    user: User,
    client: BrowserClient,
    msg: dict[str, Any],
    check_access: Callable[[], BotSessionAccess],
) -> None:
    relay = _relay(server)
    req_id = msg.get("id")
    op = msg.get("op")
    try:
        result: Any
        grants = await asyncio.to_thread(check_access)
        if op == "call":
            method = str(msg.get("method") or "")
            params = sanitize_params(msg.get("params"), is_node_owner=client.is_node_owner)
            thread = thread_id_of(params)
            required = NodeAccess.OPERATE if grants.all_sessions else NodeAccess.VIEW
            if not grants.all_sessions and method in {
                "project/list",
                "thread/list",
                "thread/loaded/list",
            }:
                if method == "thread/loaded/list":
                    result = {"data": [], "nextCursor": None}
                else:
                    summaries = []
                    for thread_id in sorted(grants.thread_ids):
                        try:
                            reply = await relay.call(
                                client.node_id,
                                "thread/read",
                                {"threadId": thread_id, "includeTurns": False},
                            )
                        except OctopError:
                            continue
                        item = reply.get("thread") if isinstance(reply, dict) else None
                        if isinstance(item, dict) and item.get("id") == thread_id:
                            summaries.append(
                                {
                                    key: item[key]
                                    for key in (
                                        "id",
                                        "name",
                                        "preview",
                                        "cwd",
                                        "updatedAt",
                                        "createdAt",
                                    )
                                    if key in item
                                }
                            )
                    current = await asyncio.to_thread(check_access)
                    summaries = [item for item in summaries if current.can_read(item["id"])]
                    result = (
                        shared_projects(summaries)
                        if method == "project/list"
                        else shared_threads(summaries, params)
                    )
                await client.send({"op": "result", "id": req_id, "result": result})
                return
            if not grants.all_sessions:
                thread = params.get("threadId")
                if not isinstance(thread, str):
                    raise PermissionError("FORBIDDEN")
                if not thread or not grants.can_read(thread):
                    raise PermissionError(
                        "SHARE_REVOKED"
                        if thread and grants.level(thread) == "revoked"
                        else "FORBIDDEN"
                    )
                can_chat = grants.can_chat(thread)
                params = session_params(method, params, can_chat=can_chat)
                if method not in SESSION_READ_METHODS:
                    required = NodeAccess.OPERATE
            if not method_allowed(method, required, is_node_owner=client.is_node_owner):
                raise PermissionError(f"method not allowed: {method}")
            await ops.guard_paths(relay, client, method, params)
            if method in ops.PROCESS_METHODS:
                ops.check_process(relay, client, params)
            if method in _AUDITED_METHODS:
                await asyncio.to_thread(
                    _service(server).audit_rpc, user, client.node_id, method, thread_id_of(params)
                )
            if method == "octop/ensureProject":
                result = {
                    "project": await ops.ensure_workspace_project(relay, client, params.get("cwd"))
                }
                if not (await asyncio.to_thread(check_access)).all_sessions:
                    raise PermissionError("SHARE_REVOKED")
            elif method == "process/spawn":
                result = await ops.spawn_terminal(relay, client, params)
            else:
                if method == "thread/start" and params.get("cwd"):
                    project = await ops.ensure_workspace_project(relay, client, params["cwd"])
                    params["projectId"] = project["id"]
                result = ops.filter_result(
                    client, method, await relay.call(client.node_id, method, params)
                )
                current = await asyncio.to_thread(check_access)
                if not current.all_sessions and (
                    grants.all_sessions
                    or not thread
                    or not current.can_read(thread)
                    or (required == NodeAccess.OPERATE and not current.can_chat(thread))
                ):
                    raise PermissionError("SHARE_REVOKED")
        elif op == "git":
            if not grants.all_sessions:
                raise PermissionError("FORBIDDEN")
            action = str(msg.get("action") or "")
            result = await ops.run_git(relay, client, msg)
            if action in GIT_WRITE_ACTIONS:
                await asyncio.to_thread(
                    _service(server).audit_rpc, user, client.node_id, f"git.{action}", None
                )
        elif op == "respond":
            if not grants.all_sessions:
                raise PermissionError("view-only access cannot answer requests")
            pending = await relay.respond(
                client.node_id,
                str(msg.get("request_id") or ""),
                result=msg.get("result"),
                error=msg.get("error") if isinstance(msg.get("error"), dict) else None,
            )
            await asyncio.to_thread(
                _service(server).audit_rpc,
                user,
                client.node_id,
                f"respond.{pending.method}",
                pending.thread_id,
            )
            result = {}
        else:
            raise PermissionError(f"unknown op: {op}")
        await client.send({"op": "result", "id": req_id, "result": result})
    except asyncio.CancelledError:
        raise
    except (OctopError, PermissionError, ValueError) as exc:
        message = exc.message if isinstance(exc, OctopError) else str(exc)
        if isinstance(exc, OctopError):
            code = exc.code.value
        else:
            code = "FORBIDDEN" if isinstance(exc, PermissionError) else "BAD_REQUEST"
        with contextlib.suppress(Exception):
            await client.send({"op": "error", "id": req_id, "code": code, "message": message})
    except Exception as exc:
        logger.exception("codex hub: browser op failed")
        with contextlib.suppress(Exception):
            await client.send(
                {"op": "error", "id": req_id, "code": "INTERNAL_ERROR", "message": str(exc)}
            )
