CREATE TABLE IF NOT EXISTS task_workflows (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    workflow_id TEXT NOT NULL UNIQUE,
    owner_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    steps TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_task_workflows_owner ON task_workflows(owner_user_id, id);

CREATE TABLE IF NOT EXISTS task_runs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    run_id TEXT NOT NULL UNIQUE,
    owner_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    workflow_id TEXT NOT NULL REFERENCES task_workflows(workflow_id),
    name TEXT NOT NULL,
    business_id TEXT,
    input TEXT NOT NULL,
    steps TEXT NOT NULL,
    status TEXT NOT NULL,
    targets TEXT NOT NULL,
    completed_steps INTEGER NOT NULL DEFAULT 0,
    instance_id TEXT NOT NULL,
    created_at BIGINT NOT NULL,
    UNIQUE (owner_user_id, business_id)
);
CREATE INDEX IF NOT EXISTS idx_task_runs_owner ON task_runs(owner_user_id, id);
UPDATE _schema_version SET version = 37;
