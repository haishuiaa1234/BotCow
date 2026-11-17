"""AI-summarized title / description candidates for a requirement submission.

The host model reads the thread's user / assistant messages and proposes a few
titles and descriptions for the user to choose from. Latency is dominated by
output length, so the work is split into parallel calls: one for the short
titles and one per description style (brief / standard / detailed). Answers
are plain text — long free text inside JSON broke too easily. Prompts are
Chinese because the requirement platform's content is; the model is told to
use only what the conversation says (the platform forbids invented rules).
"""

from __future__ import annotations

import asyncio
import re
from dataclasses import dataclass, field
from typing import Any

from octop.infra.codex_hub.requirement_draft import (
    DESCRIPTION_MAX,
    TITLE_MAX,
    conversation_text,
)
from octop.infra.utils.llm_text import strip_thinking

SUGGESTIONS = 3
# Transcript budget handed to the model (characters).
_CONTEXT_CHARS = 60_000
# Per call; the calls run in parallel.
TIMEOUT = 90.0

_SYSTEM = (
    "你是需求整理助手，负责把一段 Codex 对话整理成提交到需求平台的需求。"
    "只使用对话里明确出现的信息：不要编造业务规则、数据字段、文件、数值或验收条件，"
    "对话没有说明的内容不要补充。"
)
_TITLES = """阅读下面的对话，给出 {n} 个候选需求标题，供用户挑选。

要求：一句话概括要做的修改，每个不超过 60 字；对话中有医院项目号（如 J147）时写在开头；{n} 个标题的角度或详略各不相同。
只输出 {n} 行，每行一个标题，不要编号、引号或其他文字。

<conversation>
{conversation}
</conversation>"""
_DESCRIPTION = """阅读下面的对话，写一段需求说明（{style}）。

需求说明要写清：要修改哪份报告、哪个位置、取哪个数据字段、按什么规则填充，以及空值等特殊情况如何处理；只写对话中出现过的内容。
篇幅：{length}。
只输出需求说明正文，不要标题、前言或解释。

<conversation>
{conversation}
</conversation>"""
_STYLES = (
    ("简要版", "200 字以内，只写最核心的修改"),
    ("标准版", "300 到 600 字"),
    ("详细版", "不超过 1500 字，逐条列出所有规则和特殊情况"),
)
_LIST_MARK = re.compile(r"^\s*(?:[-*•]|\d+[.、)）]|[（(]\d+[)）])\s*")
_FENCE = re.compile(r"^```[\w-]*\s*|\s*```$")


@dataclass
class Suggestions:
    title: list[str] = field(default_factory=list)
    description: list[str] = field(default_factory=list)
    # One reason per failed call ("TimeoutError: …"); empty when all succeeded.
    errors: list[str] = field(default_factory=list)
    calls: int = 0

    @property
    def failed(self) -> bool:
        return self.calls > 0 and len(self.errors) == self.calls


def parse_titles(raw: str) -> list[str]:
    out: list[str] = []
    for line in _clean(raw).splitlines():
        text = _LIST_MARK.sub("", line).strip().strip("\"'“”「」*#").strip()
        text = re.sub(r"^(?:需求)?标题\s*[:：]\s*", "", text)[:TITLE_MAX].strip()
        if text and text not in out:
            out.append(text)
    return out[:SUGGESTIONS]


def parse_description(raw: str) -> str:
    return _clean(raw)[:DESCRIPTION_MAX].strip()


async def suggest(models: Any, turns: list[Any]) -> Suggestions:
    """Ask the host model, in parallel, for titles and three descriptions."""
    conversation = conversation_text(turns, _CONTEXT_CHARS)
    if not conversation:
        return Suggestions()
    access = models.get(None)

    async def ask(prompt: str) -> str:
        text = await asyncio.wait_for(
            access.ainvoke_text(prompt, system=_SYSTEM, timeout_s=TIMEOUT), timeout=TIMEOUT
        )
        return str(text or "")

    prompts = [_TITLES.format(n=SUGGESTIONS, conversation=conversation)] + [
        _DESCRIPTION.format(style=style, length=length, conversation=conversation)
        for style, length in _STYLES
    ]
    answers = await asyncio.gather(*(ask(p) for p in prompts), return_exceptions=True)
    out = Suggestions(calls=len(answers))
    for i, answer in enumerate(answers):
        if isinstance(answer, BaseException):
            out.errors.append(_reason(answer))
        elif i == 0:
            out.title = parse_titles(answer)
        else:
            text = parse_description(answer)
            if text and text not in out.description:
                out.description.append(text)
    return out


def _clean(raw: str) -> str:
    return _FENCE.sub("", strip_thinking(raw or "").strip()).strip()


def _reason(exc: BaseException) -> str:
    if isinstance(exc, TimeoutError):
        return f"TimeoutError: no answer within {int(TIMEOUT)}s"
    detail = str(exc).strip() or type(exc).__name__
    return f"{type(exc).__name__}: {detail}"[:300]
