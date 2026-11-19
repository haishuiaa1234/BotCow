"""AI-summarized candidates for a requirement's title, description and criteria.

The host model reads the thread's user / assistant messages and proposes about
three candidates for each requirement field. The normal path asks for all
fields in one plain-text response with explicit markers, avoiding repeated
context uploads and provider-side queueing. The old per-field path remains for
compatibility and as a fallback when a batch response is malformed. Prompts
are Chinese because the requirement platform's content is; the model is told
to use only what the conversation says (the platform forbids invented business
rules and criteria).
"""

from __future__ import annotations

import asyncio
import re
from dataclasses import dataclass, field
from typing import Any, Literal, cast

from octop.infra.codex_hub.requirement_draft import (
    CRITERIA_MAX,
    DESCRIPTION_MAX,
    TITLE_MAX,
    conversation_text,
)
from octop.infra.utils.llm_text import strip_thinking

AiField = Literal["title", "description", "acceptance_criteria"]
AI_FIELDS: tuple[AiField, ...] = ("title", "description", "acceptance_criteria")
SUGGESTIONS = 3
# Transcript budget handed to the model (characters).
_CONTEXT_CHARS = 60_000
# Per call; a field's calls run in parallel.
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
_BATCH = (
    "阅读下面的对话，一次整理出提交需求所需的三个字段。只使用对话里明确出现的信息，"
    "不要编造业务规则、数据字段、文件、数值或验收条件。严格按下面的标记输出，"
    "每个标记必须独占一行且全部出现；不要输出标记以外的说明。\n\n"
    "<<<TITLE>>>\n"
    "输出 3 行不同角度的候选标题，每行一个，不要编号、引号；每个不超过 60 字。"
    "有医院项目号（如 J147）时写在开头。\n"
    "<<<DESCRIPTION>>>\n"
    "输出 2 到 3 个候选说明，每个候选前单独输出 <<<CANDIDATE>>>，候选之间不要夹杂解释；"
    "说明写清对话中出现的报告、位置、字段、规则和空值处理，按简要、标准、详细排序；"
    "分别不超过 200、600、1500 字。\n"
    "<<<ACCEPTANCE_CRITERIA>>>\n"
    "输出 1 到 3 个候选验收条件，每个候选前单独输出 <<<CANDIDATE>>>；"
    "按“当……时，报告……”写明可验证结果，覆盖对话提到的分支，每个候选不超过 1000 字；"
    f"没有可验证预期时，在第一个候选中只输出“{_NOTHING}”。\n" + _CONVERSATION
)
_STYLES = {
    "description": (
        ("简要版", "200 字以内，只写最核心的修改"),
        ("标准版", "300 到 600 字"),
        ("详细版", "不超过 1500 字，逐条列出所有规则和特殊情况"),
    ),
    "acceptance_criteria": (
        ("核心场景", "只写最主要的 1 到 2 条"),
        ("正常与空值", "覆盖正常值和空值两类情况，3 到 5 条"),
        ("完整分支", "覆盖对话中出现的全部分支，逐条列出，不超过 1000 字"),
    ),
}
_LIMITS = {"description": DESCRIPTION_MAX, "acceptance_criteria": CRITERIA_MAX}
_LIST_MARK = re.compile(r"^\s*(?:[-*•]|\d+[.、)）]|[（(]\d+[)）])\s*")
_FENCE = re.compile(r"^```[\w-]*\s*|\s*```$")
_BATCH_MARKER = re.compile(r"^\s*<<<(TITLE|DESCRIPTION|ACCEPTANCE_CRITERIA)>>>\s*$", re.MULTILINE)
_CANDIDATE_MARKER = re.compile(r"^\s*<<<CANDIDATE>>>\s*$", re.MULTILINE)


@dataclass
class FieldSuggestions:
    values: list[str] = field(default_factory=list)
    # One reason per failed call ("TimeoutError: …"); empty when all succeeded.
    errors: list[str] = field(default_factory=list)
    calls: int = 0

    @property
    def failed(self) -> bool:
        return self.calls > 0 and len(self.errors) == self.calls


