"""Expert teams — create, list, update roster."""

from __future__ import annotations

from typing import Any, Literal, cast

from fastapi import APIRouter, Depends
from fastapi.responses import Response
from pydantic import BaseModel, Field

from octop.api.common.agent import (
    apply_agent_audience,
    assert_agent_access_row,
    assert_agent_owner,
    replace_share_targets,
    share_target_ids,
)
from octop.api.deps import current_user, get_server
from octop.infra.agents.manager import AgentCreateSpec
from octop.infra.agents.teams import (
    TEAM_KIND,
    TEAM_TEMPLATE_NAME,
    TEMPLATE_DIR,
    HostMode,
    OrchestrationMode,
    TeamOrchestrationConfig,
    is_team_agent,
    team_icon_url,
)
from octop.infra.errors import ErrorCode, OctopError
from octop.infra.users.groups import GroupAccess

router = APIRouter()


class TeamCreateBody(BaseModel):
    name: str
    description: str | None = None
    default_model: str | None = None
    color: str | None = None
    icon_name: str | None = None
    icon_url: str | None = None
    welcome_message: str | None = None
    member_ids: list[str] = Field(default_factory=list)
    bot_member_ids: list[str] = Field(default_factory=list)
    host_mode: HostMode = "dedicated"
    host_ref_id: str | None = None
    host_instructions: str = ""
    orchestration_mode: OrchestrationMode = "conversational"
    orchestration_config: dict[str, Any] = Field(default_factory=dict)
    is_shared: bool = Field(
        default=False, description="Allow all other users to chat with this team."
    )
    shared_user_ids: list[int] = Field(default_factory=list)
    shared_role_ids: list[str] = Field(default_factory=list)
    visibility: Literal["owner", "all", "groups"] | None = None
    group_ids: list[str] | None = None
    agent_id: str | None = Field(
        default=None,
        max_length=64,
        description="Optional custom agent id; auto-generated when omitted",
    )
    config: dict[str, Any] = Field(
        default_factory=dict,
        description=(
            "Harness config. ``workspace_dir`` is kept only when ``backend`` is "
            "local_shell or filesystem rooted at the filesystem root."
        ),
    )


class TeamPatchBody(BaseModel):
    name: str | None = None
    description: str | None = None
    default_model: str | None = None
    color: str | None = None
    icon_name: str | None = None
    icon_url: str | None = None
    welcome_message: str | None = None
    member_ids: list[str] | None = None
    bot_member_ids: list[str] | None = None
    host_mode: HostMode | None = None
    host_ref_id: str | None = None
    host_instructions: str | None = None
    orchestration_mode: OrchestrationMode | None = None
    orchestration_config: dict[str, Any] | None = None
    is_shared: bool | None = Field(default=None, description="Owner-only sharing toggle.")
    shared_user_ids: list[int] | None = None
    shared_role_ids: list[str] | None = None
    visibility: Literal["owner", "all", "groups"] | None = None
    group_ids: list[str] | None = None


class TeamMemberSummary(BaseModel):
    agent_id: str
    name: str
    color: str | None
    icon_name: str | None
    icon_url: str | None
    state: str
    is_shared: bool
    user_id: int | None


class TeamBotMemberSummary(BaseModel):
    node_id: str
    name: str
    team_id: str
    owner_user_id: int
    shared: bool
    online: bool
    platform: str | None = None


class TeamResponse(BaseModel):
    team_id: str
    agent_id: str
    name: str
    description: str | None
    default_model: str | None
    color: str | None
    icon_name: str | None
    icon_url: str
    welcome_message: str | None
    state: str
    kind: str
    is_shared: bool
    is_owner: bool
    owner_username: str | None
    host_mode: HostMode = "dedicated"
    host_ref_id: str | None = None
    host_instructions: str = ""
    orchestration_mode: OrchestrationMode = "conversational"
    orchestration_config: dict[str, Any] = Field(default_factory=dict)
    member_ids: list[str]
    members: list[TeamMemberSummary]
    bot_member_ids: list[str] = Field(default_factory=list)
    bot_members: list[TeamBotMemberSummary] = Field(default_factory=list)
    shared_user_ids: list[int]
    shared_role_ids: list[str]
    visibility: Literal["owner", "all", "groups"]
    group_ids: list[str]


def _teams(server: Any) -> Any:
    assert server.app_runtime is not None
    return server.app_runtime.agent_registry.teams


def _require_team(server: Any, user: Any, team_id: str, *, owner_only: bool = True) -> Any:
    assert server.app_runtime is not None
    row = server.app_runtime.agent_registry.get_row(team_id)
    if row is None or not is_team_agent(row):
        raise OctopError(ErrorCode.TEAM_NOT_FOUND, f"team {team_id!r} not found")
    if owner_only:
        assert_agent_owner(row, user)
    else:
        targets = server.services.agent_share_target_repo.list_for_agent(team_id)
        assert_agent_access_row(row, user, share_targets=targets, repos=server.services.repos)
    return row


