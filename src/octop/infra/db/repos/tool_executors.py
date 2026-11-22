from __future__ import annotations

from dataclasses import dataclass
from typing import Literal

from octop.infra.db.pool import DatabasePool
from octop.infra.db.repos._base import DbRow


@dataclass(frozen=True)
class RegisteredMachine:
    kind: Literal["machine", "codex"]
    target_id: str
    name: str
    owner_username: str
    owner_display_name: str | None


class ToolExecutorRepo:
    def __init__(self, db: DatabasePool) -> None:
        self._db = db

    def registered_machines(self) -> list[RegisteredMachine]:
        with self._db.connect() as conn:
            rows = conn.execute(
                "SELECT m.kind, m.target_id, m.name, u.username, u.display_name "
                "FROM ("
                " SELECT 'machine' AS kind, connection_id AS target_id, "
                " COALESCE(NULLIF(display_name, ''), connection_id) AS name, owner_user_id "
                " FROM bridge_connections UNION ALL "
                " SELECT 'codex', node_id, name, owner_user_id FROM codex_nodes"
                ") m JOIN users u ON u.id = m.owner_user_id "
                "ORDER BY u.username, m.name, m.kind, m.target_id"
            ).fetchall()
        return [
            RegisteredMachine(
                kind=row["kind"],
                target_id=row["target_id"],
                name=row["name"],
                owner_username=row["username"],
                owner_display_name=row["display_name"],
            )
            for row in rows
        ]

    def list(self, owner_user_id: int) -> list[DbRow]:
        sql = "SELECT executor_id, owner_user_id, kind, target_id FROM tool_executors"
        with self._db.connect() as conn:
            return list(
                conn.execute(
                    sql + " WHERE owner_user_id = ? ORDER BY id DESC", (owner_user_id,)
                ).fetchall()
            )

    def attach(self, executor_id: str, owner_user_id: int, kind: str, target_id: str) -> None:
        with self._db.transaction() as conn:
            conn.execute(
                "INSERT INTO tool_executors(executor_id, owner_user_id, kind, target_id) "
                "VALUES (?, ?, ?, ?) ON CONFLICT(owner_user_id, kind, target_id) DO NOTHING",
                (executor_id, owner_user_id, kind, target_id),
            )

    def detach(self, executor_id: str, owner_user_id: int) -> None:
        with self._db.transaction() as conn:
            conn.execute(
                "DELETE FROM tool_executors WHERE executor_id = ? AND owner_user_id = ?",
                (executor_id, owner_user_id),
            )
