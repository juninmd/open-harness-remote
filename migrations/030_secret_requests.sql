-- Secrets the agent asked the person for. Only the name and the reason are kept here; the value goes to the encrypted settings.
CREATE TABLE IF NOT EXISTS harness_secret_requests (
  id uuid PRIMARY KEY,
  session_id uuid NOT NULL REFERENCES harness_sessions(id) ON DELETE CASCADE,
  owner_id text NOT NULL,
  name text NOT NULL,
  reason text NOT NULL DEFAULT '',
  state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'saved', 'dismissed')),
  -- Executor whose agent is waiting; after a stop nobody waits for the answer anymore.
  asked_pod_uid text,
  -- Executor that received the value, so later changes to its environment keep it.
  pod_uid text,
  requested_at timestamptz NOT NULL DEFAULT now(),
  answered_at timestamptz
);

CREATE UNIQUE INDEX IF NOT EXISTS harness_secret_requests_pending
  ON harness_secret_requests(session_id, name) WHERE state = 'pending';
CREATE INDEX IF NOT EXISTS harness_secret_requests_session
  ON harness_secret_requests(session_id, state);
