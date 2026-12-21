-- Structured classification of the last executor/provisioning failure, shown next to last_error in the UI.
ALTER TABLE harness_sessions ADD COLUMN IF NOT EXISTS failure_code text;
