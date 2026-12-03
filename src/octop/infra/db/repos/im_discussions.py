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
        parent_task_id: str | None = None,
        bot_id: str = "",
        asker_id: int | None = None,
        requester_id: int | None = None,
    ) -> bool:
        with self._db.transaction() as conn:
            inserted = conn.execute(
                "INSERT INTO im_collaboration_tasks "
                "(task_id, discussion_id, recipient, instruction, status, created_at, bot_id, "
                "asker_user_id) VALUES (?, ?, ?, ?, 'queued', ?, ?, ?) "
                "ON CONFLICT (task_id) DO NOTHING",
                (
                    task_id,
                    discussion_id,
                    recipient,
                    instruction,
                    now_ts(),
                    bot_id or None,
                    requester_id,
                ),
            )
            if not inserted.rowcount:
                return False
            if answer_origin:
                conn.execute(
                    "INSERT INTO im_answer_questions (task_id, origin, answer_id, quote) VALUES (?, ?, ?, ?)",
                    (task_id, answer_origin, answer_id, quote),
                )
                if asker_id is not None:
                    conn.execute(
                        "INSERT INTO im_answer_turns (task_id, parent_task_id, bot_user_id, asker_id) VALUES (?, ?, ?, ?)",
                        (task_id, parent_task_id, bot_id, asker_id),
                    )
            return True

    def direct_rooms(self, owner_id: int, peer_id: int) -> list[ImDiscussionRow]:
        with self._db.read() as conn:
            rows = conn.execute(
                "SELECT * FROM im_discussions WHERE owner_user_id=? AND kind='direct_collaboration' AND thread_id LIKE ?",
                (owner_id, f"{owner_id}/{peer_id}/%"),
            ).fetchall()
        return [ImDiscussionRow.from_row(row) for row in rows]

    def answer_history(
        self, discussion_id: str, origin: str, answer_id: str, quote: str, bot_id: str, parent: str
    ) -> list[dict[str, object]]:
        with self._db.read() as conn:
            rows = conn.execute(
                "WITH RECURSIVE history(task_id, parent_id, instruction, result, status, depth) AS ("
                "SELECT t.task_id, a.parent_task_id, t.instruction, t.result, t.status, 1 "
                "FROM im_collaboration_tasks t JOIN im_answer_questions q ON q.task_id=t.task_id "
                "LEFT JOIN im_answer_turns a ON a.task_id=t.task_id WHERE t.task_id=? AND t.discussion_id=? "
                "AND q.origin=? AND q.answer_id=? AND q.quote=? AND (a.bot_user_id=? OR a.bot_user_id IS NULL) UNION ALL "
                "SELECT t.task_id, a.parent_task_id, t.instruction, t.result, t.status, h.depth+1 FROM history h "
                "JOIN im_collaboration_tasks t ON t.task_id=h.parent_id LEFT JOIN im_answer_turns a ON a.task_id=t.task_id "
                "WHERE h.depth<15) SELECT instruction, result, status FROM history ORDER BY depth DESC",
                (parent, discussion_id, origin, answer_id, quote, bot_id),
            ).fetchall()
        return [dict(row) for row in rows]

    def take_answer_session(self, task_id: str, asker_id: int) -> str | None:
        # Only one child can append to this native history. Forks replay the selected exchanges.
        with self._db.transaction() as conn:
            row = conn.execute(
                "SELECT session_key FROM im_answer_turns WHERE task_id=? AND asker_id=?",
                (task_id, asker_id),
            ).fetchone()
            if (
                row
                and row["session_key"]
                and conn.execute(
                    "UPDATE im_answer_turns SET session_key=NULL WHERE task_id=? AND session_key=?",
                    (task_id, row["session_key"]),
                ).rowcount
            ):
                return str(row["session_key"])
        return None

    def save_answer_session(self, task_id: str, session_key: str) -> None:
        with self._db.transaction() as conn:
            conn.execute(
                "UPDATE im_answer_turns SET session_key=? WHERE task_id=?", (session_key, task_id)
            )

    def task_exists(self, discussion_id: str, task_id: str) -> bool:
        with self._db.read() as conn:
            return (
                conn.execute(
                    "SELECT 1 FROM im_collaboration_tasks WHERE discussion_id=? AND task_id=?",
                    (discussion_id, task_id),
                ).fetchone()
                is not None
            )

    def reserve_branch(
        self, task_id: str, group_id: str, owner_id: int, title: str, context: str, audience: str
    ) -> dict[str, object]:
        with self._db.transaction() as conn:
            conn.execute(
                "INSERT INTO im_task_branches (task_id, group_id, owner_user_id, title, shared_context, audience) "
                "VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (task_id) DO NOTHING",
                (task_id, group_id, owner_id, title, context, audience),
            )
            row = conn.execute(
                "SELECT * FROM im_task_branches WHERE task_id=?", (task_id,)
            ).fetchone()
            assert row is not None
            return dict(row)

    def branch_context(self, task_id: str) -> str:
        with self._db.read() as conn:
            row = conn.execute(
                "SELECT shared_context FROM im_task_branches WHERE task_id=?", (task_id,)
            ).fetchone()
        return str(row["shared_context"]) if row else ""

    def finish_branch(self, task_id: str) -> None:
        with self._db.transaction() as conn:
            conn.execute(
                "INSERT INTO im_discussions (discussion_id, kind, thread_id, group_id, owner_user_id, title, created_at) "
                "SELECT group_id, 'task_collaboration', task_id, group_id, owner_user_id, title, ? "
                "FROM im_task_branches WHERE task_id=? ON CONFLICT (kind,thread_id) DO NOTHING",
                (now_ts(), task_id),
            )

    def answer_questions(
        self, discussion_id: str, origin: str, answer_ids: list[str]
    ) -> list[dict[str, object]]:
        if not answer_ids:
            return []
        marks = ", ".join("?" for _ in answer_ids)
        with self._db.read() as conn:
            rows = conn.execute(
                "SELECT t.discussion_id, t.task_id, t.recipient, t.instruction, t.result, t.status, q.answer_id, q.quote, a.bot_user_id, a.parent_task_id, b.group_id AS branch_group "
                "FROM im_answer_questions q JOIN im_collaboration_tasks t ON t.task_id = q.task_id "
                "LEFT JOIN im_answer_turns a ON a.task_id=t.task_id LEFT JOIN im_discussions b "
                "ON b.kind='task_collaboration' AND b.thread_id=t.task_id "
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
                "UPDATE im_collaboration_tasks SET status = ?, result = ?, steps_done = ?, steps_total = ?, execution = ?, "
                "completed_at=COALESCE(completed_at, ?) WHERE task_id = ?",
                (
                    status,
                    result,
                    steps_done,
                    steps_total,
                    json.dumps(execution) if execution else None,
                    now_ts() if status == "completed" else None,
                    task_id,
                ),
            )

    def task_answer(self, discussion_id: str, task_id: str) -> dict[str, object] | None:
        with self._db.read() as conn:
            row = conn.execute(
                "SELECT t.*, q.answer_id AS source_answer_id, b.group_id AS branch_group, "
                "COALESCE(NULLIF(u.display_name, ''), u.username) AS asker_name "
                "FROM im_collaboration_tasks t LEFT JOIN users u ON u.id = t.asker_user_id "
                "LEFT JOIN im_answer_questions q ON q.task_id=t.task_id AND q.origin='thread' "
                "LEFT JOIN im_discussions b ON b.kind='task_collaboration' AND b.thread_id=t.task_id "
                "WHERE t.discussion_id=? AND t.task_id=?",
                (discussion_id, task_id),
            ).fetchone()
        return (
            dict(row, execution=json.loads(row["execution"]) if row["execution"] else None)
            if row
            else None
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
                "SELECT t.task_id, t.recipient, t.instruction, t.status, SUBSTR(t.result, 1, 2000) AS result, "
                "t.created_at, t.completed_at, t.steps_done, t.steps_total, t.execution, "
                "q.answer_id AS source_answer_id, COALESCE(NULLIF(u.display_name, ''), u.username) AS asker_name "
                ", (SELECT group_id FROM im_discussions b WHERE b.kind='task_collaboration' AND b.thread_id=t.task_id) AS branch_group "
                "FROM im_collaboration_tasks t LEFT JOIN users u ON u.id = t.asker_user_id "
                "LEFT JOIN im_answer_questions q ON q.task_id=t.task_id AND q.origin='thread' "
                "WHERE t.discussion_id = ? ORDER BY t.id DESC LIMIT ? OFFSET ?",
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
