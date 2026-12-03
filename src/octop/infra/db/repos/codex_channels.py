"""Codex WeCom channel and source-session persistence."""

from __future__ import annotations

import uuid
from dataclasses import dataclass

from octop.infra.db.lease import unix_now_sql
from octop.infra.db.pool import DatabasePool
from octop.infra.db.repos._base import DbRow, bool_int, map_rows, now_ts, partial_updates


@dataclass(frozen=True)
class CodexChannelRow:
    id: int
    channel_id: str
    owner_user_id: int
    node_id: str
    kind: str
    name: str
    config_json: str
    session_scope: str
    fixed_thread_id: str | None
    enabled: bool
    runtime_lease_owner: str | None
    runtime_lease_token: str | None
    runtime_lease_until: int | None
    runtime_generation: int
    created_at: int
    updated_at: int

    @classmethod
    def from_row(cls, row: DbRow) -> CodexChannelRow:
        return cls(
            id=int(row["id"]),
            channel_id=str(row["channel_id"]),
            owner_user_id=int(row["owner_user_id"]),
            node_id=str(row["node_id"]),
            kind=str(row["kind"]),
            name=str(row["name"]),
            config_json=str(row["config_json"]),
            session_scope=str(row["session_scope"]),
            fixed_thread_id=row["fixed_thread_id"],
            enabled=bool(int(row["enabled"])),
            runtime_lease_owner=row["runtime_lease_owner"] or None,
            runtime_lease_token=row["runtime_lease_token"] or None,
            runtime_lease_until=(
                int(row["runtime_lease_until"]) if row["runtime_lease_until"] is not None else None
            ),
            runtime_generation=int(row["runtime_generation"] or 0),
            created_at=int(row["created_at"]),
            updated_at=int(row["updated_at"]),
        )


@dataclass(frozen=True)
class CodexChannelSessionRow:
    id: int
    channel_id: str
    source_key: str
    node_id: str
    thread_id: str
    last_active_at: int

    @classmethod
    def from_row(cls, row: DbRow) -> CodexChannelSessionRow:
        return cls(
            id=int(row["id"]),
            channel_id=str(row["channel_id"]),
            source_key=str(row["source_key"]),
            node_id=str(row["node_id"]),
            thread_id=str(row["thread_id"]),
            last_active_at=int(row["last_active_at"]),
        )


