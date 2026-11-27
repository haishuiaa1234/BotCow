-- Schema v45: short-lived one-time local Codex enrollment intents.
CREATE TABLE IF NOT EXISTS codex_enrollments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    enrollment_id TEXT NOT NULL UNIQUE,
    node_id TEXT NOT NULL UNIQUE REFERENCES codex_nodes(node_id) ON DELETE CASCADE,
    owner_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    code_hash TEXT NOT NULL UNIQUE,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    consumed_at INTEGER
);

UPDATE _schema_version SET version = 45;
