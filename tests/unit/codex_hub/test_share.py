"""Shared-session transcript handed to a forked Codex thread."""

from __future__ import annotations

import pytest

from octop.infra.codex_hub import share
from octop.infra.errors import ErrorCode, OctopError


def _turn(n: int, text: str) -> dict[str, object]:
    return {
        "id": f"turn{n}",
        "items": [
            {"id": f"u{n}", "type": "userMessage", "content": [{"type": "text", "text": text}]},
            {"id": f"a{n}", "type": "agentMessage", "text": f"answer {n}"},
        ],
    }


def test_fork_instructions_render_items() -> None:
    snapshot = {
        "thread": {"cwd": "/repo"},
        "turns": [
            {
                "id": "t",
                "items": [
                    {
                        "type": "userMessage",
                        "content": [
                            {"type": "text", "text": "fix it"},
                            {"type": "localImage", "path": "/tmp/a.png"},
                        ],
                    },
                    {"type": "reasoning", "summary": ["secret thoughts"]},
                    {
                        "type": "commandExecution",
                        "command": "pytest",
                        "exitCode": 1,
                        "aggregatedOutput": "x" * 5000,
                    },
                    {
                        "type": "fileChange",
                        "changes": [{"path": "a.py", "kind": {"type": "update"}, "diff": "-a\n+b"}],
                    },
                    {"type": "mcpToolCall", "server": "gh", "tool": "pr", "arguments": {"n": 1}},
                    {"type": "agentMessage", "text": "done"},
                ],
            }
        ],
    }
    text = share.fork_instructions(snapshot, title="Bug", author="Alice")
    assert '"Bug" by Alice' in text
    assert "It ran in /repo" in text
    assert "[user]\nfix it\n[image]" in text
    assert "secret thoughts" not in text
    assert "[ran command] $ pytest  (exit 1)" in text
    assert "…(truncated)" in text and "x" * 2001 not in text
    assert "update a.py\n-a\n+b" in text
    assert '[tool call] gh.pr {"n": 1}' in text
    assert text.rstrip().endswith("[assistant]\ndone\n</shared_transcript>")


def test_fork_instructions_keep_latest_turns(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(share, "MAX_CONTEXT_CHARS", 60)
    snapshot = {"turns": [_turn(i, f"question {i}") for i in range(5)]}
    text = share.fork_instructions(snapshot, title="T", author="A")
    assert "question 4" in text and "answer 4" in text
    assert "question 0" not in text
    assert "earlier turn(s) were omitted" in text


def test_fork_instructions_empty() -> None:
    text = share.fork_instructions({}, title="T", author="A")
    assert "(the shared session has no messages)" in text


def test_encode_snapshot_limit(monkeypatch: pytest.MonkeyPatch) -> None:
    assert share.encode_snapshot({"turns": []}) == '{"turns":[]}'
    monkeypatch.setattr(share, "MAX_SNAPSHOT_BYTES", 10)
    with pytest.raises(OctopError) as exc:
        share.encode_snapshot({"turns": ["long enough"]})
    assert exc.value.code is ErrorCode.CODEX_SHARE_TOO_LARGE
