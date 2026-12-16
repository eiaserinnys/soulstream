ALTER TABLE card_links
    ADD COLUMN link_type TEXT,
    ADD COLUMN writer_session_id TEXT,
    ADD COLUMN writer_backend TEXT;
