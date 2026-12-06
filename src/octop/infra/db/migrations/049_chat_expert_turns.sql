CREATE TABLE IF NOT EXISTS chat_expert_turns (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    source_agent_id TEXT NOT NULL REFERENCES agents(agent_id) ON DELETE CASCADE,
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
    created_at INTEGER,
    completed_at INTEGER,
    author_user_id INTEGER,
    UNIQUE(user_id, source_agent_id, thread_id, question_id, agent_id, turn_index)
);

CREATE INDEX IF NOT EXISTS idx_chat_expert_turns_scope
    ON chat_expert_turns(source_agent_id, thread_id);
CREATE INDEX IF NOT EXISTS idx_chat_expert_turns_agent
    ON chat_expert_turns(agent_id);

UPDATE _schema_version SET version = 49;
