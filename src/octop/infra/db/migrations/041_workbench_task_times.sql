ALTER TABLE codex_expert_turns ADD COLUMN created_at INTEGER;
ALTER TABLE codex_expert_turns ADD COLUMN completed_at INTEGER;
ALTER TABLE im_collaboration_tasks ADD COLUMN completed_at INTEGER;

UPDATE _schema_version SET version = 41;
