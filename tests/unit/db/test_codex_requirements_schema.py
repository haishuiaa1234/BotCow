"""codex_requirements joined v29 after it shipped; databases at v29 get it on startup."""

from __future__ import annotations

from pathlib import Path

from octop.infra.db.migrate import run_migrations
from octop.infra.db.pool import SqlitePool


def _columns(pool: SqlitePool) -> set[str]:
    with pool.connect() as conn:
        return {r["name"] for r in conn.execute("PRAGMA table_info(codex_requirements)")}


def test_v29_database_without_requirements_table_is_repaired(tmp_path: Path) -> None:
    pool = SqlitePool(tmp_path / "octop.db")
    run_migrations(pool)
    assert {"number", "node_id", "thread_id", "status", "progress", "events"} <= _columns(pool)
    with pool.connect() as conn:
        conn.execute("DROP TABLE codex_requirements")
    run_migrations(pool)
    assert "number" in _columns(pool)
    with pool.connect() as conn:
        assert conn.execute("SELECT version FROM _schema_version").fetchone()[0] == 36
    pool.close()
