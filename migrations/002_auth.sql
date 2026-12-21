ALTER TABLE harness_sessions ADD COLUMN IF NOT EXISTS owner_id text NOT NULL DEFAULT 'local';

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_constraint WHERE conrelid = 'harness_sessions'::regclass
      AND conname = 'harness_sessions_environment_id_request_id_key'
  ) THEN
    ALTER TABLE harness_sessions DROP CONSTRAINT harness_sessions_environment_id_request_id_key;
  END IF;
END
$$;

CREATE UNIQUE INDEX IF NOT EXISTS harness_sessions_owner_request
  ON harness_sessions(environment_id, owner_id, request_id);

CREATE TABLE IF NOT EXISTS harness_logins (
  token_hash text PRIMARY KEY,
  owner_id text NOT NULL,
  expires_at timestamptz NOT NULL
);
