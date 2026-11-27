ALTER TABLE session_shares ADD COLUMN question TEXT;

UPDATE _schema_version SET version = 44;
