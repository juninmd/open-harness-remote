ALTER TABLE harness_sessions ADD COLUMN IF NOT EXISTS repository_url text;
ALTER TABLE harness_sessions ADD COLUMN IF NOT EXISTS default_branch text;
