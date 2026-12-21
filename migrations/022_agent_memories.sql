CREATE TABLE IF NOT EXISTS harness_agent_memories (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id text NOT NULL,
  scope text NOT NULL DEFAULT 'global' CHECK (scope IN ('global', 'repository')),
  repository_url text,
  title text NOT NULL,
  content text NOT NULL,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (
    (scope = 'global' AND repository_url IS NULL)
    OR (scope = 'repository' AND repository_url IS NOT NULL)
  )
);

CREATE INDEX IF NOT EXISTS harness_agent_memories_owner
  ON harness_agent_memories(owner_id, updated_at DESC);

CREATE INDEX IF NOT EXISTS harness_agent_memories_active
  ON harness_agent_memories(owner_id, active, scope);
