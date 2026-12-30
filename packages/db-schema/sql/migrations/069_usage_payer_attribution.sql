-- Historical facts have no payer or account attribution.
ALTER TABLE session_statistics_facts
    ADD COLUMN IF NOT EXISTS payer_kind TEXT CHECK (payer_kind IN ('user', 'system')),
    ADD COLUMN IF NOT EXISTS payer_id TEXT,
    ADD COLUMN IF NOT EXISTS account_id TEXT,
    ADD COLUMN IF NOT EXISTS account_kind TEXT CHECK (account_kind IN ('team', 'personal'));

CREATE INDEX IF NOT EXISTS idx_session_statistics_facts_payer
    ON session_statistics_facts (payer_kind, payer_id, recorded_at)
    WHERE payer_kind IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_session_statistics_facts_account
    ON session_statistics_facts (account_id, recorded_at)
    WHERE account_id IS NOT NULL;

ALTER TABLE role_entries
    DROP CONSTRAINT IF EXISTS role_entries_settings_check,
    ADD CONSTRAINT role_entries_settings_check CHECK (
        CASE WHEN resource_kind = 'settings_tab' THEN
            settings_id IS NOT NULL AND settings_id IN (
                'audit_log','contradictions','access_explain','card_dispatch',
                'summaries','node_placement','session_review','usage_view_all'
            ) AND effect = 'allow' AND level IS NOT NULL AND level = 'view'
        ELSE settings_id IS NULL END
    );
