CREATE TABLE IF NOT EXISTS agent_teams (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    name TEXT NOT NULL CHECK (btrim(name) <> ''),
    description TEXT NOT NULL DEFAULT '',
    owner_user_id UUID REFERENCES users(id) ON DELETE RESTRICT,
    created_by_user_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_agent_teams_owner_user_id ON agent_teams(owner_user_id);

CREATE TABLE IF NOT EXISTS agent_team_members (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    team_id UUID NOT NULL REFERENCES agent_teams(id) ON DELETE CASCADE,
    agent_id TEXT REFERENCES agent_profiles(agent_id) ON UPDATE CASCADE ON DELETE SET NULL,
    is_lead BOOLEAN NOT NULL DEFAULT FALSE,
    role_card_node_id UUID,
    model_preset TEXT CHECK (btrim(model_preset) <> ''),
    position INTEGER NOT NULL CHECK (position >= 0),
    UNIQUE (team_id, agent_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS agent_team_one_lead ON agent_team_members(team_id) WHERE is_lead;
CREATE INDEX IF NOT EXISTS idx_agent_team_members_agent_id ON agent_team_members(agent_id);

ALTER TABLE role_entries
    ADD COLUMN IF NOT EXISTS agent_team_id UUID REFERENCES agent_teams(id) ON DELETE CASCADE,
    DROP CONSTRAINT IF EXISTS role_entries_resource_kind_check,
    DROP CONSTRAINT IF EXISTS role_entries_agent_team_check,
    ADD CONSTRAINT role_entries_resource_kind_check CHECK (
        resource_kind IN ('folder_root','folder','agent_profile_root','agent_category','agent_profile',
                          'backend_root','backend','backend_account','settings_tab','agent_team')
    ),
    ADD CONSTRAINT role_entries_agent_team_check CHECK (
        CASE WHEN resource_kind = 'agent_team' THEN
            agent_team_id IS NOT NULL AND effect = 'allow'
            AND level IS NOT NULL AND level IN ('view','use','edit','manage')
        ELSE agent_team_id IS NULL END
    );

CREATE UNIQUE INDEX IF NOT EXISTS role_agent_team ON role_entries(role_id, agent_team_id)
    WHERE resource_kind = 'agent_team';

ALTER TABLE handover_items
    DROP CONSTRAINT IF EXISTS handover_items_kind_check,
    ADD CONSTRAINT handover_items_kind_check CHECK (kind IN (
        'agent_profile', 'persistent_session', 'recurring_job', 'card', 'inbound_webhook',
        'outbound_webhook', 'external_agent', 'access_link', 'home', 'atom_branch', 'agent_team'
    ));
