ALTER TABLE card_detached_sessions
  ADD COLUMN IF NOT EXISTS had_card_membership BOOLEAN NOT NULL DEFAULT FALSE;
