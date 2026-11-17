"""AI-summarized title / description candidates for a requirement submission.

The host model reads the thread's user / assistant messages and proposes a few
titles and descriptions for the user to choose from. Prompts are Chinese
because the requirement platform's content is; the model is told to use only
what the conversation says (the platform forbids invented business rules).
"""

from __future__ import annotations

import asyncio
import json
import re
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
_TIMEOUT = 120.0

_SYSTEM = (
    "你是需求整理助手，负责把一段 Codex 对话整理成提交到需求平台的需求。"
    "只使用对话里明确出现的信息：不要编造业务规则、数据字段、文件、数值或验收条件，"
    "对话没有说明的内容不要补充。只输出 JSON，不要输出其他文字。"
)
_USER = """阅读下面的对话，给出 {n} 个候选需求标题和 {n} 个候选需求说明，供用户挑选。

要求：
- 标题：一句话概括要做的修改，不超过 60 字；对话中有医院项目号（如 J147）时写在开头。{n} 个标题的角度或详略各不相同。
- 需求说明：写清要修改哪份报告、哪个位置、取哪个数据字段、按什么规则填充，以及空值等特殊情况如何处理，只写对话中出现过的内容。{n} 个说明按简要、标准、详细递进，每个不超过 1500 字。
- 只输出 JSON：{{"titles": ["…"], "descriptions": ["…"]}}

<conversation>
{conversation}
</conversation>"""


def parse_suggestions(raw: str) -> dict[str, list[str]]:
    """``{"title": [...], "description": [...]}`` from the model's JSON answer."""
    text = strip_thinking(raw or "")
    match = re.search(r"\{[\s\S]*\}", text)
    data: Any = None
    if match:
        try:
            data = json.loads(match.group(0))
        except ValueError:
            data = None
    if not isinstance(data, dict):
        return {"title": [], "description": []}
    return {
        "title": _strings(data.get("titles"), TITLE_MAX),
        "description": _strings(data.get("descriptions"), DESCRIPTION_MAX),
    }


async def suggest(models: Any, turns: list[Any]) -> dict[str, list[str]]:
    """Ask the host model for candidates; empty lists when the thread has no messages."""
    conversation = conversation_text(turns, _CONTEXT_CHARS)
    if not conversation:
        return {"title": [], "description": []}
    access = models.get(None)
    prompt = _USER.format(n=SUGGESTIONS, conversation=conversation)
    raw = await asyncio.wait_for(
        access.ainvoke_text(prompt, system=_SYSTEM, timeout_s=_TIMEOUT), timeout=_TIMEOUT
    )
    return parse_suggestions(raw)


def _strings(value: Any, limit: int) -> list[str]:
    out: list[str] = []
    for item in value if isinstance(value, list) else []:
        text = item.strip()[:limit].strip() if isinstance(item, str) else ""
        if text and text not in out:
            out.append(text)
    return out[:SUGGESTIONS]
