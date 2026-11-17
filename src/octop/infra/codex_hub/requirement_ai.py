"""AI-summarized candidates for a requirement's title, description and criteria.

The host model reads the thread's user / assistant messages and proposes about
three candidates per field for the user to choose from. Latency is dominated
by output length, so every module runs in parallel: one call for the short
titles, and one call per style for the descriptions and for the acceptance
criteria. Answers are plain text — long free text inside JSON broke too
easily. Prompts are Chinese because the requirement platform's content is;
the model is told to use only what the conversation says (the platform
forbids invented business rules and acceptance criteria).
"""

from __future__ import annotations

import asyncio
import re
from dataclasses import dataclass, field
from typing import Any

from octop.infra.codex_hub.requirement_draft import (
    CRITERIA_MAX,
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
# The model answers this when the conversation has nothing for a field.
_NOTHING = "无"

_SYSTEM = (
    "你是需求整理助手，负责把一段 Codex 对话整理成提交到需求平台的需求。"
    "只使用对话里明确出现的信息：不要编造业务规则、数据字段、文件、数值或验收条件，"
    "对话没有说明的内容不要补充。"
)
_CONVERSATION = "\n\n<conversation>\n{conversation}\n</conversation>"
_TITLES = (
    "阅读下面的对话，给出 {n} 个候选需求标题，供用户挑选。\n\n"
    "要求：一句话概括要做的修改，每个不超过 60 字；对话中有医院项目号（如 J147）时写在开头；"
    "{n} 个标题的角度或详略各不相同。\n"
    "只输出 {n} 行，每行一个标题，不要编号、引号或其他文字。" + _CONVERSATION
)
_DESCRIPTION = (
    "阅读下面的对话，写一段需求原文说明（{style}）。\n\n"
    "需求原文说明要写清：要修改哪份报告、哪个位置、取哪个数据字段、按什么规则填充，"
    "以及空值等特殊情况如何处理；只写对话中出现过的内容。\n"
    "篇幅：{length}。\n"
    "只输出说明正文，不要标题、前言或解释。" + _CONVERSATION
)
_CRITERIA = (
    "阅读下面的对话，写一份验收条件（{style}）。\n\n"
    "验收条件写明输入数据及对应的预期报告结果，包括正常、空值等对话中提到的分支；"
    "每条写成“当……时，报告……”的可验证形式。只写对话中出现过的输入和预期结果，"
    "不要自行补充对话没有提到的分支或数值。\n"
    "篇幅：{length}。\n"
    f"只输出验收条件正文，不要标题或解释；对话里没有任何可验证的预期结果时只输出“{_NOTHING}”。"
    + _CONVERSATION
)
_DESCRIPTION_STYLES = (
    ("简要版", "200 字以内，只写最核心的修改"),
    ("标准版", "300 到 600 字"),
    ("详细版", "不超过 1500 字，逐条列出所有规则和特殊情况"),
)
_CRITERIA_STYLES = (
    ("核心场景", "只写最主要的 1 到 2 条"),
    ("正常与空值", "覆盖正常值和空值两类情况，3 到 5 条"),
    ("完整分支", "覆盖对话中出现的全部分支，逐条列出，不超过 1000 字"),
)
_LIST_MARK = re.compile(r"^\s*(?:[-*•]|\d+[.、)）]|[（(]\d+[)）])\s*")
_FENCE = re.compile(r"^```[\w-]*\s*|\s*```$")


@dataclass
class Suggestions:
    title: list[str] = field(default_factory=list)
    description: list[str] = field(default_factory=list)
    acceptance_criteria: list[str] = field(default_factory=list)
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


def parse_block(raw: str, limit: int) -> str:
    """A description / criteria answer; empty when the model found nothing."""
    text = _clean(raw)[:limit].strip()
    return "" if text.strip("。.") == _NOTHING else text


async def suggest(models: Any, turns: list[Any]) -> Suggestions:
    """Ask the host model for every field's candidates, all calls in parallel."""
    conversation = conversation_text(turns, _CONTEXT_CHARS)
    if not conversation:
        return Suggestions()
    access = models.get(None)

    async def ask(prompt: str) -> str:
        text = await asyncio.wait_for(
            access.ainvoke_text(prompt, system=_SYSTEM, timeout_s=TIMEOUT), timeout=TIMEOUT
        )
        return str(text or "")

    # (field, prompt) for each call; titles come back several per answer.
    jobs: list[tuple[str, str]] = [
        ("title", _TITLES.format(n=SUGGESTIONS, conversation=conversation))
    ]
    jobs += [
        ("description", _DESCRIPTION.format(style=s, length=n, conversation=conversation))
        for s, n in _DESCRIPTION_STYLES
    ]
    jobs += [
        ("acceptance_criteria", _CRITERIA.format(style=s, length=n, conversation=conversation))
        for s, n in _CRITERIA_STYLES
    ]
    answers = await asyncio.gather(*(ask(p) for _f, p in jobs), return_exceptions=True)
    out = Suggestions(calls=len(answers))
    limits = {"description": DESCRIPTION_MAX, "acceptance_criteria": CRITERIA_MAX}
    for (name, _prompt), answer in zip(jobs, answers, strict=True):
        if isinstance(answer, BaseException):
            out.errors.append(_reason(answer))
        elif name == "title":
            out.title = parse_titles(answer)
        else:
            text = parse_block(answer, limits[name])
            found: list[str] = getattr(out, name)
            if text and text not in found:
                found.append(text)
    return out


def _clean(raw: str) -> str:
    return _FENCE.sub("", strip_thinking(raw or "").strip()).strip()


def _reason(exc: BaseException) -> str:
    if isinstance(exc, TimeoutError):
        return f"TimeoutError: no answer within {int(TIMEOUT)}s"
    detail = str(exc).strip() or type(exc).__name__
    return f"{type(exc).__name__}: {detail}"[:300]
