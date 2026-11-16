"""Workspace instant messaging (OpenIM).

Octop issues OpenIM logins and creates groups; the dashboard sends and receives
messages with the OpenIM web SDK directly.
"""

from __future__ import annotations

import asyncio
from typing import Any, Literal

from fastapi import APIRouter, Depends, Query, Request
from pydantic import BaseModel, Field

from octop.api.deps import current_user, get_server
from octop.api.routers.chat.serialize import _load_projected_thread_messages
from octop.infra.openim.discussions import DiscussionService
from octop.infra.users.identity import User
from octop.infra.utils.locale import resolve_request_locale

router = APIRouter()


class StatusOut(BaseModel):
    enabled: bool = Field(description="False until an OpenIM server is configured")


class SessionOut(BaseModel):
    user_id: str = Field(description="The caller's OpenIM user id")
    token: str = Field(description="OpenIM user token for the web SDK")
    platform_id: int = Field(description="OpenIM platform id (5 = Web)")
    api_addr: str = Field(description="OpenIM API address the browser uses")
    ws_addr: str = Field(description="OpenIM WebSocket address the browser uses")


class ContactOut(BaseModel):
    user_id: int
    im_user_id: str = Field(description="OpenIM user id of this workspace user")
    username: str
    display_name: str


class EnsureUsersBody(BaseModel):
    user_ids: list[int] = Field(..., min_length=1, max_length=500)


class EnsureUsersOut(BaseModel):
    im_user_ids: list[str]


class RequirementRef(BaseModel):
    node_id: str = Field(..., min_length=1)
    thread_id: str = Field(..., min_length=1)


class GroupBody(BaseModel):
    member_user_ids: list[int] = Field(
        ..., min_length=1, max_length=500, description="Workspace user ids; the caller is added"
    )
    name: str = Field(default="", max_length=120, description="Defaults to the topic")
    topic: str = Field(
        default="", max_length=200, description="Requirement being discussed (ad-hoc groups)"
    )
    description: str = Field(default="", max_length=10000)
    requirement: RequirementRef | None = Field(
        default=None, description="Codex thread whose requirement the group discusses"
    )


class GroupOut(BaseModel):
    group_id: str
    conversation_id: str = Field(description="OpenIM conversation id of the group")
    name: str
    member_count: int


@router.get(
    "/im/status",
    summary="Whether workspace messaging is available",
    response_model=StatusOut,
)
async def im_status(
    _user: User = Depends(current_user), server: Any = Depends(get_server)
) -> StatusOut:
    cfg = server.config.openim if server.config else None
    return StatusOut(enabled=bool(cfg and cfg.enabled))


@router.post(
    "/im/session",
    summary="Get an OpenIM web login",
    description="Registers the caller in OpenIM on first use and issues a user token "
    "plus the API / WebSocket addresses for the OpenIM web SDK.",
    response_model=SessionOut,
)
async def im_session(
    user: User = Depends(current_user), server: Any = Depends(get_server)
) -> SessionOut:
    return SessionOut(**await server.openim().session(user))


@router.get(
    "/im/contacts",
    summary="List people you can message",
    description="Active workspace users with their OpenIM ids.",
    response_model=list[ContactOut],
)
def im_contacts(
    _user: User = Depends(current_user), server: Any = Depends(get_server)
) -> list[ContactOut]:
    return [ContactOut(**c) for c in server.openim().contacts()]


@router.post(
    "/im/users/ensure",
    summary="Make sure users exist in OpenIM",
    description="Registers workspace users OpenIM has not seen yet, so a direct chat "
    "can reach someone who has never opened messaging.",
    response_model=EnsureUsersOut,
)
async def im_ensure_users(
    body: EnsureUsersBody,
    _user: User = Depends(current_user),
    server: Any = Depends(get_server),
) -> EnsureUsersOut:
    return EnsureUsersOut(im_user_ids=await server.openim().ensure_users(body.user_ids))


@router.post(
    "/im/groups",
    summary="Start a group chat",
    description="Creates an OpenIM group owned by the caller. With ``requirement`` the "
    "group is named after that Codex requirement and opens with its summary; with "
    "``topic`` it opens with the topic and description.",
    response_model=GroupOut,
)
async def im_create_group(
    body: GroupBody,
    request: Request,
    user: User = Depends(current_user),
    server: Any = Depends(get_server),
) -> GroupOut:
    req = body.requirement
    out = await server.openim().create_group(
        user,
        member_user_ids=body.member_user_ids,
        name=body.name,
        topic=body.topic,
        description=body.description,
        requirement=(req.node_id, req.thread_id) if req else None,
        locale=resolve_request_locale(request),
    )
    return GroupOut(**out)


