ALTER TABLE atom_connection ADD COLUMN IF NOT EXISTS sync_ancestors JSONB;
ALTER TABLE atom_connection ADD COLUMN IF NOT EXISTS sync_local_fingerprint TEXT;
ALTER TABLE atom_connection ADD COLUMN IF NOT EXISTS sync_behind_since TIMESTAMPTZ;
ALTER TABLE atom_connection ADD COLUMN IF NOT EXISTS sync_retry_at TIMESTAMPTZ;
ALTER TABLE atom_connection ADD COLUMN IF NOT EXISTS sync_failures INTEGER NOT NULL DEFAULT 0;
ALTER TABLE atom_connection ADD COLUMN IF NOT EXISTS sync_problems JSONB NOT NULL DEFAULT '[]';
