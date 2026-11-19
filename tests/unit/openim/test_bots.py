"""OpenIM user ids for experts and Codex machines."""

from __future__ import annotations

import pytest
from octop_harness.context_usage import estimate_tokens

from octop.infra.openim.bots import GroupQuestion, bot_user_id, parse_bot


def _legal(user_id: str) -> bool:
    # OpenIM's IsLegalUserID: letters, digits and "_" only.
    return all(c.isalnum() or c == "_" for c in user_id)


@pytest.mark.parametrize(
    ("kind", "ref"),
    [
        ("agent", "main"),
        ("agent", "ABC123"),
        ("agent", "general-assistant"),
        ("agent", "my.bot_1"),
        ("agent", "专家"),
        ("codex", "N0DE42"),
    ],
)
def test_bot_ids_are_legal_openim_ids_and_round_trip(kind: str, ref: str) -> None:
    user_id = bot_user_id(kind, ref)  # type: ignore[arg-type]
    assert _legal(user_id) and user_id.isascii()
    assert parse_bot(user_id) == (kind, ref)


def test_plain_ids_stay_readable() -> None:
    assert bot_user_id("agent", "main") == "octop_agent_main"


def test_people_and_garbage_are_not_bots() -> None:
    assert parse_bot("octop_12") is None
    assert parse_bot("octop_agent_") is None
    assert parse_bot("octop_agent__zz") is None


def test_expert_briefing_compresses_both_histories_under_one_budget() -> None:
    group = ["Alice: 初始约束：需要两份。", *(f"Bob: {i}{'零' * 480}" for i in range(25))]
    group.insert(5, "Alice: 导出格式要用 CSV。")
    group.append("Bob: 最新进展已确认。")
    source = "[User] 保留原始编号。\n\n[Assistant] " + "很长的答复" * 1300 + "私密结论。"
    question = GroupQuestion("请确认导出格式。", group, source, "Alice", "zh")
    assert estimate_tokens(question.prompt()) > 10_736
    prompt = question.prompt(expert_window=4096)
    assert estimate_tokens(prompt) + 2800 < 4096
    for excerpt in (
        question.text,
        group[0],
        "导出格式要用 CSV",
        group[-1],
        "保留原始编号",
        "私密结论",
    ):
        assert excerpt in prompt
    assert prompt.index("仅供参考") < prompt.index("私密结论")


def test_expert_briefing_leaves_short_input_intact_and_preserves_long_question() -> None:
    short = GroupQuestion(
        "Question?", ["Alice: One"], "[User] Two\n\n[Assistant] Three", "Alice", "en"
    )
    assert short.prompt(expert_window=4096) == short.prompt()
    long = GroupQuestion("用户的完整问题" * 2000, ["Alice: OLD"], "", "Alice", "zh")
    assert long.text in long.prompt(expert_window=4096)
    assert "OLD" not in long.prompt(expert_window=4096)
