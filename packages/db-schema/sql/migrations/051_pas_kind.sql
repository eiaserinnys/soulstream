-- NULL leaves existing sessions unclassified, regardless of ownership.
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS pas_kind TEXT
    CHECK (pas_kind IN ('main', 'extra', 'team'));

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conrelid = 'sessions'::regclass AND conname = 'sessions_pas_kind_owner_check'
    ) THEN
        ALTER TABLE sessions ADD CONSTRAINT sessions_pas_kind_owner_check CHECK (
            pas_kind IS NULL
            OR (pas_kind = 'team' AND agent_owner_user_id IS NULL)
            OR (pas_kind IN ('main', 'extra') AND agent_owner_user_id IS NOT NULL)
        );
    END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS idx_sessions_main_pas_owner
    ON sessions (agent_owner_user_id) WHERE pas_kind = 'main';
