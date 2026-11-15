-- Schema v29: Codex Hub — teams, members, local Codex nodes, and the
-- requirement tickets submitted from their threads.

CREATE TABLE IF NOT EXISTS codex_teams (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  team_id         TEXT NOT NULL UNIQUE,
  name            TEXT NOT NULL,
  description     TEXT,
  owner_user_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at      INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS codex_team_members (
  team_id         TEXT NOT NULL REFERENCES codex_teams(team_id) ON DELETE CASCADE,
  user_id         INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role            TEXT NOT NULL DEFAULT 'member',
  created_at      INTEGER NOT NULL,
  PRIMARY KEY (team_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_codex_team_members_user
  ON codex_team_members(user_id);

CREATE TABLE IF NOT EXISTS codex_nodes (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  node_id         TEXT NOT NULL UNIQUE,
  team_id         TEXT NOT NULL REFERENCES codex_teams(team_id) ON DELETE CASCADE,
  owner_user_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name            TEXT NOT NULL,
  token_hash      TEXT NOT NULL UNIQUE,
  shared          INTEGER NOT NULL DEFAULT 1,
  hostname        TEXT,
  platform        TEXT,
  codex_version   TEXT,
  last_seen_at    INTEGER,
  created_at      INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_codex_nodes_team
  ON codex_nodes(team_id);

CREATE TABLE IF NOT EXISTS codex_requirements (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  requirement_id  TEXT NOT NULL UNIQUE,
  number          TEXT NOT NULL UNIQUE,
  node_id         TEXT NOT NULL REFERENCES codex_nodes(node_id) ON DELETE CASCADE,
  thread_id       TEXT NOT NULL,
  title           TEXT NOT NULL,
  content         TEXT NOT NULL,
  status          TEXT NOT NULL DEFAULT 'submitted',
  progress        INTEGER NOT NULL DEFAULT 0,
  result          TEXT,
  events          TEXT NOT NULL DEFAULT '[]',
  created_by      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at      INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL,
  UNIQUE (node_id, thread_id)
);

UPDATE _schema_version SET version = 29;
