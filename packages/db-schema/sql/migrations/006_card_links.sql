ALTER TABLE cards ADD COLUMN IF NOT EXISTS outcome TEXT CHECK (char_length(outcome) <= 24);

CREATE TABLE IF NOT EXISTS card_links (
    id TEXT PRIMARY KEY,
    from_card_id TEXT NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
    to_card_id TEXT NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
    on_status TEXT NOT NULL CHECK (on_status IN ('review', 'done', 'cancelled', 'blocked')),
    on_outcome TEXT CHECK (char_length(on_outcome) <= 24),
    created_by_session_id TEXT REFERENCES sessions(session_id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_card_links_from ON card_links(from_card_id);
CREATE INDEX IF NOT EXISTS idx_card_links_to ON card_links(to_card_id);

ALTER TABLE card_comments DROP CONSTRAINT IF EXISTS card_comments_author_kind_check;
ALTER TABLE card_comments ADD CONSTRAINT card_comments_author_kind_check CHECK (author_kind IN ('user','agent','system'));
