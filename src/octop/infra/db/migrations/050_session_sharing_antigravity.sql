-- Schema v50: allow 'antigravity' session_kind and 'antigravity_node' subject_type in session sharing tables.
CREATE TABLE session_shares_new (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    share_id TEXT NOT NULL UNIQUE,
    session_kind TEXT NOT NULL CHECK (session_kind IN ('agent', 'codex', 'claude', 'antigravity')),
    resource_id TEXT NOT NULL DEFAULT '',
    session_id TEXT NOT NULL,
    owner_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    subject_type TEXT NOT NULL CHECK (subject_type IN ('user', 'agent', 'codex_node', 'claude_node', 'antigravity_node')),
    subject_id TEXT NOT NULL,
    permission TEXT NOT NULL CHECK (permission IN ('read', 'chat')),
    status TEXT NOT NULL CHECK (status IN ('active', 'revoked', 'pending')),
    requested_by INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    reviewed_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    question TEXT,
    UNIQUE(session_kind, resource_id, session_id, subject_type, subject_id)
);

INSERT INTO session_shares_new (
    id, share_id, session_kind, resource_id, session_id, owner_user_id,
    subject_type, subject_id, permission, status, requested_by, reviewed_by,
    created_at, updated_at, question
)
SELECT
    id, share_id, session_kind, resource_id, session_id, owner_user_id,
    subject_type, subject_id, permission, status, requested_by, reviewed_by,
    created_at, updated_at, question
FROM session_shares;

CREATE TABLE session_share_requests_tmp AS SELECT * FROM session_share_requests;

DROP TABLE session_share_requests;
DROP TABLE session_shares;

ALTER TABLE session_shares_new RENAME TO session_shares;

CREATE INDEX IF NOT EXISTS idx_session_shares_owner ON session_shares(owner_user_id, status);
CREATE INDEX IF NOT EXISTS idx_session_shares_subject ON session_shares(subject_type, subject_id, status);
CREATE INDEX IF NOT EXISTS idx_session_shares_session ON session_shares(session_kind, session_id, status);

CREATE TABLE session_share_requests (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    request_id TEXT NOT NULL UNIQUE,
    share_id TEXT REFERENCES session_shares(share_id) ON DELETE SET NULL,
    session_kind TEXT NOT NULL CHECK (session_kind IN ('agent', 'codex', 'claude', 'antigravity')),
    resource_id TEXT NOT NULL DEFAULT '',
    session_id TEXT NOT NULL,
    owner_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    requester_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    subject_type TEXT NOT NULL CHECK (subject_type IN ('user', 'agent', 'codex_node', 'claude_node', 'antigravity_node')),
    subject_id TEXT NOT NULL,
    requested_permission TEXT NOT NULL CHECK (requested_permission IN ('read', 'chat')),
    status TEXT NOT NULL CHECK (status IN ('pending', 'approved', 'rejected', 'revoked', 'auto_approved')),
    reason TEXT,
    reviewed_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);

INSERT INTO session_share_requests (
    id, request_id, share_id, session_kind, resource_id, session_id,
    owner_user_id, requester_user_id, subject_type, subject_id,
    requested_permission, status, reason, reviewed_by, created_at, updated_at
)
SELECT
    id, request_id, share_id, session_kind, resource_id, session_id,
    owner_user_id, requester_user_id, subject_type, subject_id,
    requested_permission, status, reason, reviewed_by, created_at, updated_at
FROM session_share_requests_tmp;

DROP TABLE session_share_requests_tmp;

CREATE INDEX IF NOT EXISTS idx_session_share_requests_owner ON session_share_requests(owner_user_id, status, created_at);
CREATE INDEX IF NOT EXISTS idx_session_share_requests_requester ON session_share_requests(requester_user_id, status, created_at);
CREATE INDEX IF NOT EXISTS idx_session_share_requests_session ON session_share_requests(session_kind, session_id, created_at);

UPDATE _schema_version SET version = 50;
