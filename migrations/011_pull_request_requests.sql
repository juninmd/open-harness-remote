-- A pull request the agent asked for through its create_pull_request tool; the manager completes it
-- (stop the session, push the branch, open the PR) once the turn ends.
CREATE TABLE IF NOT EXISTS harness_pull_request_requests (
  session_id uuid PRIMARY KEY REFERENCES harness_sessions(id) ON DELETE CASCADE,
  owner_id text NOT NULL,
  title text NOT NULL,
  body text NOT NULL DEFAULT '',
  state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'failed')),
  error text,
  requested_at timestamptz NOT NULL DEFAULT now()
);