class CodexChannelRepo:
    def __init__(self, db: DatabasePool) -> None:
        self._db = db

    def create(
        self,
        *,
        channel_id: str,
        owner_user_id: int,
        node_id: str,
        name: str,
        session_scope: str,
        config_json: str,
        fixed_thread_id: str | None = None,
        enabled: bool = True,
    ) -> str:
        self._validate_scope(session_scope, fixed_thread_id)
        ts = now_ts()
        with self._db.transaction() as conn:
            conn.execute(
                "INSERT INTO codex_channels(channel_id, owner_user_id, node_id, kind, name, "
                "config_json, session_scope, fixed_thread_id, enabled, created_at, updated_at) "
                "VALUES (?, ?, ?, 'wecom-codex', ?, ?, ?, ?, ?, ?, ?)",
                (
                    channel_id,
                    owner_user_id,
                    node_id,
                    name,
                    config_json,
                    session_scope,
                    fixed_thread_id,
                    bool_int(enabled),
                    ts,
                    ts,
                ),
            )
        return channel_id

    @staticmethod
    def _validate_scope(session_scope: str, fixed_thread_id: str | None) -> None:
        if session_scope not in {"user", "group", "fixed"}:
            raise ValueError("session_scope must be user, group, or fixed")
        if session_scope == "fixed" and not (fixed_thread_id or "").strip():
            raise ValueError("fixed_thread_id is required for fixed scope")
        if session_scope != "fixed" and fixed_thread_id is not None:
            raise ValueError("fixed_thread_id is only valid for fixed scope")

    def get(self, channel_id: str) -> CodexChannelRow | None:
        with self._db.read() as conn:
            row = conn.execute(
                "SELECT * FROM codex_channels WHERE channel_id = ?", (channel_id,)
            ).fetchone()
        return CodexChannelRow.from_row(row) if row else None

    def list_by_owner(self, owner_user_id: int) -> list[CodexChannelRow]:
        with self._db.read() as conn:
            rows = conn.execute(
                "SELECT * FROM codex_channels WHERE owner_user_id = ? ORDER BY name, id",
                (owner_user_id,),
            ).fetchall()
        return map_rows(rows, CodexChannelRow)

    def list_all(self, *, include_disabled: bool = True) -> list[CodexChannelRow]:
        sql = "SELECT * FROM codex_channels"
        if not include_disabled:
            sql += " WHERE enabled = 1"
        sql += " ORDER BY name, id"
        with self._db.read() as conn:
            rows = conn.execute(sql).fetchall()
        return map_rows(rows, CodexChannelRow)

    def update(
        self,
        channel_id: str,
        *,
        name: str | None = None,
        node_id: str | None = None,
        config_json: str | None = None,
        session_scope: str | None = None,
        fixed_thread_id: str | None = None,
        enabled: bool | None = None,
        reset_sessions: bool = False,
    ) -> None:
        current = self.get(channel_id)
        if current is None:
            return
        scope = session_scope if session_scope is not None else current.session_scope
        fixed = fixed_thread_id if session_scope is not None else current.fixed_thread_id
        self._validate_scope(scope, fixed)
        fields, params = partial_updates(
            [
                ("name", name),
                ("node_id", node_id),
                ("config_json", config_json),
                ("session_scope", session_scope),
            ]
        )
        if session_scope is not None:
            fields.append("fixed_thread_id = ?")
            params.append(fixed)
        if enabled is not None:
            fields.append("enabled = ?")
            params.append(bool_int(enabled))
        if not fields:
            return
        fields.extend(["runtime_generation = runtime_generation + 1", "updated_at = ?"])
        params.extend([now_ts(), channel_id])
        with self._db.transaction() as conn:
            conn.execute(
                f"UPDATE codex_channels SET {', '.join(fields)} WHERE channel_id = ?", params
            )
            if (
                reset_sessions
                or (node_id is not None and node_id != current.node_id)
                or scope != current.session_scope
            ):
                conn.execute(
                    "DELETE FROM codex_channel_sessions WHERE channel_id = ?", (channel_id,)
                )

    def claim_runtime_lease(
        self, channel_id: str, *, owner: str, lease_seconds: int
    ) -> CodexChannelRow | None:
        now = unix_now_sql(self._db.dialect)
        with self._db.transaction() as conn:
            row = conn.execute(
                "UPDATE codex_channels SET runtime_lease_owner = ?, runtime_lease_token = ?, "
                f"runtime_lease_until = {now} + ? WHERE channel_id = ? AND enabled = 1 "
                f"AND (runtime_lease_until IS NULL OR runtime_lease_until < {now}) RETURNING *",
                (owner, uuid.uuid4().hex, lease_seconds, channel_id),
            ).fetchone()
        return CodexChannelRow.from_row(row) if row else None

    def renew_runtime_lease(
        self, channel_id: str, *, token: str, generation: int, lease_seconds: int
    ) -> bool:
        now = unix_now_sql(self._db.dialect)
        with self._db.transaction() as conn:
            result = conn.execute(
                f"UPDATE codex_channels SET runtime_lease_until = {now} + ? "
                "WHERE channel_id = ? AND runtime_lease_token = ? AND runtime_generation = ? "
                f"AND enabled = 1 AND runtime_lease_until >= {now}",
                (lease_seconds, channel_id, token, generation),
            )
        return int(result.rowcount or 0) == 1

    def release_runtime_lease(self, channel_id: str, *, token: str) -> None:
        with self._db.transaction() as conn:
            conn.execute(
                "UPDATE codex_channels SET runtime_lease_owner = NULL, runtime_lease_token = NULL, "
                "runtime_lease_until = NULL WHERE channel_id = ? AND runtime_lease_token = ?",
                (channel_id, token),
            )

    def delete(self, channel_id: str) -> None:
        with self._db.transaction() as conn:
            conn.execute("DELETE FROM codex_channels WHERE channel_id = ?", (channel_id,))

    def get_session(self, channel_id: str, source_key: str) -> CodexChannelSessionRow | None:
        with self._db.read() as conn:
            row = conn.execute(
                "SELECT * FROM codex_channel_sessions WHERE channel_id = ? AND source_key = ?",
                (channel_id, source_key),
            ).fetchone()
        return CodexChannelSessionRow.from_row(row) if row else None

    def list_sessions(self, channel_id: str) -> list[CodexChannelSessionRow]:
        with self._db.read() as conn:
            rows = conn.execute(
                "SELECT * FROM codex_channel_sessions WHERE channel_id = ? ORDER BY id",
                (channel_id,),
            ).fetchall()
        return map_rows(rows, CodexChannelSessionRow)

    def upsert_session(
        self, *, channel_id: str, source_key: str, node_id: str, thread_id: str
    ) -> CodexChannelSessionRow:
        ts = now_ts()
        with self._db.transaction() as conn:
            conn.execute(
                "INSERT INTO codex_channel_sessions(channel_id, source_key, node_id, thread_id, "
                "last_active_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(channel_id, source_key) DO "
                "UPDATE SET node_id = excluded.node_id, thread_id = excluded.thread_id, "
                "last_active_at = excluded.last_active_at",
                (channel_id, source_key, node_id, thread_id, ts),
            )
            row = conn.execute(
                "SELECT * FROM codex_channel_sessions WHERE channel_id = ? AND source_key = ?",
                (channel_id, source_key),
            ).fetchone()
        assert row is not None
        return CodexChannelSessionRow.from_row(row)

    def touch_session(self, channel_id: str, source_key: str) -> None:
        with self._db.transaction() as conn:
            conn.execute(
                "UPDATE codex_channel_sessions SET last_active_at = ? WHERE channel_id = ? "
                "AND source_key = ?",
                (now_ts(), channel_id, source_key),
            )
