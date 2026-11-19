-- Store package contents beside their control-plane metadata.
CREATE TABLE IF NOT EXISTS skill_package_files (
    path        TEXT PRIMARY KEY,
    content     JSONB NOT NULL,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    modified_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_skill_package_files_path_prefix
    ON skill_package_files (path text_pattern_ops);

UPDATE _schema_version SET version = 32;
