-- Backend permissions are independent of folder and profile access.
ALTER TABLE role_entries
    ADD COLUMN IF NOT EXISTS backend_id TEXT,
    ADD COLUMN IF NOT EXISTS account_key TEXT,
    ADD COLUMN IF NOT EXISTS account_label TEXT,
    ADD COLUMN IF NOT EXISTS account_identity_hash TEXT,
    DROP CONSTRAINT IF EXISTS role_entries_resource_kind_check,
    DROP CONSTRAINT IF EXISTS role_entries_resource_columns_check,
    DROP CONSTRAINT IF EXISTS role_entries_effect_level_check,
    DROP CONSTRAINT IF EXISTS role_entries_deny_folder_check,
    ADD CONSTRAINT role_entries_resource_kind_check CHECK (
        resource_kind IN ('folder_root','folder','agent_profile_root','agent_category','agent_profile',
                          'backend_root','backend','backend_account')
    ),
    ADD CONSTRAINT role_entries_resource_columns_check CHECK (
        (resource_id IS NOT NULL) = (resource_kind = 'folder')
        AND (category_id IS NOT NULL) = (resource_kind = 'agent_category')
        AND (agent_profile_id IS NOT NULL) = (resource_kind = 'agent_profile')
        AND (backend_id IS NOT NULL) = (resource_kind IN ('backend','backend_account'))
        AND (account_key IS NOT NULL) = (resource_kind = 'backend_account')
        AND (account_label IS NULL OR resource_kind = 'backend_account')
        AND (account_identity_hash IS NULL OR (resource_kind = 'backend_account' AND effect = 'allow'))
    ),
    ADD CONSTRAINT role_entries_effect_level_check CHECK (
        CASE WHEN resource_kind IN ('backend_root','backend','backend_account')
             THEN level IS NOT NULL AND level IN ('use','manage')
             ELSE (effect = 'allow') = (level IS NOT NULL) END
    ),
    ADD CONSTRAINT role_entries_deny_folder_check CHECK (
        effect <> 'deny' OR resource_kind IN ('folder','agent_category','agent_profile','backend_root','backend','backend_account')
    );

CREATE UNIQUE INDEX IF NOT EXISTS role_backend_root ON role_entries(role_id, level)
    WHERE resource_kind = 'backend_root';
CREATE UNIQUE INDEX IF NOT EXISTS role_backend ON role_entries(role_id, backend_id, level)
    WHERE resource_kind = 'backend';
CREATE UNIQUE INDEX IF NOT EXISTS role_backend_account ON role_entries(role_id, backend_id, account_key, level)
    WHERE resource_kind = 'backend_account';

INSERT INTO role_entries(role_id, resource_kind, backend_id, level)
SELECT id, 'backend', 'claude', 'use' FROM roles WHERE system_key IS DISTINCT FROM 'admin'
ON CONFLICT DO NOTHING;
