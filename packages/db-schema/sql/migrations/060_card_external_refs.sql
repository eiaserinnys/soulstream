ALTER TABLE cards ADD COLUMN IF NOT EXISTS external_refs JSONB NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(external_refs) = 'array');
