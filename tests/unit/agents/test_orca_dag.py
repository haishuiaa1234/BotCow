"""Unit tests for Orca-inspired Task DAG orchestration engine."""

from __future__ import annotations

import asyncio
from types import SimpleNamespace
from typing import Any

import pytest

from octop.infra.agents.teams.orca_dag import (
    OrcaDagExecutor,
    OrcaTaskInput,
    validate_dag,
)
from octop.infra.agents.teams.service import TeamOrchestrationConfig
from octop.infra.codex_hub.dispatcher import BotDispatchResult
from octop.infra.errors import OctopError


class _FakeUserRepo:
    def get(self, user_id: int) -> Any:
        return SimpleNamespace(id=user_id, username="alice", is_admin=False)


class _FakeBotDispatcher:
    def __init__(self) -> None:
        self.calls: list[dict[str, Any]] = []
        self.fail_once_tasks: set[str] = set()
        self.always_fail_tasks: set[str] = set()
        self.active_now = 0
        self.max_concurrency = 0

    async def dispatch(
        self,
        user: Any,
        task: str,
        *,
        node_id: str | None = None,
        allowed_node_ids: Any = None,
        cwd: str | None = None,
        kind: str | None = None,
        platform: str | None = None,
        tags: Any = None,
        isolation: str = "shared",
        approval_policy: str = "never",
        room_thread_id: str | None = None,
        on_progress: Any = None,
    ) -> BotDispatchResult:
        del user, allowed_node_ids, cwd, kind, platform, tags, approval_policy, room_thread_id
        self.active_now += 1
        self.max_concurrency = max(self.max_concurrency, self.active_now)
        self.calls.append({"node_id": node_id, "task": task, "isolation": isolation})
        if callable(on_progress):
            res = on_progress(
                {
                    "phase": "progress",
                    "node_id": node_id or "bot-1",
                    "node_name": "Bot 1",
                    "kind": "codex",
                    "summary": "exec: git status",
                }
            )
            if res is not None:
                await res
        await asyncio.sleep(0.01)
        self.active_now -= 1

        for key in list(self.fail_once_tasks):
            if f"[{key}]" in task:
                self.fail_once_tasks.remove(key)
                return BotDispatchResult(
                    node_id=node_id or "bot-1",
                    node_name="Bot 1",
                    thread_id="thr-1",
                    status="failed",
                    text="",
                    error="transient error",
                    elapsed_ms=15,
                )

        for key in self.always_fail_tasks:
            if f"[{key}]" in task:
                return BotDispatchResult(
                    node_id=node_id or "bot-1",
                    node_name="Bot 1",
                    thread_id="thr-1",
                    status="failed",
                    text="",
                    error="persistent build error",
                    elapsed_ms=20,
                )

        return BotDispatchResult(
            node_id=node_id or "bot-1",
            node_name="Bot 1",
            thread_id="thr-1",
            status="completed",
            text=f"done:{node_id or 'auto'}",
            worktree_branch="octop/task-abc" if isolation == "worktree" else None,
            worktree_path="/repo/.octop-worktrees/task-abc" if isolation == "worktree" else None,
            changed_files=("src/app.py",) if isolation == "worktree" else (),
            elapsed_ms=25,
        )


def test_validate_dag_rejects_cycles_and_unknown_deps() -> None:
    with pytest.raises(OctopError, match="cycle"):
        validate_dag(
            [
                OrcaTaskInput(id="a", title="A", task="do a", depends_on=["b"]),
                OrcaTaskInput(id="b", title="B", task="do b", depends_on=["a"]),
            ]
        )

    with pytest.raises(OctopError, match="unknown task"):
        validate_dag(
            [
                OrcaTaskInput(id="a", title="A", task="do a", depends_on=["missing"]),
            ]
        )

    order = validate_dag(
        [
            OrcaTaskInput(id="merge", title="Merge", task="m", depends_on=["fe", "be"]),
            OrcaTaskInput(id="fe", title="FE", task="f"),
            OrcaTaskInput(id="be", title="BE", task="b"),
        ]
    )
    assert order.index("fe") < order.index("merge")
    assert order.index("be") < order.index("merge")


