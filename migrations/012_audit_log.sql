-- Who did what, for multi-user deployments. Rows are pruned by the manager after HARNESS_AUDIT_RETENTION_DAYS.
CREATE TABLE IF NOT EXISTS harness_audit_log (
  id bigserial PRIMARY KEY,
  at timestamptz NOT NULL DEFAULT now(),
  owner_id text NOT NULL,
  action text NOT NULL,
  target text,
  detail jsonb
);
CREATE INDEX IF NOT EXISTS harness_audit_log_at_idx ON harness_audit_log (at DESC, id DESC);
CREATE INDEX IF NOT EXISTS harness_audit_log_owner_idx ON harness_audit_log (owner_id, at DESC);
