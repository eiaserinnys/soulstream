ALTER TABLE cards ADD COLUMN IF NOT EXISTS verification_condition JSONB;
ALTER TABLE cards ADD COLUMN IF NOT EXISTS verification_generation TEXT;
