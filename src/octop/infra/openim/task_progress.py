"""Live, group-visible milestones for collaboration mentions.

Only execution phases and step counts are public. Prompts from the source
thread, tool arguments, plan text and command output stay on the executor.
"""

from __future__ import annotations

from contextvars import ContextVar
from dataclasses import dataclass
from typing import Any, Literal

from pydantic import BaseModel, Field


class AnswerQuote(BaseModel):
    origin: Literal["thread", "group"]
    answer_id: str = Field(min_length=1, max_length=256)
    parent_task_id: str | None = Field(default=None, min_length=1, max_length=128)
    quote: str = Field(min_length=1, max_length=8000)


@dataclass
class MentionProgress:
    stage: str = "queued"
    execution: dict[str, str] | None = None
    steps_done: int = 0
    steps_total: int = 0

    def agent_event(self, kind: object) -> None:
        if kind in ("tool_call_chunk", "tool_start", "tool_call"):
            self.stage = "tool"
        elif kind in ("delta", "token"):
            self.stage = "writing"

    def codex_event(self, method: str, params: dict[str, Any]) -> None:
        if method == "turn/plan/updated" and isinstance(params.get("plan"), list):
            steps = [step for step in params["plan"] if isinstance(step, dict)]
            self.steps_done = sum(step.get("status") == "completed" for step in steps)
            self.steps_total = len(steps)
        elif method == "item/started":
            item = params.get("item")
            if isinstance(item, dict):
                self.stage = {
                    "commandExecution": "command",
                    "fileChange": "editing",
                    "mcpToolCall": "tool",
                    "agentMessage": "writing",
                }.get(str(item.get("type")), "running")


current_progress: ContextVar[MentionProgress | None] = ContextVar("mention_progress", default=None)
live_tasks: dict[str, MentionProgress] = {}
