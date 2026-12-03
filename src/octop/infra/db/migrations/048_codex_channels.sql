-- Schema v48: Codex WeCom channels and source-to-thread bindings.
CREATE TABLE IF NOT EXISTS codex_channels (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  channel_id TEXT NOT NULL UNIQUE,
  owner_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  node_id TEXT NOT NULL REFERENCES codex_nodes(node_id) ON DELETE CASCADE,
  kind TEXT NOT NULL DEFAULT 'wecom-codex' CHECK (kind = 'wecom-codex'),
  name TEXT NOT NULL,
  config_json TEXT NOT NULL DEFAULT '{}',
  session_scope TEXT NOT NULL CHECK (session_scope IN ('user', 'group', 'fixed')),
  fixed_thread_id TEXT,
  enabled INTEGER NOT NULL DEFAULT 1,
  runtime_lease_owner TEXT,
  runtime_lease_token TEXT,
  runtime_lease_until INTEGER,
  runtime_generation INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE(owner_user_id, name),
  CHECK ((session_scope = 'fixed' AND fixed_thread_id IS NOT NULL AND length(trim(fixed_thread_id)) > 0)
      OR (session_scope <> 'fixed' AND fixed_thread_id IS NULL))
);
CREATE TABLE IF NOT EXISTS codex_channel_sessions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  channel_id TEXT NOT NULL REFERENCES codex_channels(channel_id) ON DELETE CASCADE,
  source_key TEXT NOT NULL,
  node_id TEXT NOT NULL REFERENCES codex_nodes(node_id) ON DELETE CASCADE,
  thread_id TEXT NOT NULL,
  last_active_at INTEGER NOT NULL,
  UNIQUE(channel_id, source_key)
);
CREATE INDEX IF NOT EXISTS idx_codex_channels_owner ON codex_channels(owner_user_id);
CREATE INDEX IF NOT EXISTS idx_codex_channels_node ON codex_channels(node_id);
CREATE INDEX IF NOT EXISTS idx_codex_channel_sessions_thread
  ON codex_channel_sessions(node_id, thread_id);

UPDATE _schema_version SET version = 48;
