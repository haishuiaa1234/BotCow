"""Persistence for MCP Toolbox resources."""

from __future__ import annotations

import json
from typing import Any, cast

from octop.infra.db.pool import DatabasePool
from octop.infra.db.repos._base import DbRow, now_ts


class McpToolboxRepo:
    def __init__(self, db: DatabasePool) -> None:
        self._db = db

    def create_instance(
        self,
        instance_id: str,
        owner_user_id: int,
        name: str,
        mode: str,
        endpoint: str | None = None,
    ) -> None:
        now = now_ts()
        with self._db.transaction() as conn:
            conn.execute(
                "INSERT INTO mcp_toolbox_instances(instance_id, owner_user_id, name, mode, endpoint, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                (
                    instance_id,
                    owner_user_id,
                    name,
                    mode,
                    endpoint,
                    "running" if mode == "external" else "stopped",
                    now,
                    now,
                ),
            )

    def list_instances(self, owner_user_id: int) -> list[DbRow]:
        with self._db.read() as conn:
            return list(
                conn.execute(
                    "SELECT * FROM mcp_toolbox_instances WHERE owner_user_id = ? ORDER BY id DESC",
                    (owner_user_id,),
                ).fetchall()
            )

    def get_instance(self, instance_id: str, owner_user_id: int) -> DbRow:
        with self._db.read() as conn:
            row = conn.execute(
                "SELECT * FROM mcp_toolbox_instances WHERE instance_id = ? AND owner_user_id = ?",
                (instance_id, owner_user_id),
            ).fetchone()
        if row is None:
            raise KeyError(instance_id)
        return cast(DbRow, row)

    def sources_for_instance(self, instance_id: str, owner_user_id: int) -> list[DbRow]:
        with self._db.read() as conn:
            return list(
                conn.execute(
                    "SELECT * FROM mcp_toolbox_sources WHERE instance_id = ? AND owner_user_id = ? ORDER BY id",
                    (instance_id, owner_user_id),
                ).fetchall()
            )

    def tools_for_instance(self, instance_id: str, owner_user_id: int) -> list[DbRow]:
        with self._db.read() as conn:
            return list(
                conn.execute(
                    "SELECT t.* FROM mcp_toolbox_tools t JOIN mcp_toolbox_sources s ON s.source_id = t.source_id WHERE s.instance_id = ? AND t.owner_user_id = ? ORDER BY t.id",
                    (instance_id, owner_user_id),
                ).fetchall()
            )

    def create_source(
        self,
        source_id: str,
        instance_id: str,
        owner_user_id: int,
        name: str,
        database_type: str,
        credential_key: str,
    ) -> None:
        now = now_ts()
        with self._db.transaction() as conn:
            conn.execute(
                "INSERT INTO mcp_toolbox_sources(source_id, instance_id, owner_user_id, name, database_type, credential_key, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                (
                    source_id,
                    instance_id,
                    owner_user_id,
                    name,
                    database_type,
                    credential_key,
                    now,
                    now,
                ),
            )

    def list_sources(self, owner_user_id: int) -> list[DbRow]:
        with self._db.read() as conn:
            return list(
                conn.execute(
                    "SELECT * FROM mcp_toolbox_sources WHERE owner_user_id = ? ORDER BY id DESC",
                    (owner_user_id,),
                ).fetchall()
            )

    def create_tool(
        self,
        tool_id: str,
        source_id: str,
        owner_user_id: int,
        name: str,
        description: str,
        sql: str,
        parameters_json: str | dict[str, Any],
    ) -> None:
        now = now_ts()
        params = (
            parameters_json if isinstance(parameters_json, str) else json.dumps(parameters_json)
        )
        with self._db.transaction() as conn:
            conn.execute(
                "INSERT INTO mcp_toolbox_tools(tool_id, source_id, owner_user_id, name, description, sql, parameters_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
                (tool_id, source_id, owner_user_id, name, description, sql, params, now, now),
            )

    def list_tools(self, owner_user_id: int) -> list[DbRow]:
        with self._db.read() as conn:
            return list(
                conn.execute(
                    "SELECT * FROM mcp_toolbox_tools WHERE owner_user_id = ? ORDER BY id DESC",
                    (owner_user_id,),
                ).fetchall()
            )

    def get_tool(self, tool_id: str, *, owner_user_id: int) -> DbRow:
        with self._db.read() as conn:
            row = conn.execute(
                "SELECT * FROM mcp_toolbox_tools WHERE tool_id = ? AND owner_user_id = ?",
                (tool_id, owner_user_id),
            ).fetchone()
        if row is None:
            raise KeyError(tool_id)
        return cast(DbRow, row)

    def publish(
        self,
        publication_id: str,
        tool_id: str,
        owner_user_id: int,
        *,
        token_key: str,
        token_hash: str,
    ) -> int:
        now = now_ts()
        with self._db.transaction() as conn:
            row = conn.execute(
                "SELECT version FROM mcp_toolbox_tools WHERE tool_id = ? AND owner_user_id = ?",
                (tool_id, owner_user_id),
            ).fetchone()
            if row is None:
                raise KeyError(tool_id)
            version = int(row["version"]) + 1
            conn.execute(
                "UPDATE mcp_toolbox_tools SET version = ?, status = 'published', updated_at = ? WHERE tool_id = ?",
                (version, now, tool_id),
            )
            conn.execute(
                "INSERT INTO mcp_toolbox_publications(publication_id, tool_id, owner_user_id, version, api_enabled, token_key, token_hash, created_at, updated_at) VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?)",
                (publication_id, tool_id, owner_user_id, version, token_key, token_hash, now, now),
            )
        return version

    def get_publication(self, publication_id: str, owner_user_id: int) -> DbRow:
        with self._db.read() as conn:
            row = conn.execute(
                "SELECT * FROM mcp_toolbox_publications WHERE publication_id = ? AND owner_user_id = ?",
                (publication_id, owner_user_id),
            ).fetchone()
        if row is None:
            raise KeyError(publication_id)
        return cast(DbRow, row)

    def bind_agent(self, publication_id: str, agent_id: str, owner_user_id: int) -> None:
        with self._db.transaction() as conn:
            conn.execute(
                "INSERT INTO mcp_toolbox_agent_bindings(publication_id, agent_id, owner_user_id, created_at) VALUES (?, ?, ?, ?) ON CONFLICT(publication_id, agent_id) DO NOTHING",
                (publication_id, agent_id, owner_user_id, now_ts()),
            )

    def list_bindings(self, agent_id: str, owner_user_id: int) -> list[str]:
        with self._db.read() as conn:
            rows = conn.execute(
                "SELECT b.publication_id FROM mcp_toolbox_agent_bindings b JOIN mcp_toolbox_publications p ON p.publication_id = b.publication_id WHERE b.agent_id = ? AND b.owner_user_id = ? AND p.enabled = 1 ORDER BY b.publication_id",
                (agent_id, owner_user_id),
            ).fetchall()
        return [str(row["publication_id"]) for row in rows]

    def list_binding_contexts(self, agent_id: str, owner_user_id: int) -> list[DbRow]:
        with self._db.read() as conn:
            return list(
                conn.execute(
                    """
                    SELECT p.publication_id, p.token_key, p.enabled, p.api_enabled,
                           t.name AS tool_name, i.endpoint, i.status AS instance_status
                    FROM mcp_toolbox_agent_bindings b
                    JOIN mcp_toolbox_publications p ON p.publication_id = b.publication_id
                    JOIN mcp_toolbox_tools t ON t.tool_id = p.tool_id
                    JOIN mcp_toolbox_sources s ON s.source_id = t.source_id
                    JOIN mcp_toolbox_instances i ON i.instance_id = s.instance_id
                    WHERE b.agent_id = ? AND b.owner_user_id = ? AND p.enabled = 1
                    ORDER BY p.publication_id
                    """,
                    (agent_id, owner_user_id),
                ).fetchall()
            )

    def get_publication_context(self, publication_id: str) -> DbRow | None:
        with self._db.read() as conn:
            return cast(
                DbRow | None,
                conn.execute(
                    """
                SELECT p.*, t.name AS tool_name, t.description, t.sql, t.parameters_json,
                       s.source_id, s.database_type, i.endpoint, i.status AS instance_status
                FROM mcp_toolbox_publications p
                JOIN mcp_toolbox_tools t ON t.tool_id = p.tool_id
                JOIN mcp_toolbox_sources s ON s.source_id = t.source_id
                JOIN mcp_toolbox_instances i ON i.instance_id = s.instance_id
                WHERE p.publication_id = ?
                """,
                    (publication_id,),
                ).fetchone(),
            )

    def update_instance_status(self, instance_id: str, status: str, error: str = "") -> None:
        with self._db.transaction() as conn:
            conn.execute(
                "UPDATE mcp_toolbox_instances SET status = ?, last_error = ?, updated_at = ? WHERE instance_id = ?",
                (status, error, now_ts(), instance_id),
            )

    def set_instance_endpoint(self, instance_id: str, endpoint: str) -> None:
        with self._db.transaction() as conn:
            conn.execute(
                "UPDATE mcp_toolbox_instances SET endpoint = ?, updated_at = ? WHERE instance_id = ?",
                (endpoint, now_ts(), instance_id),
            )

    def list_publications(self, owner_user_id: int) -> list[DbRow]:
        with self._db.read() as conn:
            return list(
                conn.execute(
                    "SELECT p.publication_id, p.tool_id, p.version, p.enabled, p.api_enabled, "
                    "t.name, t.description FROM mcp_toolbox_publications p JOIN mcp_toolbox_tools t "
                    "ON t.tool_id = p.tool_id WHERE p.owner_user_id = ? ORDER BY p.id DESC",
                    (owner_user_id,),
                ).fetchall()
            )
