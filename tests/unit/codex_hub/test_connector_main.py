"""Standalone connector entry served at /api/codex/connector.py."""

from __future__ import annotations

import logging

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


def test_main_reads_config_file(tmp_path, monkeypatch: pytest.MonkeyPatch) -> None:
    # PowerShell 5.1 writes the config with a UTF-8 BOM.
    config = tmp_path / "connector.json"
    config.write_text(
        '{"server": "http://hub", "token": "cxn_x", "codex_bin": "codex-missing"}',
        encoding="utf-8-sig",
    )
    log = tmp_path / "connector.log"
    seen: list[str | None] = []
    monkeypatch.setattr(connector.shutil, "which", lambda name: seen.append(name))
    root = logging.getLogger()
    before = list(root.handlers)
    try:
        code = connector.main(["--config", str(config), "--log-file", str(log)])
    finally:
        for handler in list(root.handlers):
            if handler not in before:
                handler.close()
                root.removeHandler(handler)
        for handler in before:
            if handler not in root.handlers:
                root.addHandler(handler)
    assert code == 1  # codex not found, but server/token came from the file
    assert seen == ["codex-missing"]
    assert "codex executable not found" in log.read_text(encoding="utf-8")
