"""User-owned business workflows and immutable per-dispatch execution plans."""

from __future__ import annotations

import asyncio
import json
import logging
import re
from typing import TYPE_CHECKING, Annotated, Any, Literal

from pydantic import BaseModel, Field, StringConstraints, TypeAdapter

from octop.infra.agents.external_api import create_agent_session, run_session_message
from octop.infra.codex_hub.policy import NodeAccess
from octop.infra.codex_hub.service import CodexHubService
from octop.infra.db.repos._base import DbRow
from octop.infra.errors import ErrorCode, OctopError
from octop.infra.published_tools import MAX_INPUT_BYTES, PublishedTools, run_script
from octop.infra.tool_executors import ToolExecutors
from octop.infra.users.identity import User
from octop.infra.users.permissions import user_has_permission
from octop.infra.utils.ulid import new_ulid

if TYPE_CHECKING:
    from octop.infra.server import OctopServer

logger = logging.getLogger(__name__)
Kind = Literal["agent", "codex", "tool"]
Status = Literal["queued", "running", "completed", "failed", "interrupted", "skipped"]
Name = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=160)]
_TOKENS = re.compile(r"\{\{(input|previous)\}\}")


class Target(BaseModel):
    kind: Kind
    target_id: Name
    name: str


class Step(BaseModel):
    name: Name
    kind: Kind
    target_id: Name
    template: str = Field(
        max_length=16000,
        description="Text sent to the executor. {{input}} is the business input and {{previous}} is the previous step's output (the input on step one).",
    )


class WorkflowBody(BaseModel):
    name: Name
    steps: list[Step] = Field(min_length=1, max_length=32)


class Workflow(WorkflowBody):
    workflow_id: str


class RunStep(Step):
    target_name: str
    status: Status = "queued"
    result: str = ""
    error: str = ""


class Dispatch(BaseModel):
    workflow_id: Name
    input: str = Field(default="", max_length=64000)
    business_id: Name | None = Field(
        default=None,
        description="Caller-supplied business task number. Unique per account. Reuse with the same workflow and input for idempotent dispatch.",
    )


class Receipt(BaseModel):
    run_id: str


class Summary(Receipt):
    name: str
    business_id: str | None
    status: Status
    targets: list[Target]
    completed_steps: int
    created_at: int


class Run(Summary):
    workflow_id: str
    input: str
    steps: list[RunStep]


class RunPage(BaseModel):
    total: int
    items: list[Summary]


_STEP_LIST = TypeAdapter(list[RunStep])


def _render_input(template: str, input_text: str, previous: str) -> str:
    values = {"input": input_text, "previous": previous}
    # Bound expansion before allocating repeated large predecessor outputs.
    size = len(template) + sum(len(values[m[1]]) - len(m[0]) for m in _TOKENS.finditer(template))
    if size > MAX_INPUT_BYTES:
        raise OctopError.localized(ErrorCode.ATTACHMENT_TOO_LARGE)
    return _TOKENS.sub(lambda m: values[m[1]], template)


