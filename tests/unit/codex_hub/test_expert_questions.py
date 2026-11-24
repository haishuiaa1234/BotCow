from typing import Any

from octop.infra.codex_hub.expert_questions import _expert_context
from octop.infra.openim.bots import CONTEXT_LINES


def test_named_expert_survives_recent_reply_limit_and_legacy_timestamps() -> None:
    def answer(index: int, name: str) -> dict[str, Any]:
        return {
            "id": index,
            "agent_id": name,
            "name": name,
            "question": "Plan?",
            "answer": f"proposal-{index}.",
            "status": "completed",
            "session_key": name,
            "created_at": None,
            "completed_at": None,
        }

    rows = [answer(0, "Alice")] + [answer(i, "Bob") for i in range(1, CONTEXT_LINES + 3)]
    rows.extend(
        [
            {**answer(100, "Alice"), "status": "failed"},
            {**answer(101, "Alice"), "status": "running"},
            answer(102, "Carol"),
        ]
    )
    context = _expert_context(rows, "Review Alice's plan", "en", "Carol")
    assert len(context) == CONTEXT_LINES
    assert "@Alice" in context[0] and "proposal-0." in context[0]
    assert f"proposal-{CONTEXT_LINES + 2}." in context[1]
    assert all(
        "proposal-100." not in entry and "proposal-101." not in entry and "@Carol" not in entry
        for entry in context
    )
