CREATE TABLE IF NOT EXISTS codex_expert_turns (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    node_id TEXT NOT NULL REFERENCES codex_nodes(node_id) ON DELETE CASCADE,
    thread_id TEXT NOT NULL,
    question_id TEXT NOT NULL,
    anchor TEXT NOT NULL,
    agent_id TEXT NOT NULL,
    name TEXT NOT NULL,
    position INTEGER NOT NULL,
    turn_index INTEGER NOT NULL,
    question TEXT NOT NULL,
    status TEXT NOT NULL,
    answer TEXT NOT NULL DEFAULT '',
    session_key TEXT,
    run_owner TEXT NOT NULL,
    UNIQUE(user_id, node_id, thread_id, question_id, agent_id, turn_index)
);

UPDATE _schema_version SET version = 40;
