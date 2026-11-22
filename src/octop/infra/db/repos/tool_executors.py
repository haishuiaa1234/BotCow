from __future__ import annotations

from dataclasses import dataclass
from typing import Literal

from octop.infra.db.pool import DatabasePool
from octop.infra.db.repos._base import DbRow


@dataclass(frozen=True)
class RegisteredMachine:
    kind: Literal["manual"]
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
                "SELECT m.machine_id, m.name, u.username, u.display_name "
                "FROM registered_machines m JOIN users u ON u.id = m.owner_user_id "
                "ORDER BY u.username, m.name, m.machine_id"
            ).fetchall()
        return [
            RegisteredMachine(
                kind="manual",
                target_id=row["machine_id"],
                name=row["name"],
                owner_username=row["username"],
                owner_display_name=row["display_name"],
            )
            for row in rows
        ]

    def register_machine(self, machine_id: str, owner_user_id: int, name: str) -> bool:
        with self._db.transaction() as conn:
            conn.execute(
                "INSERT INTO registered_machines(machine_id, owner_user_id, name) "
                "SELECT ?, id, ? FROM users WHERE id = ? AND disabled = 0 "
                "ON CONFLICT(owner_user_id, name) DO NOTHING",
                (machine_id, name, owner_user_id),
            )
            return (
                conn.execute(
                    "SELECT 1 FROM registered_machines m JOIN users u ON m.owner_user_id = u.id "
                    "WHERE u.id = ? AND u.disabled = 0 AND m.name = ?",
                    (owner_user_id, name),
                ).fetchone()
                is not None
            )

    def remove_machine(self, machine_id: str) -> None:
        with self._db.transaction() as conn:
            conn.execute("DELETE FROM registered_machines WHERE machine_id = ?", (machine_id,))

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
