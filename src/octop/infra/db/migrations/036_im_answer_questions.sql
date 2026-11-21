CREATE TABLE IF NOT EXISTS im_answer_questions (
    task_id TEXT PRIMARY KEY REFERENCES im_collaboration_tasks(task_id) ON DELETE CASCADE,
    origin TEXT NOT NULL,
    answer_id TEXT NOT NULL,
    quote TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_im_answer_questions_origin ON im_answer_questions(origin, answer_id);

UPDATE _schema_version SET version = 36;
