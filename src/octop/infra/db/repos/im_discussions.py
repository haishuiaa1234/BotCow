"""Workspace messaging — group chats bound to a conversation (``im_discussions``)."""

from __future__ import annotations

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

    def _one(self, where: str, args: tuple[str, ...]) -> ImDiscussionRow | None:
        with self._db.connect() as conn:
            r = conn.execute(f"SELECT * FROM im_discussions WHERE {where}", args).fetchone()
        return ImDiscussionRow.from_row(r) if r else None
