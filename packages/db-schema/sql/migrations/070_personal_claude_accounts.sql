ALTER TABLE claude_central_accounts
    ADD COLUMN IF NOT EXISTS kind TEXT NOT NULL DEFAULT 'team'
        CONSTRAINT claude_central_accounts_kind_check CHECK (kind IN ('team', 'personal')),
    ADD COLUMN IF NOT EXISTS owner_user_id UUID REFERENCES users(id) ON DELETE RESTRICT
        CONSTRAINT claude_central_accounts_kind_owner_check
        CHECK ((kind = 'team' AND owner_user_id IS NULL)
            OR (kind = 'personal' AND owner_user_id IS NOT NULL));

CREATE INDEX IF NOT EXISTS idx_claude_central_accounts_owner_user_id
    ON claude_central_accounts (owner_user_id);