@dataclass
class BatchSuggestions:
    title: FieldSuggestions = field(default_factory=FieldSuggestions)
    description: FieldSuggestions = field(default_factory=FieldSuggestions)
    acceptance_criteria: FieldSuggestions = field(default_factory=FieldSuggestions)
    # Fields whose markers were absent; callers may use the old path for these.
    missing: tuple[AiField, ...] = ()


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


def _batch_blocks(raw: str) -> dict[AiField, str]:
    matches = list(_BATCH_MARKER.finditer(raw))
    sections: dict[AiField, str] = {}
    for index, match in enumerate(matches):
        name = cast(AiField, match.group(1).lower())
        end = matches[index + 1].start() if index + 1 < len(matches) else len(raw)
        sections[name] = raw[match.end() : end].strip()
    return sections


def parse_batch(raw: str) -> tuple[BatchSuggestions, tuple[AiField, ...]]:
    """Parse the marker-based response and report fields with missing markers."""
    sections = _batch_blocks(_clean(raw))
    out = BatchSuggestions()
    for name in AI_FIELDS:
        section = sections.get(name, "")
        if name == "title":
            out.title.values = parse_titles(section)
            continue
        blocks = _CANDIDATE_MARKER.split(section)
        values: list[str] = []
        for block in blocks:
            text = parse_block(block, _LIMITS[name])
            if text and text not in values:
                values.append(text)
        getattr(out, name).values = values[:SUGGESTIONS]
    missing = tuple(name for name in AI_FIELDS if not sections.get(name))
    return out, missing


def prompts_for(name: AiField, conversation: str) -> list[str]:
    if name == "title":
        return [_TITLES.format(n=SUGGESTIONS, conversation=conversation)]
    template = _DESCRIPTION if name == "description" else _CRITERIA
    return [
        template.format(style=style, length=length, conversation=conversation)
        for style, length in _STYLES[name]
    ]


async def suggest_field(models: Any, turns: list[Any], name: AiField) -> FieldSuggestions:
    """Ask the host model for one field's candidates (its calls in parallel)."""
    conversation = conversation_text(turns, _CONTEXT_CHARS)
    if not conversation:
        return FieldSuggestions()
    access = models.get(None)

    async def ask(prompt: str) -> str:
        text = await asyncio.wait_for(
            access.ainvoke_text(prompt, system=_SYSTEM, timeout_s=TIMEOUT), timeout=TIMEOUT
        )
        return str(text or "")

    prompts = prompts_for(name, conversation)
    answers = await asyncio.gather(*(ask(p) for p in prompts), return_exceptions=True)
    out = FieldSuggestions(calls=len(answers))
    for answer in answers:
        if isinstance(answer, BaseException):
            out.errors.append(_reason(answer))
        elif name == "title":
            out.values = parse_titles(answer)
        else:
            text = parse_block(answer, _LIMITS[name])
            if text and text not in out.values:
                out.values.append(text)
    return out


async def suggest_all(models: Any, turns: list[Any]) -> BatchSuggestions:
    """Ask the host model once for all requirement fields."""
    conversation = conversation_text(turns, _CONTEXT_CHARS)
    if not conversation:
        return BatchSuggestions()
    try:
        access = models.get(None)
        answer = await asyncio.wait_for(
            access.ainvoke_text(
                _BATCH.format(conversation=conversation),
                system=_SYSTEM,
                timeout_s=TIMEOUT,
            ),
            timeout=TIMEOUT,
        )
    except Exception as exc:
        reason = _reason(exc)
        failed = FieldSuggestions(errors=[reason], calls=1)
        return BatchSuggestions(
            title=failed,
            description=FieldSuggestions(errors=[reason], calls=1),
            acceptance_criteria=FieldSuggestions(errors=[reason], calls=1),
        )
    out, missing = parse_batch(str(answer or ""))
    for name in AI_FIELDS:
        getattr(out, name).calls = 1
    out.missing = missing
    return out


def _clean(raw: str) -> str:
    return _FENCE.sub("", strip_thinking(raw or "").strip()).strip()


def _reason(exc: BaseException) -> str:
    if isinstance(exc, TimeoutError):
        return f"TimeoutError: no answer within {int(TIMEOUT)}s"
    detail = str(exc).strip() or type(exc).__name__
    return f"{type(exc).__name__}: {detail}"[:300]
