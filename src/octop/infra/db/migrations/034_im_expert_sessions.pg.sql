CREATE TABLE IF NOT EXISTS im_expert_sessions (
    discussion_id TEXT NOT NULL REFERENCES im_discussions(discussion_id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    agent_id TEXT NOT NULL,
    session_key TEXT NOT NULL,
    has_private_source INTEGER NOT NULL,
    PRIMARY KEY (discussion_id, user_id, agent_id)
);

UPDATE _schema_version SET version = 34;
