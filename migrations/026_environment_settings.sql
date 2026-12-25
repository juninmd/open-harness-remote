CREATE TABLE IF NOT EXISTS harness_environment_settings (
  environment_id text NOT NULL,
  owner_id text NOT NULL,
  env_vars_encrypted text NOT NULL DEFAULT '',
  egress_allowlist jsonb NOT NULL DEFAULT '[]'::jsonb,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (environment_id, owner_id)
);
