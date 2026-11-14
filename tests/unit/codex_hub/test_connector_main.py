"""Standalone connector entry served at /api/codex/connector.py."""

from __future__ import annotations

import pytest

from octop.infra.codex_hub import connector


def test_main_requires_server_and_token(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("OCTOP_CODEX_SERVER", raising=False)
    monkeypatch.delenv("OCTOP_CODEX_TOKEN", raising=False)
    with pytest.raises(SystemExit) as exc:
        connector.main([])
    assert exc.value.code == 2


def test_main_reports_missing_codex(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(connector.shutil, "which", lambda _name: None)
    code = connector.main(["--server", "http://hub", "--token", "cxn_x"])
    assert code == 1
