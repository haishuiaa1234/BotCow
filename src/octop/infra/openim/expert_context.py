"""Build a bounded, extractive briefing from the histories shared with an expert."""

from __future__ import annotations

import re

from octop_harness.context_usage import estimate_tokens

from octop.i18n import tr
from octop.infra.utils.llm_text import excerpt_to_budget

# Conservative fallback for a model whose capacity is unknown.
DEFAULT_WINDOW = 4096
_WORDS = re.compile(r"[a-z0-9_]+|[\u3400-\u9fff]+", re.IGNORECASE)


def _terms(text: str) -> set[str]:
    terms: set[str] = set()
    for word in _WORDS.findall(text.lower()):
        if len(word) > 1 and "\u3400" <= word[0] <= "\u9fff":
            terms.update(word[i : i + 2] for i in range(len(word) - 1))
        else:
            terms.add(word)
    return terms


def _digest(entries: list[str], budget: int, terms: set[str] | None) -> str:
    full = "\n".join(entries)
    if estimate_tokens(full) <= budget:
        return full
    if not entries or budget < 8:
        return ""
    if terms is None:
        # The workbench already ranked replies by named expert and recency.
        indices = list(range(len(entries)))
    else:
        entries = list(dict.fromkeys(reversed(entries)))[::-1]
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
        piece = excerpt_to_budget(entries[index], share - 2)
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
    text: str,
    group: list[str],
    source: str,
    *,
    locale: str,
    asker: str,
    window: int,
    private: bool = False,
) -> tuple[str, str]:
    """Compress authorized histories separately so private text keeps its label."""
    if private:
        headings = ""
        if group:
            headings += "\n\n" + tr("im.private_expert_replies", locale, context="")
        if source:
            headings += "\n\n" + tr("im.private_expert_context", locale, context="")
        budget = (
            min(window // 4, window // 2 - estimate_tokens(text)) - estimate_tokens(headings) - 3
        )
        if budget <= 0:
            return "", ""
    else:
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
    if private:
        group_budget = budget - source_budget
        return (
            excerpt_to_budget(_digest(group, group_budget, None), group_budget),
            excerpt_to_budget(_digest(source_entries, source_budget, terms), source_budget),
        )
    return (
        _digest(group, budget - source_budget, terms) or ("[…]" if group else ""),
        _digest(source_entries, source_budget, terms) or ("[…]" if source else ""),
    )
