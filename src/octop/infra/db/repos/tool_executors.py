from __future__ import annotations

from octop.infra.db.pool import DatabasePool
from octop.infra.db.repos._base import DbRow


class ToolExecutorRepo:
    def __init__(self, db: DatabasePool) -> None:
        self._db = db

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
