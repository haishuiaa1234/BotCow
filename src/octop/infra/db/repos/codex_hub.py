"""Codex Hub rows — teams, members, local Codex nodes, requirement tickets, shared sessions."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any

from octop.infra.db.pool import DatabasePool
from octop.infra.db.repos._base import DbRow, map_rows, now_ts


@dataclass(frozen=True)
class CodexTeamRow:
    pk: int
    team_id: str
    name: str
    description: str | None
    owner_user_id: int
    created_at: int
    updated_at: int

    @classmethod
    def from_row(cls, r: DbRow) -> CodexTeamRow:
        return cls(
            pk=int(r["id"]),
            team_id=str(r["team_id"]),
            name=str(r["name"]),
            description=r["description"],
            owner_user_id=int(r["owner_user_id"]),
            created_at=int(r["created_at"]),
            updated_at=int(r["updated_at"]),
        )


@dataclass(frozen=True)
class CodexMemberRow:
    team_id: str
    user_id: int
    role: str
    created_at: int
    username: str
    display_name: str | None

    @classmethod
    def from_row(cls, r: DbRow) -> CodexMemberRow:
        return cls(
            team_id=str(r["team_id"]),
            user_id=int(r["user_id"]),
            role=str(r["role"]),
            created_at=int(r["created_at"]),
            username=str(r["username"]),
            display_name=r["display_name"],
        )


@dataclass(frozen=True)
class CodexNodeRow:
    pk: int
    node_id: str
    team_id: str
    owner_user_id: int
    name: str
    token_hash: str
    shared: bool
    hostname: str | None
    platform: str | None
    codex_version: str | None
    last_seen_at: int | None
    created_at: int
    updated_at: int

    @classmethod
    def from_row(cls, r: DbRow) -> CodexNodeRow:
        return cls(
            pk=int(r["id"]),
            node_id=str(r["node_id"]),
            team_id=str(r["team_id"]),
            owner_user_id=int(r["owner_user_id"]),
            name=str(r["name"]),
            token_hash=str(r["token_hash"]),
            shared=bool(int(r["shared"] or 0)),
            hostname=r["hostname"],
            platform=r["platform"],
            codex_version=r["codex_version"],
            last_seen_at=r["last_seen_at"],
            created_at=int(r["created_at"]),
            updated_at=int(r["updated_at"]),
        )


@dataclass(frozen=True)
class CodexEnrollmentRow:
    enrollment_id: str
    node_id: str
    owner_user_id: int
    code_hash: str
    created_at: int
    expires_at: int
    consumed_at: int | None

    @classmethod
    def from_row(cls, r: DbRow) -> CodexEnrollmentRow:
        return cls(
            enrollment_id=str(r["enrollment_id"]),
            node_id=str(r["node_id"]),
            owner_user_id=int(r["owner_user_id"]),
            code_hash=str(r["code_hash"]),
            created_at=int(r["created_at"]),
            expires_at=int(r["expires_at"]),
            consumed_at=int(r["consumed_at"]) if r["consumed_at"] is not None else None,
        )


@dataclass(frozen=True)
class CodexRequirementRow:
    pk: int
    requirement_id: str
    number: str
    node_id: str
    thread_id: str
    title: str
    content: str
    status: str
    progress: int
    result: str | None
    events: str
    created_by: int
    created_at: int
    updated_at: int

    @classmethod
    def from_row(cls, r: DbRow) -> CodexRequirementRow:
        return cls(
            pk=int(r["id"]),
            requirement_id=str(r["requirement_id"]),
            number=str(r["number"]),
            node_id=str(r["node_id"]),
            thread_id=str(r["thread_id"]),
            title=str(r["title"]),
            content=str(r["content"]),
            status=str(r["status"]),
            progress=int(r["progress"] or 0),
            result=r["result"],
            events=str(r["events"] or "[]"),
            created_by=int(r["created_by"]),
            created_at=int(r["created_at"]),
            updated_at=int(r["updated_at"]),
        )


@dataclass(frozen=True)
class CodexShareRow:
    """A shared session; ``snapshot`` (JSON) is only loaded by ``get_share``."""

    pk: int
    share_id: str
    owner_user_id: int
    owner_username: str | None
    owner_display_name: str | None
    node_id: str
    node_name: str | None
    thread_id: str
    title: str
    description: str | None
    cwd: str | None
    model: str | None
    turn_count: int
    fork_count: int
    created_at: int
    updated_at: int
    snapshot: str | None = None

    @classmethod
    def from_row(cls, r: DbRow) -> CodexShareRow:
        keys = r.keys()
        return cls(
            pk=int(r["id"]),
            share_id=str(r["share_id"]),
            owner_user_id=int(r["owner_user_id"]),
            owner_username=r["owner_username"],
            owner_display_name=r["owner_display_name"],
            node_id=str(r["node_id"]),
            node_name=r["node_name"],
            thread_id=str(r["thread_id"]),
            title=str(r["title"]),
            description=r["description"],
            cwd=r["cwd"],
            model=r["model"],
            turn_count=int(r["turn_count"] or 0),
            fork_count=int(r["fork_count"] or 0),
            created_at=int(r["created_at"]),
            updated_at=int(r["updated_at"]),
            snapshot=r["snapshot"] if "snapshot" in keys else None,
        )


_SHARE_COLUMNS = (
    "s.id, s.share_id, s.owner_user_id, u.username AS owner_username, "
    "u.display_name AS owner_display_name, s.node_id, n.name AS node_name, s.thread_id, "
    "s.title, s.description, s.cwd, s.model, s.turn_count, s.fork_count, "
    "s.created_at, s.updated_at"
)
_SHARE_FROM = (
    "FROM codex_shares s JOIN users u ON u.id = s.owner_user_id "
    "LEFT JOIN codex_nodes n ON n.node_id = s.node_id"
)

_MEMBER_SELECT = (
    "SELECT m.team_id, m.user_id, m.role, m.created_at, u.username, u.display_name "
    "FROM codex_team_members m JOIN users u ON u.id = m.user_id"
)


class CodexHubRepo:
    def __init__(self, db: DatabasePool) -> None:
        self._db = db

    def refresh_enrollment(self, intent: CodexEnrollmentRow) -> bool:
        with self._db.transaction() as conn:
            cur = conn.execute(
                "UPDATE codex_enrollments SET enrollment_id = ?, code_hash = ?, created_at = ?, "
                "expires_at = ?, consumed_at = NULL WHERE node_id = ? AND owner_user_id = ? "
                "AND EXISTS (SELECT 1 FROM codex_nodes n WHERE n.node_id = ? "
                "AND n.last_seen_at IS NULL)",
                (
                    intent.enrollment_id,
                    intent.code_hash,
                    intent.created_at,
                    intent.expires_at,
                    intent.node_id,
                    intent.owner_user_id,
                    intent.node_id,
                ),
            )
            return bool(cur.rowcount == 1)

    def get_enrollment(self, enrollment_id: str) -> CodexEnrollmentRow | None:
        with self._db.read() as conn:
            row = conn.execute(
                "SELECT * FROM codex_enrollments WHERE enrollment_id = ?", (enrollment_id,)
            ).fetchone()
        return CodexEnrollmentRow.from_row(row) if row else None

    def has_enrollment(self, node_id: str) -> bool:
        with self._db.read() as conn:
            return (
                conn.execute(
                    "SELECT 1 FROM codex_enrollments WHERE node_id = ?", (node_id,)
                ).fetchone()
                is not None
            )

    def redeem_enrollment(
        self, code_hash: str, token_hash: str, *, now: int, existing_token_hash: str | None = None
    ) -> tuple[str, bool] | None:
        with self._db.transaction() as conn:
            row = conn.execute(
                "UPDATE codex_enrollments SET consumed_at = ? WHERE code_hash = ? "
                "AND consumed_at IS NULL AND expires_at > ? AND EXISTS ("
                "SELECT 1 FROM codex_nodes n JOIN codex_team_members m "
                "ON m.team_id = n.team_id AND m.user_id = n.owner_user_id "
                "JOIN users u ON u.id = m.user_id "
                "WHERE n.node_id = codex_enrollments.node_id AND n.last_seen_at IS NULL "
                "AND m.role <> 'viewer' AND u.disabled = 0) RETURNING node_id",
                (now, code_hash, now),
            ).fetchone()
            if row is None:
                return None
            node_id = str(row["node_id"])
            if existing_token_hash is not None:
                existing = conn.execute(
                    "SELECT existing.node_id FROM codex_nodes existing "
                    "JOIN codex_nodes pending ON pending.team_id = existing.team_id "
                    "AND pending.owner_user_id = existing.owner_user_id "
                    "WHERE pending.node_id = ? AND existing.token_hash = ?",
                    (node_id, existing_token_hash),
                ).fetchone()
                if existing is not None:
                    # Reinstalling consumes the grant and retires its unused placeholder.
                    existing_id = str(existing["node_id"])
                    if existing_id != node_id:
                        conn.execute("DELETE FROM codex_nodes WHERE node_id = ?", (node_id,))
                    return existing_id, True
            conn.execute(
                "UPDATE codex_nodes SET token_hash = ?, updated_at = ? WHERE node_id = ?",
                (token_hash, now, node_id),
            )
            return node_id, False

    # ── teams ────────────────────────────────────────────────────────────

    def create_team(
        self, *, team_id: str, name: str, description: str | None, owner_user_id: int
    ) -> CodexTeamRow:
        ts = now_ts()
        with self._db.transaction() as conn:
            conn.execute(
                "INSERT INTO codex_teams(team_id, name, description, owner_user_id, "
                "created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
                (team_id, name, description, owner_user_id, ts, ts),
            )
            conn.execute(
                "INSERT INTO codex_team_members(team_id, user_id, role, created_at) "
                "VALUES (?, ?, 'owner', ?)",
                (team_id, owner_user_id, ts),
            )
        row = self.get_team(team_id)
        assert row is not None  # noqa: S101
        return row

    def get_team(self, team_id: str) -> CodexTeamRow | None:
        with self._db.read() as conn:
            r = conn.execute("SELECT * FROM codex_teams WHERE team_id = ?", (team_id,)).fetchone()
        return CodexTeamRow.from_row(r) if r else None

    def list_teams_for_user(self, user_id: int) -> list[CodexTeamRow]:
        with self._db.read() as conn:
            rows = conn.execute(
                "SELECT t.* FROM codex_teams t JOIN codex_team_members m "
                "ON m.team_id = t.team_id WHERE m.user_id = ? ORDER BY t.created_at, t.id",
                (user_id,),
            ).fetchall()
        return map_rows(rows, CodexTeamRow)

    def update_team(self, team_id: str, *, name: str, description: str | None) -> None:
        with self._db.transaction() as conn:
            conn.execute(
                "UPDATE codex_teams SET name = ?, description = ?, updated_at = ? "
                "WHERE team_id = ?",
                (name, description, now_ts(), team_id),
            )

    def delete_team(self, team_id: str) -> None:
        with self._db.transaction() as conn:
            conn.execute(
                "DELETE FROM codex_requirements WHERE node_id IN "
                "(SELECT node_id FROM codex_nodes WHERE team_id = ?)",
                (team_id,),
            )
            conn.execute("DELETE FROM codex_nodes WHERE team_id = ?", (team_id,))
            conn.execute("DELETE FROM codex_team_members WHERE team_id = ?", (team_id,))
            conn.execute("DELETE FROM codex_teams WHERE team_id = ?", (team_id,))

    # ── members ──────────────────────────────────────────────────────────

    def list_members(self, team_id: str) -> list[CodexMemberRow]:
        with self._db.read() as conn:
            rows = conn.execute(
                f"{_MEMBER_SELECT} WHERE m.team_id = ? ORDER BY m.created_at, u.username",
                (team_id,),
            ).fetchall()
        return map_rows(rows, CodexMemberRow)

    def get_member(self, team_id: str, user_id: int) -> CodexMemberRow | None:
        with self._db.read() as conn:
            r = conn.execute(
                f"{_MEMBER_SELECT} WHERE m.team_id = ? AND m.user_id = ?",
                (team_id, user_id),
            ).fetchone()
        return CodexMemberRow.from_row(r) if r else None

    def upsert_member(self, team_id: str, user_id: int, role: str) -> None:
        with self._db.transaction() as conn:
            updated = conn.execute(
                "UPDATE codex_team_members SET role = ? WHERE team_id = ? AND user_id = ?",
                (role, team_id, user_id),
            ).rowcount
            if not updated:
                conn.execute(
                    "INSERT INTO codex_team_members(team_id, user_id, role, created_at) "
                    "VALUES (?, ?, ?, ?)",
                    (team_id, user_id, role, now_ts()),
                )

    def remove_member(self, team_id: str, user_id: int) -> None:
        with self._db.transaction() as conn:
            conn.execute(
                "DELETE FROM codex_team_members WHERE team_id = ? AND user_id = ?",
                (team_id, user_id),
            )

    # ── nodes ────────────────────────────────────────────────────────────

    def create_node(
        self,
        *,
        node_id: str,
        team_id: str,
        owner_user_id: int,
        name: str,
        token_hash: str,
        shared: bool,
        platform: str | None = None,
        enrollment: CodexEnrollmentRow | None = None,
    ) -> CodexNodeRow:
        ts = now_ts()
        with self._db.transaction() as conn:
            conn.execute(
                "INSERT INTO codex_nodes(node_id, team_id, owner_user_id, name, token_hash, "
                "shared, platform, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
                (
                    node_id,
                    team_id,
                    owner_user_id,
                    name,
                    token_hash,
                    1 if shared else 0,
                    platform,
                    ts,
                    ts,
                ),
            )
            if enrollment is not None:
                conn.execute(
                    "INSERT INTO codex_enrollments(enrollment_id, node_id, owner_user_id, "
                    "code_hash, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)",
                    (
                        enrollment.enrollment_id,
                        node_id,
                        owner_user_id,
                        enrollment.code_hash,
                        enrollment.created_at,
                        enrollment.expires_at,
                    ),
                )
        row = self.get_node(node_id)
        assert row is not None  # noqa: S101
        return row

    def get_node(self, node_id: str) -> CodexNodeRow | None:
        with self._db.read() as conn:
            r = conn.execute("SELECT * FROM codex_nodes WHERE node_id = ?", (node_id,)).fetchone()
        return CodexNodeRow.from_row(r) if r else None

    def get_node_by_token_hash(self, token_hash: str) -> CodexNodeRow | None:
        with self._db.connect() as conn:
            r = conn.execute(
                "SELECT * FROM codex_nodes WHERE token_hash = ?", (token_hash,)
            ).fetchone()
        return CodexNodeRow.from_row(r) if r else None

    def list_nodes(self, team_id: str) -> list[CodexNodeRow]:
        with self._db.read() as conn:
            rows = conn.execute(
                "SELECT * FROM codex_nodes WHERE team_id = ? ORDER BY created_at, id",
                (team_id,),
            ).fetchall()
        return map_rows(rows, CodexNodeRow)

    def list_owned_nodes(self, user_id: int) -> list[CodexNodeRow]:
        with self._db.read() as conn:
            rows = conn.execute(
                "SELECT n.* FROM codex_nodes n JOIN codex_team_members m "
                "ON m.team_id = n.team_id AND m.user_id = n.owner_user_id "
                "WHERE n.owner_user_id = ? ORDER BY n.name, n.id",
                (user_id,),
            ).fetchall()
        return map_rows(rows, CodexNodeRow)

    def list_all_nodes(self) -> list[CodexNodeRow]:
        with self._db.read() as conn:
            rows = conn.execute("SELECT * FROM codex_nodes ORDER BY name, id").fetchall()
        return map_rows(rows, CodexNodeRow)

    def update_node(self, node_id: str, *, name: str, shared: bool) -> None:
        with self._db.transaction() as conn:
            conn.execute(
                "UPDATE codex_nodes SET name = ?, shared = ?, updated_at = ? WHERE node_id = ?",
                (name, 1 if shared else 0, now_ts(), node_id),
            )

    def set_node_token(self, node_id: str, token_hash: str) -> None:
        with self._db.transaction() as conn:
            conn.execute("DELETE FROM codex_enrollments WHERE node_id = ?", (node_id,))
            conn.execute(
                "UPDATE codex_nodes SET token_hash = ?, updated_at = ? WHERE node_id = ?",
                (token_hash, now_ts(), node_id),
            )

    def touch_node(
        self,
        node_id: str,
        *,
        hostname: str | None,
        platform: str | None,
        codex_version: str | None,
    ) -> None:
        with self._db.transaction() as conn:
            conn.execute(
                "UPDATE codex_nodes SET hostname = COALESCE(?, hostname), "
                "platform = COALESCE(?, platform), codex_version = COALESCE(?, codex_version), "
                "last_seen_at = ? WHERE node_id = ?",
                (hostname, platform, codex_version, now_ts(), node_id),
            )

    def delete_node(self, node_id: str) -> None:
        with self._db.transaction() as conn:
            conn.execute("DELETE FROM codex_requirements WHERE node_id = ?", (node_id,))
            conn.execute("DELETE FROM codex_nodes WHERE node_id = ?", (node_id,))

    # ── requirements ─────────────────────────────────────────────────────

    def create_requirement(
        self,
        *,
        requirement_id: str,
        number: str,
        node_id: str,
        thread_id: str,
        title: str,
        content: str,
        events: str,
        created_by: int,
        status: str = "submitted",
    ) -> CodexRequirementRow:
        ts = now_ts()
        with self._db.transaction() as conn:
            conn.execute(
                "INSERT INTO codex_requirements(requirement_id, number, node_id, thread_id, "
                "title, content, status, events, created_by, created_at, updated_at) "
                "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                (
                    requirement_id,
                    number,
                    node_id,
                    thread_id,
                    title,
                    content,
                    status,
                    events,
                    created_by,
                    ts,
                    ts,
                ),
            )
        row = self.get_requirement(node_id, thread_id)
        assert row is not None  # noqa: S101
        return row

    def get_requirement(self, node_id: str, thread_id: str) -> CodexRequirementRow | None:
        with self._db.connect() as conn:
            r = conn.execute(
                "SELECT * FROM codex_requirements WHERE node_id = ? AND thread_id = ?",
                (node_id, thread_id),
            ).fetchone()
        return CodexRequirementRow.from_row(r) if r else None

    def list_requirements(self, node_id: str) -> list[CodexRequirementRow]:
        with self._db.connect() as conn:
            rows = conn.execute(
                "SELECT * FROM codex_requirements WHERE node_id = ? ORDER BY updated_at DESC, id",
                (node_id,),
            ).fetchall()
        return map_rows(rows, CodexRequirementRow)

    def requirements_by_numbers(self, numbers: list[str]) -> list[CodexRequirementRow]:
        if not numbers:
            return []
        placeholders = ",".join("?" for _ in numbers)
        with self._db.read() as conn:
            rows = conn.execute(
                f"SELECT * FROM codex_requirements WHERE number IN ({placeholders}) "
                "ORDER BY updated_at DESC, id DESC",
                tuple(numbers),
            ).fetchall()
        return map_rows(rows, CodexRequirementRow)

    def list_submitted_requirements(self, user_id: int) -> list[CodexRequirementRow]:
        with self._db.read() as conn:
            rows = conn.execute(
                "SELECT * FROM codex_requirements WHERE created_by = ? "
                "ORDER BY updated_at DESC, id DESC",
                (user_id,),
            ).fetchall()
        return map_rows(rows, CodexRequirementRow)

    def update_requirement(
        self, requirement_id: str, *, title: str, content: str, events: str, status: str
    ) -> None:
        with self._db.transaction() as conn:
            conn.execute(
                "UPDATE codex_requirements SET title = ?, content = ?, events = ?, status = ?, "
                "updated_at = ?, progress = 0, result = NULL WHERE requirement_id = ?",
                (title, content, events, status, now_ts(), requirement_id),
            )

    def update_requirement_score(
        self,
        requirement_id: str,
        *,
        expected_events: str,
        events: str,
        status: str,
        progress: int,
        result: str | None,
    ) -> None:
        """Do not overwrite an edit/withdrawal made while the platform GET was pending."""
        with self._db.transaction() as conn:
            conn.execute(
                "UPDATE codex_requirements SET events = ?, status = ?, updated_at = ?, progress = ?, result = ? "
                "WHERE requirement_id = ? AND events = ?",
                (events, status, now_ts(), progress, result, requirement_id, expected_events),
            )

    def delete_requirement(self, requirement_id: str) -> None:
        with self._db.transaction() as conn:
            conn.execute(
                "DELETE FROM codex_requirements WHERE requirement_id = ?", (requirement_id,)
            )

    def save_requirement_handoff(
        self,
        requirement_id: str,
        *,
        expected_events: str,
        events: str,
        key: str,
        value: str,
        transfer_before: str,
        transfer_after: str,
    ) -> bool:
        """Persist a target snapshot and its source event in the same transaction."""
        with self._db.transaction() as conn:
            transfer = conn.execute(
                "SELECT value FROM settings WHERE key = ?",
                (f"codex_requirement_transfer:{requirement_id}",),
            ).fetchone()
            if transfer is None or transfer["value"] != transfer_before:
                return False
            updated = conn.execute(
                "UPDATE codex_requirements SET events = ?, updated_at = ? "
                "WHERE requirement_id = ? AND events = ?",
                (events, now_ts(), requirement_id, expected_events),
            )
            if not updated.rowcount:
                return False
            conn.execute(
                "INSERT INTO settings(key, value) VALUES (?, ?) "
                "ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                (key, value),
            )
            conn.execute(
                "UPDATE settings SET value = ? WHERE key = ?",
                (transfer_after, f"codex_requirement_transfer:{requirement_id}"),
            )
        return True

    def list_requirement_transfers(self) -> list[str]:
        prefix = "codex_requirement_transfer:"
        with self._db.read() as conn:
            rows = conn.execute(
                "SELECT value FROM settings WHERE substr(key, 1, ?) = ?", (len(prefix), prefix)
            ).fetchall()
        return [str(row["value"]) for row in rows]

    def compare_requirement_transfer(
        self, requirement_id: str, before: str | None, after: str
    ) -> bool:
        key = f"codex_requirement_transfer:{requirement_id}"
        with self._db.transaction() as conn:
            if before is None:
                updated = conn.execute(
                    "INSERT INTO settings(key, value) VALUES (?, ?) ON CONFLICT(key) DO NOTHING",
                    (key, after),
                )
            else:
                updated = conn.execute(
                    "UPDATE settings SET value = ? WHERE key = ? AND value = ?",
                    (after, key, before),
                )
        return bool(updated.rowcount)

    def list_requirement_handoffs(self, node_id: str) -> list[str]:
        prefix = f"codex_requirement_handoff:{node_id}:"
        with self._db.read() as conn:
            rows = conn.execute(
                "SELECT value FROM settings WHERE substr(key, 1, ?) = ?",
                (len(prefix), prefix),
            ).fetchall()
        return [str(row["value"]) for row in rows]

    # ── shared sessions ──────────────────────────────────────────────────

    def upsert_share(
        self,
        *,
        share_id: str,
        owner_user_id: int,
        node_id: str,
        thread_id: str,
        title: str,
        description: str | None,
        cwd: str | None,
        model: str | None,
        turn_count: int,
        snapshot: str,
    ) -> str:
        """Create a share, or refresh the existing one for this thread; returns its id."""
        ts = now_ts()
        with self._db.transaction() as conn:
            existing = conn.execute(
                "SELECT share_id FROM codex_shares WHERE node_id = ? AND thread_id = ?",
                (node_id, thread_id),
            ).fetchone()
            if existing is not None:
                conn.execute(
                    "UPDATE codex_shares SET owner_user_id = ?, title = ?, description = ?, "
                    "cwd = ?, model = ?, turn_count = ?, snapshot = ?, updated_at = ? "
                    "WHERE share_id = ?",
                    (
                        owner_user_id,
                        title,
                        description,
                        cwd,
                        model,
                        turn_count,
                        snapshot,
                        ts,
                        existing["share_id"],
                    ),
                )
                return str(existing["share_id"])
            conn.execute(
                "INSERT INTO codex_shares(share_id, owner_user_id, node_id, thread_id, title, "
                "description, cwd, model, turn_count, snapshot, fork_count, created_at, "
                "updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)",
                (
                    share_id,
                    owner_user_id,
                    node_id,
                    thread_id,
                    title,
                    description,
                    cwd,
                    model,
                    turn_count,
                    snapshot,
                    ts,
                    ts,
                ),
            )
        return share_id

    def list_shares(self) -> list[CodexShareRow]:
        with self._db.connect() as conn:
            rows = conn.execute(
                f"SELECT {_SHARE_COLUMNS} {_SHARE_FROM} ORDER BY s.updated_at DESC, s.id DESC"
            ).fetchall()
        return map_rows(rows, CodexShareRow)

    def get_share(self, share_id: str, *, with_snapshot: bool = False) -> CodexShareRow | None:
        cols = f"{_SHARE_COLUMNS}, s.snapshot" if with_snapshot else _SHARE_COLUMNS
        with self._db.connect() as conn:
            r = conn.execute(
                f"SELECT {cols} {_SHARE_FROM} WHERE s.share_id = ?", (share_id,)
            ).fetchone()
        return CodexShareRow.from_row(r) if r else None

    def find_share(self, node_id: str, thread_id: str) -> CodexShareRow | None:
        with self._db.connect() as conn:
            r = conn.execute(
                f"SELECT {_SHARE_COLUMNS} {_SHARE_FROM} WHERE s.node_id = ? AND s.thread_id = ?",
                (node_id, thread_id),
            ).fetchone()
        return CodexShareRow.from_row(r) if r else None

    def update_share(self, share_id: str, *, title: str, description: str | None) -> None:
        with self._db.transaction() as conn:
            conn.execute(
                "UPDATE codex_shares SET title = ?, description = ?, updated_at = ? "
                "WHERE share_id = ?",
                (title, description, now_ts(), share_id),
            )

    def delete_share(self, share_id: str) -> None:
        with self._db.transaction() as conn:
            conn.execute("DELETE FROM codex_share_forks WHERE share_id = ?", (share_id,))
            conn.execute("DELETE FROM codex_shares WHERE share_id = ?", (share_id,))

    def record_fork(self, *, share_id: str, user_id: int, node_id: str, thread_id: str) -> None:
        with self._db.transaction() as conn:
            conn.execute(
                "INSERT INTO codex_share_forks(node_id, thread_id, share_id, user_id, created_at) "
                "VALUES (?, ?, ?, ?, ?)",
                (node_id, thread_id, share_id, user_id, now_ts()),
            )
            conn.execute(
                "UPDATE codex_shares SET fork_count = fork_count + 1 WHERE share_id = ?",
                (share_id,),
            )

    def latest_expert_question(self, user_id: int, node_id: str, thread_id: str) -> str | None:
        with self._db.read() as conn:
            row = conn.execute(
                "SELECT question FROM codex_expert_turns "
                "WHERE user_id = ? AND node_id = ? AND thread_id = ? ORDER BY id DESC LIMIT 1",
                (user_id, node_id, thread_id),
            ).fetchone()
        return str(row["question"]) if row else None

    def fork_origin(self, node_id: str, thread_id: str) -> CodexShareRow | None:
        """The share a forked thread was started from, if it still exists."""
        with self._db.connect() as conn:
            r = conn.execute(
                f"SELECT {_SHARE_COLUMNS} {_SHARE_FROM} JOIN codex_share_forks f "
                "ON f.share_id = s.share_id WHERE f.node_id = ? AND f.thread_id = ?",
                (node_id, thread_id),
            ).fetchone()
        return CodexShareRow.from_row(r) if r else None

    def expert_turns(self, scope: tuple[int | None, str, str]) -> list[dict[str, Any]]:
        user_id, node_id, thread_id = scope
        user_filter = " AND t.user_id=?" if user_id is not None else ""
        params = (node_id, thread_id, user_id) if user_id is not None else (node_id, thread_id)
        with self._db.read() as conn:
            rows = conn.execute(
                "SELECT t.*, COALESCE(NULLIF(u.display_name, ''), u.username) AS author_name, "
                "COALESCE(NULLIF(asker.display_name, ''), asker.username) AS asker_name "
                "FROM codex_expert_turns t LEFT JOIN users u "
                "ON u.id = t.author_user_id AND t.author_user_id <> t.user_id "
                "LEFT JOIN users asker ON asker.id = t.user_id "
                f"WHERE t.node_id=? AND t.thread_id=?{user_filter} ORDER BY t.id",
                params,
            ).fetchall()
        return [dict(r) for r in rows]

    def reserve_expert_turns(
        self,
        scope: tuple[int, str, str],
        question_id: str,
        anchor: str,
        experts: list[tuple[str, str, int]],
        turn_index: int,
        question: str,
        owner: str,
        created_at: int,
        author: int | None = None,
    ) -> list[tuple[int, str]]:
        claimed: list[tuple[int, str]] = []
        with self._db.transaction() as conn:
            for agent_id, name, position in experts:
                row = conn.execute(
                    "INSERT INTO codex_expert_turns(user_id,node_id,thread_id,question_id,anchor,"
                    "agent_id,name,position,turn_index,question,status,run_owner,created_at,"
                    "author_user_id) VALUES(?,?,?,?,?,?,?,?,?,?,'running',?,?,?) "
                    "ON CONFLICT DO NOTHING RETURNING id",
                    (
                        *scope,
                        question_id,
                        anchor,
                        agent_id,
                        name,
                        position,
                        turn_index,
                        question,
                        owner,
                        created_at,
                        author,
                    ),
                ).fetchone()
                if row is not None:
                    claimed.append((int(row["id"]), agent_id))
        return claimed

    def finish_expert_turn(
        self, pk: int, status: str, answer: str, session_key: str | None
    ) -> None:
        with self._db.transaction() as conn:
            conn.execute(
                "UPDATE codex_expert_turns SET status=?, answer=?, session_key=?, "
                "completed_at=COALESCE(completed_at, ?) WHERE id=?",
                (status, answer, session_key, now_ts() if status == "completed" else None, pk),
            )

    def chat_expert_turns(self, scope: tuple[int | None, str, str]) -> list[dict[str, Any]]:
        user_id, source_agent_id, thread_id = scope
        user_filter = " AND t.user_id=?" if user_id is not None else ""
        params = (
            (source_agent_id, thread_id, user_id)
            if user_id is not None
            else (source_agent_id, thread_id)
        )
        with self._db.read() as conn:
            rows = conn.execute(
                "SELECT t.*, COALESCE(NULLIF(u.display_name, ''), u.username) AS author_name, "
                "COALESCE(NULLIF(asker.display_name, ''), asker.username) AS asker_name "
                "FROM chat_expert_turns t LEFT JOIN users u "
                "ON u.id = t.author_user_id AND t.author_user_id <> t.user_id "
                "LEFT JOIN users asker ON asker.id = t.user_id "
                f"WHERE t.source_agent_id=? AND t.thread_id=?{user_filter} ORDER BY t.id",
                params,
            ).fetchall()
        return [dict(r) for r in rows]

    def reserve_chat_expert_turns(
        self,
        scope: tuple[int, str, str],
        question_id: str,
        anchor: str,
        experts: list[tuple[str, str, int]],
        turn_index: int,
        question: str,
        owner: str,
        created_at: int,
        author: int | None = None,
    ) -> list[tuple[int, str]]:
        claimed: list[tuple[int, str]] = []
        with self._db.transaction() as conn:
            for agent_id, name, position in experts:
                row = conn.execute(
                    "INSERT INTO chat_expert_turns(user_id,source_agent_id,thread_id,question_id,"
                    "anchor,agent_id,name,position,turn_index,question,status,run_owner,created_at,"
                    "author_user_id) VALUES(?,?,?,?,?,?,?,?,?,?,'running',?,?,?) "
                    "ON CONFLICT DO NOTHING RETURNING id",
                    (
                        *scope,
                        question_id,
                        anchor,
                        agent_id,
                        name,
                        position,
                        turn_index,
                        question,
                        owner,
                        created_at,
                        author,
                    ),
                ).fetchone()
                if row is not None:
                    claimed.append((int(row["id"]), agent_id))
        return claimed

    def finish_chat_expert_turn(
        self, pk: int, status: str, answer: str, session_key: str | None
    ) -> None:
        with self._db.transaction() as conn:
            conn.execute(
                "UPDATE chat_expert_turns SET status=?, answer=?, session_key=?, "
                "completed_at=COALESCE(completed_at, ?) WHERE id=?",
                (status, answer, session_key, now_ts() if status == "completed" else None, pk),
            )
