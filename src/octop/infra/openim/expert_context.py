"""Build a bounded, extractive briefing from the histories shared with an expert."""

from __future__ import annotations

import re

from octop_harness.context_usage import estimate_tokens

from octop.i18n import tr

# Conservative fallback for a model whose capacity is unknown.
DEFAULT_WINDOW = 4096
_GAP = " […] "
_WORDS = re.compile(r"[a-z0-9_]+|[\u3400-\u9fff]+", re.IGNORECASE)


def _terms(text: str) -> set[str]:
    terms: set[str] = set()
    for word in _WORDS.findall(text.lower()):
        if len(word) > 1 and "\u3400" <= word[0] <= "\u9fff":
            terms.update(word[i : i + 2] for i in range(len(word) - 1))
        else:
            terms.add(word)
    return terms


def _excerpt(text: str, budget: int) -> str:
    if estimate_tokens(text) <= budget:
        return text
    # Keep both ends of an oversized message, including its speaker label.
    low, high = 0, len(text) // 2
    while low < high:
        mid = (low + high + 1) // 2
        if estimate_tokens(text[:mid] + _GAP + text[-mid:]) <= budget:
            low = mid
        else:
            high = mid - 1
    return text[:low] + _GAP + text[-low:] if low else ""


def _digest(entries: list[str], budget: int, terms: set[str]) -> str:
    full = "\n".join(entries)
    if estimate_tokens(full) <= budget:
        return full
    if not entries or budget < 8:
        return ""
    entries = list(dict.fromkeys(reversed(entries)))[::-1]
    # Keep the latest update, opening constraints and question-related messages.
    # Render the selected excerpts in their original order.
    ranked = sorted(
        range(1, len(entries) - 1),
        key=lambda i: (len(terms & _terms(entries[i])), i),
        reverse=True,
    )
    indices = list(dict.fromkeys([len(entries) - 1, 0, *ranked]))
    selected: dict[int, str] = {}
    remaining = budget
    for position, index in enumerate(indices):
        # Reserve a share for up to three distinct messages.
        share = remaining // max(1, min(3, len(indices)) - position)
        piece = _excerpt(entries[index], share - 2)
        if piece:
            selected[index] = piece
            remaining -= estimate_tokens(piece) + 2
        if remaining < 8:
            break
    excerpts = []
    previous = -1
    for i in sorted(selected):
        if i > previous + 1:
            excerpts.append("[…]")
        excerpts.append(selected[i])
        previous = i
    return "\n".join(excerpts)


def expert_history(
    text: str, group: list[str], source: str, *, locale: str, asker: str, window: int
) -> tuple[str, str]:
    """Compress authorized histories separately so private text keeps its label."""
    framing = tr("im.bot_prompt", locale, asker=asker, text=text, context="-")
    if source:
        framing += "\n\n" + tr("im.collaboration_context_prompt", locale, context="")
    budget = max(0, min(window // 4, window // 2 - estimate_tokens(framing)))
    source_entries = re.split(r"\n\n(?=\[(?:User|Assistant)\] )", source) if source else []
    group_cost = estimate_tokens("\n".join(group))
    source_cost = estimate_tokens(source)
    if group_cost + source_cost <= budget:
        return "\n".join(group), source
    source_budget = min(source_cost, max(budget // 2, budget - group_cost))
    terms = _terms(text)
    return (
        _digest(group, budget - source_budget, terms) or ("[…]" if group else ""),
        _digest(source_entries, source_budget, terms) or ("[…]" if source else ""),
    )
