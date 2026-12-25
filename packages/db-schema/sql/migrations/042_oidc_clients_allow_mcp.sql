ALTER TABLE oidc_clients ADD COLUMN IF NOT EXISTS allow_mcp boolean NOT NULL DEFAULT false;
