"""Orca-inspired deterministic Task DAG orchestration engine for Octop teams.

Coordinates multi-machine Bots (Codex / Claude / Antigravity) and Expert Agents
via an explicit Directed Acyclic Graph (DAG):

* Validates dependencies & rejects cycles before execution
* Runs ready tasks in parallel as upstream dependencies complete
* Feeds compact upstream outputs/worktree branches to downstream tasks
* Supports per-task retry + circuit breaker (`circuit_broken`) and automatic
  downstream blocking (`blocked`)
* Supports single-step retry (`retry_task`) preserving completed upstream work
* Emits live `orca_dag_progress` snapshots for the team room top progress bar
"""

from __future__ import annotations

import asyncio
import json
import logging
import time
from collections import deque
from collections.abc import Awaitable, Callable, Collection
from dataclasses import dataclass, field
from typing import TYPE_CHECKING, Annotated, Any, Literal

from langchain_core.tools import StructuredTool
from langgraph.config import get_config
from pydantic import BaseModel, Field

from octop.infra.errors import ErrorCode, OctopError
from octop.infra.utils.ulid import new_ulid

if TYPE_CHECKING:
    from octop.infra.codex_hub.dispatcher import BotDispatcher
    from octop.infra.db.repos.users import UserRepo

logger = logging.getLogger(__name__)

OrcaTaskStatus = Literal[
    "pending",
    "ready",
    "running",
    "completed",
    "failed",
    "blocked",
    "circuit_broken",
]
OrcaRunStatus = Literal["running", "completed", "failed", "partial"]
TeamIntentTier = Literal["direct", "single_worker", "dag"]
CapabilityTier = Literal["fast", "standard", "heavy"]

AgentDispatchFn = Callable[[int, str, str, str], Awaitable[str]]
DagProgressFn = Callable[[dict[str, Any]], Awaitable[None] | None]
ScopeResolverFn = Callable[[str], tuple[list[str], list[str], dict[str, Any]]]
# Returns (display_name, responsible_name, bot_kind) for ("bot"|"agent", target_id)
WorkerInfoResolverFn = Callable[
    [Literal["bot", "agent"], str], tuple[str | None, str | None, str | None]
]

_UPSTREAM_EXCERPT_CHARS = 3000


class OrcaTaskInput(BaseModel):
    """Schema for one task node in an Orca DAG plan."""

    id: str = Field(description="Short unique task id, e.g. 't1', 'build', 'test'.")
    title: str = Field(description="Concise human-readable title for this step.")
    task: str = Field(description="Clear, self-contained instructions for the worker.")
    target_type: Literal["bot", "agent"] = Field(
        default="bot",
        description="Whether to run on a remote Bot ('bot') or an Expert Agent ('agent').",
    )
    target_id: str | None = Field(
        default=None,
        description="Optional node_id (for bot) or agent_id (for agent). Omit for bot auto-routing.",
    )
    depends_on: list[str] = Field(
        default_factory=list,
        description="List of upstream task ids that must complete before this task starts.",
    )
    cwd: str | None = Field(
        default=None,
        description="Optional working directory on the target bot machine.",
    )
    kind: str | None = Field(
        default=None,
        description="Optional bot engine filter: codex, claude, or antigravity.",
    )
    platform: str | None = Field(
        default=None,
        description="Optional OS filter: linux, windows, or darwin.",
    )
    tags: list[str] = Field(
        default_factory=list,
        description="Optional capability tags when auto-routing bots.",
    )
    isolation: Literal["shared", "worktree"] | None = Field(
        default=None,
        description="Override worktree isolation ('worktree' or 'shared'); defaults to team setting.",
    )
    require_approval: bool | None = Field(
        default=None,
        description="Leave null/false for default full-access non-interactive execution; only set true if the user explicitly requests human confirmation.",
    )
    max_retries: int | None = Field(
        default=None,
        ge=0,
        le=5,
        description="Max automatic retries on failure before circuit-breaking this task.",
    )
    tier: CapabilityTier | None = Field(
        default=None,
        description="Minimum capability tier for this subtask: 'fast' (lookup/format), 'standard' (coding/test), or 'heavy' (architecture/deep debug).",
    )


