-- Only these Settings pages can be delegated, and only for viewing.
ALTER TABLE role_entries
    ADD COLUMN IF NOT EXISTS settings_id TEXT,
    DROP CONSTRAINT IF EXISTS role_entries_resource_kind_check,
    DROP CONSTRAINT IF EXISTS role_entries_settings_check,
    ADD CONSTRAINT role_entries_resource_kind_check CHECK (
        resource_kind IN ('folder_root','folder','agent_profile_root','agent_category','agent_profile',
                          'backend_root','backend','backend_account','settings_tab')
    ),
    ADD CONSTRAINT role_entries_settings_check CHECK (
        CASE WHEN resource_kind = 'settings_tab' THEN
            settings_id IS NOT NULL AND settings_id IN (
                'audit_log','contradictions','access_explain','card_dispatch',
                'summaries','node_placement','session_review'
            ) AND effect = 'allow' AND level IS NOT NULL AND level = 'view'
        ELSE settings_id IS NULL END
    );

CREATE UNIQUE INDEX IF NOT EXISTS role_settings_tab ON role_entries(role_id, settings_id)
    WHERE resource_kind = 'settings_tab';