@router.get(
    "/teams", summary="List owned and shared expert teams", response_model=list[TeamResponse]
)
async def list_teams(
    user: Any = Depends(current_user),
    server: Any = Depends(get_server),
) -> list[dict[str, Any]]:
    return cast(list[dict[str, Any]], _teams(server).list_for_user(user.id))


@router.post("/teams", summary="Create an expert team", response_model=TeamResponse)
async def create_team(
    body: TeamCreateBody,
    user: Any = Depends(current_user),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    teams = _teams(server)
    member_ids, bot_member_ids, host_cfg = teams.validate_roster(
        user,
        body.member_ids,
        bot_member_ids=body.bot_member_ids,
        host_mode=body.host_mode,
        host_ref_id=body.host_ref_id,
        host_instructions=body.host_instructions,
    )
    assert server.app_runtime is not None
    from octop.infra.agents.workspace.dir import apply_explicit_workspace_dir  # noqa: PLC0415

    config = dict(body.config)
    raw_workspace = config.pop("workspace_dir", None)
    apply_explicit_workspace_dir(
        config,
        raw_workspace if isinstance(raw_workspace, str) else None,
    )
    spec = AgentCreateSpec(
        name=body.name.strip(),
        agent_id=(body.agent_id or "").strip() or None,
        user_id=user.id,
        description=body.description,
        default_model=body.default_model,
        system_prompt=(
            host_cfg.instructions.strip() or None if host_cfg.mode == "dedicated" else None
        ),
        color=body.color,
        icon_name=body.icon_name or "users",
        icon_url=team_icon_url(body.icon_url),
        welcome_message=body.welcome_message,
        template_name=TEAM_TEMPLATE_NAME,
        kind=TEAM_KIND,
        config=config,
        member_ids=member_ids,
        bot_member_ids=bot_member_ids,
        host_mode=host_cfg.mode,
        host_ref_id=host_cfg.ref_id,
        host_instructions=host_cfg.instructions,
        mcp_servers=[],
        is_shared=body.is_shared,
    )
    if body.visibility is not None:
        GroupAccess(server.services.repos).validate_visibility(body.visibility, body.group_ids)
    row = await server.app_runtime.agent_registry.create(spec)
    orch_cfg = TeamOrchestrationConfig.from_manifest(
        {**body.orchestration_config, "mode": body.orchestration_mode}
    )
    if orch_cfg.mode != "conversational" or body.orchestration_config:
        teams.set_orchestration(row.agent_id, orch_cfg)
        await server.app_runtime.agent_registry.reload(row.agent_id)
    if body.visibility is not None:
        row = await apply_agent_audience(
            server,
            row.agent_id,
            visibility=body.visibility,
            group_ids=body.group_ids,
            shared=body.is_shared,
        )
    replace_share_targets(
        server,
        row.agent_id,
        user_ids=body.shared_user_ids,
        role_ids=body.shared_role_ids,
    )
    row = server.app_runtime.agent_registry.get_row(row.agent_id) or row
    return cast(
        dict[str, Any],
        teams.team_payload(
            server.app_runtime.agent_registry.get_row(row.agent_id) or row, viewer_user_id=user.id
        ),
    )


@router.get("/teams/available-bots", summary="List Codex bots the current user can add to teams")
async def team_available_bots(
    user: Any = Depends(current_user),
    server: Any = Depends(get_server),
) -> list[dict[str, Any]]:
    dispatcher = getattr(server, "bot_dispatcher", None)
    if dispatcher is None:
        return []
    return cast(list[dict[str, Any]], dispatcher.list_allowed_bots(user, online_only=False))


@router.get("/teams/template", summary="Preview default team workspace files")
async def team_template_files(
    _user: Any = Depends(current_user),
) -> list[dict[str, str]]:
    files: list[dict[str, str]] = []
    if TEMPLATE_DIR.is_dir():
        for path in sorted(TEMPLATE_DIR.iterdir()):
            if path.is_file() and path.suffix.lower() == ".md" and not path.name.startswith("."):
                files.append(
                    {
                        "name": path.name,
                        "content": path.read_text(encoding="utf-8"),
                    }
                )
    return files


@router.get(
    "/teams/{team_id}",
    summary="Get an owned or shared expert team",
    description="Shared viewers may read member summaries, not member configuration or workspaces.",
    response_model=TeamResponse,
)
async def get_team(
    team_id: str,
    user: Any = Depends(current_user),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    row = _require_team(server, user, team_id, owner_only=False)
    return cast(dict[str, Any], _teams(server).team_payload(row, viewer_user_id=user.id))


@router.patch(
    "/teams/{team_id}",
    summary="Update an expert team",
    description="Only the owner or an administrator may change configuration, members, or sharing.",
    response_model=TeamResponse,
)
async def patch_team(
    team_id: str,
    body: TeamPatchBody,
    user: Any = Depends(current_user),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    _require_team(server, user, team_id)
    teams = _teams(server)
    assert server.app_runtime is not None
    roster_changed = False
    updates: dict[str, Any] = {}
    roster_fields_touched = any(
        field in body.model_fields_set
        for field in (
            "member_ids",
            "bot_member_ids",
            "host_mode",
            "host_ref_id",
            "host_instructions",
        )
    )
    if roster_fields_touched:
        current_host = teams.host_config(team_id)
        next_member_input = (
            body.member_ids if body.member_ids is not None else teams.member_ids(team_id)
        )
        next_bot_input = (
            body.bot_member_ids
            if body.bot_member_ids is not None
            else teams.bot_member_ids(team_id)
        )
        next_host_mode = body.host_mode if body.host_mode is not None else current_host.mode
        next_host_ref = (
            body.host_ref_id if "host_ref_id" in body.model_fields_set else current_host.ref_id
        )
        next_host_instructions = (
            body.host_instructions
            if body.host_instructions is not None
            else current_host.instructions
        )
        next_ids, next_bots, next_host = teams.validate_roster(
            user,
            next_member_input,
            bot_member_ids=next_bot_input,
            host_mode=next_host_mode,
            host_ref_id=next_host_ref,
            host_instructions=next_host_instructions,
        )
        teams.assert_roster_writable(team_id, next_ids)
        teams.replace_roster(team_id, next_ids, bot_member_ids=next_bots, host=next_host)
        if next_host.mode == "dedicated":
            updates["system_prompt"] = next_host.instructions.strip() or None
        roster_changed = True
    if (
        "orchestration_mode" in body.model_fields_set
        or "orchestration_config" in body.model_fields_set
    ):
        cur_orch = teams.orchestration_config(team_id)
        merged_orch = {
            **cur_orch.to_manifest(),
            **(body.orchestration_config or {}),
        }
        if body.orchestration_mode is not None:
            merged_orch["mode"] = body.orchestration_mode
        teams.set_orchestration(team_id, TeamOrchestrationConfig.from_manifest(merged_orch))
        roster_changed = True
    if body.name is not None:
        updates["name"] = body.name.strip()
    if body.description is not None:
        updates["description"] = body.description
    if body.default_model is not None:
        updates["default_model"] = body.default_model
    if body.color is not None:
        updates["color"] = body.color
    if body.icon_name is not None:
        updates["icon_name"] = body.icon_name
    if "icon_url" in body.model_fields_set:
        updates["icon_url"] = team_icon_url(body.icon_url)
    if body.welcome_message is not None:
        updates["welcome_message"] = body.welcome_message
    if updates:
        await server.app_runtime.agent_registry.update(team_id, **updates)
    if body.visibility is not None or body.is_shared is not None:
        await apply_agent_audience(
            server,
            team_id,
            visibility=body.visibility,
            group_ids=body.group_ids,
            shared=body.is_shared,
        )
    if "shared_user_ids" in body.model_fields_set or "shared_role_ids" in body.model_fields_set:
        current_users, current_roles = share_target_ids(server, team_id)
        replace_share_targets(
            server,
            team_id,
            user_ids=(
                body.shared_user_ids
                if "shared_user_ids" in body.model_fields_set
                else current_users
            )
            or [],
            role_ids=(
                body.shared_role_ids
                if "shared_role_ids" in body.model_fields_set
                else current_roles
            )
            or [],
        )
    if roster_changed:
        await server.app_runtime.agent_registry.reload(team_id)
    row = server.app_runtime.agent_registry.get_row(team_id)
    if row is None:
        raise OctopError(ErrorCode.TEAM_NOT_FOUND, f"team {team_id!r} not found")
    return cast(dict[str, Any], teams.team_payload(row, viewer_user_id=user.id))


@router.get(
    "/teams/{team_id}/members/{member_id}/avatar",
    summary="Fetch a team member avatar",
    description="Requires access to the current team and roster; does not grant member workspace access.",
    response_class=Response,
    responses={
        200: {"content": {"image/png": {}, "image/jpeg": {}, "image/webp": {}, "image/gif": {}}}
    },
)
async def get_member_avatar(
    team_id: str,
    member_id: str,
    user: Any = Depends(current_user),
    server: Any = Depends(get_server),
) -> Response:
    _require_team(server, user, team_id, owner_only=False)
    data, media_type = await _teams(server).member_avatar(team_id, member_id)
    return Response(
        content=data, media_type=media_type, headers={"Cache-Control": "private, no-store"}
    )


@router.delete("/teams/{team_id}", status_code=204, summary="Delete an expert team")
async def delete_team(
    team_id: str,
    user: Any = Depends(current_user),
    server: Any = Depends(get_server),
) -> None:
    _require_team(server, user, team_id)
    assert server.app_runtime is not None
    await server.app_runtime.agent_registry.delete(team_id)
