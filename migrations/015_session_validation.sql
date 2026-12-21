CREATE TABLE IF NOT EXISTS harness_session_validations (
  id uuid PRIMARY KEY,
  session_id uuid NOT NULL REFERENCES harness_sessions(id) ON DELETE CASCADE,
  owner_id text NOT NULL,
  phase text NOT NULL CHECK (phase IN ('baseline', 'validation')),
  passed boolean NOT NULL,
  skipped boolean NOT NULL DEFAULT false,
  summary text NOT NULL,
  result jsonb NOT NULL CHECK (jsonb_typeof(result) = 'object'),
  duration_ms integer NOT NULL DEFAULT 0 CHECK (duration_ms >= 0),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS harness_session_validations_latest
  ON harness_session_validations(session_id, owner_id, phase, created_at DESC);
