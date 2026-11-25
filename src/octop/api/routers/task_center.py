"""Business task dispatch and workflow configuration."""

from __future__ import annotations

import asyncio
from typing import Annotated, Any

from fastapi import APIRouter, BackgroundTasks, Depends, Query, Request

from octop.api.deps import current_user, get_server, require_permission
from octop.api.routers.im import _bots, _discussions
from octop.infra.responsible_tasks import (
    AssignedPage,
    AssignedTaskDetail,
    OwnerKind,
    ReplyBody,
    Responsible,
    ResponsibleBody,
    ResponsibleTasks,
)
from octop.infra.server import OctopServer
from octop.infra.task_center import (
    Dispatch,
    Receipt,
    Run,
    RunPage,
    Target,
    TaskCenter,
    Workflow,
    WorkflowBody,
)
from octop.infra.users.identity import User
from octop.infra.utils.locale import resolve_request_locale

router = APIRouter(prefix="/task-center")
Member = Annotated[User, Depends(require_permission("task_center"))]


def _center(server: OctopServer = Depends(get_server)) -> TaskCenter:
    return TaskCenter(server)


Center = Annotated[TaskCenter, Depends(_center)]


@router.get("/targets", summary="List available workflow executors")
def targets(user: Member, center: Center) -> list[Target]:
    return center.targets(user)


@router.get("/workflows", summary="List your workflow definitions")
def workflows(user: Member, center: Center) -> list[Workflow]:
    return center.workflows(user)


@router.post("/workflows", summary="Create a sequential business workflow", status_code=201)
def create(body: WorkflowBody, user: Member, center: Center) -> Workflow:
    return center.save(user, body)


@router.put("/workflows/{workflow_id}", summary="Edit the workflow for future dispatches")
def update(workflow_id: str, body: WorkflowBody, user: Member, center: Center) -> Workflow:
    return center.save(user, body, workflow_id)


@router.post(
    "/runs",
    summary="Dispatch a business task",
    status_code=202,
    description="Requires an Octop access token with task_center permission. Set business_id to safely retry delivery. Poll GET /api/task-center/runs/{run_id} for step results. A failed step stops the run.",
)
async def dispatch(
    body: Dispatch, request: Request, background: BackgroundTasks, user: Member, center: Center
) -> Receipt:
    run_id, steps = await asyncio.to_thread(center.prepare, user, body)
    if steps is not None:
        background.add_task(
            center.execute, run_id, user.id, body.input, steps, resolve_request_locale(request)
        )
    return Receipt(run_id=run_id)


@router.get("/runs", summary="List your dispatched business tasks, newest first")
def runs(
    user: Member, center: Center, limit: int = Query(20, ge=1, le=100), offset: int = Query(0, ge=0)
) -> RunPage:
    return center.runs(user, limit, offset)


@router.get("/runs/{run_id}", summary="Read the task status, step inputs and results")
def run(run_id: str, user: Member, center: Center) -> Run:
    return center.run(user, run_id)


# ── tasks for the agents, teams and Codex machines you are responsible for ──


def _responsible(server: OctopServer = Depends(get_server)) -> ResponsibleTasks:
    assert server.services is not None
    return ResponsibleTasks(server.services)


Owners = Annotated[ResponsibleTasks, Depends(_responsible)]
_REPLIES: set[asyncio.Task[None]] = set()


@router.get(
    "/assigned",
    summary="List workbench tasks for what you are responsible for",
    description="Each @ of an agent, team or Codex machine in the workbench is a task. "
    "Lists those whose recipient you are responsible for, most recently active first.",
)
def assigned(
    user: Member, owners: Owners, limit: int = Query(20, ge=1, le=100), offset: int = Query(0, ge=0)
) -> AssignedPage:
    return owners.tasks(user, limit, offset)


@router.get(
    "/assigned/{task_id}",
    summary="Read one assigned task's conversation",
    description="Turns use the same shape as workbench expert cards.",
)
def assigned_task(task_id: str, user: Member, owners: Owners) -> AssignedTaskDetail:
    return owners.detail(user, task_id)


@router.post(
    "/assigned/{task_id}/reply",
    summary="Continue an assigned task",
    description="Runs the next turn with the same recipient. The asker sees it in their "
    "workbench. Collaboration replies go to the group and need group membership.",
    status_code=202,
)
async def reply_assigned(
    task_id: str,
    body: ReplyBody,
    request: Request,
    user: Member,
    owners: Owners,
    server: Any = Depends(get_server),
) -> dict[str, bool]:
    task = await owners.reply(
        user,
        task_id,
        body.text.strip(),
        bots=_bots(server),
        discussions=_discussions(server),
        locale=resolve_request_locale(request),
    )
    if task is not None:
        _REPLIES.add(task)
        task.add_done_callback(_REPLIES.discard)
    return {"accepted": True}


@router.get(
    "/nodes/{node_id}/tasks",
    summary="List workbench tasks on a Codex machine",
    description="Every @ asked in any chat on this machine, whoever is responsible for "
    "the recipient. Needs view access to the machine. Most recently active first.",
)
def node_tasks(
    node_id: str,
    owners: Owners,
    user: User = Depends(current_user),
    limit: int = Query(20, ge=1, le=100),
    offset: int = Query(0, ge=0),
) -> AssignedPage:
    return owners.node_tasks(user, node_id, limit, offset)


@router.get(
    "/nodes/{node_id}/tasks/{task_id}",
    summary="Read one task on a Codex machine",
    description="Read-only; turns use the same shape as workbench expert cards.",
)
def node_task(
    node_id: str, task_id: str, owners: Owners, user: User = Depends(current_user)
) -> AssignedTaskDetail:
    return owners.detail(user, task_id, node_id)


@router.get(
    "/responsible/{kind}/{target_id}",
    summary="Read who is responsible for an agent, team or Codex machine",
    description="kind=agent covers experts and teams. Defaults to the creator.",
)
def responsible(
    kind: OwnerKind, target_id: str, owners: Owners, user: User = Depends(current_user)
) -> Responsible:
    return owners.responsible(user, kind, target_id)


@router.put(
    "/responsible/{kind}/{target_id}",
    summary="Assign the responsible person",
    description="Agent owners, Codex machine owners and team managers, or admins.",
)
def assign_responsible(
    kind: OwnerKind,
    target_id: str,
    body: ResponsibleBody,
    owners: Owners,
    user: User = Depends(current_user),
) -> Responsible:
    return owners.assign(user, kind, target_id, body.user_id)
