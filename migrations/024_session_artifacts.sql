-- Session-scoped, versioned artifacts (HTML, SVG, Markdown, Mermaid, React, code, JSON, chart).
CREATE TABLE IF NOT EXISTS harness_session_artifacts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id uuid NOT NULL REFERENCES harness_sessions(id) ON DELETE CASCADE,
  owner_id text NOT NULL,
  slug text NOT NULL CHECK (slug ~ '^[a-z0-9][a-z0-9-]{0,63}$'),
  title text NOT NULL DEFAULT '',
  kind text NOT NULL CHECK (kind IN ('html', 'svg', 'markdown', 'mermaid', 'react', 'code', 'json', 'chart')),
  language text NOT NULL DEFAULT '',
  description text NOT NULL DEFAULT '',
  current_version integer NOT NULL DEFAULT 1 CHECK (current_version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (session_id, slug)
);

CREATE TABLE IF NOT EXISTS harness_session_artifact_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  artifact_id uuid NOT NULL REFERENCES harness_session_artifacts(id) ON DELETE CASCADE,
  version integer NOT NULL CHECK (version > 0),
  content text NOT NULL,
  content_bytes integer NOT NULL CHECK (content_bytes >= 0),
  sha256 text NOT NULL,
  summary text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (artifact_id, version)
);

CREATE INDEX IF NOT EXISTS harness_session_artifacts_session
  ON harness_session_artifacts(session_id, owner_id, updated_at DESC);

CREATE INDEX IF NOT EXISTS harness_session_artifact_versions_artifact
  ON harness_session_artifact_versions(artifact_id, version DESC);
