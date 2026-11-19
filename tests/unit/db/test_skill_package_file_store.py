from pathlib import Path
from unittest.mock import MagicMock

import pytest
from octop_harness.backends.postgres import PostgresBackend

from octop.config import DatabaseConfig
from octop.infra.db.file_store import open_skill_package_files
from octop.infra.skills.blob_mirror import SkillPackageBlobMirror


def test_skill_files_use_the_control_plane_schema_and_connection(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    dsn = "postgresql://octop@localhost/db?passfile=/test/pgpass&options=-csearch_path%3Dworkspace"
    connect = MagicMock()
    conn = connect.return_value.__enter__.return_value
    conn.execute.return_value.fetchone.return_value = ("workspace",)
    monkeypatch.setattr("psycopg.connect", connect)

    backend = open_skill_package_files(DatabaseConfig(driver="postgresql", url=dsn))
    assert backend._qualified == "workspace.skill_package_files"
    assert backend._connect() is connect.return_value
    assert connect.call_count == 2
    connect.assert_called_with(dsn)
    conn.execute.assert_called_once_with("SELECT current_schema()")


def test_missing_postgres_tree_preserves_disk_skill_but_empty_tree_replaces_it(
    tmp_path: Path,
) -> None:
    manifest = tmp_path / "pkg" / "skills" / "local" / "SKILL.md"
    manifest.parent.mkdir(parents=True)
    manifest.write_text("---\nname: local\n---\n", encoding="utf-8")
    backend = MagicMock(spec=PostgresBackend)
    backend._collect_recursive.return_value = {}
    backend._iter_prefix_object_keys.return_value = ()
    mirror = SkillPackageBlobMirror(backend, tmp_path)

    mirror.hydrate("pkg")

    assert manifest.is_file()

    backend._iter_prefix_object_keys.return_value = ("pkg/skills/",)
    mirror.hydrate("pkg")

    assert list((tmp_path / "pkg" / "skills").iterdir()) == []
