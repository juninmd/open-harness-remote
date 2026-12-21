ALTER TABLE harness_sessions ADD COLUMN IF NOT EXISTS last_activity_at timestamptz NOT NULL DEFAULT now();
ALTER TABLE harness_sessions ADD COLUMN IF NOT EXISTS pull_request_created_at timestamptz;

CREATE INDEX IF NOT EXISTS harness_sessions_idle_pull_requests
  ON harness_sessions(environment_id, pull_request_created_at, last_activity_at)
  WHERE github_pr_number IS NOT NULL AND state NOT IN ('archived', 'archiving');
