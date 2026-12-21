CREATE TABLE IF NOT EXISTS harness_push_subscriptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id text NOT NULL,
  endpoint text NOT NULL UNIQUE,
  p256dh text NOT NULL,
  auth text NOT NULL,
  user_agent text,
  failures integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_success_at timestamptz
);

CREATE INDEX IF NOT EXISTS harness_push_subscriptions_owner
  ON harness_push_subscriptions(owner_id);

-- One row: the VAPID pair. The private key is encrypted with HARNESS_AUTH_SECRET when it is configured.
CREATE TABLE IF NOT EXISTS harness_push_keys (
  id smallint PRIMARY KEY CHECK (id = 1),
  public_key text NOT NULL,
  private_key text NOT NULL,
  encrypted boolean NOT NULL DEFAULT false
);
