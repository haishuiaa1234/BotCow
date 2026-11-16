-- Schema v31: workspace messaging — a group chat bound to one conversation
-- (an expert chat thread or a Codex session). Group members may read that
-- conversation; membership itself lives in OpenIM.

CREATE TABLE IF NOT EXISTS im_discussions (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  discussion_id   TEXT NOT NULL UNIQUE,
  kind            TEXT NOT NULL,
  agent_id        TEXT,
  node_id         TEXT,
  thread_id       TEXT NOT NULL,
  group_id        TEXT NOT NULL UNIQUE,
  owner_user_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title           TEXT NOT NULL,
  created_at      INTEGER NOT NULL,
  UNIQUE (kind, thread_id)
);

UPDATE _schema_version SET version = 31;
