CREATE TABLE IF NOT EXISTS im_answer_questions (
    task_id TEXT PRIMARY KEY REFERENCES im_collaboration_tasks(task_id) ON DELETE CASCADE,
    origin TEXT NOT NULL,
    answer_id TEXT NOT NULL,
    quote TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_im_answer_questions_origin ON im_answer_questions(origin, answer_id);

CREATE TABLE IF NOT EXISTS published_tool_services (
    tool_id TEXT PRIMARY KEY REFERENCES published_tools(tool_id) ON DELETE CASCADE,
    node_id TEXT REFERENCES codex_nodes(node_id) ON DELETE SET NULL,
    port INTEGER NOT NULL CHECK (port BETWEEN 1 AND 65535),
    service_key TEXT NOT NULL
);

UPDATE _schema_version SET version = 36;