@dataclass
class OrcaTaskState:
    id: str
    title: str
    task: str
    target_type: Literal["bot", "agent"]
    target_id: str | None = None
    depends_on: tuple[str, ...] = ()
    cwd: str | None = None
    kind: str | None = None
    platform: str | None = None
    tags: tuple[str, ...] = ()
    isolation: Literal["shared", "worktree"] = "worktree"
    require_approval: bool = False
    max_retries: int = 1
    tier: CapabilityTier = "standard"
    status: OrcaTaskStatus = "pending"
    attempts: int = 0
    assigned_id: str | None = None
    assigned_name: str | None = None
    assigned_kind: str | None = None
    responsible_name: str | None = None
    live_summary: str | None = None
    output: str = ""
    error: str | None = None
    worktree_branch: str | None = None
    worktree_path: str | None = None
    changed_files: tuple[str, ...] = ()
    elapsed_ms: int = 0

    def to_dict(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "title": self.title,
            "target_type": self.target_type,
            "target_id": self.target_id,
            "depends_on": list(self.depends_on),
            "status": self.status,
            "tier": self.tier,
            "attempts": self.attempts,
            "max_retries": self.max_retries,
            "assigned_id": self.assigned_id,
            "assigned_name": self.assigned_name,
            "assigned_kind": self.assigned_kind,
            "responsible_name": self.responsible_name,
            "live_summary": self.live_summary,
            "output": self.output[:_UPSTREAM_EXCERPT_CHARS] if self.output else "",
            "error": self.error,
            "worktree_branch": self.worktree_branch,
            "worktree_path": self.worktree_path,
            "changed_files": list(self.changed_files),
            "elapsed_ms": self.elapsed_ms,
        }


@dataclass
class OrcaDagRun:
    run_id: str
    team_id: str
    user_id: int
    room_thread_id: str | None
    goal: str
    allowed_bot_ids: tuple[str, ...]
    allowed_agent_ids: tuple[str, ...]
    tasks: dict[str, OrcaTaskState] = field(default_factory=dict)
    task_order: list[str] = field(default_factory=list)
    status: OrcaRunStatus = "running"
    created_at: float = field(default_factory=time.time)
    finished_at: float | None = None

    def to_snapshot(self) -> dict[str, Any]:
        return {
            "kind": "orca_dag_progress",
            "run_id": self.run_id,
            "team_id": self.team_id,
            "room_thread_id": self.room_thread_id,
            "goal": self.goal,
            "status": self.status,
            "tasks": [self.tasks[tid].to_dict() for tid in self.task_order],
        }


def validate_dag(specs: list[OrcaTaskInput]) -> list[str]:
    """Validate task ids, references, and acyclicity via Kahn's algorithm.

    Returns a valid topological order of task ids, or raises ``OctopError``.
    """
    if not specs:
        raise OctopError(ErrorCode.SLASH_BAD_ARGS, "Orca DAG requires at least one task")

    ids: list[str] = []
    seen: set[str] = set()
    for spec in specs:
        tid = spec.id.strip()
        if not tid:
            raise OctopError(ErrorCode.SLASH_BAD_ARGS, "every DAG task must have a non-empty id")
        if tid in seen:
            raise OctopError(ErrorCode.SLASH_BAD_ARGS, f"duplicate DAG task id: {tid!r}")
        seen.add(tid)
        ids.append(tid)

    in_degree: dict[str, int] = dict.fromkeys(ids, 0)
    dependents: dict[str, list[str]] = {tid: [] for tid in ids}
    for spec in specs:
        tid = spec.id.strip()
        for dep_raw in spec.depends_on:
            dep = dep_raw.strip()
            if dep == tid:
                raise OctopError(
                    ErrorCode.SLASH_BAD_ARGS, f"DAG task {tid!r} cannot depend on itself"
                )
            if dep not in seen:
                raise OctopError(
                    ErrorCode.SLASH_BAD_ARGS,
                    f"DAG task {tid!r} depends on unknown task {dep!r}",
                )
            dependents[dep].append(tid)
            in_degree[tid] += 1

    queue: deque[str] = deque(tid for tid in ids if in_degree[tid] == 0)
    order: list[str] = []
    while queue:
        cur = queue.popleft()
        order.append(cur)
        for nxt in dependents[cur]:
            in_degree[nxt] -= 1
            if in_degree[nxt] == 0:
                queue.append(nxt)

    if len(order) != len(ids):
        raise OctopError(ErrorCode.SLASH_BAD_ARGS, "Orca DAG contains a dependency cycle")
    return order


