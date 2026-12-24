-- CI workflow run duration samples and owner-scoped optimization goals.
CREATE TABLE IF NOT EXISTS harness_ci_runs (
  id bigserial PRIMARY KEY,
  repository text NOT NULL,
  workflow_name text NOT NULL,
  run_id text NOT NULL,
  status text NOT NULL CHECK (status IN ('success', 'failure')),
  duration_ms integer NOT NULL CHECK (duration_ms >= 0),
  recorded_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (repository, workflow_name, run_id)
);

CREATE INDEX IF NOT EXISTS harness_ci_runs_repository_recorded
  ON harness_ci_runs(repository, recorded_at DESC);

CREATE TABLE IF NOT EXISTS harness_optimization_goals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id text NOT NULL,
  repository text NOT NULL,
  metric text NOT NULL DEFAULT 'ci_p90_ms' CHECK (metric IN ('ci_p90_ms', 'ci_p50_ms')),
  target_ms integer NOT NULL CHECK (target_ms > 0),
  window_days integer NOT NULL DEFAULT 7 CHECK (window_days BETWEEN 1 AND 90),
  schedule_cron text NOT NULL DEFAULT '0 9 * * 1',
  enabled boolean NOT NULL DEFAULT true,
  last_evaluated_at timestamptz,
  last_measured_ms integer,
  last_status text CHECK (last_status IN ('met', 'missed', 'insufficient_data')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS harness_optimization_goals_owner
  ON harness_optimization_goals(owner_id, created_at DESC);
