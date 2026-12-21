ALTER TABLE harness_sessions ADD COLUMN IF NOT EXISTS issue_url text;
ALTER TABLE harness_sessions ADD COLUMN IF NOT EXISTS issue_lane text;
ALTER TABLE harness_sessions ADD COLUMN IF NOT EXISTS board_lane text;

-- Per-account settings for the board <-> issue label sync. Ignored issues are stored by repository URL.
CREATE TABLE IF NOT EXISTS harness_lane_settings (
  owner_id text PRIMARY KEY,
  enabled boolean NOT NULL DEFAULT false,
  labels jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(labels) = 'object'),
  ignored_issues jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(ignored_issues) = 'object'),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS harness_sessions_issue_url
  ON harness_sessions(environment_id, owner_id, issue_url)
  WHERE issue_url IS NOT NULL;