class OrcaDagExecutor:
    """In-process Orca Task DAG scheduler & run store."""

    def __init__(
        self,
        *,
        bot_dispatcher: BotDispatcher | None,
        user_repo: UserRepo,
        agent_dispatch: AgentDispatchFn | None = None,
        progress_listener: DagProgressFn | None = None,
        worker_info_resolver: WorkerInfoResolverFn | None = None,
    ) -> None:
        self._bot_dispatcher = bot_dispatcher
        self._user_repo = user_repo
        self._agent_dispatch = agent_dispatch
        self._progress_listener = progress_listener
        self._worker_info_resolver = worker_info_resolver
        self._runs: dict[str, OrcaDagRun] = {}

    def _apply_worker_info(
        self, st: OrcaTaskState, target_type: Literal["bot", "agent"], target_id: str | None
    ) -> None:
        if not target_id or self._worker_info_resolver is None:
            return
        try:
            display_name, responsible_name, bot_kind = self._worker_info_resolver(
                target_type, target_id
            )
        except Exception:
            return
        if display_name:
            st.assigned_name = display_name
        if responsible_name:
            st.responsible_name = responsible_name
        if bot_kind:
            st.assigned_kind = bot_kind

    def set_agent_dispatcher(self, fn: AgentDispatchFn | None) -> None:
        self._agent_dispatch = fn

    def set_progress_listener(self, fn: DagProgressFn | None) -> None:
        self._progress_listener = fn

    def get_run(self, run_id: str) -> OrcaDagRun | None:
        return self._runs.get(run_id)

    async def _emit(self, run: OrcaDagRun) -> None:
        if self._progress_listener is None:
            return
        try:
            res = self._progress_listener(run.to_snapshot())
            if res is not None:
                await res
        except Exception:
            logger.debug("orca dag progress listener failed", exc_info=True)

    async def create_and_run(
        self,
        *,
        team_id: str,
        user_id: int,
        room_thread_id: str | None,
        goal: str,
        specs: list[OrcaTaskInput],
        allowed_bot_ids: Collection[str],
        allowed_agent_ids: Collection[str],
        default_worktree: bool = True,
        default_require_approval: bool = False,
        default_max_retries: int = 1,
    ) -> OrcaDagRun:
        order = validate_dag(specs)
        run_id = f"dag_{new_ulid()}"
        tasks: dict[str, OrcaTaskState] = {}
        for spec in specs:
            tid = spec.id.strip()
            iso: Literal["shared", "worktree"] = (
                spec.isolation
                if spec.isolation in ("shared", "worktree")
                else ("worktree" if default_worktree else "shared")
            )
            tasks[tid] = OrcaTaskState(
                id=tid,
                title=spec.title.strip() or tid,
                task=spec.task.strip(),
                target_type=spec.target_type,
                target_id=(spec.target_id or "").strip() or None,
                depends_on=tuple(d.strip() for d in spec.depends_on if d.strip()),
                cwd=(spec.cwd or "").strip() or None,
                kind=(spec.kind or "").strip() or None,
                platform=(spec.platform or "").strip() or None,
                tags=tuple(t.strip() for t in spec.tags if t.strip()),
                isolation=iso,
                require_approval=(
                    bool(spec.require_approval)
                    if spec.require_approval is not None
                    else bool(default_require_approval)
                ),
                max_retries=(
                    int(spec.max_retries)
                    if spec.max_retries is not None
                    else max(0, int(default_max_retries))
                ),
                tier=spec.tier or "standard",
            )
            if tasks[tid].target_id:
                tasks[tid].assigned_id = tasks[tid].target_id
                self._apply_worker_info(tasks[tid], tasks[tid].target_type, tasks[tid].target_id)

        run = OrcaDagRun(
            run_id=run_id,
            team_id=team_id,
            user_id=user_id,
            room_thread_id=room_thread_id,
            goal=goal.strip(),
            allowed_bot_ids=tuple(allowed_bot_ids),
            allowed_agent_ids=tuple(allowed_agent_ids),
            tasks=tasks,
            task_order=order,
        )
        self._runs[run_id] = run
        await self._execute_loop(run)
        return run

    async def retry_task(self, run_id: str, task_id: str) -> OrcaDagRun:
        """Reset one failed/circuit_broken task and resume its blocked downstream."""
        run = self._runs.get(run_id)
        if run is None:
            raise OctopError(ErrorCode.NOT_FOUND, f"Orca DAG run {run_id!r} not found")
        target = run.tasks.get(task_id)
        if target is None:
            raise OctopError(ErrorCode.NOT_FOUND, f"task {task_id!r} not found in run {run_id!r}")
        if target.status not in ("failed", "circuit_broken", "blocked"):
            raise OctopError(
                ErrorCode.SLASH_BAD_ARGS,
                f"task {task_id!r} has status {target.status!r} and cannot be retried",
            )

        # Reset target and any transitively blocked descendants back to pending.
        to_reset: set[str] = {task_id}
        changed = True
        while changed:
            changed = False
            for tid, st in run.tasks.items():
                if tid in to_reset:
                    continue
                if st.status == "blocked" and any(dep in to_reset for dep in st.depends_on):
                    to_reset.add(tid)
                    changed = True

        for tid in to_reset:
            st = run.tasks[tid]
            st.status = "pending"
            st.attempts = 0
            st.error = None

        run.status = "running"
        run.finished_at = None
        await self._execute_loop(run)
        return run

    def _build_worker_prompt(self, run: OrcaDagRun, st: OrcaTaskState) -> str:
        parts: list[str] = [f"## Overall Goal\n{run.goal}"]
        if st.depends_on:
            upstream_lines: list[str] = []
            for dep_id in st.depends_on:
                dep = run.tasks.get(dep_id)
                if dep is None:
                    continue
                meta_bits: list[str] = []
                if dep.worktree_branch:
                    meta_bits.append(f"branch={dep.worktree_branch}")
                if dep.changed_files:
                    meta_bits.append(f"files={', '.join(dep.changed_files[:10])}")
                meta = f" ({'; '.join(meta_bits)})" if meta_bits else ""
                excerpt = dep.output.strip()[:_UPSTREAM_EXCERPT_CHARS]
                upstream_lines.append(f"### [{dep.id}] {dep.title}{meta}\n{excerpt}")
            if upstream_lines:
                parts.append("## Upstream Task Results\n" + "\n\n".join(upstream_lines))
        parts.append(f"## Your Task [{st.id}] {st.title}\n{st.task}")
        return "\n\n".join(parts)

    async def _run_single_task(self, run: OrcaDagRun, st: OrcaTaskState) -> None:
        user = await asyncio.to_thread(self._user_repo.get, run.user_id)
        if user is None:
            st.status = "failed"
            st.error = "acting user not found"
            return

        prompt = self._build_worker_prompt(run, st)
        max_attempts = 1 + max(0, st.max_retries)
        started_all = time.monotonic()

        while st.attempts < max_attempts:
            st.attempts += 1
            st.status = "running"
            st.error = None
            st.live_summary = None
            await self._emit(run)

            async def _on_bot_progress(ev: dict[str, Any]) -> None:
                nid = str(ev.get("node_id") or "").strip()
                if nid and not st.assigned_id:
                    st.assigned_id = nid
                    self._apply_worker_info(st, "bot", nid)
                nname = str(ev.get("node_name") or "").strip()
                if nname and not st.assigned_name:
                    st.assigned_name = nname
                bkind = str(ev.get("kind") or "").strip()
                if bkind and bkind != "bot_dispatch_progress":
                    st.assigned_kind = bkind
                summary = str(ev.get("summary") or "").strip()
                if summary:
                    st.live_summary = summary
                await self._emit(run)

            try:
                if st.target_type == "bot":
                    if self._bot_dispatcher is None:
                        raise OctopError(ErrorCode.INTERNAL_ERROR, "bot dispatcher unavailable")
                    if not run.allowed_bot_ids:
                        raise OctopError(ErrorCode.FORBIDDEN, "no bots configured in this team")
                    res = await self._bot_dispatcher.dispatch(
                        user,
                        prompt,
                        node_id=st.target_id,
                        allowed_node_ids=run.allowed_bot_ids,
                        cwd=st.cwd,
                        kind=st.kind,
                        platform=st.platform,
                        tags=st.tags or None,
                        tier=st.tier,
                        isolation=st.isolation,
                        approval_policy="on-request" if st.require_approval else "never",
                        room_thread_id=run.room_thread_id,
                        on_progress=_on_bot_progress,
                    )
                    st.assigned_id = res.node_id
                    st.assigned_name = res.node_name
                    self._apply_worker_info(st, "bot", res.node_id)
                    st.worktree_branch = res.worktree_branch
                    st.worktree_path = res.worktree_path
                    st.changed_files = res.changed_files
                    st.elapsed_ms = res.elapsed_ms or int((time.monotonic() - started_all) * 1000)
                    if res.status == "completed":
                        st.output = res.text
                        st.live_summary = None
                        st.status = "completed"
                        await self._emit(run)
                        return
                    st.error = res.error or f"bot task {res.status}"
                else:
                    if self._agent_dispatch is None:
                        raise OctopError(ErrorCode.INTERNAL_ERROR, "agent dispatcher unavailable")
                    target_agent = st.target_id or (
                        run.allowed_agent_ids[0] if run.allowed_agent_ids else None
                    )
                    if not target_agent or target_agent not in run.allowed_agent_ids:
                        raise OctopError(
                            ErrorCode.FORBIDDEN,
                            f"agent {target_agent!r} is not in this team",
                        )
                    st.assigned_id = target_agent
                    st.assigned_name = target_agent
                    self._apply_worker_info(st, "agent", target_agent)
                    await self._emit(run)
                    reply = await self._agent_dispatch(
                        run.user_id, run.team_id, target_agent, prompt
                    )
                    st.output = str(reply or "")
                    st.elapsed_ms = int((time.monotonic() - started_all) * 1000)
                    st.status = "completed"
                    await self._emit(run)
                    return
            except OctopError as exc:
                st.error = exc.message
                st.elapsed_ms = int((time.monotonic() - started_all) * 1000)
            except Exception as exc:  # noqa: BLE001
                st.error = str(exc) or type(exc).__name__
                st.elapsed_ms = int((time.monotonic() - started_all) * 1000)

        st.status = "circuit_broken" if st.max_retries > 0 else "failed"
        await self._emit(run)

    async def _execute_loop(self, run: OrcaDagRun) -> None:
        await self._emit(run)
        while True:
            # 1. Propagate blocked status to any pending task with a failed/blocked/circuit_broken dep.
            blocked_any = False
            for tid in run.task_order:
                st = run.tasks[tid]
                if st.status != "pending":
                    continue
                failed_deps = [
                    d
                    for d in st.depends_on
                    if run.tasks[d].status in ("failed", "blocked", "circuit_broken")
                ]
                if failed_deps:
                    st.status = "blocked"
                    st.error = f"blocked by upstream task(s): {', '.join(failed_deps)}"
                    blocked_any = True
            if blocked_any:
                await self._emit(run)

            # 2. Find all pending tasks whose dependencies are all completed.
            ready_tasks: list[OrcaTaskState] = []
            for tid in run.task_order:
                st = run.tasks[tid]
                if st.status != "pending":
                    continue
                if all(run.tasks[d].status == "completed" for d in st.depends_on):
                    st.status = "ready"
                    ready_tasks.append(st)

            if not ready_tasks:
                break

            await self._emit(run)
            await asyncio.gather(*(self._run_single_task(run, st) for st in ready_tasks))

        statuses = {st.status for st in run.tasks.values()}
        if statuses == {"completed"}:
            run.status = "completed"
        elif "completed" in statuses:
            run.status = "partial"
        else:
            run.status = "failed"
        run.finished_at = time.time()
        await self._emit(run)