@pytest.mark.asyncio
async def test_orca_dag_runs_independent_tasks_in_parallel_and_passes_upstream() -> None:
    bots = _FakeBotDispatcher()
    agent_prompts: list[str] = []
    snapshots: list[dict[str, Any]] = []

    async def _agent_dispatch(user_id: int, team_id: str, agent_id: str, prompt: str) -> str:
        del user_id, team_id, agent_id
        agent_prompts.append(prompt)
        return "reviewed & approved"

    executor = OrcaDagExecutor(
        bot_dispatcher=bots,  # type: ignore[arg-type]
        user_repo=_FakeUserRepo(),  # type: ignore[arg-type]
        agent_dispatch=_agent_dispatch,
        progress_listener=lambda snap: snapshots.append(snap),
        worker_info_resolver=lambda ttype, tid: (
            ("Frontend Bot", "张三", "claude")
            if tid == "bot-fe"
            else ("Backend Bot", "李四", "codex")
            if tid == "bot-be"
            else ("QA 专家", "王五", None)
        ),
    )

    run = await executor.create_and_run(
        team_id="team-1",
        user_id=1,
        room_thread_id="room-1",
        goal="Build feature X",
        specs=[
            OrcaTaskInput(
                id="fe",
                title="Frontend",
                task="build UI",
                target_type="bot",
                target_id="bot-fe",
                isolation="worktree",
            ),
            OrcaTaskInput(
                id="be",
                title="Backend",
                task="build API",
                target_type="bot",
                target_id="bot-be",
                isolation="worktree",
            ),
            OrcaTaskInput(
                id="qa",
                title="Review",
                task="review both branches",
                target_type="agent",
                target_id="expert-qa",
                depends_on=["fe", "be"],
            ),
        ],
        allowed_bot_ids=["bot-fe", "bot-be"],
        allowed_agent_ids=["expert-qa"],
    )

    assert run.status == "completed"
    assert bots.max_concurrency == 2
    assert run.tasks["fe"].status == "completed"
    assert run.tasks["be"].status == "completed"
    assert run.tasks["qa"].status == "completed"
    assert run.tasks["fe"].worktree_branch == "octop/task-abc"
    assert run.tasks["fe"].responsible_name == "张三"
    assert run.tasks["be"].responsible_name == "李四"
    assert run.tasks["qa"].responsible_name == "王五"
    assert snapshots[-1]["tasks"][0]["responsible_name"] == "张三"
    # Downstream expert received upstream outputs and worktree branch metadata
    assert len(agent_prompts) == 1
    assert "octop/task-abc" in agent_prompts[0]
    assert "done:bot-fe" in agent_prompts[0]
    assert "done:bot-be" in agent_prompts[0]
    assert snapshots[-1]["status"] == "completed"


@pytest.mark.asyncio
async def test_orca_dag_circuit_breaker_blocks_downstream_and_supports_single_step_retry() -> None:
    bots = _FakeBotDispatcher()
    bots.always_fail_tasks.add("t2")

    executor = OrcaDagExecutor(
        bot_dispatcher=bots,  # type: ignore[arg-type]
        user_repo=_FakeUserRepo(),  # type: ignore[arg-type]
    )

    run = await executor.create_and_run(
        team_id="team-1",
        user_id=1,
        room_thread_id="room-1",
        goal="Pipeline",
        specs=[
            OrcaTaskInput(id="t1", title="Init", task="init", target_type="bot", target_id="bot-1"),
            OrcaTaskInput(
                id="t2",
                title="Build",
                task="build",
                target_type="bot",
                target_id="bot-1",
                depends_on=["t1"],
                max_retries=1,
            ),
            OrcaTaskInput(
                id="t3",
                title="Deploy",
                task="deploy",
                target_type="bot",
                target_id="bot-1",
                depends_on=["t2"],
            ),
        ],
        allowed_bot_ids=["bot-1"],
        allowed_agent_ids=[],
    )

    assert run.status == "partial"
    assert run.tasks["t1"].status == "completed"
    assert run.tasks["t2"].status == "circuit_broken"
    assert run.tasks["t2"].attempts == 2
    assert run.tasks["t3"].status == "blocked"
    calls_before_retry = len(bots.calls)

    # Fix t2 and run single-step retry — t1 must NOT be re-executed, t2 & t3 complete!
    bots.always_fail_tasks.clear()
    resumed = await executor.retry_task(run.run_id, "t2")
    assert resumed.status == "completed"
    assert resumed.tasks["t1"].attempts == 1
    assert resumed.tasks["t2"].status == "completed"
    assert resumed.tasks["t3"].status == "completed"
    # Only t2 and t3 were invoked on retry
    assert len(bots.calls) == calls_before_retry + 2


def test_team_orchestration_config_round_trip() -> None:
    cfg = TeamOrchestrationConfig.from_manifest(
        {"mode": "orca_dag", "max_retries": 3, "default_worktree": False, "require_approval": True}
    )
    assert cfg.mode == "orca_dag"
    assert cfg.max_retries == 3
    assert cfg.default_worktree is False
    assert cfg.require_approval is True
    assert cfg.to_manifest() == {
        "mode": "orca_dag",
        "max_retries": 3,
        "default_worktree": False,
        "require_approval": True,
    }
    # Unknown mode falls back safely to conversational
    assert TeamOrchestrationConfig.from_manifest({"mode": "unknown"}).mode == "conversational"
