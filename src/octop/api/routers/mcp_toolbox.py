"""HTTP management and API access for MCP Toolbox database tools."""

from __future__ import annotations

import os
from collections.abc import Mapping
from typing import Any

from fastapi import APIRouter, Depends, Header, Request, Response
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field
from starlette.concurrency import run_in_threadpool

from octop.api.common.agent import assert_agent_owner
from octop.api.deps import get_server, require_permission
from octop.infra.errors import ErrorCode, OctopError
from octop.infra.mcp_toolbox.orchestrator import ToolboxOrchestrator
from octop.infra.mcp_toolbox.protocol import invoke, published_mcp
from octop.infra.mcp_toolbox.service import McpToolboxService
from octop.infra.server import OctopServer
from octop.infra.users.identity import User

router = APIRouter()
_manager = require_permission("tool_publish")


class InstanceCreate(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    mode: str = Field(default="managed", pattern="^(managed|external)$")
    endpoint: str | None = Field(default=None, max_length=1000)


class SourceCreate(BaseModel):
    instance_id: str = Field(min_length=1, max_length=120)
    name: str = Field(min_length=1, max_length=120)
    database_type: str = Field(pattern="^(postgres|mysql|sqlite)$")
    dsn: str = Field(min_length=1, max_length=4000)


class ToolCreate(BaseModel):
    source_id: str = Field(min_length=1, max_length=120)
    name: str = Field(min_length=1, max_length=64, pattern=r"^[A-Za-z0-9_-]+$")
    description: str = Field(default="", max_length=1000)
    sql: str = Field(min_length=1, max_length=20_000)
    parameters: dict[str, object] = Field(default_factory=dict)


class RunBody(BaseModel):
    parameters: dict[str, object] = Field(default_factory=dict)


def _service(server: OctopServer) -> McpToolboxService:
    assert server.services is not None
    return McpToolboxService(server.services.repos.mcp_toolbox_repo, server.services.secret_repo)


def _orchestrator(server: OctopServer) -> ToolboxOrchestrator:
    assert server.services is not None
    return ToolboxOrchestrator(
        repo=server.services.repos.mcp_toolbox_repo,
        secrets=server.services.secret_repo,
        paths=server.services.paths,
    )


def _public_source(row: Mapping[str, Any]) -> dict[str, object]:
    return {
        key: row[key]
        for key in (
            "source_id",
            "instance_id",
            "name",
            "database_type",
            "read_only",
            "created_at",
            "updated_at",
        )
    }


def _public_tool(row: Mapping[str, Any]) -> dict[str, object]:
    return {
        key: row[key]
        for key in (
            "tool_id",
            "source_id",
            "name",
            "description",
            "sql",
            "parameters_json",
            "version",
            "status",
            "created_at",
            "updated_at",
        )
    }


@router.get("/mcp-toolbox/instances", summary="List MCP Toolbox instances")
def list_instances(
    user: User = Depends(_manager), server: OctopServer = Depends(get_server)
) -> list[object]:
    assert server.services is not None
    return [dict(row) for row in server.services.repos.mcp_toolbox_repo.list_instances(user.id)]


@router.post("/mcp-toolbox/instances", status_code=201, summary="Create an MCP Toolbox instance")
def create_instance(
    body: InstanceCreate, user: User = Depends(_manager), server: OctopServer = Depends(get_server)
) -> dict[str, object]:
    from octop.infra.utils.ulid import new_ulid

    assert server.services is not None
    instance_id = new_ulid()
    approved = os.environ.get("OCTOP_MCP_TOOLBOX_EXTERNAL_URLS", "").split()
    if body.mode == "external" and (not body.endpoint or body.endpoint not in approved):
        raise OctopError(ErrorCode.FORBIDDEN, "external Toolbox endpoint is not approved")
    if body.mode == "managed" and body.endpoint:
        raise OctopError(ErrorCode.SLASH_BAD_ARGS, "managed endpoints are set by Docker")
    server.services.repos.mcp_toolbox_repo.create_instance(
        instance_id, user.id, body.name.strip(), body.mode, body.endpoint
    )
    return {
        "instance_id": instance_id,
        "name": body.name.strip(),
        "mode": body.mode,
        "endpoint": body.endpoint,
        "status": "stopped" if body.mode == "managed" else "running",
    }


@router.post(
    "/mcp-toolbox/instances/{instance_id}/start", summary="Start a Toolbox Docker container"
)
def start_instance(
    instance_id: str, user: User = Depends(_manager), server: OctopServer = Depends(get_server)
) -> dict[str, str]:
    try:
        status = _orchestrator(server).start(instance_id, user.id)
    except KeyError as exc:
        raise OctopError(ErrorCode.NOT_FOUND, "instance not found") from exc
    return {"state": status.state, "error": status.error}


@router.post("/mcp-toolbox/instances/{instance_id}/stop", summary="Stop a Toolbox Docker container")
def stop_instance(
    instance_id: str, user: User = Depends(_manager), server: OctopServer = Depends(get_server)
) -> dict[str, str]:
    try:
        status = _orchestrator(server).stop(instance_id, user.id)
    except KeyError as exc:
        raise OctopError(ErrorCode.NOT_FOUND, "instance not found") from exc
    return {"state": status.state, "error": status.error}


@router.get("/mcp-toolbox/instances/{instance_id}/health", summary="Check Toolbox Docker health")
def instance_health(
    instance_id: str, user: User = Depends(_manager), server: OctopServer = Depends(get_server)
) -> dict[str, str]:
    try:
        status = _orchestrator(server).health(instance_id, user.id)
    except KeyError as exc:
        raise OctopError(ErrorCode.NOT_FOUND, "instance not found") from exc
    return {"state": status.state, "error": status.error}


@router.get("/mcp-toolbox/sources", summary="List MCP Toolbox database sources")
def list_sources(
    user: User = Depends(_manager), server: OctopServer = Depends(get_server)
) -> list[dict[str, object]]:
    assert server.services is not None
    return [
        _public_source(row) for row in server.services.repos.mcp_toolbox_repo.list_sources(user.id)
    ]


@router.post("/mcp-toolbox/sources", status_code=201, summary="Create a database source")
def create_source(
    body: SourceCreate, user: User = Depends(_manager), server: OctopServer = Depends(get_server)
) -> dict[str, object]:
    try:
        return _service(server).create_source(user.id, body.model_dump())
    except KeyError:
        raise OctopError(ErrorCode.NOT_FOUND, "instance not found") from None
    except ValueError:
        raise OctopError(ErrorCode.SLASH_BAD_ARGS, "invalid data source") from None


@router.get("/mcp-toolbox/tools", summary="List MCP Toolbox SQL tools")
def list_tools(
    user: User = Depends(_manager), server: OctopServer = Depends(get_server)
) -> list[dict[str, object]]:
    assert server.services is not None
    return [_public_tool(row) for row in server.services.repos.mcp_toolbox_repo.list_tools(user.id)]


@router.post("/mcp-toolbox/tools", status_code=201, summary="Create a parameterized SQL tool")
def create_tool(
    body: ToolCreate, user: User = Depends(_manager), server: OctopServer = Depends(get_server)
) -> dict[str, object]:
    try:
        return _service(server).create_tool(user.id, body.model_dump(exclude_none=True))
    except KeyError:
        raise OctopError(ErrorCode.NOT_FOUND, "source not found") from None
    except ValueError:
        raise OctopError(ErrorCode.SLASH_BAD_ARGS, "invalid SQL or parameters") from None


@router.post(
    "/mcp-toolbox/tools/{tool_id}/validate", status_code=204, summary="Validate a SQL tool"
)
def validate_tool(
    tool_id: str, user: User = Depends(_manager), server: OctopServer = Depends(get_server)
) -> Response:
    try:
        _service(server).validate_tool(user.id, tool_id)
    except KeyError as exc:
        raise OctopError(ErrorCode.NOT_FOUND, "tool not found") from exc
    except ValueError:
        raise OctopError(ErrorCode.SLASH_BAD_ARGS, "invalid SQL or parameters") from None
    return Response(status_code=204)


@router.get("/mcp-toolbox/publications", summary="List published MCP Toolbox tools")
def list_publications(
    user: User = Depends(_manager), server: OctopServer = Depends(get_server)
) -> list[dict[str, object]]:
    assert server.services is not None
    return [dict(row) for row in server.services.repos.mcp_toolbox_repo.list_publications(user.id)]


@router.post(
    "/mcp-toolbox/tools/{tool_id}/publish",
    status_code=201,
    summary="Publish an MCP Toolbox SQL tool",
)
def publish_tool(
    tool_id: str,
    response: Response,
    user: User = Depends(_manager),
    server: OctopServer = Depends(get_server),
) -> dict[str, object]:
    try:
        publication, token = _service(server).publish(user.id, tool_id)
    except KeyError as exc:
        raise OctopError(ErrorCode.NOT_FOUND, "tool not found") from exc
    except ValueError:
        raise OctopError(ErrorCode.SLASH_BAD_ARGS, "invalid SQL or parameters") from None
    response.headers["Cache-Control"] = "no-store"
    publication["token"] = token
    return publication


@router.put(
    "/mcp-toolbox/publications/{publication_id}/agents/{agent_id}",
    status_code=204,
    summary="Bind a published tool to an Agent",
)
def bind_agent(
    publication_id: str,
    agent_id: str,
    user: User = Depends(_manager),
    server: OctopServer = Depends(get_server),
) -> Response:
    assert server.services is not None
    agent = server.services.agent_repo.get(agent_id)
    if agent is None:
        raise OctopError(ErrorCode.AGENT_NOT_FOUND, "agent not found")
    assert_agent_owner(agent, user)
    if agent.is_shared or agent.user_id != user.id:
        raise OctopError(
            ErrorCode.FORBIDDEN, "database tools require a private Agent owned by the publisher"
        )
    try:
        server.services.repos.mcp_toolbox_repo.get_publication(publication_id, user.id)
    except KeyError as exc:
        raise OctopError(ErrorCode.NOT_FOUND, "publication not found") from exc
    server.services.repos.mcp_toolbox_repo.bind_agent(publication_id, agent_id, user.id)
    return Response(status_code=204)


@router.post("/v1/mcp-toolbox/{publication_id}/run", summary="Run a published MCP Toolbox tool")
async def run_tool(
    publication_id: str,
    body: RunBody,
    authorization: str | None = Header(default=None),
    server: OctopServer = Depends(get_server),
) -> object:
    token = (
        authorization[7:].strip()
        if authorization and authorization.lower().startswith("bearer ")
        else ""
    )
    context = await run_in_threadpool(_service(server).authenticate, publication_id, token)
    if context is None:
        raise OctopError(ErrorCode.AUTH_FAILED, "invalid MCP Toolbox token", status=401)
    return await invoke(context, body.parameters)


@router.post(
    "/v1/mcp-toolbox/{publication_id}/mcp", summary="Proxy a published MCP Toolbox endpoint"
)
async def mcp_proxy(
    publication_id: str,
    request: Request,
    authorization: str | None = Header(default=None),
    server: OctopServer = Depends(get_server),
) -> Response:
    token = (
        authorization[7:].strip()
        if authorization and authorization.lower().startswith("bearer ")
        else ""
    )
    context = await run_in_threadpool(_service(server).authenticate, publication_id, token)
    if context is None:
        raise OctopError(ErrorCode.AUTH_FAILED, "invalid MCP Toolbox token", status=401)
    try:
        payload = await request.json()
    except ValueError:
        payload = None
    if not isinstance(payload, dict):
        return JSONResponse(
            {"jsonrpc": "2.0", "id": None, "error": {"code": -32600, "message": "Invalid request"}},
            status_code=400,
        )
    result = await published_mcp(context, payload)
    if result is None:
        return Response(status_code=202)
    return JSONResponse(result)


__all__ = ["router"]
