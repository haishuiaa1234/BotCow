"""Dashboard tool management and token-authenticated tool invocation."""

from __future__ import annotations

import asyncio
from collections.abc import Mapping
from functools import partial
from typing import Annotated, Any

from fastapi import APIRouter, Depends, File, Form, Response, UploadFile
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from pydantic import BaseModel, Field, JsonValue, StringConstraints

from octop.api.common.upload_limit import read_upload_capped
from octop.api.deps import current_user, get_server, require_permission
from octop.infra.codex_hub.relay import CodexRelay
from octop.infra.errors import ErrorCode, OctopError
from octop.infra.published_tools import (
    MAX_INPUT_BYTES,
    MAX_PACKAGE_BYTES,
    PublishedTools,
    check_availability,
    run_published_tool,
    supports_local_services,
    verify_package,
)
from octop.infra.server import OctopServer
from octop.infra.tool_development import (
    SAMPLES,
    TEMPLATES,
    CatalogItem,
    DataSource,
    DevelopmentSpec,
    ToolDevelopments,
    ToolKind,
)
from octop.infra.tool_executors import (
    ExecutorBinding,
    ExecutorKind,
    ExecutorTarget,
    RegisteredMachine,
    ToolExecutors,
)
from octop.infra.users.identity import User
from octop.infra.users.permissions import user_has_permission

router = APIRouter()
_bearer = HTTPBearer(scheme_name="PublishedToolToken", auto_error=False)
_publisher = require_permission("tool_publish")
_executor_manager = require_permission("tool_executors")
ToolName = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)]


class ToolSettings(BaseModel):
    name: ToolName
    description: str = Field(max_length=1000)
    enabled: bool
    shared_user_ids: set[int] = Field(max_length=200)


class ToolSummary(BaseModel):
    tool_id: str
    owner_user_id: int
    owner_name: str = Field(description="Publisher's display name, falling back to username.")
    name: str
    description: str
    version: int
    enabled: bool
    can_manage: bool
    local_service: bool
    host_name: str | None
    available: bool = Field(
        description="Tool is enabled and its execution environment answered the health check."
    )
    api_enabled: bool
    shared_user_ids: list[int]
    applicable_scope: str = Field(description="Business scope declared at publication.")
    systems: str = Field(description="Business systems the published tool integrates with.")
    data_sources: list[DataSource]


class DevelopmentSettings(BaseModel):
    node_id: str = Field(min_length=1, max_length=120)
    directory: str = Field(
        min_length=1, max_length=900, description="Absolute directory on the Codex machine."
    )
    name: ToolName
    kind: ToolKind
    data_sources: list[DataSource] = Field(min_length=1, max_length=5)
    template_id: str = Field(min_length=1, max_length=120)
    sample_id: str = Field(min_length=1, max_length=120)


class DevelopmentSummary(BaseModel):
    development_id: str
    node_id: str
    thread_id: str | None
    cwd: str
    name: str
    kind: ToolKind
    data_sources: list[DataSource]
    template_id: str
    sample_id: str
    tool_id: str | None
    fixture: dict[str, JsonValue] = Field(
        description="Preset synthetic test input for the selected data sources."
    )


class CreatedDevelopment(DevelopmentSummary):
    thread_started: bool = Field(
        default=False, description="Whether this request opened a new live Codex session."
    )


class DevelopmentThread(BaseModel):
    thread_id: str = Field(min_length=1, max_length=120)


class DevelopmentCatalog(BaseModel):
    templates: tuple[CatalogItem, ...]
    samples: tuple[CatalogItem, ...]


class LocalServiceSettings(BaseModel):
    name: ToolName
    description: str = Field(default="", max_length=1000)
    node_id: str = Field(min_length=1, max_length=120)
    port: int = Field(ge=1, le=65535, description="HTTP port on the node's loopback interface.")


class ToolHost(BaseModel):
    node_id: str
    name: str
    ready: bool = Field(description="The node is connected with a local-service capable connector.")


class ToolToken(BaseModel):
    token: str = Field(description="Single-tool bearer token. Shown only when issued.")


