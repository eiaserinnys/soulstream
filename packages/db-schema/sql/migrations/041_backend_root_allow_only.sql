DELETE FROM role_entries WHERE resource_kind = 'backend_root' AND effect = 'deny';
ALTER TABLE role_entries
    DROP CONSTRAINT IF EXISTS role_entries_deny_folder_check,
    ADD CONSTRAINT role_entries_deny_folder_check CHECK (
        effect <> 'deny' OR resource_kind IN ('folder','agent_category','agent_profile','backend','backend_account')
    );
