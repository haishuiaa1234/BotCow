CREATE TABLE IF NOT EXISTS im_collaboration_tasks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    task_id TEXT NOT NULL UNIQUE,
    discussion_id TEXT NOT NULL REFERENCES im_discussions(discussion_id) ON DELETE CASCADE,
    recipient TEXT NOT NULL,
    instruction TEXT NOT NULL,
    status TEXT NOT NULL,
    result TEXT NOT NULL DEFAULT '',
    steps_done INTEGER NOT NULL DEFAULT 0,
    steps_total INTEGER NOT NULL DEFAULT 0,
    execution TEXT,
    created_at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_im_tasks_discussion ON im_collaboration_tasks(discussion_id, id);

UPDATE _schema_version SET version = 35;
