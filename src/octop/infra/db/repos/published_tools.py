from __future__ import annotations

from octop.infra.db.pool import DatabasePool
from octop.infra.db.repos._base import DbRow

_FIELDS = "tool_id, owner_user_id, name, description, version, enabled, token_hash"


class PublishedToolRepo:
    def __init__(self, db: DatabasePool) -> None:
        self._db = db

    def list_visible(self, user_id: int | None) -> list[DbRow]:
        sql = f"SELECT {_FIELDS} FROM published_tools"
        with self._db.connect() as conn:
            if user_id is None:
                rows = conn.execute(sql + " ORDER BY id DESC").fetchall()
            else:
                rows = conn.execute(
                    sql + " WHERE owner_user_id = ? OR (enabled = 1 AND tool_id IN "
                    "(SELECT tool_id FROM published_tool_users WHERE user_id = ?)) ORDER BY id DESC",
                    (user_id, user_id),
                ).fetchall()
        return list(rows)

    def get(self, tool_id: str, *, include_script: bool = False) -> DbRow | None:
        extra = ", script" if include_script else ""
        with self._db.connect() as conn:
            row: DbRow | None = conn.execute(
                f"SELECT {_FIELDS}{extra} FROM published_tools WHERE tool_id = ?", (tool_id,)
            ).fetchone()
        return row

    def create(
        self, tool_id: str, user_id: int, name: str, description: str, script: bytes
    ) -> None:
        with self._db.transaction() as conn:
            conn.execute(
                "INSERT INTO published_tools(tool_id, owner_user_id, name, description, script) "
                "VALUES (?, ?, ?, ?, ?)",
                (tool_id, user_id, name, description, script),
            )

    def replace_script(self, tool_id: str, script: bytes) -> None:
        with self._db.transaction() as conn:
            conn.execute(
                "UPDATE published_tools SET script = ?, version = version + 1 WHERE tool_id = ?",
                (script, tool_id),
            )

    def users(self, tool_id: str) -> list[int]:
        with self._db.connect() as conn:
            rows = conn.execute(
                "SELECT user_id FROM published_tool_users WHERE tool_id = ? ORDER BY user_id",
                (tool_id,),
            ).fetchall()
        return [int(row["user_id"]) for row in rows]

    def update(
        self, tool_id: str, name: str, description: str, enabled: bool, user_ids: set[int]
    ) -> None:
        with self._db.transaction() as conn:
            conn.execute(
                "UPDATE published_tools SET name = ?, description = ?, enabled = ? WHERE tool_id = ?",
                (name, description, int(enabled), tool_id),
            )
            conn.execute("DELETE FROM published_tool_users WHERE tool_id = ?", (tool_id,))
            for user_id in sorted(user_ids):
                conn.execute(
                    "INSERT INTO published_tool_users(tool_id, user_id) VALUES (?, ?)",
                    (tool_id, user_id),
                )

    def set_token(self, tool_id: str, token_hash: str | None) -> None:
        with self._db.transaction() as conn:
            conn.execute(
                "UPDATE published_tools SET token_hash = ? WHERE tool_id = ?", (token_hash, tool_id)
            )
