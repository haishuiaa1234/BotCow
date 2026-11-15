-- Schema v30: Codex Hub — shared session snapshots and their forks.

CREATE TABLE IF NOT EXISTS codex_shares (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  share_id        TEXT NOT NULL UNIQUE,
  owner_user_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  node_id         TEXT NOT NULL,
  thread_id       TEXT NOT NULL,
  title           TEXT NOT NULL,
  description     TEXT,
  cwd             TEXT,
  model           TEXT,
  turn_count      INTEGER NOT NULL DEFAULT 0,
  snapshot        TEXT NOT NULL,
  fork_count      INTEGER NOT NULL DEFAULT 0,
  created_at      INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL,
  UNIQUE (node_id, thread_id)
);

CREATE INDEX IF NOT EXISTS idx_codex_shares_updated
  ON codex_shares(updated_at);

CREATE TABLE IF NOT EXISTS codex_share_forks (
  node_id         TEXT NOT NULL,
  thread_id       TEXT NOT NULL,
  share_id        TEXT NOT NULL REFERENCES codex_shares(share_id) ON DELETE CASCADE,
  user_id         INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at      INTEGER NOT NULL,
  PRIMARY KEY (node_id, thread_id)
);

CREATE INDEX IF NOT EXISTS idx_codex_share_forks_share
  ON codex_share_forks(share_id);

UPDATE _schema_version SET version = 30;