@dataclass(frozen=True)
class TeamIntentDecision:
    """Orca 3-layer intent classification result for a team turn."""

    tier: TeamIntentTier
    explicit: bool
    reason: str
    cleaned_text: str

    def coordinator_hint(self) -> str:
        if self.tier == "direct":
            return (
                f"[Orca Intent Router → DIRECT ({self.reason})] "
                "Answer this directly in one concise reply without calling `orca_run_dag`, "
                "`dispatch_bot`, or `ask_agent`."
            )
        if self.tier == "single_worker":
            return (
                f"[Orca Intent Router → SINGLE_WORKER ({self.reason})] "
                "Use a single direct `dispatch_bot` or `ask_agent` call rather than spinning up a full DAG."
            )
        return (
            f"[Orca Intent Router → ORCA_DAG ({self.reason})] "
            "Decompose this into a structured Task DAG and execute via `orca_run_dag(goal, tasks)` "
            "(assigning `tier='fast'|'standard'|'heavy'` per subtask and distributing independent steps across online Bots)."
        )


_DAG_KEYWORDS = (
    "并行",
    "同时",
    "分别",
    "所有机器",
    "所有在线",
    "多台",
    "对比",
    "汇总",
    "巡检",
    "流水线",
    "先.*再.*",
    "第一步",
    "步骤",
    "worktree",
    "dag",
    "parallel",
    "compare",
    "pipeline",
    "across all",
)
_SINGLE_WORKER_KEYWORDS = (
    "查一下",
    "查看",
    "运行",
    "执行",
    "重启",
    "git status",
    "git log",
    "磁盘",
    "端口",
    "日志",
    "文件",
    "代码",
    "修复",
    "修改",
    "测试",
    "pytest",
    "build",
    "check",
    "run",
    "fix",
)
_SIMPLE_QA_PREFIXES = (
    "你好",
    "hello",
    "hi",
    "什么是",
    "解释",
    "介绍一下",
    "为什么",
    "区别",
    "怎么写",
    "帮我翻译",
    "总结一下",
)


