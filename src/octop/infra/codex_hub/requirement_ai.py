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
import logging
import re
from collections.abc import Callable
from dataclasses import dataclass, field
from typing import Any, Literal, cast

from octop_harness.context_usage import estimate_tokens

from octop.i18n.domains.stream import CONTEXT_LENGTH, classify_stream_error_message
from octop.infra.codex_hub.requirement_draft import (
    CRITERIA_MAX,
    DESCRIPTION_MAX,
    TITLE_MAX,
    conversation_text,
)
from octop.infra.utils.llm_text import excerpt_to_budget, strip_thinking

AiField = Literal["title", "description", "acceptance_criteria"]
logger = logging.getLogger(__name__)
AI_FIELDS: tuple[AiField, ...] = ("title", "description", "acceptance_criteria")
SUGGESTIONS = 3
# Bound transcript processing even for models with a large context window.
_CONTEXT_CHARS = 60_000
_DEFAULT_WINDOW = 4096
_REPORTED_WINDOW = re.compile(r'(?:"n_ctx"\s*:\s*|available context size\s*\()(\d+)', re.I)
# Per call; a field's calls run in parallel.
TIMEOUT = 90.0
# Reserve part of the batch deadline for a single short answer on slow hosts.
_BATCH_FIRST_TIMEOUT = 60.0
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
    "只输出 {n} 行，每行一个标题，不要编号、引号或其他文字。"
)
_DESCRIPTION = (
    "阅读下面的对话，写一段需求原文说明（{style}）。\n\n"
    "需求原文说明要写清：要修改哪份报告、哪个位置、取哪个数据字段、按什么规则填充，"
    "以及空值等特殊情况如何处理；只写对话中出现过的内容。\n"
    "篇幅：{length}。\n"
    "只输出说明正文，不要标题、前言或解释。"
)
_CRITERIA = (
    "阅读下面的对话，写一份验收条件（{style}）。\n\n"
    "验收条件写明输入数据及对应的预期报告结果，包括正常、空值等对话中提到的分支；"
    "每条写成“当……时，报告……”的可验证形式。只写对话中出现过的输入和预期结果，"
    "不要自行补充对话没有提到的分支或数值。\n"
    "篇幅：{length}。\n"
    f"只输出验收条件正文，不要标题或解释；对话里没有任何可验证的预期结果时只输出“{_NOTHING}”。"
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
    "每个候选只写一小段，尽量在 120 字内说清。\n"
    "<<<ACCEPTANCE_CRITERIA>>>\n"
    "输出 1 到 3 个候选验收条件，每个候选前单独输出 <<<CANDIDATE>>>；"
    "按“当……时，报告……”写明可验证结果，覆盖对话提到的分支，每个候选尽量在 150 字内；"
    f"没有可验证预期时，在第一个候选中只输出“{_NOTHING}”。\n"
)
_COMPACT_BATCH = (
    "请用最短的文字整理本次需求，标题、说明、验收条件各写一个候选，"
    "保留项目号、字段名、规则和预期结果。不要解释。严格按以下格式作答：\n"
    "<<<TITLE>>>\n一行标题\n<<<DESCRIPTION>>>\n<<<CANDIDATE>>>\n一段说明\n"
    "<<<ACCEPTANCE_CRITERIA>>>\n<<<CANDIDATE>>>\n一句验收条件，没有则写无"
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
    model_ref: str = ""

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


def _instructions_for(name: AiField) -> list[str]:
    if name == "title":
        return [_TITLES.format(n=SUGGESTIONS)]
    template = _DESCRIPTION if name == "description" else _CRITERIA
    return [template.format(style=style, length=length) for style, length in _STYLES[name]]


def _positive_limit(profile: dict[str, Any], key: str, default: int) -> int:
    limit = profile.get(key)
    return limit if isinstance(limit, int) and limit > 0 else default


async def _ask(
    access: Any,
    instruction: str,
    conversation: str,
    *,
    timeout: float = TIMEOUT,
    input_limit: int | None = None,
    output_limit: int | None = None,
) -> str:
    profile = getattr(getattr(access, "chat_model", None), "profile", None) or {}
    input_cap = _positive_limit(profile, "max_input_tokens", 0)
    window = _positive_limit(profile, "context_window", input_cap or _DEFAULT_WINDOW)
    output_cap = _positive_limit(profile, "max_output_tokens", 8192)

    def request(window: int, cost: Callable[[str], int]) -> tuple[str, int]:
        output = max(1, min(window // 3, output_cap, output_limit or output_cap))
        # Leave room for role markers and the provider's chat template.
        budget = min(input_cap or window, window - output, input_limit or window) - 64
        excerpt = excerpt_to_budget(
            conversation,
            budget,
            lambda text: cost(_SYSTEM + instruction + _CONVERSATION.format(conversation=text)),
        )
        if not excerpt:
            raise ValueError("model context window is too small for the requirement summary prompt")
        return instruction + _CONVERSATION.format(conversation=excerpt), output

    async def invoke(prompt: str, output: int) -> str:
        logger.info(
            "Requesting requirement summary: prompt_chars=%d max_tokens=%d timeout=%.1fs",
            len(prompt) + len(_SYSTEM),
            output,
            timeout,
        )
        answer = await access.ainvoke_text(
            prompt, system=_SYSTEM, max_tokens=output, timeout_s=timeout
        )
        return str(answer or "")

    async with asyncio.timeout(timeout):
        prompt, output = request(window, estimate_tokens)
        try:
            return await invoke(prompt, output)
        except Exception as exc:
            reason = str(exc)
            if classify_stream_error_message(reason) != CONTEXT_LENGTH:
                raise
            # A gateway can expose a smaller window or use a denser tokenizer than its profile.
            match = _REPORTED_WINDOW.search(reason)
            retry_window = min(window, int(match[1]) if match else _DEFAULT_WINDOW)
            smaller, retry_output = request(retry_window, lambda text: len(text.encode("utf-8")))
            if smaller == prompt and retry_output == output:
                raise
            logger.info(
                "Retrying requirement summary with a shorter prompt (window=%d)", retry_window
            )
            return await invoke(smaller, retry_output)


async def suggest_field(
    models: Any, turns: list[Any], name: AiField, model_ref: str | None = None
) -> FieldSuggestions:
    """Ask the host model for one field's candidates (its calls in parallel)."""
    conversation = conversation_text(turns, _CONTEXT_CHARS)
    if not conversation:
        return FieldSuggestions()
    access = models.get(model_ref)

    answers = await asyncio.gather(
        *(_ask(access, instruction, conversation) for instruction in _instructions_for(name)),
        return_exceptions=True,
    )
    out = FieldSuggestions(calls=len(answers), model_ref=access.model_ref)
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


async def suggest_all(
    models: Any, turns: list[Any], requested_model: str | None = None
) -> BatchSuggestions:
    """Generate all fields together, retrying a timed-out batch in compact form."""
    conversation = conversation_text(turns, _CONTEXT_CHARS)
    if not conversation:
        return BatchSuggestions()
    errors: list[str] = []
    model_ref = ""
    try:
        access = models.get(requested_model)
        model_ref = access.model_ref
        async with asyncio.timeout(TIMEOUT):
            try:
                answer = await _ask(
                    access,
                    _BATCH,
                    conversation,
                    timeout=_BATCH_FIRST_TIMEOUT,
                    input_limit=3072,
                    output_limit=1536,
                )
            except TimeoutError as exc:
                errors.append(_reason(exc))
                logger.info("Requirement summary timed out, retrying with one candidate per field")
                answer = await _ask(
                    access,
                    _COMPACT_BATCH,
                    conversation,
                    timeout=TIMEOUT - _BATCH_FIRST_TIMEOUT,
                    input_limit=1536,
                    output_limit=768,
                )
    except Exception as exc:
        errors.append(_reason(exc))
        out = BatchSuggestions()
        for name in AI_FIELDS:
            setattr(
                out,
                name,
                FieldSuggestions(errors=errors.copy(), calls=len(errors), model_ref=model_ref),
            )
        return out
    out, missing = parse_batch(str(answer or ""))
    for name in AI_FIELDS:
        getattr(out, name).calls = 1 + len(errors)
        getattr(out, name).model_ref = model_ref
    out.missing = missing
    return out


def _clean(raw: str) -> str:
    return _FENCE.sub("", strip_thinking(raw or "").strip()).strip()


def _reason(exc: BaseException) -> str:
    if isinstance(exc, TimeoutError) and not str(exc).strip():
        return "TimeoutError: model request timed out"
    detail = str(exc).strip() or type(exc).__name__
    return f"{type(exc).__name__}: {detail}"[:300]
