CREATE TABLE IF NOT EXISTS harness_environments (
  id text PRIMARY KEY,
  capacity integer NOT NULL CHECK (capacity > 0)
);

CREATE TABLE IF NOT EXISTS harness_sessions (
  id uuid PRIMARY KEY,
  environment_id text NOT NULL REFERENCES harness_environments(id),
  request_id uuid NOT NULL,
  title text NOT NULL,
  state text NOT NULL CHECK (state IN ('starting', 'running', 'stopping', 'stopped')),
  pod_uid text,
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (environment_id, request_id)
);

CREATE INDEX IF NOT EXISTS harness_sessions_environment_state
  ON harness_sessions(environment_id, state);
