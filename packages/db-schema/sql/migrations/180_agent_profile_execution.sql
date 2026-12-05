ALTER TABLE agent_profiles ADD COLUMN IF NOT EXISTS backend TEXT;
ALTER TABLE agent_profiles ADD COLUMN IF NOT EXISTS model TEXT;
ALTER TABLE agent_profiles ADD COLUMN IF NOT EXISTS max_turns INTEGER;
ALTER TABLE agent_profiles ADD COLUMN IF NOT EXISTS context_scope TEXT;
ALTER TABLE agent_profiles ADD COLUMN IF NOT EXISTS claude_auto_memory_enabled BOOLEAN;
ALTER TABLE agent_profiles ADD COLUMN IF NOT EXISTS requires_trusted_execution BOOLEAN;
ALTER TABLE agent_profiles ADD COLUMN IF NOT EXISTS env JSONB;
ALTER TABLE agent_profiles ADD COLUMN IF NOT EXISTS mcp_profile TEXT;
ALTER TABLE agent_profiles ADD COLUMN IF NOT EXISTS agents_sdk JSONB;

CREATE TABLE IF NOT EXISTS agent_profile_node_bindings (
    agent_id TEXT NOT NULL REFERENCES agent_profiles(agent_id) ON DELETE CASCADE,
    node_id TEXT NOT NULL,
    workspace_dir TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (agent_id, node_id)
);
