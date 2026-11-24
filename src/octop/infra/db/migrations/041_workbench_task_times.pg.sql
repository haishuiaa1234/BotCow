ALTER TABLE codex_expert_turns ADD COLUMN IF NOT EXISTS created_at BIGINT;
ALTER TABLE codex_expert_turns ADD COLUMN IF NOT EXISTS completed_at BIGINT;
ALTER TABLE im_collaboration_tasks ADD COLUMN IF NOT EXISTS completed_at BIGINT;

UPDATE _schema_version SET version = 41;
