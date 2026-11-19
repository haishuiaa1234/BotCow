CREATE TABLE IF NOT EXISTS published_tools (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    tool_id TEXT NOT NULL UNIQUE,
    owner_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    description TEXT NOT NULL,
    version INTEGER NOT NULL DEFAULT 1,
    script BLOB NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 1,
    token_hash TEXT
);

CREATE TABLE IF NOT EXISTS published_tool_users (
    tool_id TEXT NOT NULL REFERENCES published_tools(tool_id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    PRIMARY KEY (tool_id, user_id)
);

CREATE TABLE IF NOT EXISTS tool_executors (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    executor_id TEXT NOT NULL UNIQUE,
    owner_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('machine', 'agent', 'codex')),
    target_id TEXT NOT NULL,
    UNIQUE (owner_user_id, kind, target_id)
);

UPDATE _schema_version SET version = 33;
