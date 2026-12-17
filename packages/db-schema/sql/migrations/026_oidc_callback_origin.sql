ALTER TABLE oidc_providers
    ADD COLUMN IF NOT EXISTS callback_origin TEXT;
