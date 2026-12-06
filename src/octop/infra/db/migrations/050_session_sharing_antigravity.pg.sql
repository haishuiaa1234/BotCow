-- Schema v50: allow 'antigravity' session_kind and 'antigravity_node' subject_type in session sharing tables.
ALTER TABLE session_shares DROP CONSTRAINT IF EXISTS session_shares_session_kind_check;
ALTER TABLE session_shares ADD CONSTRAINT session_shares_session_kind_check
    CHECK (session_kind IN ('agent', 'codex', 'claude', 'antigravity'));
ALTER TABLE session_shares DROP CONSTRAINT IF EXISTS session_shares_subject_type_check;
ALTER TABLE session_shares ADD CONSTRAINT session_shares_subject_type_check
    CHECK (subject_type IN ('user', 'agent', 'codex_node', 'claude_node', 'antigravity_node'));

ALTER TABLE session_share_requests DROP CONSTRAINT IF EXISTS session_share_requests_session_kind_check;
ALTER TABLE session_share_requests ADD CONSTRAINT session_share_requests_session_kind_check
    CHECK (session_kind IN ('agent', 'codex', 'claude', 'antigravity'));
ALTER TABLE session_share_requests DROP CONSTRAINT IF EXISTS session_share_requests_subject_type_check;
ALTER TABLE session_share_requests ADD CONSTRAINT session_share_requests_subject_type_check
    CHECK (subject_type IN ('user', 'agent', 'codex_node', 'claude_node', 'antigravity_node'));

UPDATE _schema_version SET version = 50;