class ToolResult(BaseModel):
    version: int = Field(description="Version of the tool used for this run.")
    result: JsonValue = Field(
        description="JSON or UTF-8 text emitted by the tool, or null for no output."
    )


class MachineRegistration(BaseModel):
    name: ToolName
    owner_user_id: int = Field(gt=0, description="Account of the colleague who owns the computer.")


class ExecutorAttach(BaseModel):
    kind: ExecutorKind
    target_id: str = Field(min_length=1, max_length=120)


def _tools(server: OctopServer = Depends(get_server)) -> PublishedTools:
    assert server.services is not None
    return PublishedTools(server.services)


def _relay(server: OctopServer = Depends(get_server)) -> CodexRelay:
    return server.codex_relay


def _developments(server: OctopServer = Depends(get_server)) -> ToolDevelopments:
    assert server.services is not None
    return ToolDevelopments(server.services)


async def _summary(item: dict[str, Any], relay: CodexRelay) -> ToolSummary:
    await check_availability([item], relay)
    return ToolSummary(**item)


def _executors(server: OctopServer = Depends(get_server)) -> ToolExecutors:
    assert server.services is not None
    return ToolExecutors(server.services)


async def _tool_user(user: User = Depends(current_user)) -> User:
    if not any(user_has_permission(user, key) for key in ("tool_center", "tool_publish")):
        raise OctopError(ErrorCode.FORBIDDEN, "tool center permission required")
    return user


async def _read_package(package: UploadFile) -> bytes:
    return await read_upload_capped(package, max_bytes=MAX_PACKAGE_BYTES)


async def _run(row: Mapping[str, Any], file: UploadFile | None, relay: CodexRelay) -> ToolResult:
    data = await read_upload_capped(file, max_bytes=MAX_INPUT_BYTES) if file is not None else b""
    filename = file.filename if file is not None else None
    result = await run_published_tool(row, data, filename, relay)
    return ToolResult(version=row["version"], result=result)


@router.get("/published-tools", summary="List published tools visible to the current user")
async def list_tools(
    user: User = Depends(_tool_user),
    tools: PublishedTools = Depends(_tools),
    relay: CodexRelay = Depends(_relay),
) -> list[ToolSummary]:
    items = await asyncio.to_thread(tools.list, user)
    await check_availability(items, relay)
    return [ToolSummary(**item) for item in items]


@router.get("/published-tools/hosts", summary="List your Codex computers for hosting tools")
def list_hosts(
    user: User = Depends(_publisher),
    tools: PublishedTools = Depends(_tools),
    relay: CodexRelay = Depends(_relay),
) -> list[ToolHost]:
    return [
        ToolHost(**host, ready=supports_local_services(relay, host["node_id"]))
        for host in tools.hosts(user)
    ]


@router.get("/tool-developments/catalog", summary="List preset templates and sample records")
def development_catalog(user: User = Depends(_publisher)) -> DevelopmentCatalog:
    ToolDevelopments.require_access(user)
    return DevelopmentCatalog(templates=TEMPLATES, samples=SAMPLES)


@router.get("/tool-developments", summary="List your business-tool projects")
def list_developments(
    user: User = Depends(_publisher), developments: ToolDevelopments = Depends(_developments)
) -> list[DevelopmentSummary]:
    return [DevelopmentSummary(**item) for item in developments.list(user)]


@router.post(
    "/tool-developments",
    status_code=201,
    summary="Create a business-tool project and Codex session",
)
async def create_development(
    body: DevelopmentSettings,
    user: User = Depends(_publisher),
    developments: ToolDevelopments = Depends(_developments),
    relay: CodexRelay = Depends(_relay),
) -> CreatedDevelopment:
    return CreatedDevelopment(
        **await developments.create(user, DevelopmentSpec(**body.model_dump()), relay)
    )


@router.put(
    "/tool-developments/{development_id}/session", summary="Link a project to its Codex session"
)
def bind_development_thread(
    development_id: str,
    body: DevelopmentThread,
    user: User = Depends(_publisher),
    developments: ToolDevelopments = Depends(_developments),
) -> DevelopmentSummary:
    return DevelopmentSummary(**developments.bind_thread(user, development_id, body.thread_id))


