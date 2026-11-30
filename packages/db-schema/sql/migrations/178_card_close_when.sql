ALTER TABLE cards ADD COLUMN IF NOT EXISTS close_when TEXT NOT NULL DEFAULT 'review' CHECK (close_when IN ('review','machine'));