# ── discussions: a group chat bound to one conversation ─────────────────────


class DiscussionBody(BaseModel):
    kind: Literal["chat", "codex"] = Field(
        description="chat = an expert chat thread; codex = a Codex session"
    )
    thread_id: str = Field(..., min_length=1)
    agent_id: str | None = Field(default=None, description="Expert of a chat thread")
    node_id: str | None = Field(default=None, description="Machine of a Codex session")
    title: str = Field(default="", max_length=120, description="Defaults to the thread title")
    member_user_ids: list[int] = Field(..., min_length=1, max_length=500)


class DiscussionOut(BaseModel):
    discussion_id: str
    kind: str
    agent_id: str | None
    node_id: str | None
    thread_id: str
    group_id: str
    conversation_id: str = Field(description="OpenIM conversation id of the group")
    title: str
    owner_user_id: int
    is_owner: bool


class TranscriptOut(BaseModel):
    kind: str
    title: str
    loading: bool = Field(
        default=False, description="Chat history is still being prepared; retry shortly"
    )
    messages: list[dict[str, Any]] = Field(
        default_factory=list, description="Chat thread messages, as in thread history"
    )
    has_more: bool = False
    snapshot: dict[str, Any] | None = Field(
        default=None, description="Codex session: {thread, turns}"
    )


def _discussions(server: Any) -> DiscussionService:
    return DiscussionService(
        server.openim(),
        server.services,
        server.app_runtime.gateway.thread_registry,
        server.codex_relay,
    )


@router.get(
    "/im/discussions/lookup",
    summary="Find a conversation's discussion",
    description="Null when the conversation has no discussion, or the caller is neither "
    "its owner nor a member.",
    response_model=DiscussionOut | None,
)
async def find_discussion(
    kind: Literal["chat", "codex"],
    thread_id: str,
    user: User = Depends(current_user),
    server: Any = Depends(get_server),
) -> DiscussionOut | None:
    out = await _discussions(server).find(user, kind, thread_id)
    return DiscussionOut(**out) if out else None


@router.get(
    "/im/discussions/by-group/{group_id}",
    summary="The conversation a group chat discusses",
    description="Null for ordinary groups, or when the caller is not a member.",
    response_model=DiscussionOut | None,
)
async def discussion_by_group(
    group_id: str,
    user: User = Depends(current_user),
    server: Any = Depends(get_server),
) -> DiscussionOut | None:
    out = await _discussions(server).by_group(user, group_id)
    return DiscussionOut(**out) if out else None


@router.post(
    "/im/discussions",
    summary="Pull colleagues into a conversation",
    description="First call creates a group bound to the conversation (owner of a chat "
    "thread, or an operator of the Codex machine); later calls by the owner or any "
    "member add people. Members can read the whole conversation, read-only.",
    response_model=DiscussionOut,
)
async def start_discussion(
    body: DiscussionBody,
    request: Request,
    user: User = Depends(current_user),
    server: Any = Depends(get_server),
) -> DiscussionOut:
    out = await _discussions(server).start(
        user,
        kind=body.kind,
        thread_id=body.thread_id,
        agent_id=body.agent_id,
        node_id=body.node_id,
        title=body.title,
        member_user_ids=body.member_user_ids,
        locale=resolve_request_locale(request),
    )
    return DiscussionOut(**out)


@router.get(
    "/im/discussions/{discussion_id}/transcript",
    summary="Read the discussed conversation",
    description="Read-only, for the discussion's owner and members. Chat threads page "
    "like thread history (oldest page last); Codex sessions are read live from the "
    "machine, which must be online.",
    response_model=TranscriptOut,
)
async def discussion_transcript(
    discussion_id: str,
    limit: int = Query(default=50, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    user: User = Depends(current_user),
    server: Any = Depends(get_server),
) -> TranscriptOut:
    svc = _discussions(server)
    row = await svc.require_reader(user, discussion_id)
    if row.kind == "codex":
        snapshot = await svc.codex_transcript(row)
        return TranscriptOut(kind=row.kind, title=row.title, snapshot=snapshot)
    repo = server.services.thread_message_repo
    if await asyncio.to_thread(repo.projection_status, row.thread_id) != "ready":
        return TranscriptOut(kind=row.kind, title=row.title, loading=True)
    messages, has_more = await asyncio.to_thread(
        _load_projected_thread_messages,
        server,
        row.agent_id or "",
        row.thread_id,
        limit,
        user=user,
        offset=offset,
    )
    return TranscriptOut(kind=row.kind, title=row.title, messages=messages, has_more=has_more)