@router.post(
    "/published-tools/services",
    status_code=201,
    summary="Register a tool running on your Codex computer",
    description="Checks the local HTTP service identity through the node connector before publishing.",
)
async def publish_local_service(
    body: LocalServiceSettings,
    user: User = Depends(_publisher),
    tools: PublishedTools = Depends(_tools),
    relay: CodexRelay = Depends(_relay),
) -> ToolSummary:
    item = await tools.publish_service(
        user, body.name, body.description, body.node_id, body.port, relay
    )
    return ToolSummary(**item, available=True)


@router.post("/published-tools/verify", summary="Test a tool ZIP against its sample")
async def verify_tool(
    package: UploadFile = File(),
    development_id: str | None = Form(default=None, max_length=120),
    user: User = Depends(_publisher),
    developments: ToolDevelopments = Depends(_developments),
) -> JsonValue:
    data = await _read_package(package)
    sample = (
        await asyncio.to_thread(developments.sample, user, development_id)
        if development_id
        else None
    )
    verified = await asyncio.to_thread(verify_package, data, fixture_sample=sample)
    return verified.result


@router.post("/published-tools", status_code=201, summary="Publish a verified tool ZIP")
async def publish_tool(
    name: Annotated[ToolName, Form()],
    package: UploadFile = File(),
    description: str = Form(default="", max_length=1000),
    development_id: str | None = Form(default=None, max_length=120),
    applicable_scope: str = Form(default="", max_length=500),
    systems: str = Form(default="", max_length=500),
    user: User = Depends(_publisher),
    tools: PublishedTools = Depends(_tools),
    relay: CodexRelay = Depends(_relay),
) -> ToolSummary:
    development = (
        (development_id, applicable_scope.strip(), systems.strip()) if development_id else None
    )
    if development is not None and not development[1]:
        raise OctopError.localized(ErrorCode.TOOL_DEVELOPMENT_INVALID)
    data = await _read_package(package)
    item = await asyncio.get_running_loop().run_in_executor(
        None, tools.publish, user, name, description, data, development
    )
    return await _summary(item, relay)


@router.get("/published-tools/{tool_id}", summary="View a published tool")
async def get_tool(
    tool_id: str,
    user: User = Depends(_tool_user),
    tools: PublishedTools = Depends(_tools),
    relay: CodexRelay = Depends(_relay),
) -> ToolSummary:
    return await _summary(await asyncio.to_thread(tools.detail, tool_id, user), relay)


@router.delete(
    "/published-tools/{tool_id}",
    status_code=204,
    summary="Uninstall a published tool",
    description="The owner or an administrator can remove this tool for everyone. Its shared links and API token immediately stop accepting new runs.",
)
def uninstall_tool(
    tool_id: str, user: User = Depends(_publisher), tools: PublishedTools = Depends(_tools)
) -> None:
    tools.uninstall(tool_id, user)


@router.put("/published-tools/{tool_id}", summary="Edit a tool and its authorized users")
async def update_tool(
    tool_id: str,
    body: ToolSettings,
    user: User = Depends(_publisher),
    tools: PublishedTools = Depends(_tools),
    relay: CodexRelay = Depends(_relay),
) -> ToolSummary:
    return await _summary(
        await asyncio.to_thread(
            tools.update,
            tool_id,
            user,
            name=body.name,
            description=body.description,
            enabled=body.enabled,
            user_ids=body.shared_user_ids,
        ),
        relay,
    )


@router.put("/published-tools/{tool_id}/package", summary="Publish a new version of a tool")
async def replace_tool_package(
    tool_id: str,
    package: UploadFile = File(),
    user: User = Depends(_publisher),
    tools: PublishedTools = Depends(_tools),
    relay: CodexRelay = Depends(_relay),
) -> ToolSummary:
    data = await _read_package(package)
    item = await asyncio.get_running_loop().run_in_executor(
        None, tools.replace, tool_id, user, data
    )
    return await _summary(item, relay)


