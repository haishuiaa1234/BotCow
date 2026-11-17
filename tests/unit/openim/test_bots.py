"""OpenIM user ids for experts and Codex machines."""

from __future__ import annotations

import pytest

from octop.infra.openim.bots import bot_user_id, parse_bot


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