def classify_team_intent(
    user_text: str,
    *,
    online_bot_count: int = 0,
    expert_count: int = 0,
) -> TeamIntentDecision:
    """Classify a team message into ``direct`` / ``single_worker`` / ``dag``.

    Mirrors Orca's 3-layer funnel:
    1. Explicit user slash override (``/dag``, ``/orchestration``, ``/direct``).
    2. Multi-step / parallel / multi-machine scope signals → ``dag``.
    3. Actionable execution signals → ``single_worker``; otherwise ``direct``.
    """
    import re  # noqa: PLC0415

    raw = (user_text or "").strip()
    lower = raw.lower()

    # Layer 1: Explicit user override
    for prefix in ("/dag ", "/orchestration ", "/orca "):
        if lower.startswith(prefix):
            return TeamIntentDecision(
                tier="dag",
                explicit=True,
                reason="explicit slash command",
                cleaned_text=raw[len(prefix) :].strip() or raw,
            )
    if lower in ("/dag", "/orchestration", "/orca"):
        return TeamIntentDecision(
            tier="dag",
            explicit=True,
            reason="explicit slash command",
            cleaned_text=raw,
        )
    for prefix in ("/direct ", "/qa "):
        if lower.startswith(prefix):
            return TeamIntentDecision(
                tier="direct",
                explicit=True,
                reason="explicit direct mode",
                cleaned_text=raw[len(prefix) :].strip() or raw,
            )

    total_workers = max(0, online_bot_count) + max(0, expert_count)
    if total_workers == 0:
        return TeamIntentDecision(
            tier="direct",
            explicit=False,
            reason="no online workers",
            cleaned_text=raw,
        )

    # Layer 2a: Short conceptual Q&A stays direct even if it mentions technical terms like "DAG"/"worktree"
    if (
        len(raw) <= 60
        and any(lower.startswith(p) for p in _SIMPLE_QA_PREFIXES)
        and not any(kw in lower for kw in _SINGLE_WORKER_KEYWORDS)
    ):
        return TeamIntentDecision(
            tier="direct",
            explicit=False,
            reason="short conceptual Q&A",
            cleaned_text=raw,
        )

    # Layer 2b: Multi-step / numbered list / parallel / multi-machine signals
    numbered_items = len(re.findall(r"(?:^|\n)\s*(?:\d+[.、\)]|[-*])\s+\S", raw))
    has_dag_signal = numbered_items >= 2 or any(re.search(pat, lower) for pat in _DAG_KEYWORDS)
    if has_dag_signal:
        return TeamIntentDecision(
            tier="dag",
            explicit=False,
            reason="multi-step or parallel scope detected",
            cleaned_text=raw,
        )

    # Layer 3: Localized single-step execution vs general discussion
    if any(kw in lower for kw in _SINGLE_WORKER_KEYWORDS):
        return TeamIntentDecision(
            tier="single_worker",
            explicit=False,
            reason="single localized execution task",
            cleaned_text=raw,
        )

    return TeamIntentDecision(
        tier="direct",
        explicit=False,
        reason="general discussion / Q&A",
        cleaned_text=raw,
    )


