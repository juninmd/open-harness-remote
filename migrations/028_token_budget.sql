-- Tokens per account and local day; `source` is 'manager' or 'session:<id>' so a session total can be re-read safely.
CREATE TABLE IF NOT EXISTS harness_token_usage (
  owner_id text NOT NULL,
  day date NOT NULL,
  source text NOT NULL,
  tokens bigint NOT NULL CHECK (tokens >= 0),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (owner_id, day, source)
);

CREATE TABLE IF NOT EXISTS harness_token_budgets (
  owner_id text PRIMARY KEY,
  daily_tokens bigint CHECK (daily_tokens > 0),
  warn_percent integer NOT NULL CHECK (warn_percent BETWEEN 1 AND 99),
  time_zone text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Extra allowance and the limits already announced on each day.
CREATE TABLE IF NOT EXISTS harness_token_budget_days (
  owner_id text NOT NULL,
  day date NOT NULL,
  extra_percent integer NOT NULL DEFAULT 0 CHECK (extra_percent >= 0),
  warned_limit bigint NOT NULL DEFAULT 0,
  paused_limit bigint NOT NULL DEFAULT 0,
  PRIMARY KEY (owner_id, day)
);
