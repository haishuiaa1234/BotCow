"""Business task dispatch and workflow configuration."""

from __future__ import annotations

import asyncio
from typing import Annotated

from fastapi import APIRouter, BackgroundTasks, Depends, Query, Request

from octop.api.deps import get_server, require_permission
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
