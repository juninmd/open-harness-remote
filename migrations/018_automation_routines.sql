-- Scheduled routines, server-side prompt/publish queue and per-session PR automation metadata.
CREATE TABLE IF NOT EXISTS harness_routines (
  id uuid PRIMARY KEY,
  environment_id text NOT NULL,
  owner_id text NOT NULL,
  title text NOT NULL,
  prompt text NOT NULL,
  repository_url text NOT NULL,
  default_branch text NOT NULL,
  cron_expression text NOT NULL,
  open_pr boolean NOT NULL DEFAULT false,
  priority text NOT NULL DEFAULT 'none' CHECK (priority IN ('none', 'low', 'medium', 'high', 'urgent')),
  enabled boolean NOT NULL DEFAULT true,
  deadline_at timestamptz,
  last_run_at timestamptz,
  next_run_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS harness_routines_owner
  ON harness_routines(environment_id, owner_id, created_at DESC);
CREATE INDEX IF NOT EXISTS harness_routines_due
  ON harness_routines(environment_id, next_run_at)
  WHERE enabled = true AND next_run_at IS NOT NULL;

CREATE TABLE IF NOT EXISTS harness_session_automation (
  session_id uuid PRIMARY KEY REFERENCES harness_sessions(id) ON DELETE CASCADE,
  owner_id text NOT NULL,
  acceptance_criteria text,
  routine_id uuid REFERENCES harness_routines(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS harness_session_automation_routine
  ON harness_session_automation(routine_id);

CREATE TABLE IF NOT EXISTS harness_session_prompts (
  id bigserial PRIMARY KEY,
  session_id uuid NOT NULL REFERENCES harness_sessions(id) ON DELETE CASCADE,
  owner_id text NOT NULL,
  text text NOT NULL CHECK (char_length(text) <= 3000),
  sent_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS harness_session_prompts_pending
  ON harness_session_prompts(created_at, id)
  WHERE sent_at IS NULL;

CREATE TABLE IF NOT EXISTS harness_session_publish_jobs (
  session_id uuid PRIMARY KEY REFERENCES harness_sessions(id) ON DELETE CASCADE,
  owner_id text NOT NULL,
  mode text NOT NULL CHECK (mode IN ('create', 'update', 'conflict', 'stop')),
  title text NOT NULL DEFAULT '',
  body text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now()
);
