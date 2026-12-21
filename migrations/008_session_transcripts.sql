CREATE TABLE IF NOT EXISTS harness_session_transcripts (
  session_id uuid PRIMARY KEY REFERENCES harness_sessions(id) ON DELETE CASCADE,
  owner_id text NOT NULL,
  transcript jsonb NOT NULL CHECK (jsonb_typeof(transcript) = 'array'),
  captured_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS harness_session_transcripts_owner
  ON harness_session_transcripts(owner_id, captured_at DESC);
