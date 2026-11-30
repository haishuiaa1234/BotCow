from __future__ import annotations

from octop.infra.db.pool import DatabasePool
from octop.infra.db.repos._base import DbRow

_FIELDS = (
    "t.tool_id, t.owner_user_id, t.name, t.description, t.version, t.enabled, t.token_hash, "
    "COALESCE(NULLIF(TRIM(u.display_name), ''), u.username) AS owner_name, "
    "s.node_id, s.port, s.service_key, n.name AS host_name, "
    "d.applicable_scope, d.systems, d.data_sources"
)
_FROM = (
    "FROM published_tools t JOIN users u ON u.id = t.owner_user_id "
    "LEFT JOIN published_tool_services s ON s.tool_id = t.tool_id "
    "LEFT JOIN codex_nodes n ON n.node_id = s.node_id "
    "LEFT JOIN tool_developments d ON d.tool_id = t.tool_id"
)

_DEVELOPMENT_FIELDS = (
    "d.development_id, d.node_id, d.thread_id, d.cwd, d.name, d.kind, d.data_sources, "
    "d.template_id, d.sample_id, d.tool_id, d.applicable_scope, d.systems"
)


class PublishedToolRepo:
    def __init__(self, db: DatabasePool) -> None:
        self._db = db

    def list_visible(self, user_id: int | None) -> list[DbRow]:
        sql = f"SELECT {_FIELDS} {_FROM}"
        with self._db.connect() as conn:
            if user_id is None:
                rows = conn.execute(sql + " ORDER BY t.id DESC").fetchall()
            else:
                rows = conn.execute(
                    sql + " WHERE t.owner_user_id = ? OR (t.enabled = 1 AND t.tool_id IN "
                    "(SELECT tool_id FROM published_tool_users WHERE user_id = ?)) ORDER BY t.id DESC",
                    (user_id, user_id),
                ).fetchall()
        return list(rows)

    def get(self, tool_id: str, *, include_script: bool = False) -> DbRow | None:
        extra = ", script" if include_script else ""
        with self._db.connect() as conn:
            row: DbRow | None = conn.execute(
                f"SELECT {_FIELDS}{extra} {_FROM} WHERE t.tool_id = ?", (tool_id,)
            ).fetchone()
        return row

    def create(
        self,
        tool_id: str,
        user_id: int,
        name: str,
        description: str,
        script: bytes,
        *,
        service: tuple[str, int, str] | None = None,
        development: tuple[str, str, str] | None = None,
    ) -> bool:
        with self._db.transaction() as conn:
            conn.execute(
                "INSERT INTO published_tools(tool_id, owner_user_id, name, description, script) "
                "VALUES (?, ?, ?, ?, ?)",
                (tool_id, user_id, name, description, script),
            )
            if service is not None:
                conn.execute(
                    "INSERT INTO published_tool_services(tool_id, node_id, port, service_key) "
                    "VALUES (?, ?, ?, ?)",
                    (tool_id, *service),
                )
            if development is not None:
                development_id, scope, systems = development
                linked = conn.execute(
                    "UPDATE tool_developments SET tool_id = ?, applicable_scope = ?, systems = ? "
                    "WHERE development_id = ? AND owner_user_id = ? AND tool_id IS NULL "
                    "AND node_id IS NOT NULL AND thread_id IS NOT NULL",
                    (tool_id, scope, systems, development_id, user_id),
                )
                if not linked.rowcount:
                    conn.execute("DELETE FROM published_tools WHERE tool_id = ?", (tool_id,))
                    return False
        return True

    def list_developments(self, user_id: int) -> list[DbRow]:
        with self._db.connect() as conn:
            return list(
                conn.execute(
                    f"SELECT {_DEVELOPMENT_FIELDS} FROM tool_developments d "
                    "JOIN codex_nodes n ON n.node_id = d.node_id "
                    "WHERE d.owner_user_id = ? AND n.owner_user_id = ? ORDER BY d.id DESC",
                    (user_id, user_id),
                ).fetchall()
            )

    def get_development(self, development_id: str, user_id: int) -> DbRow | None:
        with self._db.connect() as conn:
            row: DbRow | None = conn.execute(
                f"SELECT {_DEVELOPMENT_FIELDS} FROM tool_developments d "
                "JOIN codex_nodes n ON n.node_id = d.node_id "
                "WHERE d.development_id = ? AND d.owner_user_id = ? AND n.owner_user_id = ?",
                (development_id, user_id, user_id),
            ).fetchone()
        return row

    def create_development(
        self,
        development_id: str,
        user_id: int,
        node_id: str,
        cwd: str,
        name: str,
        kind: str,
        data_sources: str,
        template_id: str,
        sample_id: str,
    ) -> str | None:
        with self._db.transaction() as conn:
            conn.execute(
                "INSERT INTO tool_developments"
                "(development_id, owner_user_id, node_id, cwd, name, kind, data_sources, template_id, sample_id) "
                "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (node_id, cwd) DO NOTHING",
                (
                    development_id,
                    user_id,
                    node_id,
                    cwd,
                    name,
                    kind,
                    data_sources,
                    template_id,
                    sample_id,
                ),
            )
            row = conn.execute(
                "SELECT development_id FROM tool_developments "
                "WHERE node_id = ? AND cwd = ? AND owner_user_id = ?",
                (node_id, cwd, user_id),
            ).fetchone()
        return str(row["development_id"]) if row else None

    def bind_development(self, development_id: str, user_id: int, thread_id: str) -> None:
        with self._db.transaction() as conn:
            conn.execute(
                "UPDATE tool_developments SET thread_id = ? WHERE development_id = ? "
                "AND owner_user_id = ? AND thread_id IS NULL AND NOT EXISTS "
                "(SELECT 1 FROM tool_developments other WHERE "
                "other.node_id = tool_developments.node_id AND other.thread_id = ?)",
                (thread_id, development_id, user_id, thread_id),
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

    def delete(self, tool_id: str) -> None:
        with self._db.transaction() as conn:
            conn.execute("DELETE FROM published_tools WHERE tool_id = ?", (tool_id,))
