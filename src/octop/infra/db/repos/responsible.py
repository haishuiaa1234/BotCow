"""Responsible people for agents, teams and Codex machines, and the workbench tasks they see."""

from __future__ import annotations

from typing import Any

from octop.infra.db.pool import DatabasePool
from octop.infra.db.repos._base import now_ts

_NAME = "COALESCE(NULLIF(u.display_name, ''), u.username)"
_EXPERT_CARD = "user_id, node_id, thread_id, question_id, agent_id"


def _marks(values: list[str]) -> str:
    return ",".join("?" * len(values))


class ResponsibleRepo:
    def __init__(self, db: DatabasePool) -> None:
        self._db = db

    def get(self, kind: str, target_id: str) -> int | None:
        with self._db.read() as conn:
            row = conn.execute(
                "SELECT user_id FROM responsible_owners WHERE target_kind = ? AND target_id = ?",
                (kind, target_id),
            ).fetchone()
        return int(row["user_id"]) if row else None

    def set(self, kind: str, target_id: str, user_id: int) -> None:
        with self._db.transaction() as conn:
            conn.execute(
                "INSERT INTO responsible_owners (target_kind, target_id, user_id, updated_at) "
                "VALUES (?, ?, ?, ?) ON CONFLICT (target_kind, target_id) DO UPDATE "
                "SET user_id = excluded.user_id, updated_at = excluded.updated_at",
                (kind, target_id, user_id, now_ts()),
            )

    def agents_of(self, user_id: int) -> list[tuple[str, str]]:
        """(agent_id, kind) of agents and teams this user is responsible for."""
        with self._db.read() as conn:
            rows = conn.execute(
                "SELECT a.agent_id, a.kind FROM agents a LEFT JOIN responsible_owners r "
                "ON r.target_kind = 'agent' AND r.target_id = a.agent_id "
                "WHERE COALESCE(r.user_id, a.user_id) = ?",
                (user_id,),
            ).fetchall()
        return [(str(r["agent_id"]), str(r["kind"] or "expert")) for r in rows]

    def nodes_of(self, user_id: int) -> list[str]:
        with self._db.read() as conn:
            rows = conn.execute(
                "SELECT n.node_id FROM codex_nodes n LEFT JOIN responsible_owners r "
                "ON r.target_kind = 'codex' AND r.target_id = n.node_id "
                "WHERE COALESCE(r.user_id, n.owner_user_id) = ?",
                (user_id,),
            ).fetchall()
        return [str(r["node_id"]) for r in rows]

    def _expert_cards(self, where: str, params: tuple[Any, ...]) -> list[dict[str, Any]]:
        with self._db.read() as conn:
            rows = conn.execute(
                "SELECT g.first_id, g.turns, g.created_at, f.agent_id, f.name, f.question, f.node_id, f.thread_id, "
                "l.status, l.run_owner, l.completed_at, l.created_at AS updated_at, "
                f"{_NAME} AS asker_name "
                "FROM (SELECT MIN(id) AS first_id, MAX(id) AS last_id, COUNT(*) AS turns, "
                "MIN(created_at) AS created_at FROM codex_expert_turns "
                f"WHERE {where} GROUP BY {_EXPERT_CARD}) g "
                "JOIN codex_expert_turns f ON f.id = g.first_id "
                "JOIN codex_expert_turns l ON l.id = g.last_id "
                "LEFT JOIN users u ON u.id = f.user_id",
                params,
            ).fetchall()
        return [dict(r) for r in rows]

    def expert_cards(self, card_ids: list[str]) -> list[dict[str, Any]]:
        """One summary per workbench card (asker, chat, question, recipient)."""
        if not card_ids:
            return []
        return self._expert_cards(f"agent_id IN ({_marks(card_ids)})", tuple(card_ids))

    def node_expert_cards(self, node_id: str) -> list[dict[str, Any]]:
        """Every workbench card asked in any chat on this Codex machine."""
        return self._expert_cards("node_id = ?", (node_id,))

    def expert_card(self, first_id: int) -> list[dict[str, Any]]:
        with self._db.read() as conn:
            return [
                dict(r)
                for r in conn.execute(
                    f"SELECT t.*, {_NAME} AS author_name FROM codex_expert_turns t "
                    "JOIN codex_expert_turns f ON f.id = ? "
                    "AND t.user_id = f.user_id AND t.node_id = f.node_id "
                    "AND t.thread_id = f.thread_id AND t.question_id = f.question_id "
                    "AND t.agent_id = f.agent_id "
                    "LEFT JOIN users u ON u.id = COALESCE(t.author_user_id, t.user_id) "
                    "ORDER BY t.id",
                    (first_id,),
                ).fetchall()
            ]

    def _collaboration_cards(self, where: str, params: tuple[Any, ...]) -> list[dict[str, Any]]:
        with self._db.read() as conn:
            rows = conn.execute(
                "SELECT g.first_id, g.turns, g.created_at, f.bot_id AS agent_id, "
                "f.recipient AS name, f.instruction AS question, l.task_id AS last_task_id, d.node_id, d.thread_id, "
                f"l.status, l.completed_at, l.created_at AS updated_at, {_NAME} AS asker_name "
                "FROM (SELECT MIN(id) AS first_id, MAX(id) AS last_id, COUNT(*) AS turns, "
                "MIN(created_at) AS created_at FROM im_collaboration_tasks "
                f"WHERE {where} GROUP BY discussion_id, bot_id) g "
                "JOIN im_collaboration_tasks f ON f.id = g.first_id "
                "JOIN im_collaboration_tasks l ON l.id = g.last_id "
                "LEFT JOIN im_discussions d ON d.discussion_id = f.discussion_id "
                "LEFT JOIN users u ON u.id = f.asker_user_id",
                params,
            ).fetchall()
        return [dict(r) for r in rows]

    def collaboration_cards(self, bot_ids: list[str]) -> list[dict[str, Any]]:
        """One summary per (collaboration group, recipient)."""
        if not bot_ids:
            return []
        return self._collaboration_cards(f"bot_id IN ({_marks(bot_ids)})", tuple(bot_ids))

    def node_collaboration_cards(self, node_id: str) -> list[dict[str, Any]]:
        """Collaboration-group requests in the groups of this Codex machine's chats."""
        return self._collaboration_cards(
            "discussion_id IN (SELECT discussion_id FROM im_discussions WHERE node_id = ?)",
            (node_id,),
        )

    def collaboration_card(self, first_id: int) -> list[dict[str, Any]]:
        with self._db.read() as conn:
            return [
                dict(r)
                for r in conn.execute(
                    f"SELECT t.*, {_NAME} AS author_name FROM im_collaboration_tasks t "
                    "JOIN im_collaboration_tasks f ON f.id = ? "
                    "AND t.discussion_id = f.discussion_id AND t.bot_id = f.bot_id "
                    "LEFT JOIN users u ON u.id = t.asker_user_id ORDER BY t.id",
                    (first_id,),
                ).fetchall()
            ]
