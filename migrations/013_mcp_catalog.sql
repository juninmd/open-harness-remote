-- Company-curated MCP servers shown in Settings. `enabled = false` keeps an entry visible to admins only.
CREATE TABLE IF NOT EXISTS harness_mcp_catalog (
  id text PRIMARY KEY CHECK (id ~ '^[a-z0-9][a-z0-9-]{0,39}$'),
  title text NOT NULL,
  description text NOT NULL,
  category text NOT NULL,
  url text NOT NULL,
  auth text NOT NULL CHECK (auth IN ('none', 'bearer', 'oauth')),
  header_name text NOT NULL DEFAULT 'Authorization',
  header_prefix text NOT NULL DEFAULT 'Bearer ',
  risk text NOT NULL CHECK (risk IN ('low', 'medium', 'high')),
  note text NOT NULL DEFAULT '',
  enabled boolean NOT NULL DEFAULT true,
  updated_by text NOT NULL DEFAULT 'system',
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- One row once the defaults were seeded, so deleting every entry does not bring them back on restart.
CREATE TABLE IF NOT EXISTS harness_mcp_catalog_meta (key text PRIMARY KEY, at timestamptz NOT NULL DEFAULT now());