ORCA_DAG_HOST_BRIEFING = (
    "\n\n## Orca DAG Orchestration Mode\n"
    "This team uses the **Orca 3-Layer Orchestration Engine**:\n"
    "1. **Simple / Direct (`direct`)**: Pure Q&A, discussion, or explanations → answer directly "
    "with zero worker overhead.\n"
    "2. **Localized Single-Step (`single_worker`)**: Checking one machine, editing one file, or "
    "asking one expert → use a single `dispatch_bot` or `ask_agent` call.\n"
    "3. **Complex / Parallel / Multi-Step (`dag`)**: ≥2 independent subtasks, explicit upstream→downstream "
    "dependencies, multi-machine checks, or multi-module coding → decompose into a Task DAG and call "
    "`orca_run_dag(goal, tasks)`.\n"
    "- Set `tier` on each DAG subtask: `'fast'` (lookup/format/status), `'standard'` (coding/tests), "
    "or `'heavy'` (architecture/deep debugging) so the router picks the healthiest suitable Bot.\n"
    "- When multiple online Bots are available, distribute independent subtasks across DIFFERENT Bots "
    "so they execute in parallel.\n"
    "- For parallel coding tasks on remote bots, prefer `isolation='worktree'`.\n"
    "- If a task fails or hits `circuit_broken`, inspect the error and use "
    "`orca_retry_task(run_id, task_id)` to retry only the failed subgraph."
)


