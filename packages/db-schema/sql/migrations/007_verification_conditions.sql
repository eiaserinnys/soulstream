ALTER TABLE cards ADD COLUMN IF NOT EXISTS verification_condition JSONB;
ALTER TABLE cards ADD COLUMN IF NOT EXISTS verification_generation TEXT;
ALTER TABLE cards ADD COLUMN IF NOT EXISTS verification_eligible_at TIMESTAMPTZ;
ALTER TABLE cards ADD COLUMN IF NOT EXISTS verification_reason TEXT;
ALTER TABLE cards ADD COLUMN IF NOT EXISTS verification_exception TEXT;
