from __future__ import annotations

from octop.infra.db.pool import DatabasePool
from octop.infra.db.repos._base import DbRow, now_ts


class TaskCenterRepo:
    def __init__(self, db: DatabasePool) -> None:
        self._db = db

    def workflows(self, owner: int) -> list[DbRow]:
        with self._db.read() as conn:
            return list(
                conn.execute(
                    "SELECT workflow_id, name, steps FROM task_workflows WHERE owner_user_id = ? ORDER BY id DESC",
                    (owner,),
                ).fetchall()
            )

    def workflow(self, owner: int, workflow_id: str) -> DbRow | None:
        with self._db.read() as conn:
            row: DbRow | None = conn.execute(
                "SELECT workflow_id, name, steps FROM task_workflows WHERE owner_user_id = ? AND workflow_id = ?",
                (owner, workflow_id),
            ).fetchone()
        return row

    def save_workflow(
        self, owner: int, workflow_id: str, name: str, steps: str, *, create: bool
    ) -> bool:
        with self._db.transaction() as conn:
            if create:
                conn.execute(
                    "INSERT INTO task_workflows (name, steps, owner_user_id, workflow_id) VALUES (?, ?, ?, ?)",
                    (name, steps, owner, workflow_id),
                )
                return True
            return bool(
                conn.execute(
                    "UPDATE task_workflows SET name = ?, steps = ? WHERE owner_user_id = ? AND workflow_id = ?",
                    (name, steps, owner, workflow_id),
                ).rowcount
            )

    def add_run(
        self,
        owner: int,
        run_id: str,
        workflow_id: str,
        name: str,
        input_text: str,
        steps: str,
        instance_id: str,
        business_id: str | None,
        targets: str,
    ) -> bool:
        with self._db.transaction() as conn:
            cursor = conn.execute(
                "INSERT INTO task_runs (owner_user_id, run_id, workflow_id, name, input, steps, status, instance_id, created_at, business_id, targets) "
                "VALUES (?, ?, ?, ?, ?, ?, 'queued', ?, ?, ?, ?) ON CONFLICT (owner_user_id, business_id) DO NOTHING",
                (
                    owner,
                    run_id,
                    workflow_id,
                    name,
                    input_text,
                    steps,
                    instance_id,
                    now_ts(),
                    business_id,
                    targets,
                ),
            )

            return bool(cursor.rowcount)

    def by_business_id(self, owner: int, business_id: str) -> DbRow | None:
        with self._db.read() as conn:
            row: DbRow | None = conn.execute(
                "SELECT run_id, workflow_id, input FROM task_runs WHERE owner_user_id = ? AND business_id = ?",
                (owner, business_id),
            ).fetchone()
        return row

    def progress(self, run_id: str, status: str, steps: str, completed_steps: int) -> None:
        with self._db.transaction() as conn:
            conn.execute(
                "UPDATE task_runs SET status = ?, steps = ?, completed_steps = ? WHERE run_id = ?",
                (status, steps, completed_steps, run_id),
            )

    def runs(self, owner: int, limit: int, offset: int) -> tuple[int, list[DbRow]]:
        with self._db.read() as conn:
            total = conn.execute(
                "SELECT COUNT(*) AS total FROM task_runs WHERE owner_user_id = ?", (owner,)
            ).fetchone()["total"]
            rows = conn.execute(
                "SELECT run_id, business_id, name, status, targets, completed_steps, instance_id, created_at FROM task_runs WHERE owner_user_id = ? ORDER BY id DESC LIMIT ? OFFSET ?",
                (owner, limit, offset),
            ).fetchall()
        return int(total), list(rows)

    def run(self, owner: int, run_id: str) -> DbRow | None:
        with self._db.read() as conn:
            row: DbRow | None = conn.execute(
                "SELECT * FROM task_runs WHERE owner_user_id = ? AND run_id = ?", (owner, run_id)
            ).fetchone()
        return row
