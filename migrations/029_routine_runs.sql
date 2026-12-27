-- Limits of each routine run, and the pause after repeated failures.
ALTER TABLE harness_routines ADD COLUMN IF NOT EXISTS max_minutes integer CHECK (max_minutes BETWEEN 5 AND 1440);
ALTER TABLE harness_routines ADD COLUMN IF NOT EXISTS max_tokens bigint CHECK (max_tokens >= 1000);
ALTER TABLE harness_routines ADD COLUMN IF NOT EXISTS consecutive_failures integer NOT NULL DEFAULT 0;
ALTER TABLE harness_routines ADD COLUMN IF NOT EXISTS disabled_reason text;

CREATE TABLE IF NOT EXISTS harness_routine_runs (
  id uuid PRIMARY KEY,
  routine_id uuid NOT NULL REFERENCES harness_routines(id) ON DELETE CASCADE,
  -- Null when the session could not be created, or was deleted afterwards.
  session_id uuid REFERENCES harness_sessions(id) ON DELETE SET NULL,
  status text NOT NULL CHECK (status IN ('running', 'completed', 'failed', 'cancelled')),
  error text,
  tokens bigint,
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz
);

CREATE INDEX IF NOT EXISTS harness_routine_runs_recent
  ON harness_routine_runs(routine_id, started_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS harness_routine_runs_active
  ON harness_routine_runs(session_id) WHERE status = 'running';
