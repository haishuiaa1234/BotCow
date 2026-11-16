"""Workspace instant messaging (OpenIM).

Octop issues OpenIM logins and creates groups; the dashboard sends and receives
messages with the OpenIM web SDK directly.
"""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel, Field

from octop.api.deps import current_user, get_server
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
