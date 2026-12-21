ALTER TABLE harness_sessions DROP CONSTRAINT IF EXISTS harness_sessions_state_check;
ALTER TABLE harness_sessions ADD CONSTRAINT harness_sessions_state_check
  CHECK (state IN ('starting', 'running', 'stopping', 'stopped', 'archiving', 'archived'));