class TaskCenter:
    def __init__(self, server: OctopServer) -> None:
        assert server.services is not None
        self.server = server
        self.services = server.services
        self.repo = self.services.repos.task_center_repo

    def targets(self, user: User) -> list[Target]:
        targets: list[Target] = []
        for t in ToolExecutors(self.services).targets(user):
            if t.kind in ("agent", "codex"):
                targets.append(Target(kind=t.kind, target_id=t.target_id, name=t.name))
        if any(user_has_permission(user, key) for key in ("tool_center", "tool_publish")):
            targets.extend(
                Target(kind="tool", target_id=t["tool_id"], name=t["name"])
                for t in PublishedTools(self.services).list(user)
                if t["enabled"]
            )
        return targets

    def workflows(self, user: User) -> list[Workflow]:
        return [self._workflow(row) for row in self.repo.workflows(user.id)]

    @staticmethod
    def _workflow(row: DbRow) -> Workflow:
        return Workflow(
            workflow_id=row["workflow_id"], name=row["name"], steps=json.loads(row["steps"])
        )

    def _resolve(self, user: User, steps: list[Step]) -> list[RunStep]:
        targets = {(t.kind, t.target_id): t.name for t in self.targets(user)}
        plan = []
        for step in steps:
            name = targets.get((step.kind, step.target_id))
            if name is None:
                raise OctopError.localized(ErrorCode.NOT_FOUND)
            plan.append(RunStep(**step.model_dump(), target_name=name))
        return plan

    def save(self, user: User, body: WorkflowBody, workflow_id: str | None = None) -> Workflow:
        self._resolve(user, body.steps)
        key = workflow_id or new_ulid()
        if not self.repo.save_workflow(
            user.id,
            key,
            body.name,
            json.dumps([s.model_dump() for s in body.steps], ensure_ascii=False),
            create=workflow_id is None,
        ):
            raise OctopError.localized(ErrorCode.NOT_FOUND)
        return Workflow(workflow_id=key, **body.model_dump())

    def prepare(self, user: User, body: Dispatch) -> tuple[str, list[RunStep] | None]:
        def prior() -> str | None:
            row = self.repo.by_business_id(user.id, body.business_id) if body.business_id else None
            if row is None:
                return None
            if row["workflow_id"] != body.workflow_id or row["input"] != body.input:
                raise OctopError.localized(ErrorCode.TASK_DISPATCH_CONFLICT)
            return str(row["run_id"])

        existing = prior()
        if existing is not None:
            return existing, None
        row = self.repo.workflow(user.id, body.workflow_id)
        if row is None:
            raise OctopError.localized(ErrorCode.NOT_FOUND)
        workflow = self._workflow(row)
        steps = self._resolve(user, workflow.steps)
        key = new_ulid()
        if self.repo.add_run(
            user.id,
            key,
            body.workflow_id,
            workflow.name,
            body.input,
            _STEP_LIST.dump_json(steps).decode(),
            self.server.instance_id,
            body.business_id,
            json.dumps(
                [{"kind": s.kind, "target_id": s.target_id, "name": s.target_name} for s in steps],
                ensure_ascii=False,
            ),
        ):
            return key, steps
        existing = prior()
        assert existing is not None
        return existing, None

    def _summary(self, row: DbRow) -> Summary:
        status = row["status"]
        if status in ("queued", "running") and row["instance_id"] != self.server.instance_id:
            status = "interrupted"
        return Summary(**{**dict(row), "status": status, "targets": json.loads(row["targets"])})

    def runs(self, user: User, limit: int, offset: int) -> RunPage:
        total, rows = self.repo.runs(user.id, limit, offset)
        return RunPage(total=total, items=[self._summary(row) for row in rows])

    def run(self, user: User, run_id: str) -> Run:
        row = self.repo.run(user.id, run_id)
        if row is None:
            raise OctopError.localized(ErrorCode.NOT_FOUND)
        summary = self._summary(row)
        steps = _STEP_LIST.validate_json(row["steps"])
        if summary.status == "interrupted":
            for step in steps:
                if step.status in ("queued", "running"):
                    step.status = "interrupted" if step.status == "running" else "skipped"
        return Run(
            **summary.model_dump(), workflow_id=row["workflow_id"], input=row["input"], steps=steps
        )

    async def execute(
        self, run_id: str, owner: int, input_text: str, steps: list[RunStep], locale: str
    ) -> None:
        async def record(status: Status) -> None:
            await asyncio.to_thread(
                self.repo.progress,
                run_id,
                status,
                _STEP_LIST.dump_json(steps).decode(),
                sum(s.status == "completed" for s in steps),
            )

        previous = input_text
        for step in steps:
            step.status = "running"
            await record("running")
            try:
                assert self.server.user_manager is not None
                user = self.server.user_manager.get_by_id(owner)
                if user is None or not user_has_permission(user, "task_center"):
                    raise OctopError.localized(ErrorCode.FORBIDDEN)
                prompt = _render_input(step.template, input_text, previous)
                async with asyncio.timeout(1800):
                    previous = await self._execute_step(user, step, prompt)
                step.result = previous
                step.status = "completed"
            except (Exception, asyncio.CancelledError) as exc:
                interrupted = isinstance(exc, asyncio.CancelledError)
                step.status = "interrupted" if interrupted else "failed"
                if isinstance(exc, OctopError):
                    step.error = exc.localized_message(locale)
                elif not interrupted:
                    logger.exception("Task center step failed for run %s", run_id)
                    step.error = OctopError.localized(ErrorCode.INTERNAL_ERROR, locale).message
                for later in steps:
                    if later.status == "queued":
                        later.status = "skipped"
                await record(step.status)
                if interrupted:
                    raise
                return
        await record("completed")

    async def _execute_step(self, user: User, step: Step, prompt: str) -> str:
        if step.kind == "tool":

            def invoke() -> str:
                if not any(
                    user_has_permission(user, key) for key in ("tool_center", "tool_publish")
                ):
                    raise OctopError.localized(ErrorCode.FORBIDDEN)
                row = PublishedTools(self.services).require(step.target_id, user, run=True)
                data = prompt.encode()
                if len(data) > MAX_INPUT_BYTES:
                    raise OctopError.localized(ErrorCode.ATTACHMENT_TOO_LARGE)
                result = run_script(bytes(row["script"]), data, "input.txt")
                if result is None:
                    return ""
                return result if isinstance(result, str) else json.dumps(result, ensure_ascii=False)

            return await asyncio.to_thread(invoke)
        if step.kind == "agent":
            row = await asyncio.to_thread(self.services.agent_repo.get, step.target_id)
            if row is None or not row.enabled or row.user_id != user.id:
                raise OctopError.localized(ErrorCode.NOT_FOUND)
            session = await create_agent_session(self.server, row)
            return await run_session_message(self.server, session, prompt)
        return await self._codex(user, step.target_id, prompt)

    async def _codex(self, user: User, node: str, prompt: str) -> str:
        if not user_has_permission(user, "codex_hub"):
            raise OctopError.localized(ErrorCode.FORBIDDEN)
        hub = CodexHubService(self.services)
        ctx = await asyncio.to_thread(hub.node_context, user, node)
        if ctx.access < NodeAccess.OPERATE:
            raise OctopError.localized(ErrorCode.FORBIDDEN)
        relay = self.server.codex_relay
        thread = (await relay.call(node, "thread/start", {}))["thread"]["id"]
        finished: asyncio.Future[str] = asyncio.get_running_loop().create_future()
        answer = ""

        def event(method: str, params: Any) -> None:
            nonlocal answer
            if method == "item/completed" and params.get("item", {}).get("type") == "agentMessage":
                answer = str(params["item"].get("text") or "")
            if method == "turn/completed" and not finished.done():
                finished.set_result(params.get("turn", {}).get("status"))

        stop = relay.listen(node, thread, event)
        try:
            await relay.call(
                node,
                "turn/start",
                {"threadId": thread, "input": [{"type": "text", "text": prompt}]},
            )
            await asyncio.to_thread(hub.audit_rpc, user, node, "turn/start", thread)
            if await finished != "completed":
                raise OctopError.localized(ErrorCode.TASK_STEP_FAILED)
            return answer
        finally:
            stop()
