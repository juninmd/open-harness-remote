CREATE TABLE IF NOT EXISTS harness_repository_defaults (
  owner_id text NOT NULL,
  repository_url text NOT NULL,
  default_model text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (owner_id, repository_url)
);
