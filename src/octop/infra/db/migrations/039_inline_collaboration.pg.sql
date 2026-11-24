CREATE TABLE IF NOT EXISTS im_answer_turns (
    task_id TEXT PRIMARY KEY REFERENCES im_answer_questions(task_id) ON DELETE CASCADE,
    parent_task_id TEXT REFERENCES im_answer_questions(task_id) ON DELETE SET NULL,
    bot_user_id TEXT NOT NULL,
    asker_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    session_key TEXT
);

CREATE TABLE IF NOT EXISTS im_task_branches (
    task_id TEXT PRIMARY KEY REFERENCES im_collaboration_tasks(task_id) ON DELETE CASCADE,
    group_id TEXT NOT NULL UNIQUE,
    owner_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    shared_context TEXT NOT NULL,
    audience TEXT NOT NULL
);

UPDATE _schema_version SET version = 39;