@router.post("/published-tools/{tool_id}/run", summary="Run a tool with an optional input")
async def run_tool(
    tool_id: str,
    file: Annotated[
        UploadFile | None, File(description="Optional binary, text, or JSON input.")
    ] = None,
    user: User = Depends(_tool_user),
    tools: PublishedTools = Depends(_tools),
    relay: CodexRelay = Depends(_relay),
) -> ToolResult:
    item = await asyncio.get_running_loop().run_in_executor(
        None, partial(tools.require, tool_id, user, run=True)
    )
    return await _run(item, file, relay)


@router.post("/published-tools/{tool_id}/token", summary="Issue or rotate the tool API token")
def issue_token(
    tool_id: str,
    response: Response,
    user: User = Depends(_publisher),
    tools: PublishedTools = Depends(_tools),
) -> ToolToken:
    token = tools.set_api(tool_id, user, enabled=True)
    assert token is not None
    response.headers["Cache-Control"] = "no-store"
    return ToolToken(token=token)


@router.delete(
    "/published-tools/{tool_id}/token", status_code=204, summary="Revoke a tool API token"
)
def revoke_token(
    tool_id: str, user: User = Depends(_publisher), tools: PublishedTools = Depends(_tools)
) -> None:
    tools.set_api(tool_id, user, enabled=False)


@router.post(
    "/v1/tool-api/{tool_id}/run",
    summary="Run a published tool from a business workflow",
    description="Use the tool's bearer token. Send optional input in multipart field `file` or omit the request body for tools without input.",
)
async def run_tool_external(
    tool_id: str,
    file: Annotated[
        UploadFile | None, File(description="Optional binary, text, or JSON input.")
    ] = None,
    credentials: HTTPAuthorizationCredentials | None = Depends(_bearer),
    tools: PublishedTools = Depends(_tools),
    server: OctopServer = Depends(get_server),
) -> ToolResult:
    assert server.user_manager is not None
    token = credentials.credentials if credentials is not None else ""
    item = await asyncio.get_running_loop().run_in_executor(
        None, tools.authenticate_run, tool_id, token, server.user_manager.get_by_id
    )
    return await _run(item, file, server.codex_relay)


@router.get(
    "/machines",
    summary="List colleagues’ registered computers",
    description="Requires the Manage machines permission. Lists computers explicitly added to the inventory with their owners.",
    dependencies=[Depends(_executor_manager)],
)
def list_machines(executors: ToolExecutors = Depends(_executors)) -> list[RegisteredMachine]:
    return executors.registered_machines()


@router.post(
    "/machines",
    status_code=204,
    summary="Manually register a colleague’s computer",
    description="Requires the Manage machines permission. Repeating the same name for the same owner is idempotent.",
    dependencies=[Depends(_executor_manager)],
)
def register_machine(
    body: MachineRegistration, executors: ToolExecutors = Depends(_executors)
) -> None:
    executors.register_machine(body.owner_user_id, body.name)


@router.delete(
    "/machines/{machine_id}",
    status_code=204,
    summary="Remove a computer from the inventory",
    description="Requires the Manage machines permission. Only the inventory entry is removed.",
    dependencies=[Depends(_executor_manager)],
)
def remove_machine(machine_id: str, executors: ToolExecutors = Depends(_executors)) -> None:
    executors.remove_machine(machine_id)


@router.get("/tool-executors", summary="List attached executor targets")
def list_executors(
    user: User = Depends(_executor_manager), executors: ToolExecutors = Depends(_executors)
) -> list[ExecutorBinding]:
    return executors.list(user)


@router.get("/tool-executors/targets", summary="List resources that can be attached as executors")
def list_executor_targets(
    user: User = Depends(_executor_manager), executors: ToolExecutors = Depends(_executors)
) -> list[ExecutorTarget]:
    return executors.targets(user)


@router.post("/tool-executors", status_code=204, summary="Attach an executor target")
def attach_executor(
    body: ExecutorAttach,
    user: User = Depends(_executor_manager),
    executors: ToolExecutors = Depends(_executors),
) -> None:
    executors.attach(user, body.kind, body.target_id)


@router.delete(
    "/tool-executors/{executor_id}", status_code=204, summary="Detach an executor target"
)
def detach_executor(
    executor_id: str,
    user: User = Depends(_executor_manager),
    executors: ToolExecutors = Depends(_executors),
) -> None:
    executors.detach(user, executor_id)
