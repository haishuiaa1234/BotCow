"""Prefill a requirement submission from a Codex thread's conversation.

Every field comes back as a list of candidates found in the thread, best
first. One candidate prefills the form; several mean the user picks. Nothing
is invented: a field the thread never mentions comes back empty.
"""

from __future__ import annotations

import re
from typing import Any

TITLE_MAX = 200
DESCRIPTION_MAX = 10000
CRITERIA_MAX = 5000
_MAX_CANDIDATES = 8
# A user message shorter than this ("继续", "ok") is not a requirement text.
_MIN_DESCRIPTION = 15

# Hospital project numbers look like J147 / HN2031: 1-3 capitals then digits.
_PROJECT_RE = re.compile(r"(?<![A-Za-z0-9_])([A-Z]{1,3}\d{2,5})(?![A-Za-z0-9_])")
_PROJECT_LABEL_RE = re.compile(
    r"(?:医院)?项目(?:号|编号|代码|编码)\s*(?:为|是|[:：])?\s*([A-Z]{1,3}\d{2,5})(?![A-Za-z0-9_])"
)
_TITLE_LABEL_RE = re.compile(r"^\s*(?:[#*>\-\s]*)(?:需求)?标题\s*[:：]\s*(.+?)\s*$", re.M)
_CRITERIA_HEAD_RE = re.compile(r"验收(?:条件|标准|要求|用例)?")
# A line that opens the next section: markdown heading, 【…】, or "xxx：" alone.
_SECTION_RE = re.compile(
    r"^\s*(?:#{1,6}\s|【|\*\*[^*]{1,20}\*\*\s*[:：]?\s*$|[^\s:：]{1,16}[:：]\s*$)"
)


def _s(value: Any) -> str:
    return value if isinstance(value, str) else ""


def _user_text(content: Any) -> str:
    if isinstance(content, str):
        return content
    if not isinstance(content, list):
        return ""
    parts = [_s(p.get("text")) for p in content if isinstance(p, dict) and p.get("type") == "text"]
    return "\n".join(p for p in parts if p)


def thread_messages(turns: list[Any]) -> list[tuple[str, str]]:
    """``(role, text)`` for each user / assistant message, oldest first."""
    out: list[tuple[str, str]] = []
    for turn in turns:
        if not isinstance(turn, dict):
            continue
        for item in turn.get("items") or []:
            if not isinstance(item, dict):
                continue
            if item.get("type") == "userMessage":
                text = _user_text(item.get("content")).strip()
                role = "user"
            elif item.get("type") == "agentMessage":
                text = _s(item.get("text")).strip()
                role = "assistant"
            else:
                continue
            if text:
                out.append((role, text))
    return out


def _add(found: list[dict[str, str]], value: str, source: str, limit: int) -> None:
    value = value.strip()[:limit].strip()
    if value and all(c["value"] != value for c in found) and len(found) < _MAX_CANDIDATES:
        found.append({"value": value, "source": source})


def _project_ids(messages: list[tuple[str, str]]) -> list[dict[str, str]]:
    labeled: list[str] = []
    counts: dict[str, int] = {}
    for _role, text in messages:
        for m in _PROJECT_LABEL_RE.finditer(text):
            if m.group(1) not in labeled:
                labeled.append(m.group(1))
        for m in _PROJECT_RE.finditer(text):
            counts[m.group(1)] = counts.get(m.group(1), 0) + 1
    # Labeled ones first, then by how often the thread mentions them.
    rest = sorted((k for k in counts if k not in labeled), key=lambda k: -counts[k])
    found: list[dict[str, str]] = []
    for value in labeled:
        _add(found, value, "labeled", 32)
    for value in rest:
        _add(found, value, "mentioned", 32)
    return found


def _titles(thread: dict[str, Any], messages: list[tuple[str, str]]) -> list[dict[str, str]]:
    found: list[dict[str, str]] = []
    for _role, text in messages:
        for m in _TITLE_LABEL_RE.finditer(text):
            _add(found, m.group(1).strip("*` "), "labeled", TITLE_MAX)
    _add(found, _s(thread.get("name")), "thread", TITLE_MAX)
    first_user = next((t for r, t in messages if r == "user"), "")
    first_line = next((ln for ln in first_user.splitlines() if ln.strip()), "")
    _add(found, first_line, "firstMessage", TITLE_MAX)
    return found


def _descriptions(messages: list[tuple[str, str]]) -> list[dict[str, str]]:
    users = [t for r, t in messages if r == "user" and len(t) >= _MIN_DESCRIPTION]
    found: list[dict[str, str]] = []
    if len(users) > 1:
        _add(found, "\n\n".join(users), "allUserMessages", DESCRIPTION_MAX)
    # Longest first: the requirement text is usually the biggest message.
    for text in sorted(users, key=len, reverse=True):
        _add(found, text, "userMessage", DESCRIPTION_MAX)
    return found


def _criteria_blocks(text: str) -> list[str]:
    lines = text.splitlines()
    blocks: list[str] = []
    i = 0
    while i < len(lines):
        line = lines[i]
        head = _CRITERIA_HEAD_RE.search(line)
        # Only a line that introduces acceptance criteria (heading or "验收条件："),
        # not one that merely mentions acceptance in passing.
        if not head or not (_SECTION_RE.match(line) or re.search(r"验收\S{0,4}\s*[:：]", line)):
            i += 1
            continue
        after = re.split(r"[:：]", line[head.end() :], maxsplit=1)
        body = [after[1].strip()] if len(after) > 1 and after[1].strip() else []
        j = i + 1
        blank = 0
        while j < len(lines):
            nxt = lines[j]
            if not nxt.strip():
                blank += 1
                if blank >= 2:
                    break
                body.append("")
            else:
                if _SECTION_RE.match(nxt) and not _CRITERIA_HEAD_RE.search(nxt):
                    break
                blank = 0
                body.append(nxt.rstrip())
            j += 1
        block = "\n".join(body).strip()
        if block:
            blocks.append(block)
        i = j
    return blocks


def _criteria(messages: list[tuple[str, str]]) -> list[dict[str, str]]:
    found: list[dict[str, str]] = []
    # User-written criteria outrank ones the assistant proposed; newer first.
    for role in ("user", "assistant"):
        for _r, text in reversed([m for m in messages if m[0] == role]):
            for block in _criteria_blocks(text):
                _add(found, block, role, CRITERIA_MAX)
    return found


def extract_draft(thread: dict[str, Any], turns: list[Any]) -> dict[str, list[dict[str, str]]]:
    messages = thread_messages(turns)
    return {
        "hospital_project_id": _project_ids(messages),
        "title": _titles(thread, messages),
        "description": _descriptions(messages),
        "acceptance_criteria": _criteria(messages),
    }
