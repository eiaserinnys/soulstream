ALTER TABLE session_deliveries ADD COLUMN IF NOT EXISTS closed_at TIMESTAMPTZ;
ALTER TABLE session_deliveries ADD COLUMN IF NOT EXISTS close_outcome VARCHAR(24);
