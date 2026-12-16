ALTER TABLE card_links
    ADD COLUMN IF NOT EXISTS link_type TEXT,
    ADD COLUMN IF NOT EXISTS writer_session_id TEXT,
    ADD COLUMN IF NOT EXISTS writer_backend TEXT;
