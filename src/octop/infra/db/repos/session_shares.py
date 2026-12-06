"""Persistence for per-session sharing grants and approval requests."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any

from octop.infra.db.pool import DatabasePool
from octop.infra.db.repos._base import DbRow, map_rows, now_ts
from octop.infra.utils.ulid import new_ulid


@dataclass(frozen=True)
class SessionShareRow:
    id: int
    share_id: str
    session_kind: str
    resource_id: str
    session_id: str
    owner_user_id: int
    subject_type: str
    subject_id: str
    permission: str
    status: str
    requested_by: int
    reviewed_by: int | None
    created_at: int
    updated_at: int
    question: str | None = None

    @classmethod
    def from_row(cls, row: DbRow) -> SessionShareRow:
        return cls(
            id=int(row["id"]),
            share_id=str(row["share_id"]),
            session_kind=str(row["session_kind"]),
            resource_id=str(row["resource_id"] or ""),
            session_id=str(row["session_id"]),
            owner_user_id=int(row["owner_user_id"]),
            subject_type=str(row["subject_type"]),
            subject_id=str(row["subject_id"]),
            permission=str(row["permission"]),
            status=str(row["status"]),
            requested_by=int(row["requested_by"]),
            reviewed_by=int(row["reviewed_by"]) if row["reviewed_by"] is not None else None,
            created_at=int(row["created_at"]),
            updated_at=int(row["updated_at"]),
            question=row["question"],
        )


@dataclass(frozen=True)
class SessionShareRequestRow:
    id: int
    request_id: str
    share_id: str | None
    session_kind: str
    resource_id: str
    session_id: str
    owner_user_id: int
    requester_user_id: int
    subject_type: str
    subject_id: str
    requested_permission: str
    status: str
    reason: str | None
    reviewed_by: int | None
    created_at: int
    updated_at: int

    @classmethod
    def from_row(cls, row: DbRow) -> SessionShareRequestRow:
        return cls(
            id=int(row["id"]),
            request_id=str(row["request_id"]),
            share_id=str(row["share_id"]) if row["share_id"] is not None else None,
            session_kind=str(row["session_kind"]),
            resource_id=str(row["resource_id"] or ""),
            session_id=str(row["session_id"]),
            owner_user_id=int(row["owner_user_id"]),
            requester_user_id=int(row["requester_user_id"]),
            subject_type=str(row["subject_type"]),
            subject_id=str(row["subject_id"]),
            requested_permission=str(row["requested_permission"]),
            status=str(row["status"]),
            reason=str(row["reason"]) if row["reason"] is not None else None,
            reviewed_by=int(row["reviewed_by"]) if row["reviewed_by"] is not None else None,
            created_at=int(row["created_at"]),
            updated_at=int(row["updated_at"]),
        )


class SessionShareRepo:
    def __init__(self, db: DatabasePool) -> None:
        self._db = db

    def get_by_id(self, share_id: str) -> SessionShareRow | None:
        with self._db.read() as conn:
            row = conn.execute(
                "SELECT * FROM session_shares WHERE share_id = ?", (share_id,)
            ).fetchone()
        return SessionShareRow.from_row(row) if row else None

    def get_for_subject(
        self,
        *,
        session_kind: str,
        resource_id: str = "",
        session_id: str,
        subject_type: str,
        subject_id: str,
    ) -> SessionShareRow | None:
        with self._db.read() as conn:
            row = conn.execute(
                "SELECT * FROM session_shares WHERE session_kind = ? AND resource_id = ? AND session_id = ? "
                "AND subject_type = ? AND subject_id = ?",
                (session_kind, resource_id, session_id, subject_type, subject_id),
            ).fetchone()
        return SessionShareRow.from_row(row) if row else None

    def list_for_session(
        self,
        *,
        session_kind: str,
        resource_id: str = "",
        session_id: str,
        include_inactive: bool = False,
    ) -> list[SessionShareRow]:
        query = "SELECT * FROM session_shares WHERE session_kind = ? AND resource_id = ? AND session_id = ?"
        params: list[Any] = [session_kind, resource_id, session_id]
        if not include_inactive:
            query += " AND status = 'active'"
        query += " ORDER BY created_at, id"
        with self._db.read() as conn:
            rows = conn.execute(query, params).fetchall()
        return map_rows(rows, SessionShareRow)

    def list_for_subject(
        self, *, subject_type: str, subject_id: str, limit: int = 100
    ) -> list[SessionShareRow]:
        with self._db.read() as conn:
            rows = conn.execute(
                "SELECT * FROM session_shares WHERE subject_type = ? AND subject_id = ? "
                "AND status = 'active' ORDER BY updated_at DESC LIMIT ?",
                (subject_type, subject_id, limit),
            ).fetchall()
        return map_rows(rows, SessionShareRow)

    def list_node_shares_for_user(self, user_id: int, node_id: str) -> list[SessionShareRow]:
        with self._db.read() as conn:
            rows = conn.execute(
                "SELECT s.* FROM session_shares s WHERE s.session_kind IN ('codex','claude','antigravity') "
                "AND s.resource_id = ? AND ((s.subject_type = 'user' AND s.subject_id = ?) "
                "OR (s.subject_type = 'agent' AND EXISTS (SELECT 1 FROM agents a "
                "WHERE a.agent_id = s.subject_id AND a.user_id = ?)) "
                "OR (s.subject_type IN ('codex_node','claude_node','antigravity_node') AND EXISTS "
                "(SELECT 1 FROM codex_nodes n WHERE n.node_id = s.subject_id AND n.owner_user_id = ?))) "
                "ORDER BY s.updated_at DESC, s.id DESC",
                (node_id, str(user_id), user_id, user_id),
            ).fetchall()
        return map_rows(rows, SessionShareRow)

    def upsert_share(
        self,
        *,
        session_kind: str,
        resource_id: str = "",
        session_id: str,
        owner_user_id: int,
        subject_type: str,
        subject_id: str,
        permission: str,
        requested_by: int,
        status: str = "active",
        reviewed_by: int | None = None,
        question: str | None = None,
    ) -> SessionShareRow:
        ts = now_ts()
        share_id = new_ulid()
        with self._db.transaction() as conn:
            conn.execute(
                "INSERT INTO session_shares(share_id, session_kind, resource_id, session_id, owner_user_id, "
                "subject_type, subject_id, permission, status, requested_by, reviewed_by, created_at, updated_at, question) "
                "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) "
                "ON CONFLICT(session_kind, resource_id, session_id, subject_type, subject_id) DO UPDATE SET "
                "owner_user_id = excluded.owner_user_id, permission = excluded.permission, "
                "status = excluded.status, requested_by = excluded.requested_by, "
                "reviewed_by = excluded.reviewed_by, updated_at = excluded.updated_at, "
                "question = excluded.question",
                (
                    share_id,
                    session_kind,
                    resource_id,
                    session_id,
                    owner_user_id,
                    subject_type,
                    subject_id,
                    permission,
                    status,
                    requested_by,
                    reviewed_by,
                    ts,
                    ts,
                    question,
                ),
            )
            row = conn.execute(
                "SELECT * FROM session_shares WHERE session_kind = ? AND resource_id = ? AND session_id = ? "
                "AND subject_type = ? AND subject_id = ?",
                (session_kind, resource_id, session_id, subject_type, subject_id),
            ).fetchone()
        if row is None:
            raise RuntimeError("session share upsert returned no row")
        return SessionShareRow.from_row(row)

    def update_question(self, share: SessionShareRow, question: str) -> None:
        with self._db.transaction() as conn:
            conn.execute(
                "UPDATE session_shares SET question = ?, updated_at = ? "
                "WHERE id = ? AND owner_user_id = ? AND status = 'active' "
                "AND (question IS NULL OR question <> ?)",
                (question, now_ts(), share.id, share.owner_user_id, question),
            )

    def set_status(
        self, share_id: str, *, status: str, reviewed_by: int | None = None
    ) -> SessionShareRow | None:
        ts = now_ts()
        with self._db.transaction() as conn:
            conn.execute(
                "UPDATE session_shares SET status = ?, reviewed_by = ?, updated_at = ? "
                "WHERE share_id = ?",
                (status, reviewed_by, ts, share_id),
            )
            row = conn.execute(
                "SELECT * FROM session_shares WHERE share_id = ?", (share_id,)
            ).fetchone()
        return SessionShareRow.from_row(row) if row else None

    def close_session(
        self, *, session_kind: str, resource_id: str = "", session_id: str, owner_user_id: int
    ) -> int:
        ts = now_ts()
        with self._db.transaction() as conn:
            cur = conn.execute(
                "UPDATE session_shares SET status = 'revoked', updated_at = ? "
                "WHERE session_kind = ? AND resource_id = ? AND session_id = ? AND owner_user_id = ? "
                "AND status != 'revoked'",
                (ts, session_kind, resource_id, session_id, owner_user_id),
            )
        return int(cur.rowcount or 0)

    def create_request(
        self,
        *,
        session_kind: str,
        resource_id: str = "",
        session_id: str,
        owner_user_id: int,
        requester_user_id: int,
        subject_type: str,
        subject_id: str,
        requested_permission: str,
        reason: str | None = None,
        status: str = "pending",
        share_id: str | None = None,
    ) -> SessionShareRequestRow:
        ts = now_ts()
        request_id = new_ulid()
        with self._db.transaction() as conn:
            if share_id and status == "pending":
                # Serialize retries against the original grant, including across API workers.
                if self._db.dialect == "postgresql":
                    conn.execute(
                        "SELECT share_id FROM session_shares WHERE share_id = ? FOR UPDATE",
                        (share_id,),
                    ).fetchone()
                pending = conn.execute(
                    "SELECT * FROM session_share_requests WHERE requester_user_id = ? "
                    "AND share_id = ? AND status = 'pending' ORDER BY id DESC LIMIT 1",
                    (requester_user_id, share_id),
                ).fetchone()
                if pending:
                    return SessionShareRequestRow.from_row(pending)
            conn.execute(
                "INSERT INTO session_share_requests(request_id, share_id, session_kind, resource_id, session_id, "
                "owner_user_id, requester_user_id, subject_type, subject_id, requested_permission, "
                "status, reason, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                (
                    request_id,
                    share_id,
                    session_kind,
                    resource_id,
                    session_id,
                    owner_user_id,
                    requester_user_id,
                    subject_type,
                    subject_id,
                    requested_permission,
                    status,
                    reason,
                    ts,
                    ts,
                ),
            )
            row = conn.execute(
                "SELECT * FROM session_share_requests WHERE request_id = ?", (request_id,)
            ).fetchone()
        if row is None:
            raise RuntimeError("session share request insert returned no row")
        return SessionShareRequestRow.from_row(row)

    def list_requests(
        self,
        *,
        owner_user_id: int | None = None,
        requester_user_id: int | None = None,
        status: str | None = None,
        limit: int = 100,
    ) -> list[SessionShareRequestRow]:
        if owner_user_id is None and requester_user_id is None:
            raise ValueError("one request owner is required")
        clauses: list[str] = []
        params: list[Any] = []
        if owner_user_id is not None:
            clauses.append("owner_user_id = ?")
            params.append(owner_user_id)
        if requester_user_id is not None:
            clauses.append("requester_user_id = ?")
            params.append(requester_user_id)
        if status is not None:
            clauses.append("status = ?")
            params.append(status)
        params.append(limit)
        with self._db.read() as conn:
            rows = conn.execute(
                "SELECT * FROM session_share_requests WHERE "
                + " AND ".join(clauses)
                + " ORDER BY created_at DESC, id DESC LIMIT ?",
                params,
            ).fetchall()
        return map_rows(rows, SessionShareRequestRow)

    def has_pending_request(
        self, *, session_kind: str, resource_id: str, session_id: str, requester_user_id: int
    ) -> bool:
        with self._db.read() as conn:
            row = conn.execute(
                "SELECT 1 FROM session_share_requests WHERE session_kind = ? AND resource_id = ? "
                "AND session_id = ? AND requester_user_id = ? AND status = 'pending' "
                "LIMIT 1",
                (session_kind, resource_id, session_id, requester_user_id),
            ).fetchone()
        return row is not None

    def get_request(self, request_id: str) -> SessionShareRequestRow | None:
        with self._db.read() as conn:
            row = conn.execute(
                "SELECT * FROM session_share_requests WHERE request_id = ?", (request_id,)
            ).fetchone()
        return SessionShareRequestRow.from_row(row) if row else None

    def update_request(
        self,
        request_id: str,
        *,
        status: str,
        reviewed_by: int | None = None,
        share_id: str | None = None,
    ) -> SessionShareRequestRow | None:
        ts = now_ts()
        with self._db.transaction() as conn:
            conn.execute(
                "UPDATE session_share_requests SET status = ?, reviewed_by = ?, share_id = COALESCE(?, share_id), "
                "updated_at = ? WHERE request_id = ?",
                (status, reviewed_by, share_id, ts, request_id),
            )
            row = conn.execute(
                "SELECT * FROM session_share_requests WHERE request_id = ?", (request_id,)
            ).fetchone()
        return SessionShareRequestRow.from_row(row) if row else None
