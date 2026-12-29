CREATE TABLE IF NOT EXISTS card_detached_sessions (
  card_id TEXT NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
  session_id TEXT NOT NULL,
  detached_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  stop_confirmed_at TIMESTAMPTZ,
  stopped_event_id INTEGER,
  had_card_membership BOOLEAN NOT NULL DEFAULT FALSE,
  PRIMARY KEY (card_id, session_id)
);
CREATE INDEX IF NOT EXISTS card_detached_latest ON card_detached_sessions(session_id, detached_at DESC);
