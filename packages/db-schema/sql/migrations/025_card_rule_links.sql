ALTER TABLE card_links
    ADD COLUMN IF NOT EXISTS link_type TEXT;
