CREATE TABLE IF NOT EXISTS registered_machines (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    machine_id TEXT NOT NULL UNIQUE,
    owner_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    UNIQUE (owner_user_id, name)
);

UPDATE _schema_version SET version = 38;
