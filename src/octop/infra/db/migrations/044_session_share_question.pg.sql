ALTER TABLE session_shares ADD COLUMN IF NOT EXISTS question TEXT;

UPDATE _schema_version SET version = 44;
