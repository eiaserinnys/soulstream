ALTER TABLE claude_central_accounts
    ADD COLUMN IF NOT EXISTS kind TEXT NOT NULL DEFAULT 'team',
    ADD COLUMN IF NOT EXISTS owner_user_id UUID;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conrelid = 'claude_central_accounts'::regclass AND conname = 'claude_central_accounts_kind_check'
    ) THEN
        ALTER TABLE claude_central_accounts ADD CONSTRAINT claude_central_accounts_kind_check
            CHECK (kind IN ('team', 'personal'));
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conrelid = 'claude_central_accounts'::regclass AND conname = 'claude_central_accounts_kind_owner_check'
    ) THEN
        ALTER TABLE claude_central_accounts ADD CONSTRAINT claude_central_accounts_kind_owner_check
            CHECK ((kind = 'team' AND owner_user_id IS NULL)
                OR (kind = 'personal' AND owner_user_id IS NOT NULL));
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conrelid = 'claude_central_accounts'::regclass AND conname = 'claude_central_accounts_owner_user_id_fkey'
    ) THEN
        ALTER TABLE claude_central_accounts ADD CONSTRAINT claude_central_accounts_owner_user_id_fkey
            FOREIGN KEY (owner_user_id) REFERENCES users(id) ON DELETE RESTRICT;
    END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_claude_central_accounts_owner_user_id
    ON claude_central_accounts (owner_user_id);
