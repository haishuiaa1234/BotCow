"""Workspace messaging — group chats bound to a conversation (``im_discussions``)."""

from __future__ import annotations

import json
from dataclasses import dataclass

from octop.infra.db.pool import DatabasePool
from octop.infra.db.repos._base import DbRow, now_ts


@dataclass(frozen=True)
class ImDiscussionRow:
    discussion_id: str
    kind: str
    agent_id: str | None
    node_id: str | None
    thread_id: str
    group_id: str
    owner_user_id: int
    title: str
    created_at: int

    @classmethod
    def from_row(cls, r: DbRow) -> ImDiscussionRow:
        return cls(
            discussion_id=str(r["discussion_id"]),
            kind=str(r["kind"]),
            agent_id=r["agent_id"],
            node_id=r["node_id"],
            thread_id=str(r["thread_id"]),
            group_id=str(r["group_id"]),
            owner_user_id=int(r["owner_user_id"]),
            title=str(r["title"]),
            created_at=int(r["created_at"]),
        )


class ImDiscussionRepo:
    def __init__(self, db: DatabasePool) -> None:
        self._db = db

    def create(
        self,
        *,
        discussion_id: str,
        kind: str,
        agent_id: str | None,
        node_id: str | None,
        thread_id: str,
        group_id: str,
        owner_user_id: int,
        title: str,
    ) -> ImDiscussionRow:
        with self._db.transaction() as conn:
            conn.execute(
                "INSERT INTO im_discussions (discussion_id, kind, agent_id, node_id, thread_id, "
                "group_id, owner_user_id, title, created_at) "
                "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
                (
                    discussion_id,
                    kind,
                    agent_id,
                    node_id,
                    thread_id,
                    group_id,
                    owner_user_id,
                    title,
                    now_ts(),
                ),
            )
        row = self.get(discussion_id)
        assert row is not None
        return row

    def get(self, discussion_id: str) -> ImDiscussionRow | None:
        return self._one("discussion_id = ?", (discussion_id,))

    def find(self, kind: str, thread_id: str) -> ImDiscussionRow | None:
        return self._one("kind = ? AND thread_id = ?", (kind, thread_id))

    def by_group(self, group_id: str) -> ImDiscussionRow | None:
        return self._one("group_id = ?", (group_id,))

    def expert_session(
        self, discussion_id: str, user_id: int, agent_id: str
    ) -> tuple[str, bool] | None:
        with self._db.read() as conn:
            row = conn.execute(
                "SELECT session_key, has_private_source FROM im_expert_sessions "
                "WHERE discussion_id = ? AND user_id = ? AND agent_id = ?",
                (discussion_id, user_id, agent_id),
            ).fetchone()
        return (str(row["session_key"]), bool(row["has_private_source"])) if row else None

    def bind_expert_session(
        self,
        discussion_id: str,
        user_id: int,
        agent_id: str,
        session_key: str,
        has_private_source: bool,
    ) -> None:
        with self._db.transaction() as conn:
            conn.execute(
                "INSERT INTO im_expert_sessions (discussion_id, user_id, agent_id, session_key, has_private_source) "
                "VALUES (?, ?, ?, ?, ?) ON CONFLICT (discussion_id, user_id, agent_id) DO UPDATE "
                "SET session_key = excluded.session_key, has_private_source = excluded.has_private_source",
                (discussion_id, user_id, agent_id, session_key, int(has_private_source)),
            )

    def add_task(
        self,
        task_id: str,
        discussion_id: str,
        recipient: str,
        instruction: str,
        *,
        answer_origin: str | None = None,
        answer_id: str = "",
        quote: str = "",
    ) -> bool:
        with self._db.transaction() as conn:
            inserted = conn.execute(
                "INSERT INTO im_collaboration_tasks "
                "(task_id, discussion_id, recipient, instruction, status, created_at) "
                "VALUES (?, ?, ?, ?, 'queued', ?) ON CONFLICT (task_id) DO NOTHING",
                (task_id, discussion_id, recipient, instruction, now_ts()),
            )
            if not inserted.rowcount:
                return False
            if answer_origin:
                conn.execute(
                    "INSERT INTO im_answer_questions (task_id, origin, answer_id, quote) VALUES (?, ?, ?, ?)",
                    (task_id, answer_origin, answer_id, quote),
                )
            return True

    def answer_questions(
        self, discussion_id: str, origin: str, answer_ids: list[str]
    ) -> list[dict[str, object]]:
        if not answer_ids:
            return []
        marks = ", ".join("?" for _ in answer_ids)
        with self._db.read() as conn:
            rows = conn.execute(
                "SELECT t.task_id, t.recipient, t.instruction, t.result, t.status, q.answer_id, q.quote "
                "FROM im_answer_questions q JOIN im_collaboration_tasks t ON t.task_id = q.task_id "
                f"WHERE t.discussion_id = ? AND q.origin = ? AND q.answer_id IN ({marks}) ORDER BY t.id",
                (discussion_id, origin, *answer_ids),
            ).fetchall()
        return [dict(row) for row in rows]

    def finish_task(
        self,
        task_id: str,
        status: str,
        result: str,
        steps_done: int,
        steps_total: int,
        execution: dict[str, str] | None,
    ) -> None:
        with self._db.transaction() as conn:
            conn.execute(
                "UPDATE im_collaboration_tasks SET status = ?, result = ?, steps_done = ?, steps_total = ?, execution = ? WHERE task_id = ?",
                (
                    status,
                    result,
                    steps_done,
                    steps_total,
                    json.dumps(execution) if execution else None,
                    task_id,
                ),
            )

    def list_tasks(
        self, discussion_id: str, limit: int, offset: int
    ) -> tuple[int, int, list[dict[str, object]]]:
        with self._db.read() as conn:
            counts = conn.execute(
                "SELECT COUNT(*) AS total, COUNT(CASE WHEN status = 'completed' THEN 1 END) AS completed "
                "FROM im_collaboration_tasks WHERE discussion_id = ?",
                (discussion_id,),
            ).fetchone()
            if not limit:
                return int(counts["total"]), int(counts["completed"]), []
            rows = conn.execute(
                "SELECT task_id, recipient, instruction, status, SUBSTR(result, 1, 2000) AS result, created_at, steps_done, steps_total, execution "
                "FROM im_collaboration_tasks WHERE discussion_id = ? ORDER BY id DESC LIMIT ? OFFSET ?",
                (discussion_id, limit, offset),
            ).fetchall()
        tasks = [
            dict(row, execution=json.loads(row["execution"]) if row["execution"] else None)
            for row in rows
        ]
        return int(counts["total"]), int(counts["completed"]), tasks

    def _one(self, where: str, args: tuple[str, ...]) -> ImDiscussionRow | None:
        with self._db.connect() as conn:
            r = conn.execute(f"SELECT * FROM im_discussions WHERE {where}", args).fetchone()
        return ImDiscussionRow.from_row(r) if r else None
