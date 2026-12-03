-- Schema v47: MCP Toolbox database sources, SQL tools, publications and bindings.
CREATE TABLE IF NOT EXISTS mcp_toolbox_instances (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  instance_id TEXT NOT NULL UNIQUE,
  owner_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  mode TEXT NOT NULL DEFAULT 'managed' CHECK (mode IN ('managed','external')),
  endpoint TEXT,
  container_name TEXT,
  status TEXT NOT NULL DEFAULT 'stopped',
  last_error TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS mcp_toolbox_sources (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source_id TEXT NOT NULL UNIQUE,
  instance_id TEXT NOT NULL REFERENCES mcp_toolbox_instances(instance_id) ON DELETE CASCADE,
  owner_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  database_type TEXT NOT NULL,
  credential_key TEXT NOT NULL,
  read_only INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE(owner_user_id, name)
);
CREATE TABLE IF NOT EXISTS mcp_toolbox_tools (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tool_id TEXT NOT NULL UNIQUE,
  source_id TEXT NOT NULL REFERENCES mcp_toolbox_sources(source_id) ON DELETE CASCADE,
  owner_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  sql TEXT NOT NULL,
  parameters_json TEXT NOT NULL DEFAULT '{}',
  version INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','published','stopped')),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE(owner_user_id, name)
);
CREATE TABLE IF NOT EXISTS mcp_toolbox_publications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  publication_id TEXT NOT NULL UNIQUE,
  tool_id TEXT NOT NULL REFERENCES mcp_toolbox_tools(tool_id) ON DELETE CASCADE,
  owner_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  version INTEGER NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  api_enabled INTEGER NOT NULL DEFAULT 0,
  token_key TEXT,
  token_hash TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS mcp_toolbox_agent_bindings (
  publication_id TEXT NOT NULL REFERENCES mcp_toolbox_publications(publication_id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL REFERENCES agents(agent_id) ON DELETE CASCADE,
  owner_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (publication_id, agent_id)
);
CREATE INDEX IF NOT EXISTS idx_mcp_toolbox_sources_owner ON mcp_toolbox_sources(owner_user_id);
CREATE INDEX IF NOT EXISTS idx_mcp_toolbox_tools_owner ON mcp_toolbox_tools(owner_user_id);
CREATE INDEX IF NOT EXISTS idx_mcp_toolbox_publications_owner ON mcp_toolbox_publications(owner_user_id);
UPDATE _schema_version SET version = 47;
