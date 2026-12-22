-- Agent profile roles and categories
CREATE TABLE IF NOT EXISTS categories (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    kind TEXT NOT NULL CHECK (kind IN ('agent_profile')),
    parent_id UUID,
    name TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (id, kind),
    CONSTRAINT categories_parent_kind_fkey
        FOREIGN KEY (parent_id, kind) REFERENCES categories(id, kind) ON DELETE RESTRICT
);

ALTER TABLE agent_profiles
    ADD COLUMN IF NOT EXISTS principal_id UUID NOT NULL UNIQUE DEFAULT gen_random_uuid(),
    ADD COLUMN IF NOT EXISTS category_id UUID REFERENCES categories(id) ON DELETE RESTRICT;

ALTER TABLE role_assignments
    DROP CONSTRAINT IF EXISTS role_assignments_principal_kind_check,
    ADD CONSTRAINT role_assignments_principal_kind_check
        CHECK (principal_kind IN ('user', 'group', 'agent_profile')),
    ADD COLUMN IF NOT EXISTS agent_profile_principal_id UUID
        GENERATED ALWAYS AS (CASE WHEN principal_kind = 'agent_profile' THEN principal_id END) STORED
        REFERENCES agent_profiles(principal_id) ON DELETE CASCADE;

ALTER TABLE role_entries
    ADD COLUMN IF NOT EXISTS category_id UUID REFERENCES categories(id) ON DELETE CASCADE,
    ADD COLUMN IF NOT EXISTS agent_profile_id TEXT REFERENCES agent_profiles(agent_id)
        ON DELETE CASCADE ON UPDATE CASCADE,
    DROP CONSTRAINT IF EXISTS role_entries_resource_kind_check,
    DROP CONSTRAINT IF EXISTS role_entries_check,
    DROP CONSTRAINT IF EXISTS role_entries_resource_columns_check,
    DROP CONSTRAINT IF EXISTS role_entries_deny_folder_check,
    ADD CONSTRAINT role_entries_resource_kind_check
        CHECK (resource_kind IN ('folder_root', 'folder', 'agent_profile_root', 'agent_category', 'agent_profile')),
    ADD CONSTRAINT role_entries_resource_columns_check CHECK (
        (resource_id IS NOT NULL) = (resource_kind = 'folder')
        AND (category_id IS NOT NULL) = (resource_kind = 'agent_category')
        AND (agent_profile_id IS NOT NULL) = (resource_kind = 'agent_profile')
    ),
    ADD CONSTRAINT role_entries_deny_folder_check
        CHECK (effect <> 'deny' OR resource_kind IN ('folder', 'agent_category', 'agent_profile'));

CREATE UNIQUE INDEX IF NOT EXISTS role_agent_profile_root ON role_entries(role_id)
    WHERE resource_kind = 'agent_profile_root';
CREATE UNIQUE INDEX IF NOT EXISTS role_agent_category ON role_entries(role_id, category_id)
    WHERE resource_kind = 'agent_category';
CREATE UNIQUE INDEX IF NOT EXISTS role_agent_profile ON role_entries(role_id, agent_profile_id)
    WHERE resource_kind = 'agent_profile';

INSERT INTO role_entries(role_id, resource_kind, level)
SELECT id, 'agent_profile_root', 'use' FROM roles WHERE system_key = 'default_users'
ON CONFLICT DO NOTHING;

-- Only profiles already present at upgrade time inherit the built-in Admin role.
INSERT INTO role_assignments(role_id, principal_kind, principal_id)
SELECT roles.id, 'agent_profile', agent_profiles.principal_id
FROM roles CROSS JOIN agent_profiles WHERE roles.system_key = 'admin'
ON CONFLICT DO NOTHING;
