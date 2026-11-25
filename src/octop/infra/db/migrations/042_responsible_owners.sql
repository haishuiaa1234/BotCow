-- Schema v42: a responsible person for each agent, team and Codex machine.
-- Without a row the creator is responsible. Workbench tasks record who asked.
CREATE TABLE IF NOT EXISTS responsible_owners (
    target_kind TEXT NOT NULL,
    target_id TEXT NOT NULL,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (target_kind, target_id)
);
CREATE INDEX IF NOT EXISTS idx_responsible_owners_user ON responsible_owners(user_id);

ALTER TABLE codex_expert_turns ADD COLUMN author_user_id INTEGER;
ALTER TABLE im_collaboration_tasks ADD COLUMN bot_id TEXT;
ALTER TABLE im_collaboration_tasks ADD COLUMN asker_user_id INTEGER;
CREATE INDEX IF NOT EXISTS idx_codex_expert_turns_agent ON codex_expert_turns(agent_id);
CREATE INDEX IF NOT EXISTS idx_im_tasks_bot ON im_collaboration_tasks(bot_id);

UPDATE _schema_version SET version = 42;
