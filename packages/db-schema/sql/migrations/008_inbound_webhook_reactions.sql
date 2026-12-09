ALTER TABLE external_access_grants ADD COLUMN IF NOT EXISTS reaction_rules JSONB;
ALTER TABLE external_input_receipts ADD COLUMN IF NOT EXISTS filtered BOOLEAN NOT NULL DEFAULT FALSE;
