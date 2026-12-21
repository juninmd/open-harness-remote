ALTER TABLE harness_sessions ADD COLUMN IF NOT EXISTS last_resumed_at timestamptz;
