-- One row per conversational turn (prompt/command): workspace checkpoint before the
-- turn, the OpenCode user message that starts it, and when it was rewound.
CREATE TABLE IF NOT EXISTS harness_session_turns (
  id uuid PRIMARY KEY,
  session_id uuid NOT NULL REFERENCES harness_sessions(id) ON DELETE CASCADE,
  owner_id text NOT NULL,
  prompt text NOT NULL DEFAULT '',
  checkpoint text,
  base_head text NOT NULL DEFAULT '',
  message_id text,
  started_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  rewound_at timestamptz
);

CREATE INDEX IF NOT EXISTS harness_session_turns_session
  ON harness_session_turns(session_id, owner_id, started_at);