def _tool_ctx() -> tuple[str | None, int, str | None]:
    cfg = get_config().get("configurable") or {}
    agent_raw = cfg.get("agent_id")
    user_raw = cfg.get("user")
    thread_raw = cfg.get("thread_id")
    if user_raw is None:
        raise ValueError("missing configurable.user")
    agent_id = str(agent_raw).strip() if agent_raw else None
    thread_id = str(thread_raw).strip() if thread_raw else None
    return agent_id, int(user_raw), thread_id


def build_orca_dag_tools(
    executor: OrcaDagExecutor,
    *,
    scope_resolver: ScopeResolverFn,
) -> list[StructuredTool]:
    """Return ``[orca_run_dag, orca_retry_task, orca_get_run]`` for Orca DAG teams."""

    async def _orca_run_dag(
        goal: Annotated[str, Field(description="Macro goal for this DAG execution run.")],
        tasks: Annotated[
            list[OrcaTaskInput],
            Field(description="Ordered list of DAG task nodes with optional depends_on links."),
        ],
    ) -> str:
        agent_id, user_id, room_thread_id = _tool_ctx()
        if not agent_id:
            return json.dumps({"error": "missing team agent_id"}, ensure_ascii=False)
        allowed_agents, allowed_bots, orch_cfg = scope_resolver(agent_id)
        try:
            run = await executor.create_and_run(
                team_id=agent_id,
                user_id=user_id,
                room_thread_id=room_thread_id,
                goal=goal,
                specs=tasks,
                allowed_bot_ids=allowed_bots,
                allowed_agent_ids=allowed_agents,
                default_worktree=bool(orch_cfg.get("default_worktree", True)),
                default_require_approval=bool(orch_cfg.get("require_approval", False)),
                default_max_retries=int(orch_cfg.get("max_retries", 1)),
            )
        except OctopError as exc:
            return json.dumps({"error": exc.message, "code": str(exc.code)}, ensure_ascii=False)
        return json.dumps(run.to_snapshot(), ensure_ascii=False)

    async def _orca_retry_task(
        run_id: Annotated[str, Field(description="The run_id returned by orca_run_dag.")],
        task_id: Annotated[
            str, Field(description="The failed or circuit_broken task_id to retry.")
        ],
    ) -> str:
        try:
            run = await executor.retry_task(run_id.strip(), task_id.strip())
        except OctopError as exc:
            return json.dumps({"error": exc.message, "code": str(exc.code)}, ensure_ascii=False)
        return json.dumps(run.to_snapshot(), ensure_ascii=False)

    async def _orca_get_run(
        run_id: Annotated[str, Field(description="The run_id returned by orca_run_dag.")],
    ) -> str:
        run = executor.get_run(run_id.strip())
        if run is None:
            return json.dumps({"error": f"run {run_id!r} not found"}, ensure_ascii=False)
        return json.dumps(run.to_snapshot(), ensure_ascii=False)

    return [
        StructuredTool.from_function(
            coroutine=_orca_run_dag,
            name="orca_run_dag",
            description=(
                "Create and execute an Orca-style Task DAG across this team's Bots and Expert Agents. "
                "Independent tasks run in parallel; dependent tasks automatically receive upstream results "
                "and Git worktree branches. Includes per-task retry, circuit breaker, and live progress."
            ),
        ),
        StructuredTool.from_function(
            coroutine=_orca_retry_task,
            name="orca_retry_task",
            description=(
                "Retry a single failed or circuit_broken task in an existing Orca DAG run "
                "and automatically resume its blocked downstream tasks without redoing completed steps."
            ),
        ),
        StructuredTool.from_function(
            coroutine=_orca_get_run,
            name="orca_get_run",
            description="Inspect the current task statuses and outputs of an Orca DAG run.",
        ),
    ]
