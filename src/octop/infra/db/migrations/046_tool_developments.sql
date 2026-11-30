CREATE TABLE IF NOT EXISTS tool_developments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    development_id TEXT NOT NULL UNIQUE,
    owner_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    node_id TEXT REFERENCES codex_nodes(node_id) ON DELETE SET NULL,
    thread_id TEXT,
    cwd TEXT NOT NULL,
    name TEXT NOT NULL,
    kind TEXT NOT NULL,
    data_sources TEXT NOT NULL,
    template_id TEXT NOT NULL,
    sample_id TEXT NOT NULL,
    tool_id TEXT UNIQUE REFERENCES published_tools(tool_id) ON DELETE SET NULL,
    applicable_scope TEXT NOT NULL DEFAULT '',
    systems TEXT NOT NULL DEFAULT '',
    UNIQUE (node_id, cwd),
    UNIQUE (node_id, thread_id)
);

UPDATE _schema_version SET version = 46;
