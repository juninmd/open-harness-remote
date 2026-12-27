-- What the PR automation already reviewed, reported and retried, so a manager restart never repeats it.
CREATE TABLE IF NOT EXISTS harness_pr_automation_state (
  session_id uuid PRIMARY KEY REFERENCES harness_sessions(id) ON DELETE CASCADE,
  state jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
