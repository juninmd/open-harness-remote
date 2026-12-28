-- Parent/child session delegation metadata. A delegated child is still a normal
-- session row (state, pod, transcript) with a link back to the parent and the
-- result-delivery timestamps used to make push-back to the parent idempotent.
ALTER TABLE harness_sessions ADD COLUMN IF NOT EXISTS parent_session_id uuid REFERENCES harness_sessions(id) ON DELETE SET NULL;
ALTER TABLE harness_sessions ADD COLUMN IF NOT EXISTS delegation_depth integer NOT NULL DEFAULT 0;
ALTER TABLE harness_sessions ADD COLUMN IF NOT EXISTS delegation_status text;
ALTER TABLE harness_sessions ADD COLUMN IF NOT EXISTS delegation_task text;
ALTER TABLE harness_sessions ADD COLUMN IF NOT EXISTS delegation_result text;
ALTER TABLE harness_sessions ADD COLUMN IF NOT EXISTS delegation_error text;
ALTER TABLE harness_sessions ADD COLUMN IF NOT EXISTS delegation_requested_at timestamptz NOT NULL DEFAULT now();
ALTER TABLE harness_sessions ADD COLUMN IF NOT EXISTS delegation_completed_at timestamptz;
ALTER TABLE harness_sessions ADD COLUMN IF NOT EXISTS delegation_result_delivered_at timestamptz;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'harness_sessions_delegation_depth_check') THEN
    ALTER TABLE harness_sessions ADD CONSTRAINT harness_sessions_delegation_depth_check CHECK (delegation_depth >= 0);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'harness_sessions_delegation_status_check') THEN
    ALTER TABLE harness_sessions ADD CONSTRAINT harness_sessions_delegation_status_check
      CHECK (delegation_status IS NULL OR delegation_status IN ('pending', 'running', 'completed', 'failed', 'cancelled'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'harness_sessions_delegation_parent_check') THEN
    ALTER TABLE harness_sessions ADD CONSTRAINT harness_sessions_delegation_parent_check
      CHECK (delegation_status IS NULL OR parent_session_id IS NOT NULL);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'harness_sessions_delegation_not_self_check') THEN
    ALTER TABLE harness_sessions ADD CONSTRAINT harness_sessions_delegation_not_self_check
      CHECK (parent_session_id IS NULL OR parent_session_id <> id);
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS harness_sessions_delegation_parent
  ON harness_sessions(parent_session_id) WHERE parent_session_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS harness_sessions_delegation_active
  ON harness_sessions(owner_id, delegation_status) WHERE delegation_status IN ('pending', 'running');
