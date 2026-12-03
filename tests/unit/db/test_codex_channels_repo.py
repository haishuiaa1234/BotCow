from __future__ import annotations

import json
from pathlib import Path

import pytest

from octop.infra.db.migrate import run_migrations
from octop.infra.db.pool import SqlitePool
from octop.infra.db.repos.codex_channels import CodexChannelRepo
from octop.infra.db.repos.codex_hub import CodexHubRepo
from octop.infra.db.repos.users import UserRepo


def test_upgrade_from_v47_creates_codex_channel_tables(tmp_path: Path) -> None:
    db = SqlitePool(tmp_path / "octop.db")
    run_migrations(db)
    with db.transaction() as conn:
        conn.execute("DROP TABLE codex_channel_sessions")
        conn.execute("DROP TABLE codex_channels")
        conn.execute("UPDATE _schema_version SET version = 47")
    run_migrations(db)
    run_migrations(db)
    with db.read() as conn:
        assert conn.execute("SELECT version FROM _schema_version").fetchone()[0] == 48
        for table in ("codex_channels", "codex_channel_sessions"):
            assert conn.execute(f"SELECT COUNT(*) FROM {table}").fetchone()[0] == 0


def _repo(tmp_path: Path) -> CodexChannelRepo:
    db = SqlitePool(tmp_path / "octop.db")
    run_migrations(db)
    assert UserRepo(db).create(username="owner", password_hash="test", role="admin") == 1
    hub = CodexHubRepo(db)
    hub.create_team(team_id="team_1", name="Test", description=None, owner_user_id=1)
    hub.create_node(
        node_id="node_1",
        team_id="team_1",
        owner_user_id=1,
        name="Machine",
        token_hash="test",
        shared=False,
    )
    return CodexChannelRepo(db)


def test_codex_channel_crud_round_trip(tmp_path):
    repo = _repo(tmp_path)
    repo.create(
        channel_id="cc_1",
        owner_user_id=1,
        node_id="node_1",
        name="build-bot",
        session_scope="user",
        config_json=json.dumps({"bot_id": "b1"}),
    )

    row = repo.get("cc_1")
    assert row is not None
    assert row.node_id == "node_1"
    assert row.session_scope == "user"
    assert repo.list_by_owner(1)[0].name == "build-bot"

    repo.update("cc_1", name="release-bot", enabled=False)
    assert repo.get("cc_1").name == "release-bot"
    assert repo.get("cc_1").enabled is False

    repo.delete("cc_1")
    assert repo.get("cc_1") is None


def test_session_upsert_is_unique_per_channel_source(tmp_path):
    repo = _repo(tmp_path)
    repo.create(
        channel_id="cc_1",
        owner_user_id=1,
        node_id="node_1",
        name="bot",
        session_scope="group",
        config_json="{}",
    )

    repo.upsert_session(
        channel_id="cc_1",
        source_key="group:g1",
        node_id="node_1",
        thread_id="thread_1",
    )
    repo.upsert_session(
        channel_id="cc_1",
        source_key="group:g1",
        node_id="node_1",
        thread_id="thread_2",
    )

    session = repo.get_session("cc_1", "group:g1")
    assert session is not None
    assert session.thread_id == "thread_2"
    assert len(repo.list_sessions("cc_1")) == 1


def test_fixed_scope_requires_thread_id_at_repository_boundary(tmp_path):
    repo = _repo(tmp_path)
    with pytest.raises(ValueError, match="fixed_thread_id"):
        repo.create(
            channel_id="cc_1",
            owner_user_id=1,
            node_id="node_1",
            name="bot",
            session_scope="fixed",
            config_json="{}",
        )
